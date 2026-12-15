/**
 * LLM Provider Layer
 * Implements an OpenAI-compatible interface for DeepSeek / TokenHarbor proxies
 * with a rapid 30s Time-to-First-Token failover to Gemini (`gemini-3.5-flash-lite` via @google/genai),
 * 120s TTFT budget when no fallback is available, 30s inter-chunk inactivity guard, and clean abort handling.
 * Reads configuration strictly from process.env (LLM_BASE_URL, LLM_API_KEY, LLM_MODEL, LLM_FALLBACK_MODEL, GEMINI_API_KEY).
 * Never reads keys from firebase-applet-config.json or import.meta.env.
 */

import OpenAI from 'openai';
import { GoogleGenAI, type FunctionDeclaration } from '@google/genai';

export interface ChatMessageParam {
  role: 'system' | 'user' | 'assistant';
  content: string | Array<
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string; detail?: 'auto' | 'low' | 'high' } }
    | any
  >;
}

export interface StreamChatParams {
  system?: string;
  messages: ChatMessageParam[];
  tools?: any[];
  signal?: AbortSignal;
  onChunk?: (textChunk: string) => void;
  preferredModel?: string;
  timeoutMs?: number;
  inactivityTimeoutMs?: number;
}

export interface StreamResult {
  text: string;
  functionCalls?: Array<{
    name: string;
    arguments: any;
    args: any;
  }>;
  modelUsed: string;
}

export interface GenerateJsonParams {
  system?: string;
  user: string;
  signal?: AbortSignal;
  model?: string;
  timeoutMs?: number;
}

type StreamTarget =
  | { provider: 'openai'; model: string }
  | { provider: 'gemini'; model: string };

const GEMINI_FALLBACK_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_TTFT_TIMEOUT_MS = 120000;
const RAPID_FAILOVER_TTFT_MS = 30000;

function getOpenAIClient(): OpenAI {
  const apiKey = process.env.LLM_API_KEY;
  if (!apiKey) {
    throw new Error('FATAL: LLM_API_KEY environment variable is missing.');
  }
  let rawBase = (process.env.LLM_BASE_URL || 'https://api.deepseek.com').trim().replace(/\/+$/, '');
  if (rawBase.includes('tokenharbor') && !rawBase.endsWith('/v1')) {
    rawBase = `${rawBase}/v1`;
  }
  return new OpenAI({
    apiKey,
    baseURL: rawBase
  });
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build'
      }
    }
  });
}

function extractTextContent(content: ChatMessageParam['content']): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part.text === 'string') return part.text;
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return content ? String(content) : '';
}

