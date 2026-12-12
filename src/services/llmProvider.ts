/**
 * LLM Provider Layer
 * Implements an OpenAI-compatible interface for DeepSeek and TokenHarbour proxies.
 * Reads configuration strictly from process.env (LLM_BASE_URL, LLM_API_KEY, LLM_MODEL, LLM_FALLBACK_MODEL).
 * Never reads keys from firebase-applet-config.json or import.meta.env.
 */

import OpenAI from 'openai';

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

/**
 * Streams chat completion with 60s Time-to-First-Token (TTFT) timeout,
 * 30s inter-chunk inactivity timeout once streaming begins, client abort propagation,
 * and optional fallback model via LLM_FALLBACK_MODEL. Active streams can run indefinitely.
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
  const client = getOpenAIClient();
  const primaryModel = preferredModel || process.env.LLM_MODEL || 'deepseek-chat';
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

  // Format tools to OpenAI specification
  const formattedTools: OpenAI.Chat.Completions.ChatCompletionTool[] | undefined = tools?.map(t => {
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

  let lastError: any = null;

  for (const model of models) {
    if (signal?.aborted) {
      throw new Error('Client aborted request');
    }

    const maxAttempts = 1; // The fallback model (LLM_FALLBACK_MODEL) already provides resilience
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (signal?.aborted) {
        throw new Error('Client aborted request');
      }

      let yieldedAnyChunk = false;
      let fullText = '';
      const accumulatedToolCalls: Record<number, { name: string; arguments: string }> = {};
      const start = Date.now();

      const controller = new AbortController();
      let timedOut = false;
      const firstChunkTimeoutMs =
        typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
          ? timeoutMs
          : Number(process.env.LLM_FIRST_CHUNK_TIMEOUT_MS) || 60000;
      const inactivityTimeoutMs =
        typeof customInactivityMs === 'number' && Number.isFinite(customInactivityMs) && customInactivityMs > 0
          ? customInactivityMs
          : Number(process.env.LLM_INACTIVITY_TIMEOUT_MS) || 30000;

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

      const resetInactivityTimer = () => {
        if (inactivityTimeoutId) {
          clearTimeout(inactivityTimeoutId);
        }
        inactivityTimeoutId = setTimeout(() => {
          timedOut = true;
          const timeoutErr = new Error(
            `Stream inactivity timeout of ${inactivityTimeoutMs}ms exceeded between chunks on model '${model}'`
          );
          console.warn(
            `[LLMProvider] Stream inactivity timeout (${inactivityTimeoutMs}ms silence between chunks) on model '${model}'. Aborting.`
          );
          try {
            activeStream?.controller?.abort();
            controller.abort(timeoutErr);
          } catch {}
          if (rejectOnTimeout) rejectOnTimeout(timeoutErr);
        }, inactivityTimeoutMs);
      };

      const onClientAbort = () => {
        clearAllTimers();
        try {
          activeStream?.controller?.abort();
          controller.abort(new Error('Client aborted request'));
        } catch {}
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
              `Timeout of ${firstChunkTimeoutMs}ms exceeded waiting for first chunk on model '${model}'`
            );
            console.warn(
              `[LLMProvider] TTFT timeout of ${firstChunkTimeoutMs}ms exceeded waiting for first chunk on model '${model}'. Aborting immediately for fallback...`
            );
            try {
              activeStream?.controller?.abort();
              controller.abort(timeoutErr);
            } catch {}
            reject(timeoutErr);
          }
        }, firstChunkTimeoutMs);
      });

      const runStreamAttempt = async (): Promise<StreamResult> => {
        const stream = await client.chat.completions.create(
          {
            model,
            messages: fullMessages,
            temperature: 0.2,
            stream: true,
            ...(formattedTools && formattedTools.length > 0 ? { tools: formattedTools } : {})
          },
          {
            signal: controller.signal,
            timeout: 30 * 60 * 1000, // Allow long active streams; enforced by 60s TTFT + 30s inactivity timers
            maxRetries: 0
          }
        );
        activeStream = stream;

        for await (const chunk of stream) {
          if (signal?.aborted) {
            try { stream.controller?.abort(); } catch {}
            controller.abort();
            throw new Error('Client aborted request');
          }
          if (timedOut) {
            try { stream.controller?.abort(); } catch {}
            throw new Error(`Stream timed out on model '${model}'`);
          }

          // Any incoming chunk (even empty delta/heartbeat from provider) resets inactivity once streaming starts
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

        if (timedOut || controller.signal.aborted) {
          throw new Error(`Stream timed out on model '${model}'`);
        }
        if (!yieldedAnyChunk) {
          throw new Error(`Empty stream received from model '${model}' (0 chunks yielded).`);
        }

        const parsedFunctionCalls: Array<{ name: string; arguments: any; args: any }> = [];
        for (const idx of Object.keys(accumulatedToolCalls).map(Number).sort((a, b) => a - b)) {
          const rawCall = accumulatedToolCalls[idx];
          let parsedArgs = {};
          try {
            parsedArgs = JSON.parse(rawCall.arguments || '{}');
          } catch (e) {
            console.warn(`[LLMProvider] Failed parsing tool call arguments JSON for ${rawCall.name}:`, rawCall.arguments);
          }
          parsedFunctionCalls.push({
            name: rawCall.name,
            arguments: parsedArgs,
            args: parsedArgs
          });
        }

        console.log(`[LLMProvider] Stream finished successfully on model '${model}' in ${Date.now() - start}ms (Text: ${fullText.length} chars, Tools: ${parsedFunctionCalls.length})`);

        return {
          text: fullText,
          functionCalls: parsedFunctionCalls.length > 0 ? parsedFunctionCalls : undefined,
          modelUsed: model
        };
      };

      try {
        return await Promise.race([runStreamAttempt(), timeoutPromise]);
      } catch (err: any) {
        lastError = err;
        const errMsg = err?.message || String(err);
        const isClientAbort = signal?.aborted || errMsg.includes('Client aborted');
        if (isClientAbort) {
          throw err;
        }

        const isTimeoutOrAbort = timedOut || controller.signal.aborted || err?.name === 'AbortError' || errMsg.includes('Timeout') || errMsg.includes('timeout') || errMsg.includes('aborted');
        const status = err?.status || err?.statusCode;
        const isRetriable = isTimeoutOrAbort || status === 429 || (status >= 500 && status < 600) || errMsg.includes('429') || errMsg.includes('500') || errMsg.includes('503');

        console.warn(`[LLMProvider] ${isTimeoutOrAbort ? 'TIMEOUT/ABORT' : 'Error'} on model '${model}' (attempt ${attempt + 1}/${maxAttempts}, yielded: ${yieldedAnyChunk}): ${errMsg}`);

        // If chunks were already yielded to client, return accumulated text
        if (yieldedAnyChunk) {
          console.warn(`[LLMProvider] Stream interrupted after partial delivery on '${model}'. Finalizing with accumulated output.`);
          return {
            text: fullText,
            functionCalls: undefined,
            modelUsed: model
          };
        }

        // If the attempt failed due to timeout or retriable error, retry one more time automatically
        if (attempt < maxAttempts - 1 && isRetriable) {
          if (timedOut) {
            console.warn(`[LLMProvider] Attempt ${attempt + 1} timed out on model '${model}'. Retrying one more time automatically...`);
          }
          await new Promise((r) => setTimeout(r, 1000));
        } else {
          console.warn(`[LLMProvider] Moving immediately to next fallback model if available (failed model: '${model}')...`);
          break; // Move immediately to next fallback model without hanging
        }
      } finally {
        if (signal) {
          signal.removeEventListener('abort', onClientAbort);
        }
        clearAllTimers();
      }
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