function toGeminiSchema(schema: any): any {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);

  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'type' && typeof v === 'string') {
      out[k] = v.toUpperCase();
    } else if (k === 'properties' && v && typeof v === 'object') {
      const mappedProps: Record<string, any> = {};
      for (const [pk, pv] of Object.entries(v)) {
        mappedProps[pk] = toGeminiSchema(pv);
      }
      out[k] = mappedProps;
    } else if (k === 'items' && v && typeof v === 'object') {
      out[k] = toGeminiSchema(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function toGeminiFunctionDeclarations(tools?: any[]): FunctionDeclaration[] {
  if (!Array.isArray(tools) || tools.length === 0) return [];
  const declarations: FunctionDeclaration[] = [];
  for (const t of tools) {
    const fn = t?.type === 'function' ? t.function : t;
    if (!fn?.name) continue;
    declarations.push({
      name: fn.name,
      ...(fn.description ? { description: fn.description } : {}),
      ...(fn.parameters ? { parameters: toGeminiSchema(fn.parameters) } : {})
    });
  }
  return declarations;
}

function buildGeminiPayload(
  system: string | undefined,
  messages: ChatMessageParam[]
): {
  systemInstruction: string | undefined;
  contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>;
} {
  const systemParts: string[] = [];
  if (system && system.trim()) {
    systemParts.push(system.trim());
  }

  const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];

  for (const m of messages) {
    const text = extractTextContent(m.content).trim();
    if (!text) continue;

    if (m.role === 'system') {
      systemParts.push(text);
      continue;
    }

    const geminiRole: 'user' | 'model' = m.role === 'assistant' ? 'model' : 'user';
    const last = contents[contents.length - 1];
    if (last && last.role === geminiRole) {
      last.parts[0].text = `${last.parts[0].text}\n\n${text}`;
    } else {
      contents.push({ role: geminiRole, parts: [{ text }] });
    }
  }

  if (contents.length === 0) {
    contents.push({ role: 'user', parts: [{ text: ' ' }] });
  } else if (contents[0].role === 'model') {
    contents.unshift({ role: 'user', parts: [{ text: 'Contexto previo de sesión.' }] });
  }

  return {
    systemInstruction: systemParts.length > 0 ? systemParts.join('\n\n') : undefined,
    contents
  };
}

/**
 * Streams chat completion with:
 * - Primary DeepSeek model (`deepseek-v4.1-flash:free` / `LLM_MODEL`) racing a 30s rapid TTFT failover when Gemini fallback is configured (or 120s otherwise)
 * - Automatic instant fallback to `gemini-3.5-flash-lite` (using GEMINI_API_KEY) on primary timeout/error
 * - 30s inter-chunk inactivity timeout once streaming begins; active streams run indefinitely
 * - Clean AbortController handling so internal timeout aborts never crash the pipeline
 */
export async function streamChat({
  system,
  messages,
  tools,
  signal,
  onChunk,
  preferredModel,
  timeoutMs,
  inactivityTimeoutMs: customInactivityMs
}: StreamChatParams): Promise<StreamResult> {
  const primaryModel = preferredModel || process.env.LLM_MODEL || 'deepseek-chat';
  const hasGeminiKey = Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY);
  const envFallbackModel = process.env.LLM_FALLBACK_MODEL;

  const targets: StreamTarget[] = [];
  if (primaryModel.startsWith('gemini-')) {
    targets.push({ provider: 'gemini', model: primaryModel });
  } else {
    targets.push({ provider: 'openai', model: primaryModel });
  }

  // Rapid fallback chain: deepseek-v4.1-flash:free -> gemini-3.5-flash-lite (using GEMINI_API_KEY)
  if (hasGeminiKey && primaryModel !== GEMINI_FALLBACK_MODEL) {
    targets.push({ provider: 'gemini', model: GEMINI_FALLBACK_MODEL });
  }

  if (envFallbackModel && envFallbackModel !== primaryModel && envFallbackModel !== GEMINI_FALLBACK_MODEL) {
    targets.push({
      provider: envFallbackModel.startsWith('gemini-') ? 'gemini' : 'openai',
      model: envFallbackModel
    });
  } else if (!hasGeminiKey && primaryModel === 'deepseek-v4.1-flash:free') {
    targets.push({ provider: 'openai', model: 'deepseek-v4-flash:free' });
  }

  // Format tools to OpenAI specification
  const formattedTools: OpenAI.Chat.Completions.ChatCompletionTool[] | undefined = tools?.map((t) => {
    if (t.type === 'function') return t;
    return {
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters
      }
    };
  });

  const fullMessages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [];
  if (system) {
    fullMessages.push({ role: 'system', content: system });
  }
  for (const m of messages) {
    fullMessages.push({
      role: m.role as 'user' | 'assistant' | 'system',
      content: (m.content as any) || ' '
    });
  }

  const configuredFirstChunkTimeoutMs =
    typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : Number(process.env.LLM_FIRST_CHUNK_TIMEOUT_MS) || DEFAULT_TTFT_TIMEOUT_MS;

  const inactivityTimeoutMs =
    typeof customInactivityMs === 'number' && Number.isFinite(customInactivityMs) && customInactivityMs > 0
      ? customInactivityMs
      : Number(process.env.LLM_INACTIVITY_TIMEOUT_MS) || 30000;

  let lastError: any = null;

  for (let targetIndex = 0; targetIndex < targets.length; targetIndex++) {
    const target = targets[targetIndex];
    const hasNextFallback = targetIndex < targets.length - 1;

    if (signal?.aborted) {
      throw new Error('Client aborted request');
    }

    let yieldedAnyChunk = false;
    let fullText = '';
    const accumulatedToolCalls: Record<number, { name: string; arguments: string }> = {};
    const geminiFunctionCalls: Array<{ name: string; arguments: any; args: any }> = [];
    const start = Date.now();

    const controller = new AbortController();
    let timedOut = false;

    // Rapid 30s TTFT failover on primary OpenAI/DeepSeek when a fallback target exists;
    // otherwise full 120s TTFT timeout.
    const firstChunkTimeoutMs =
      target.provider === 'openai' && hasNextFallback
        ? Math.min(configuredFirstChunkTimeoutMs, RAPID_FAILOVER_TTFT_MS)
        : configuredFirstChunkTimeoutMs;

    let activeStream: any = null;
    let ttftTimeoutId: NodeJS.Timeout | null = null;
    let inactivityTimeoutId: NodeJS.Timeout | null = null;
    let rejectOnTimeout: ((err: Error) => void) | null = null;

    const clearAllTimers = () => {
      if (ttftTimeoutId) {
        clearTimeout(ttftTimeoutId);
        ttftTimeoutId = null;
      }
      if (inactivityTimeoutId) {
        clearTimeout(inactivityTimeoutId);
        inactivityTimeoutId = null;
      }
    };

    const abortInternalStream = (reason: Error) => {
      try {
        activeStream?.controller?.abort();
      } catch {}
      try {
        if (!controller.signal.aborted) {
          controller.abort(reason);
        }
      } catch {}
    };

    const resetInactivityTimer = () => {
      if (inactivityTimeoutId) {
        clearTimeout(inactivityTimeoutId);
      }
      inactivityTimeoutId = setTimeout(() => {
        timedOut = true;
        const timeoutErr = new Error(
          `Stream inactivity timeout of ${inactivityTimeoutMs}ms exceeded between chunks on model '${target.model}'`
        );
        console.warn(
          `[LLMProvider] Stream inactivity timeout (${inactivityTimeoutMs}ms silence between chunks) on model '${target.model}'. Aborting.`
        );
        abortInternalStream(timeoutErr);
        if (rejectOnTimeout) rejectOnTimeout(timeoutErr);
      }, inactivityTimeoutMs);
    };

    const onClientAbort = () => {
      clearAllTimers();
      abortInternalStream(new Error('Client aborted request'));
    };

    if (signal) {
      signal.addEventListener('abort', onClientAbort, { once: true });
    }

    const timeoutPromise = new Promise<never>((_, reject) => {
      rejectOnTimeout = reject;
      ttftTimeoutId = setTimeout(() => {
        if (!yieldedAnyChunk) {
          timedOut = true;
          const timeoutErr = new Error(
            `Timeout of ${firstChunkTimeoutMs}ms exceeded waiting for first chunk on model '${target.model}'`
          );
          console.warn(
            `[LLMProvider] TTFT timeout of ${firstChunkTimeoutMs}ms exceeded on '${target.model}'. ${
              hasNextFallback ? `Triggering rapid fallback to '${targets[targetIndex + 1].model}'...` : 'Aborting...'
            }`
          );
          abortInternalStream(timeoutErr);
          reject(timeoutErr);
        }
      }, firstChunkTimeoutMs);
    });

    const runOpenAIStreamAttempt = async (): Promise<StreamResult> => {
      const client = getOpenAIClient();
      const stream = await client.chat.completions.create(
        {
          model: target.model,
          messages: fullMessages,
          temperature: 0.2,
          stream: true,
          ...(formattedTools && formattedTools.length > 0 ? { tools: formattedTools } : {})
        },
        {
          signal: controller.signal,
          timeout: 30 * 60 * 1000, // Allow long active streams; enforced by TTFT + 30s inactivity timers
          maxRetries: 0
        }
      );
      activeStream = stream;

      for await (const chunk of stream) {
        if (signal?.aborted) {
          abortInternalStream(new Error('Client aborted request'));
          throw new Error('Client aborted request');
        }
        if (timedOut) {
          throw new Error(`Stream timed out on model '${target.model}'`);
        }

        if (yieldedAnyChunk) {
          resetInactivityTimer();
        }

        const delta = chunk.choices[0]?.delta;
        if (!delta) continue;

        if (delta.content) {
          if (!yieldedAnyChunk) {
            yieldedAnyChunk = true;
            if (ttftTimeoutId) {
              clearTimeout(ttftTimeoutId);
              ttftTimeoutId = null;
            }
          }
          resetInactivityTimer();
          fullText += delta.content;
          if (onChunk) {
            onChunk(delta.content);
          }
        }

        if (delta.tool_calls && delta.tool_calls.length > 0) {
          if (!yieldedAnyChunk) {
            yieldedAnyChunk = true;
            if (ttftTimeoutId) {
              clearTimeout(ttftTimeoutId);
              ttftTimeoutId = null;
            }
          }
          resetInactivityTimer();
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            if (!accumulatedToolCalls[idx]) {
              accumulatedToolCalls[idx] = {
                name: tc.function?.name || '',
                arguments: tc.function?.arguments || ''
              };
            } else {
              if (tc.function?.name) accumulatedToolCalls[idx].name = tc.function.name;
              if (tc.function?.arguments) accumulatedToolCalls[idx].arguments += tc.function.arguments;
            }
          }
        }
      }

      if (signal?.aborted) {
        throw new Error('Client aborted request');
      }
      if (timedOut || controller.signal.aborted) {
        throw new Error(`Stream timed out on model '${target.model}'`);
      }
      if (!yieldedAnyChunk) {
        throw new Error(`Empty stream received from model '${target.model}' (0 chunks yielded).`);
      }

      const parsedFunctionCalls: Array<{ name: string; arguments: any; args: any }> = [];
      for (const idx of Object.keys(accumulatedToolCalls).map(Number).sort((a, b) => a - b)) {
        const rawCall = accumulatedToolCalls[idx];
        let parsedArgs = {};
        try {
          parsedArgs = JSON.parse(rawCall.arguments || '{}');
        } catch {
          console.warn(`[LLMProvider] Failed parsing tool call arguments JSON for ${rawCall.name}:`, rawCall.arguments);
        }
        parsedFunctionCalls.push({
          name: rawCall.name,
          arguments: parsedArgs,
          args: parsedArgs
        });
      }

      console.log(
        `[LLMProvider] Stream finished successfully on model '${target.model}' in ${Date.now() - start}ms (Text: ${fullText.length} chars, Tools: ${parsedFunctionCalls.length})`
      );

      return {
        text: fullText,
        functionCalls: parsedFunctionCalls.length > 0 ? parsedFunctionCalls : undefined,
        modelUsed: target.model
      };
    };

    const runGeminiStreamAttempt = async (): Promise<StreamResult> => {
      const ai = getGeminiClient();
      if (!ai) {
        throw new Error('GEMINI_API_KEY is not configured for Gemini fallback.');
      }

      const { systemInstruction, contents } = buildGeminiPayload(system, messages);
      const functionDeclarations = toGeminiFunctionDeclarations(tools);

      const responseStream = await ai.models.generateContentStream({
        model: target.model,
        contents,
        config: {
          ...(systemInstruction ? { systemInstruction } : {}),
          ...(functionDeclarations.length > 0 ? { tools: [{ functionDeclarations }] } : {}),
          abortSignal: controller.signal
        }
      });

      for await (const chunk of responseStream) {
        if (signal?.aborted) {
          abortInternalStream(new Error('Client aborted request'));
          throw new Error('Client aborted request');
        }
        if (timedOut) {
          throw new Error(`Stream timed out on model '${target.model}'`);
        }

        if (yieldedAnyChunk) {
          resetInactivityTimer();
        }

        const parts = chunk.candidates?.[0]?.content?.parts || [];
        for (const part of parts) {
          if (typeof part.text === 'string' && part.text.length > 0) {
            if (!yieldedAnyChunk) {
              yieldedAnyChunk = true;
              if (ttftTimeoutId) {
                clearTimeout(ttftTimeoutId);
                ttftTimeoutId = null;
              }
            }
            resetInactivityTimer();
            fullText += part.text;
            if (onChunk) {
              onChunk(part.text);
            }
          }

          if (part.functionCall && part.functionCall.name) {
            if (!yieldedAnyChunk) {
              yieldedAnyChunk = true;
              if (ttftTimeoutId) {
                clearTimeout(ttftTimeoutId);
                ttftTimeoutId = null;
              }
            }
            resetInactivityTimer();
            const parsedArgs = part.functionCall.args || {};
            geminiFunctionCalls.push({
              name: part.functionCall.name,
              arguments: parsedArgs,
              args: parsedArgs
            });
          }
        }
      }

      if (signal?.aborted) {
        throw new Error('Client aborted request');
      }
      if (timedOut || controller.signal.aborted) {
        throw new Error(`Stream timed out on model '${target.model}'`);
      }
      if (!yieldedAnyChunk) {
        throw new Error(`Empty stream received from Gemini fallback model '${target.model}' (0 chunks yielded).`);
      }

      console.log(
        `[LLMProvider] Gemini fallback stream finished on '${target.model}' in ${Date.now() - start}ms (Text: ${fullText.length} chars, Tools: ${geminiFunctionCalls.length})`
      );

      return {
        text: fullText,
        functionCalls: geminiFunctionCalls.length > 0 ? geminiFunctionCalls : undefined,
        modelUsed: target.model
      };
    };

    const streamAttemptPromise =
      target.provider === 'gemini' ? runGeminiStreamAttempt() : runOpenAIStreamAttempt();
    // Prevent unhandled rejection when timeoutPromise wins the race and controller.abort() rejects the background stream
    streamAttemptPromise.catch(() => {});

    try {
      return await Promise.race([streamAttemptPromise, timeoutPromise]);
    } catch (err: any) {
      lastError = err;
      const errMsg = err?.message || String(err);

      // Only propagate as user cancellation if the caller's AbortSignal actually fired
      if (signal?.aborted) {
        throw new Error('Client aborted request');
      }

      const isTimeoutOrAbort =
        timedOut ||
        controller.signal.aborted ||
        err?.name === 'AbortError' ||
        err?.name === 'APIUserAbortError' ||
        errMsg.toLowerCase().includes('timeout') ||
        errMsg.toLowerCase().includes('aborted');

      console.warn(
        `[LLMProvider] ${isTimeoutOrAbort ? 'TIMEOUT/ABORT' : 'Error'} on ${target.provider}:'${target.model}' (yielded: ${yieldedAnyChunk}): ${errMsg}`
      );

      if (yieldedAnyChunk) {
        console.warn(`[LLMProvider] Stream interrupted after partial delivery on '${target.model}'. Finalizing with accumulated output.`);
        return {
          text: fullText,
          functionCalls: geminiFunctionCalls.length > 0 ? geminiFunctionCalls : undefined,
          modelUsed: target.model
        };
      }

      if (hasNextFallback) {
        console.warn(`[LLMProvider] Failing over immediately from '${target.model}' to '${targets[targetIndex + 1].model}'...`);
        continue;
      }
    } finally {
      if (signal) {
        signal.removeEventListener('abort', onClientAbort);
      }
      clearAllTimers();
    }
  }

  throw lastError || new Error('All LLM model streaming requests failed after resilience attempts.');
}

/**
 * Non-streaming structured JSON generation using OpenAI-compatible format.
 */
export async function generateJson<T = any>({
  system,
  user,
  signal,
  model: specifiedModel,
  timeoutMs: customTimeoutMs
}: GenerateJsonParams): Promise<T & { text: string }> {
  const client = getOpenAIClient();
  const primaryModel = specifiedModel || process.env.LLM_MODEL || 'deepseek-chat';
  let fallbackModel = process.env.LLM_FALLBACK_MODEL;
  if (!fallbackModel || fallbackModel === primaryModel) {
    if (primaryModel === 'deepseek-v4.1-flash:free') {
      fallbackModel = 'deepseek-v4-flash:free';
    }
  }

  const models = [primaryModel];
  if (fallbackModel && fallbackModel !== primaryModel) {
    models.push(fallbackModel);
  }

  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [];
  if (system) {
    messages.push({ role: 'system', content: system });
  }
  messages.push({ role: 'user', content: user });

  let lastError: any = null;

  for (const model of models) {
    const maxAttempts = 2;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (signal?.aborted) {
        throw new Error('Client aborted request');
      }

      const controller = new AbortController();
      let timedOut = false;
      const timeoutMs = customTimeoutMs || 45000;
      const timeoutId = setTimeout(() => {
        timedOut = true;
        try {
          controller.abort(new Error(`Timeout of ${timeoutMs}ms exceeded on model '${model}'`));
        } catch {}
      }, timeoutMs);

      const onClientAbort = () => {
        try {
          controller.abort(new Error('Client aborted request'));
        } catch {}
      };
      if (signal) {
        signal.addEventListener('abort', onClientAbort, { once: true });
      }

      try {
        const completion = await client.chat.completions.create(
          {
            model,
            messages,
            temperature: 0.1,
            response_format: { type: 'json_object' }
          },
          {
            signal: controller.signal
          }
        );

        const rawContent = completion.choices[0]?.message?.content || '';
        let parsed: any = {};
        try {
          parsed = JSON.parse(rawContent);
        } catch {
          const match = rawContent.match(/\{[\s\S]*\}/);
          if (match) {
            try {
              parsed = JSON.parse(match[0]);
            } catch {}
          }
        }

        return {
          ...parsed,
          text: rawContent
        };
      } catch (err: any) {
        lastError = err;
        const errMsg = err?.message || String(err);
        const status = err?.status || err?.statusCode;
        const isRetriable = timedOut || status === 429 || (status >= 500 && status < 600);

        console.warn(`[LLMProvider generateJson] Error on model '${model}' (attempt ${attempt + 1}/${maxAttempts}): ${errMsg}`);

        if (attempt < maxAttempts - 1 && isRetriable) {
          if (timedOut) {
            console.warn(`[LLMProvider generateJson] Attempt ${attempt + 1} timed out on model '${model}'. Retrying...`);
          }
          await new Promise((r) => setTimeout(r, 500));
        } else {
          break;
        }
      } finally {
        if (signal) {
          signal.removeEventListener('abort', onClientAbort);
        }
        clearTimeout(timeoutId);
      }
    }
  }

  throw lastError || new Error('All LLM model JSON requests failed.');
}
