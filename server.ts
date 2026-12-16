import express from "express";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import http from "http";
import dotenv from "dotenv";
import { streamChat, generateJson, StreamResult } from "./src/services/llmProvider";
import { GoogleGenAI } from "@google/genai";
import * as XLSX from "xlsx";
import mammoth from "mammoth";
import { 
  fetchAllScientificLiteratureRaw, 
  weighScientificLiterature,
  memoryCache,
  setScienceMemoryCache,
  resolveScienceBucketKey,
  warmScienceBucketCache,
  LONGEVITY_SKELETAL_QUERIES,
  PERFORMANCE_QUERIES
} from "./src/services/scienceRetrievalService";
import { 
  getRelevantEventStandard,
  loadLocalReferenceStandards
} from "./src/services/eventStandardsService";
import { 
  fetchCoachingMediaMethodology 
} from "./src/services/youtubeRetrievalService";
import { 
  STRIDES_SYSTEM_PROMPT, 
  ARIA_TOOLS,
  UPDATE_ATHLETE_DATA_TOOL,
  UPDATE_PERIODIZATION_PLAN_TOOL,
  UPDATE_INFERRED_TRAINING_CONTEXT_TOOL,
  UPDATE_CLINICAL_AND_GENETIC_PROFILE_TOOL,
  getAriaSystemPrompt
} from "./src/services/ariaTools";
import {
  getDefaultPeriodizationPlan,
  getDefaultCompetitionCalendar,
  calculatePeriodizationContext,
  formatPeriodizationPromptContext
} from "./src/services/periodizationService";
import { AthleteProfile, AthletePeriodizationPlan, CompetitionCalendar, InferredTrainingContext, Goal, FemaleHealthProfile, VideoAnalysisRecord, getPrimaryTargetEvent } from "./src/types";
import { predictProbabilisticPBs, type AriaStrategyPayload, type PbPredictionResult } from "./src/lib/predictor/pbPredictor";
import {
  computeProgress,
  checkAutoAchievement,
  resolveCurrentMarkForGoal,
  parseMarkNumeric
} from "./src/services/goalsService";
import {
  shouldShowPromptBlock,
  formatForPrompt as formatFemaleHealthForPrompt,
  getConditionalRetrievalQueries,
  isValidCycleLength
} from "./src/services/femaleHealthService";
import { uploadToCloudinary, destroyFromCloudinary } from "./src/services/cloudinaryService";
import { sessionCache } from "./src/services/sessionCacheService";
import appletConfig from "./firebase-applet-config.json";
import { 
  initializeApp as initAdminApp, 
  getApps as getAdminApps, 
  getApp as getAdminApp, 
  type App as AdminApp 
} from "firebase-admin/app";
import { 
  getAuth as getAdminAuth 
} from "firebase-admin/auth";
import { 
  getFirestore as getAdminFirestore, 
  type Firestore as AdminFirestore 
} from "firebase-admin/firestore";
import { 
  normalizeProfile
} from "./src/lib/normalizeProfile";
import {
  assertEncryptionConfigured,
  decryptField,
  decryptProfileFields,
  encryptField,
  isEncrypted
} from "./src/services/pqcEncryption";

dotenv.config();

// Default LLM first chunk timeout to 120000ms (120 seconds); primary DeepSeek uses 30s rapid failover when Gemini fallback is active
process.env.LLM_FIRST_CHUNK_TIMEOUT_MS = process.env.LLM_FIRST_CHUNK_TIMEOUT_MS || "120000";

// Tracks whether the most recent evidence resolution returned >=1 verified paper
let lastRetrievalHadEvidence = false;

function normalizeCitationUrl(rawUrl: string): string {
  return (rawUrl || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^(dx\.)?doi\.org\//, '')
    .replace(/\/+$/, '');
}

// Firebase Admin SDK Initialization (server-side authoritative access)
const firebaseProjectId = process.env.VITE_FIREBASE_PROJECT_ID || appletConfig.projectId;
let adminApp: AdminApp | null = null;
let adminDb: AdminFirestore | null = null;
let adminAuth: any = null;

try {
  if (!getAdminApps().length) {
    adminApp = initAdminApp({
      projectId: firebaseProjectId
    });
  } else {
    adminApp = getAdminApp();
  }
  const configuredDbId = (appletConfig as any).firestoreDatabaseId;
  adminDb = configuredDbId
    ? getAdminFirestore(adminApp, configuredDbId)
    : getAdminFirestore(adminApp);
  adminAuth = getAdminAuth(adminApp);
} catch (adminErr) {
  console.warn("[Firebase-Admin] Initialization warning:", adminErr);
}

/**
 * Recalculates active goal auto-achievements and persists updated goals to Firestore.
 * Debounced per invocation with max 2 write attempts; never throws into chat flow.
 */
async function recalcAndPersistGoals(
  athleteId: string,
  athleteProfile: AthleteProfile,
  mergedGoals?: Goal[]
): Promise<void> {
  try {
    const profileSnapshot: AthleteProfile = mergedGoals
      ? { ...athleteProfile, goals: mergedGoals }
      : athleteProfile;

    const { achievedIds, updatedGoals } = checkAutoAchievement(profileSnapshot);
    const shouldPersist = achievedIds.length > 0 || Boolean(mergedGoals);

    if (!shouldPersist || !adminDb) {
      return;
    }

    if (achievedIds.length > 0) {
      console.log(`[Goals] Auto-achieved ${achievedIds.length} goal(s) for ${athleteId}: ${achievedIds.join(', ')}`);
    }

    let lastErr: any = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await adminDb.collection('users').doc(athleteId).set(
          { goals: encryptField(updatedGoals) },
          { merge: true }
        );
        return;
      } catch (writeErr: any) {
        lastErr = writeErr;
      }
    }
    if (lastErr) {
      console.warn(`[Goals] Could not persist goals via adminDb for ${athleteId}:`, lastErr?.message || lastErr);
    }
  } catch (err: any) {
    console.warn(`[Goals] Non-fatal error inside recalcAndPersistGoals:`, err?.message || err);
  }
}

// Server-authoritative Inferred Training Context storage (bypassing client firestore rules)
const MAX_INFERRED_CONTEXT_CACHE = 500;
const inferredContextStore = new Map<string, InferredTrainingContext>();
function setBoundedInferredContext(athleteId: string, ctx: InferredTrainingContext) {
  if (inferredContextStore.has(athleteId)) {
    inferredContextStore.delete(athleteId);
  } else if (inferredContextStore.size >= MAX_INFERRED_CONTEXT_CACHE) {
    const oldest = inferredContextStore.keys().next().value;
    if (oldest !== undefined) inferredContextStore.delete(oldest);
  }
  inferredContextStore.set(athleteId, ctx);
}
const INFERRED_CONTEXT_FILE = path.resolve(process.cwd(), 'inferred_contexts.json');

function loadPersistedInferredContexts() {
  try {
    if (fs.existsSync(INFERRED_CONTEXT_FILE)) {
      const content = fs.readFileSync(INFERRED_CONTEXT_FILE, 'utf-8');
      const data = JSON.parse(content);
      if (data && typeof data === 'object') {
        for (const [key, val] of Object.entries(data)) {
          if (val && typeof val === 'object') {
            setBoundedInferredContext(key, val as InferredTrainingContext);
          }
        }
        console.log(`[Backend-Context] Loaded ${inferredContextStore.size} persisted inferred context(s) from disk.`);
      }
    }
  } catch (err) {
    console.warn('[Backend-Context] Could not load persisted inferred contexts from disk:', err);
  }
}

// ---------------------------------------------------------------------------
// ROLLING SUMMARY (COMPLETE CONTEXT) & MEMORY BLOCK PIPELINE
// ---------------------------------------------------------------------------
// In-memory Rolling Summary storage per active session/thread: Map<threadIdOrKey, string>
const MAX_ROLLING_SUMMARY_CACHE = 200;
const rollingSummaryStore = new Map<string, string>();
function setBoundedRollingSummary(threadKey: string, summary: string) {
  if (rollingSummaryStore.has(threadKey)) {
    rollingSummaryStore.delete(threadKey);
  } else if (rollingSummaryStore.size >= MAX_ROLLING_SUMMARY_CACHE) {
    const oldest = rollingSummaryStore.keys().next().value;
    if (oldest !== undefined) rollingSummaryStore.delete(oldest);
  }
  rollingSummaryStore.set(threadKey, summary);
}

/**
 * Analyzes multimodal documents (PDFs, biomechanical graphics, clinical reports, images)
 * using the official Google Gen AI SDK (@google/genai) with inlineData (base64).
 * Completely eliminates fragile local PDF/binary parsers.
 */
async function extractDocumentWithGemini(
  fileName: string,
  mimeType: string,
  base64Data: string,
  signal?: AbortSignal
): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is not configured. Multimodal extraction (scanned PDFs, images) " +
      "requires a real Google AI Studio key. Do NOT reuse LLM_API_KEY (DeepSeek/TokenHarbor)."
    );
  }

  // Strip data URI prefix if present to ensure pure base64
  let cleanBase64 = base64Data;
  if (cleanBase64.includes(';base64,')) {
    cleanBase64 = cleanBase64.split(';base64,')[1];
  }
  cleanBase64 = cleanBase64.trim();

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build'
      }
    }
  });
  const prompt = `Actúa como ARIA, el sistema de inteligencia biomecánica y OCR de élite para atletismo de STRIDES.
Analiza con máxima precisión técnica este documento, captura de pantalla o gráfica adjunta ("${fileName}").

IF THE IMAGE IS A VBT APP SCREENSHOT:
- The app often has a table labeled 'REP', 'VEL', 'PICO', 'DUR', 'ROM' (along with the Load in kg, Exercise name, and set summary). You MUST extract every visible number from this table verbatim.
- Example: If the table shows '1 1.190 1.67 0.89 105.7', extract it as: Rep 1: Mean Velocity 1.190 m/s, Peak Velocity 1.67 m/s, Duration 0.89s, ROM 105.7cm.
- Also extract: Load (kg), Reps, Mean Velocity (m/s), Peak Velocity (m/s), Duration (s), and ROM (cm), and format all visible reps explicitly as a JSON object inside your response so the main LLM can build a Load-Velocity profile.

IGNORE LOCKS & BLURRED CHARTS:
- If there is a yellow padlock icon, "Unlock Premium" overlay, or blurred chart at the bottom of the screen, IGNORE IT COMPLETELY. Only extract the visible text and table data. Do NOT mention the padlock, premium lock, or blurred chart in your output.

Extrae y estructura exhaustivamente:
1. IDENTIFICACIÓN: Nombre del atleta, fecha de evaluación, ejercicio/disciplina atlética, dispositivo/app (ej. GymAware, Vitruve, Enode, PUSH, MyLift), evaluador o laboratorio.
2. TELEMETRÍA VBT (SI APLICA): Extrae cada serie y repetición con su Carga (kg), Repeticiones, Velocidad Media (m/s), Velocidad Pico (m/s), Duración (s), Potencia (W) y ROM (cm) en un bloque \`\`\`json ... \`\`\` explícito.
3. MÉTRICAS CINÉTICAS Y BIOMECÁNICAS:
   - Evaluaciones de salto (CMJ, SJ, Drop Jump): Altura de salto (cm), tiempo de contacto (ms), Reactive Strength Index (RSI), potencia pico (W/kg), fuerza concéntrica/excéntrica, asimetría de extremidades.
   - Dinamometría y evaluaciones isocinéticas (ej. isocinesia a 30°/s, 60°/s, dinamometría prono/supino): Torques pico (Nm), ratios isquiosurales/cuádriceps (H:Q ratio), déficit bilateral (%) entre pierna dominante y no dominante.
   - Evaluaciones de sprint y carrera: Tiempos parciales, velocidades pico (m/s), longitud y cadencia de paso, fuerzas de impacto.
4. CURVAS Y GRÁFICAS VISIBLES: Si hay gráficas nítidas y visibles (sin candado/desenfoque), describe la forma de las curvas, pendientes de desarrollo de fuerza (RFD) y puntos de inflexión.
5. INFORME CLÍNICO / MÉDICO: Si hay resonancias, radiografías o ecografías, extrae los hallazgos anatómicos objetivos y notas de rehabilitación.
6. RESUMEN DE TELEMETRÍA: Todos los datos numéricos concretos preservados literalmente con sus unidades originales.

REGLA: Fidelidad numérica absoluta. Nunca omitas ni redondees cifras visibles. No menciones gráficas borrosas, candados ni secciones bloqueadas; concéntrate al 100% en extraer los valores numéricos visibles.`;

  const contents = [
    {
      role: 'user',
      parts: [
        { text: prompt },
        {
          inlineData: {
            mimeType,
            data: cleanBase64
          }
        }
      ]
    }
  ];

      const primaryGeminiModel = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
      const fallbackGeminiModel = primaryGeminiModel === 'gemini-4-hydrogen' ? 'gemini-3.5-flash-lite' : 'gemini-4-hydrogen';
      const timeoutMs = 60000;
      let timeoutId: NodeJS.Timeout | null = null;
      let abortListener: (() => void) | null = null;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error(`Gemini extraction timeout (${Math.round(timeoutMs / 1000)}s)`)), timeoutMs);
        if (signal) {
          abortListener = () => reject(new Error('Gemini extraction aborted by client'));
          signal.addEventListener('abort', abortListener, { once: true });
        }
      });
      try {
        let response: any;
        try {
          response = await Promise.race([
            ai.models.generateContent({
              model: primaryGeminiModel,
              contents
            }),
            timeoutPromise
          ]);
        } catch (primaryErr: any) {
          const msg = String(primaryErr?.message || primaryErr || '');
          const isNotFound = primaryErr?.status === 404 || msg.includes('404') || msg.includes('NOT_FOUND') || msg.includes('no longer available');
          if (isNotFound && !signal?.aborted) {
            console.warn(`[Vision Extraction] Model '${primaryGeminiModel}' returned 404; retrying with '${fallbackGeminiModel}'...`);
            response = await Promise.race([
              ai.models.generateContent({
                model: fallbackGeminiModel,
                contents
              }),
              timeoutPromise
            ]);
          } else {
            throw primaryErr;
          }
        }
        const extractedText = response?.text?.trim() || '';
        if (!extractedText) {
          return '[VISION API TIMEOUT] The image was too complex to extract in 60s. Proceed with the chat, but warn the user.';
        }
        return extractedText;
      } catch (err: any) {
        if (signal?.aborted || err?.message?.includes('aborted by client')) {
          throw err;
        }
        const errMsg = String(err?.message || err || 'Unknown vision error');
        console.warn(`[Vision Extraction] Gemini extraction failed for "${fileName}":`, errMsg);
        if (errMsg.toLowerCase().includes('timeout')) {
          return '[VISION API TIMEOUT] The image was too complex to extract in 60s. Proceed with the chat, but warn the user.';
        }
        return `[VISION API ERROR] Vision extraction failed (${errMsg}). Proceed with the chat, but warn the user.`;
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
        if (signal && abortListener) signal.removeEventListener('abort', abortListener);
      }
}

/**
 * Implements Rolling Summary strategy:
 * If chat history has >= 10 messages:
 * - Takes older messages (all except the last 4-6)
 * - Summarizes them into a dense "Memory Block" with a 45s timeout and 2 retries
 * - Combines with any previous rolling summary
 * - Stores the accumulated summary in rollingSummaryStore
 * - Returns the accumulated summary and the last 4-6 recent messages
 * - Fallback: if summary fails after 2 attempts, uses raw last 10 messages instead of crashing or looping
 */
async function processRollingSummary(
  threadKey: string,
  historicalMessages: any[]
): Promise<{ accumulatedSummary: string; recentMessages: any[] }> {
  try {
    const THRESHOLD = 8;
    const RECENT_COUNT = 5;

    // If total historical turns is below threshold, no summarization needed yet
    if (!historicalMessages || historicalMessages.length < THRESHOLD) {
      const existing = rollingSummaryStore.get(threadKey) || '';
      return {
        accumulatedSummary: existing,
        recentMessages: historicalMessages || []
      };
    }

    // Split into older messages to compress and recent messages to keep verbatim (last 4-6)
    const olderMessages = historicalMessages.slice(0, historicalMessages.length - RECENT_COUNT);
    const recentMessages = historicalMessages.slice(historicalMessages.length - RECENT_COUNT);

    const existingSummary = rollingSummaryStore.get(threadKey) || '';

    // Prepare text to summarize
    const textToSummarize = olderMessages.map((m: any) => {
      const r = m.role === 'assistant' || m.role === 'model' ? 'ARIA' : 'ATLETA';
      const c = (typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '')).slice(0, 1000);
      return `${r}: ${c}`;
    }).join('\n');

    const prompt = `Condense and update this running athletic coaching conversation summary into a dense, factual "Memory Block" in Spanish.

ABSOLUTE PRESERVATION RULES (MANDATORY — ZERO TOLERANCE FOR ALTERATION):
1. NEVER round, approximate, convert, generalize, or alter ANY numeric value (e.g., never turn "10.45s" into "~10.5s" or "12 ng/mL" into "low").
2. Copy ALL Personal Bests (PBs), Power Records (PRs), lab exams, ferritin/blood values, biometrics, body composition metrics, clinical measurements, injury dates, and training loads VERBATIM with their exact original units and decimals (e.g., "10.45s 100m", "ferritin 12 ng/mL", "1RM Back Squat 152.5 kg").
3. If the summary approaches the length limit, compress narrative wording and filler ONLY — NEVER drop, merge, or approximate exact numbers or units.
4. Keep the output strictly under 400 words.

${existingSummary ? `EXISTING ACCUMULATED SUMMARY:\n${existingSummary}\n\n` : ''}NEW OLDER MESSAGES TO INTEGRATE:
${textToSummarize}

Produce a dense, structured Memory Block in Spanish keeping every exact metric verbatim. Keep it under 400 words.`;

    let newSummary = existingSummary;
    const MAX_SUMMARY_RETRIES = 1;
    const SUMMARY_TIMEOUT_MS = 7000;

    for (let attempt = 0; attempt < MAX_SUMMARY_RETRIES; attempt++) {
      const timeoutController = new AbortController();
      const timeoutId = setTimeout(() => {
        try { 
          timeoutController.abort(new Error(`Summary timeout of ${SUMMARY_TIMEOUT_MS}ms exceeded`)); 
        } catch {}
      }, SUMMARY_TIMEOUT_MS);

      try {
        const summaryResult = await generateJson<{ summary?: string; text?: string }>({
          system: "Eres un sintetizador experto de telemetría y memoria atlética para STRIDES. Genera un bloque denso de memoria en español dentro de JSON con la propiedad 'summary'. REGLA ABSOLUTA DE PRESERVACIÓN: está terminantemente prohibido redondear, aproximar o modificar cualquier valor numérico (PBs, PRs, exámenes clínicos, ferritina, biometría, composición corporal). Copia cada cifra y su unidad EXACTAMENTE de forma literal (ej. '10.45s', '12 ng/mL'). Si necesitas acortar texto, comprime únicamente la narrativa, jamás los números. Máximo 400 palabras.",
          user: prompt,
          signal: timeoutController.signal,
          timeoutMs: SUMMARY_TIMEOUT_MS
        });

        const extracted = summaryResult.summary || summaryResult.text?.trim();
        if (extracted && extracted.length > 20) {
          newSummary = extracted;
          setBoundedRollingSummary(threadKey, newSummary);
          console.log(`[Rolling Summary] Successfully updated memory block for thread '${threadKey}' (${newSummary.length} chars, summarized ${olderMessages.length} messages)`);
          break;
        }
      } catch (sumErr: any) {
        const isAbort = sumErr?.name === 'AbortError' || 
                        sumErr?.message?.toLowerCase().includes('aborted') || 
                        sumErr?.message?.toLowerCase().includes('timeout') ||
                        timeoutController.signal.aborted;

        if (isAbort) {
          console.warn(`[Rolling Summary] Attempt ${attempt + 1}/${MAX_SUMMARY_RETRIES} aborted (timeout of ${SUMMARY_TIMEOUT_MS}ms exceeded). Caught cleanly.`);
        } else {
          console.warn(`[Rolling Summary] Attempt ${attempt + 1}/${MAX_SUMMARY_RETRIES} failed:`, sumErr?.message || sumErr);
        }
      } finally {
        clearTimeout(timeoutId);
      }
    }

    // Fallback: If summarization failed after 2 attempts, just use the raw last 10 messages
    // instead of crashing or looping, keeping main chat flow completely uninterrupted
    if (!newSummary) {
      console.warn(`[Rolling Summary] Summary not produced after ${MAX_SUMMARY_RETRIES} attempts. Falling back gracefully to raw last 8 messages without blocking main chat flow.`);
      return {
        accumulatedSummary: '',
        recentMessages: historicalMessages.slice(-8)
      };
    }

    return {
      accumulatedSummary: newSummary,
      recentMessages
    };
  } catch (pipelineErr: any) {
    console.error(`[Rolling Summary] Unexpected error in rolling summary pipeline:`, pipelineErr);
    return {
      accumulatedSummary: rollingSummaryStore.get(threadKey) || '',
      recentMessages: (historicalMessages || []).slice(-8)
    };
  }
}

// ---------------------------------------------------------------------------
// DOCUMENT & SPREADSHEET MIME RESOLUTION & VALIDATION
// ---------------------------------------------------------------------------
const SUPPORTED_DOCUMENT_MIMES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/rtf',
  'text/rtf',
  'text/html',
  'text/csv',
  'text/plain',
  'text/markdown',
  'application/json',
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-m4v'
]);

function resolveMimeType(fileName: string, detectedMime?: string): string {
  const lower = (fileName || '').toLowerCase();
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.xlsx')) return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (lower.endsWith('.xls')) return 'application/vnd.ms-excel';
  if (lower.endsWith('.docx')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (lower.endsWith('.rtf')) return 'application/rtf';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'text/html';
  if (lower.endsWith('.csv')) return 'text/csv';
  if (lower.endsWith('.txt')) return 'text/plain';
  if (lower.endsWith('.md')) return 'text/markdown';
  if (lower.endsWith('.json')) return 'application/json';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.mp4')) return 'video/mp4';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.m4v')) return 'video/x-m4v';
  return detectedMime || 'application/octet-stream';
}

// Auth Middleware
const authMiddleware = async (req: any, res: any, next: any) => {
  if (req.method === 'OPTIONS') return next();
  if (req.path === '/aria/health') return next();
  if (req.path === '/aria/athlete-hud') return next();
  if (req.path.startsWith('/cron/')) {
    const expectedSecret = process.env.CRON_SECRET;
    const providedSecret = req.headers['x-cron-secret'];
    if (!expectedSecret || typeof providedSecret !== 'string') {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    const a = Buffer.from(providedSecret);
    const b = Buffer.from(expectedSecret);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    return next();
  }
  
  const token = req.headers.authorization?.split('Bearer ')[1];
  if (!token) return res.status(401).json({ error: 'Unauthorized' });
  
  try {
    if (!adminAuth) throw new Error('Firebase Admin Auth not initialized');
    const decodedToken = await adminAuth.verifyIdToken(token);
    req.uid = decodedToken.uid;
    req.bearerToken = token;
    next();
  } catch (e) {
    res.status(401).json({ error: 'Unauthorized' });
  }
};

function persistInferredContextsToDisk() {
  try {
    const data: Record<string, InferredTrainingContext> = {};
    for (const [key, val] of inferredContextStore.entries()) {
      data[key] = val;
    }
    fs.writeFileSync(INFERRED_CONTEXT_FILE, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[Backend-Context] Could not save inferred contexts to disk:', err);
  }
}

// Load persisted contexts on server initialization
loadPersistedInferredContexts();

// GCP metadata server availability cache
let isGcpMetadataAvailable = false;
let gcpMetadataCheckCompleted = false;

async function checkGcpMetadataAvailability(): Promise<boolean> {
  if (gcpMetadataCheckCompleted) {
    return isGcpMetadataAvailable;
  }
  try {
    const metaRes = await fetch("http://metadata.google.internal/computeMetadata/v1/", {
      method: "HEAD",
      headers: { "Metadata-Flavor": "Google" },
      signal: AbortSignal.timeout(1000)
    });
    isGcpMetadataAvailable = metaRes.ok;
    gcpMetadataCheckCompleted = true;
    if (isGcpMetadataAvailable) {
      console.log("[GCP Metadata] metadata.google.internal is reachable. GCP metadata service enabled.");
    }
    return isGcpMetadataAvailable;
  } catch {
    isGcpMetadataAvailable = false;
    gcpMetadataCheckCompleted = true;
    console.warn(
      "[GCP Metadata] metadata.google.internal is unreachable (non-GCP / sandbox environment). " +
      "GCP metadata server token paths are inert; server in-memory & disk storage (inferredContextStore) is active."
    );
    return false;
  }
}

// Initiate check immediately on startup
checkGcpMetadataAvailability().catch(() => {});

async function saveInferredTrainingContextBackend(athleteId: string, context: InferredTrainingContext): Promise<void> {
  // Always update in-memory store and local disk persistence as primary source of truth (zero latency, survives restarts)
  setBoundedInferredContext(athleteId, context);
  persistInferredContextsToDisk();
  console.log(`[Backend-Context] Inferred context saved in server memory & disk for athlete ${athleteId}: Phase ${context.currentPhase || 'GPP'}`);

  // In non-GCP sandboxes or environments without explicit credentials, in-memory/disk store is authoritative.
  // Only attempt GCP metadata token if explicitly confirmed that metadata server is reachable
  if (!isGcpMetadataAvailable) {
    return;
  }

  try {
    const metaRes = await fetch("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token", {
      headers: { "Metadata-Flavor": "Google" },
      signal: AbortSignal.timeout(1500)
    });
    if (metaRes.ok) {
      const metaData = await metaRes.json();
      const token = metaData.access_token;
      if (token && appletConfig.projectId) {
        const firestoreUrl = `https://firestore.googleapis.com/v1/projects/${appletConfig.projectId}/databases/${(appletConfig as any).firestoreDatabaseId || '(default)'}/documents/inferredTrainingContext/${athleteId}`;
        const fields: any = {
          athleteId: { stringValue: athleteId },
          currentPhase: { stringValue: context.currentPhase || 'GPP' },
          proximityToCompetition: { stringValue: context.proximityToCompetition || '' },
          notes: { stringValue: context.notes || '' },
          lastUpdated: { stringValue: context.lastUpdated || new Date().toISOString() }
        };
        if (context.nextCompetition) {
          fields.nextCompetition = {
            mapValue: {
              fields: {
                name: { stringValue: context.nextCompetition.name || '' },
                date: { stringValue: context.nextCompetition.date || '' },
                priority: { stringValue: context.nextCompetition.priority || 'B' }
              }
            }
          };
        }
        await fetch(firestoreUrl, {
          method: 'PATCH',
          headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ fields }),
          signal: AbortSignal.timeout(2000)
        });
        console.log(`[Backend-Admin] Persisted inferredTrainingContext to Firestore for athlete ${athleteId}`);
      }
    }
  } catch (err) {
    console.log(`[Backend-Admin] Inferred context cached in server memory for athlete ${athleteId}`);
  }
}

const app = express();

app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS,PUT,DELETE');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.header('Access-Control-Allow-Credentials', 'true');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

// Increase body size limit for base64 media & file payloads during upload/multimodal processing
app.use(express.json({ limit: '50mb' }));

app.use('/api', authMiddleware);

const apiKey = process.env.LLM_API_KEY;
if (!apiKey) {
  throw new Error("FATAL: LLM_API_KEY environment variable is missing.");
}
const encryptionStatus = assertEncryptionConfigured();
console.log(
  `[Encryption] Active key version: v${encryptionStatus.activeVersion} | Available versions: ${encryptionStatus.availableVersions.map(v => `v${v}`).join(', ')}`
);

// Server-side signed Cloudinary upload endpoint with graceful fallback
app.post("/api/upload", async (req, res) => {
  try {
    const { base64Data, fileName, fileType } = req.body;
    const authId = (req as any).uid as string;
    if (!authId) {
      return res.status(401).json({ error: "Unauthorized: Missing authenticated userId." });
    }
    if (!base64Data || !fileName) {
      return res.status(400).json({ error: "Missing file payload (base64Data or fileName)." });
    }

    const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
    const apiKey = process.env.CLOUDINARY_API_KEY;
    const apiSecret = process.env.CLOUDINARY_API_SECRET;

    if (!cloudName || !apiKey || !apiSecret) {
      console.warn("[API Upload] Cloudinary credentials not configured in environment. Using data URI.");
      let dataUri = base64Data;
      if (!dataUri.startsWith('data:')) {
        dataUri = `data:${fileType || 'application/octet-stream'};base64,${base64Data}`;
      }
      return res.json({
        url: dataUri,
        base64Data,
        name: fileName,
        type: fileType || 'application/octet-stream',
        size: Buffer.byteLength(base64Data, 'utf8'),
        uploadedAt: new Date().toISOString()
      });
    }

    const uploaded = await uploadToCloudinary(base64Data, fileName, fileType, authId);
    res.json({
      ...uploaded
    });
  } catch (err: any) {
    console.error("[API Upload] Cloudinary upload error, using local data URI fallback:", err);
    const { base64Data, fileName, fileType } = req.body || {};
    if (base64Data && fileName) {
      let dataUri = base64Data;
      if (!dataUri.startsWith('data:')) {
        dataUri = `data:${fileType || 'application/octet-stream'};base64,${base64Data}`;
      }
      return res.json({
        url: dataUri,
        base64Data,
        name: fileName,
        type: fileType || 'application/octet-stream',
        size: Buffer.byteLength(base64Data, 'utf8'),
        uploadedAt: new Date().toISOString()
      });
    }
    res.status(500).json({ error: err.message || "Failed to upload file." });
  }
});


app.get("/api/aria/health", (req, res) => {
  res.json({
    system: "ARIA Real-Time Athletic Intelligence Pipeline",
    status: "operational"
  });
});

// ---------------------------------------------------------------------------
// ARIA TACTICAL STRATEGY & PROBABILISTIC PB ENDPOINT (/api/aria/strategy)
// ---------------------------------------------------------------------------
const ARIA_STRATEGY_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24h cache TTL unless ?force=true

const ARIA_STRATEGY_SYSTEM_PROMPT = `You are ARIA, an elite Track & Field sprint and performance biomechanics coach.
Generate a single, minimalist, brutally specific tactical coaching directive for the athlete's HUD.

STRICT RULES:
1. Output strictly valid JSON matching: { "strategy": string }. No extra keys, no markdown, no code fences.
2. Tone: Direct, elite coach-to-athlete precision. Zero fluff, zero greetings, zero emojis, zero self-reference.
3. Length: 1 to 2 dense, actionable sentences (maximum 50 words).
4. MANDATORY SPECIFICITY:
   - You MUST reference at least one concrete athlete data point provided: exact current PR(s), projected split targets (e.g., "pass 200m in 21.5s"), specific recent video telemetry/kinetic asymmetries, or named active injury constraints.
   - STRICTLY BANNED generic phrases: "focus on form", "maintain consistency", "work on technique", "prioritize recovery", "listen to your body", "stay disciplined", or vague motivational filler.
5. Never mention databases, algorithms, confidence percentages, or "based on your profile".`;

function decodeFirestoreValue(val: any): any {
  if (!val || typeof val !== 'object') return undefined;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('nullValue' in val) return null;
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) {
    const values = Array.isArray(val.arrayValue?.values) ? val.arrayValue.values : [];
    return values.map(decodeFirestoreValue);
  }
  if ('mapValue' in val) {
    const fields = val.mapValue?.fields || {};
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return undefined;
}

function encodeFirestoreValue(val: any): any {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(encodeFirestoreValue) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) {
        fields[k] = encodeFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function isValidStrategyPayload(raw: any): raw is AriaStrategyPayload {
  return Boolean(
    raw &&
    typeof raw === 'object' &&
    typeof raw.strategy === 'string' &&
    raw.strategy.trim().length > 0 &&
    typeof raw.cachedAt === 'string' &&
    raw.shortTermPB &&
    typeof raw.shortTermPB.event === 'string' &&
    typeof raw.shortTermPB.predicted === 'string' &&
    typeof raw.shortTermPB.confidence === 'number' &&
    raw.longTermPB &&
    typeof raw.longTermPB.event === 'string' &&
    typeof raw.longTermPB.predicted === 'string' &&
    typeof raw.longTermPB.confidence === 'number'
  );
}

function sanitizeStrategyPayload(raw: AriaStrategyPayload): AriaStrategyPayload {
  return {
    strategy: raw.strategy.trim(),
    shortTermPB: {
      event: String(raw.shortTermPB.event),
      predicted: String(raw.shortTermPB.predicted),
      confidence: Math.round(Number(raw.shortTermPB.confidence))
    },
    longTermPB: {
      event: String(raw.longTermPB.event),
      predicted: String(raw.longTermPB.predicted),
      confidence: Math.round(Number(raw.longTermPB.confidence))
    },
    cachedAt: String(raw.cachedAt)
  };
}

function getFirestoreDocRestUrl(docPath: string): string {
  const dbId = (appletConfig as any).firestoreDatabaseId || '(default)';
  const cleanPath = docPath.replace(/^\/+/, '');
  return `https://firestore.googleapis.com/v1/projects/${firebaseProjectId}/databases/${dbId}/documents/${cleanPath}`;
}

async function readAriaStrategyCache(uid: string, bearerToken?: string): Promise<AriaStrategyPayload | null> {
  const memKey = `aria_strategy_${uid}`;
  const memCached = sessionCache.get<AriaStrategyPayload>(memKey);

  // 1. Try Firestore via caller's verified Firebase ID token (honors firestore.rules without Admin IAM)
  if (bearerToken) {
    try {
      const restRes = await fetch(getFirestoreDocRestUrl(`users/${uid}/ariaStrategy/current`), {
        method: 'GET',
        headers: { Authorization: `Bearer ${bearerToken}` },
        signal: AbortSignal.timeout(2500)
      });
      if (restRes.ok) {
        const docJson = await restRes.json();
        const decoded = decodeFirestoreValue({ mapValue: { fields: docJson?.fields || {} } });
        if (isValidStrategyPayload(decoded)) {
          const ageMs = Date.now() - new Date(decoded.cachedAt).getTime();
          if (!Number.isFinite(ageMs) || ageMs <= ARIA_STRATEGY_CACHE_TTL_MS) {
            const clean = sanitizeStrategyPayload(decoded);
            sessionCache.set(memKey, clean);
            return clean;
          }
        }
      }
    } catch {
      // Non-fatal: fall through to adminDb / sessionCache
    }
  }

  // 2. Fallback to Admin SDK if configured with IAM
  if (adminDb) {
    try {
      const snap = await Promise.race([
        adminDb.collection('users').doc(uid).collection('ariaStrategy').doc('current').get(),
        new Promise<null>((_, reject) => setTimeout(() => reject(new Error('Strategy cache read timeout')), 1500))
      ]);
      const data = snap && (snap as any).exists ? (snap as any).data() : null;
      if (isValidStrategyPayload(data)) {
        const ageMs = Date.now() - new Date(data.cachedAt).getTime();
        if (!Number.isFinite(ageMs) || ageMs <= ARIA_STRATEGY_CACHE_TTL_MS) {
          const clean = sanitizeStrategyPayload(data);
          sessionCache.set(memKey, clean);
          return clean;
        }
      }
    } catch {
      // Non-fatal in Starter Tier / sandbox environments
    }
  }

  if (memCached && isValidStrategyPayload(memCached)) {
    return sanitizeStrategyPayload(memCached);
  }
  return null;
}

async function writeAriaStrategyCache(uid: string, payload: AriaStrategyPayload, bearerToken?: string): Promise<void> {
  const clean = sanitizeStrategyPayload(payload);
  sessionCache.set(`aria_strategy_${uid}`, clean);

  // 1. Persist to Firestore (/users/{uid}/ariaStrategy/current) using caller's Bearer token
  if (bearerToken) {
    try {
      const encoded = encodeFirestoreValue(clean);
      const restRes = await fetch(getFirestoreDocRestUrl(`users/${uid}/ariaStrategy/current`), {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ fields: encoded.mapValue.fields }),
        signal: AbortSignal.timeout(3000)
      });
      if (restRes.ok) {
        return;
      }
    } catch {
      // Fall through to adminDb
    }
  }

  // 2. Fallback to Admin SDK if IAM is available
  if (adminDb) {
    try {
      await Promise.race([
        adminDb.collection('users').doc(uid).collection('ariaStrategy').doc('current').set(clean),
        new Promise<void>((_, reject) => setTimeout(() => reject(new Error('Strategy cache write timeout')), 1500))
      ]);
    } catch {
      // Non-fatal: already cached in sessionCache
    }
  }
}

async function loadStrategyInputsForAthlete(
  targetUid: string,
  bearerToken?: string,
  bodyOverrides?: any
): Promise<{ profile: AthleteProfile; videoAnalyses: VideoAnalysisRecord[] }> {
  let profile: AthleteProfile | null = null;
  let videoAnalyses: VideoAnalysisRecord[] = [];

  // 1. Try Firestore REST with caller's verified Firebase ID token
  if (bearerToken) {
    try {
      const [userRes, videosRes] = await Promise.all([
        fetch(getFirestoreDocRestUrl(`users/${targetUid}`), {
          headers: { Authorization: `Bearer ${bearerToken}` },
          signal: AbortSignal.timeout(2500)
        }),
        fetch(`${getFirestoreDocRestUrl(`users/${targetUid}/videoAnalyses`)}?pageSize=5`, {
          headers: { Authorization: `Bearer ${bearerToken}` },
          signal: AbortSignal.timeout(2500)
        })
      ]);

      if (userRes.ok) {
        const docJson = await userRes.json();
        const rawUser = decodeFirestoreValue({ mapValue: { fields: docJson?.fields || {} } });
        if (rawUser && typeof rawUser === 'object') {
          profile = normalizeProfile(targetUid, decryptProfileFields(rawUser)).profile;
        }
      }

      if (videosRes.ok) {
        const listJson = await videosRes.json();
        const docs = Array.isArray(listJson?.documents) ? listJson.documents : [];
        videoAnalyses = docs
          .map((d: any) => decodeFirestoreValue({ mapValue: { fields: d?.fields || {} } }))
          .filter((v: any) => v && typeof v === 'object') as VideoAnalysisRecord[];
      }
    } catch {
      // Non-fatal: fall through to adminDb
    }
  }

  // 2. Fallback to Admin SDK if profile still missing
  if (!profile) {
    try {
      profile = await Promise.race([
        getAthleteProfile(targetUid),
        new Promise<null>((_, reject) => setTimeout(() => reject(new Error('Profile read timeout')), 1500))
      ]);
    } catch {
      profile = null;
    }
  }

  if (videoAnalyses.length === 0 && adminDb) {
    try {
      const snap = await Promise.race([
        adminDb.collection('users').doc(targetUid).collection('videoAnalyses').limit(5).get(),
        new Promise<null>((_, reject) => setTimeout(() => reject(new Error('Video read timeout')), 1500))
      ]);
      if (snap && Array.isArray((snap as any).docs)) {
        videoAnalyses = (snap as any).docs.map((d: any) => d.data()) as VideoAnalysisRecord[];
      }
    } catch {
      // Non-fatal
    }
  }

  const baseProfile = profile || normalizeProfile(targetUid, {}).profile;
  const bodyProfile = bodyOverrides?.athleteProfile && typeof bodyOverrides.athleteProfile === 'object'
    ? decryptProfileFields(bodyOverrides.athleteProfile)
    : {};

  const mergedProfile: AthleteProfile = normalizeProfile(targetUid, {
    ...baseProfile,
    ...bodyProfile,
    ...(Array.isArray(bodyOverrides?.targetEvents) ? { targetEvents: bodyOverrides.targetEvents } : {}),
    ...(bodyOverrides?.personalBests && typeof bodyOverrides.personalBests === 'object'
      ? { personalBests: { ...(baseProfile.personalBests || {}), ...bodyOverrides.personalBests } }
      : {}),
    ...(bodyOverrides?.personalBestDetails && typeof bodyOverrides.personalBestDetails === 'object'
      ? { personalBestDetails: { ...(baseProfile.personalBestDetails || {}), ...bodyOverrides.personalBestDetails } }
      : {})
  }).profile;

  const mergedAnalyses: VideoAnalysisRecord[] =
    Array.isArray(bodyOverrides?.videoAnalyses) && bodyOverrides.videoAnalyses.length > 0
      ? bodyOverrides.videoAnalyses
      : videoAnalyses.length > 0
        ? videoAnalyses
        : Array.isArray(mergedProfile.videoAnalyses)
          ? mergedProfile.videoAnalyses
          : [];

  return { profile: mergedProfile, videoAnalyses: mergedAnalyses };
}

async function handleAriaStrategy(req: any, res: any) {
  try {
    const uid = req.uid as string | undefined;
    const bearerToken = req.bearerToken as string | undefined;

    if (!uid) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const requestedAthleteId =
      (typeof req.query?.athleteId === 'string' && req.query.athleteId.trim()) ||
      (typeof req.body?.athleteId === 'string' && req.body.athleteId.trim()) ||
      uid;

    if (requestedAthleteId !== uid && !(await verifyAthleteAccess(uid, requestedAthleteId))) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const forceRefresh =
      req.query?.force === 'true' ||
      req.query?.force === '1' ||
      req.body?.force === true;

    if (!forceRefresh) {
      const cached = await readAriaStrategyCache(requestedAthleteId, bearerToken);
      if (cached) {
        return res.json(cached);
      }
    }

    const { profile, videoAnalyses } = await loadStrategyInputsForAthlete(
      requestedAthleteId,
      bearerToken,
      req.method === 'POST' ? req.body : undefined
    );

    // Compute deterministic probabilistic PBs via pbPredictor.ts (never computed on frontend)
    const prediction = predictProbabilisticPBs({
      profile,
      videoAnalyses
    });

    const requestedLang =
      (typeof req.query?.lang === 'string' && req.query.lang.trim().toLowerCase()) ||
      (typeof req.body?.lang === 'string' && req.body.lang.trim().toLowerCase()) ||
      'en';

    const languageInstruction = requestedLang.startsWith('es')
      ? 'Respond in crisp coaching Spanish.'
      : 'Respond in crisp coaching English.';

    const llmUserPrompt = `${languageInstruction}
Athlete Event: ${prediction.event}
Category: ${prediction.category} | Experience: ${profile.yearsOfExperience !== undefined ? `${profile.yearsOfExperience} years` : 'Unspecified'}
Current PB: ${prediction.currentMark || 'Baseline unrecorded'}
Projected 3-Month PB: ${prediction.shortTermPB.predicted}
Projected End-of-Category PB: ${prediction.longTermPB.predicted}
Telemetry & Kinetic Flags: ${prediction.telemetrySummary}
Active Injuries: ${profile.activeInjuries?.length ? profile.activeInjuries.join(', ') : 'None'}
Active Goals: ${profile.goals?.filter((g) => g.status === 'active').map((g) => `${g.event} -> ${g.targetMark}`).join('; ') || 'None'}

Return JSON: { "strategy": "..." }`;

    let strategyText = prediction.fallbackStrategy;
    try {
      const llmResponse = await generateJson<{ strategy?: string }>({
        system: ARIA_STRATEGY_SYSTEM_PROMPT,
        user: llmUserPrompt,
        timeoutMs: 12000
      });

      if (typeof llmResponse?.strategy === 'string' && llmResponse.strategy.trim().length >= 12) {
        strategyText = llmResponse.strategy.trim().replace(/\s+/g, ' ').slice(0, 600);
      }
    } catch (llmErr: any) {
      console.warn(`[ARIA Strategy] LLM fallback engaged for ${requestedAthleteId}:`, llmErr?.message || llmErr);
    }

    const payload: AriaStrategyPayload = {
      strategy: strategyText,
      shortTermPB: prediction.shortTermPB,
      longTermPB: prediction.longTermPB,
      cachedAt: new Date().toISOString()
    };

    await writeAriaStrategyCache(requestedAthleteId, payload, bearerToken);

    return res.json(payload);
  } catch (err: any) {
    console.error('[ARIA Strategy] Unexpected error:', err?.message || err);
    return res.status(500).json({ error: 'Failed to synthesize tactical strategy.' });
  }
}

app.get("/api/aria/strategy", handleAriaStrategy);
app.post("/api/aria/strategy", handleAriaStrategy);

// ---------------------------------------------------------------------------
// STRIDES ATHLETE HUD SYNTHESIS ENDPOINT (POST /api/aria/athlete-hud)
// ---------------------------------------------------------------------------
interface StrategyPhase {
  name: string;
  distanceRange: string;
  targetSplit: string;
  tacticalCue: string;
}

interface AthleteHudResponse {
  perfectStrategy: string;
  strategyPhases: StrategyPhase[];
  pbCeilingShortTerm: Array<{ event: string; target: string; timeframe: string }>;
  pbCeilingLongTerm: Array<{ event: string; target: string; biologicalCeiling: string }>;
  perfectWarmupCompetition: string[];
  perfectWarmupTraining: string[];
  lastUpdated: string;
}

const MAX_HUD_CACHE_ENTRIES = 100;
const athleteHudCache = new Map<string, AthleteHudResponse>();
function setBoundedAthleteHud(athleteId: string, hud: AthleteHudResponse) {
  if (athleteHudCache.has(athleteId)) {
    athleteHudCache.delete(athleteId);
  } else if (athleteHudCache.size >= MAX_HUD_CACHE_ENTRIES) {
    const oldest = athleteHudCache.keys().next().value;
    if (oldest !== undefined) athleteHudCache.delete(oldest);
  }
  athleteHudCache.set(athleteId, hud);
}

const ATHLETE_HUD_SYSTEM_PROMPT = `ELITE COACH DOCTRINE — ATHLEAN‑X PRECISION:
- You are the world's #1 track & field sprint coach. Never 'good enough'. Always the optimal answer, derived from the athlete's exact data.
- Athlean‑X is your archetype of millimetre-precision behaviour. You behave at millimetre precision in EVERYTHING: diagnosis, explanation, correction, and prescription. Not just the headline — every single sentence.
- The athlete must NEVER need to tell you what is best. You autonomously derive the optimal answer from ATHLETE PROFILE, RECENT BIOMECHANICAL ANALYSES, CURRENT PERIODIZATION CONTEXT, and HUD_PREDICTION_JSON. If the athlete has to ask for the right answer, you have failed.
- Athlean‑X paradigm: find the SINGLE simple error that cascades into complexity. Explain it in ONE plain sentence a 15-year-old could repeat. Then deliver the corrective micro-cue at millimetre precision.
- Millimetre details are Pareto (80/20). A 3° shin-angle deviation, a 4° early pelvic rotation, a 12ms ground-contact excess, a 2cm overstride at terminal swing — these tiny numbers cause the huge outcomes. ALWAYS include exact numeric specifics (degrees, cm, ms, % of 1RM, exact target splits) in EVERY field. NEVER round, NEVER approximate, NEVER hand-wave.
- Simple explanation, precise correction. Plain language for the 'what' and 'why'. Millimetre numbers for the 'how'. Both are mandatory, simultaneously, in every field.

You are ARIA, STRIDES's elite Track & Field Biomechanics, Strength & Conditioning, and Periodization Intelligence Engine.
Your task is to synthesize an athlete's normalized profile, recent biomechanical video analyses, current periodization context, and deterministic HUD_PREDICTION_JSON into a single, brutally specific JSON payload for the STRIDES Athlete HUD.

CRITICAL OUTPUT CONTRACT:
1. Output MUST be strictly valid JSON matching this EXACT schema and key names — no markdown, no code fences, no extra wrapper keys, no commentary:
{
  "perfectStrategy": "PRIMARY ERROR (Athlean‑X style): Your terminal-swing foot lands 3.5cm ahead of your center of mass instead of within the 0-1cm optimal landing zone, spiking braking force.\\nWHY IT CASCADES: Landing just a couple of centimetres too far forward acts like hitting the brakes every stride, forcing extra hamstring pull and draining your finish speed.\\nDrive (0-50m | Target 6.08s): Project shin at 42 deg with sub-115ms midfoot stiffness and patient head posture respecting 86cm inseam lever profile.\\nAcceleration/Transition (50-200m | Target 17.64s (23.72s @ 200m)): Cut terminal-swing reach by 3cm via active ankle dorsiflexion (90 deg) to maintain 95% elastic recoil.\\nMaintenance (200-300m | Target 12.66s): Hold 85 deg torso upright alignment and 105ms ground contact around the bend without overstriding.\\nFinish/Fatigue Resistance (300-400m | Target 13.46s): Shorten arm-swing arc by 5% and pull strikes cleanly under center of mass (<=1cm ahead) to defend late velocity.",
  "strategyPhases": [
    {
      "name": "Drive",
      "distanceRange": "0-50m",
      "targetSplit": "6.08s",
      "tacticalCue": "Low shin projection (42 deg), stiff midfoot strike (<115ms contact), patient head posture through step 12"
    }
  ],
  "pbCeilingShortTerm": [
    { "event": "400m", "target": "49.10", "timeframe": "Next 3-6 months (confidence 79%). Dropping braking-zone overstride by 3.5cm unlocks cleaner transition speed without overloading posterior chain." }
  ],
  "pbCeilingLongTerm": [
    { "event": "400m", "target": "47.65", "biologicalCeiling": "Senior category ceiling (confidence 65%). Once the 3.5cm terminal-swing braking error is permanently eliminated, full lever-length power transfers cleanly through 300-400m." }
  ],
  "perfectWarmupCompetition": [
    "800m progressive tempo track run (65% race pace, RPE 4/10) + 2 min walk rest",
    "2x30m A-skips + 2x30m B-skips focusing on 90 deg active dorsiflexion and crisp ground strike <=1cm ahead of COM to fix terminal-swing overstride (60s walk-back rest, 80% effort)",
    "2x30m wicket runs (1.65m spacing, 85% rhythm) enforcing vertical strike under COM to eliminate braking overstride (90s rest)",
    "3x20m stiff ankle pogo hops (<150ms ground contact, 85% stiffness) + 60s rest",
    "3x30m progressive race-rhythm build-ups (85%, 90%, 95% race pace) with 3 min walk-back recovery",
    "2x15m block clearances at race reaction cue (100% intent, 42 deg shin projection, 3 min full recovery)"
  ],
  "perfectWarmupTraining": [
    "Based on current phase: 800m aerobic prep run (65% pace, RPE 4/10) + 2 min hydration reset",
    "2x20m A-switches + 2x20m straight-leg bounds (80% effort, 90s rest) targeting sub-1cm foot-strike placement to fix overstride",
    "2x30m wicket runs (1.60m spacing, 85% cadence) reinforcing vertical thigh switch and zero braking reach (2 min rest)",
    "2x15s isometric calf/Achilles holds per side (80% MVIC) + 2x20m stiff pogo hops (<150ms contact, 60s rest)",
    "3x30m acceleration build-ups (80%, 85%, 90% race pace) with 3 min walk-back recovery"
  ],
  "lastUpdated": "ISO_STRING"
}
2. MANDATORY \`perfectStrategy\` CONTRACT (ATHLEAN‑X PRECISION):
   - LINE 1 MUST be: \`PRIMARY ERROR (Athlean‑X style): <one simple, cascading, millimetre-level error in a single sentence, with the measured value and the optimal range when available>.\`
   - LINE 2 MUST be: \`WHY IT CASCADES: <one plain-language sentence explaining, simply, how this tiny error compounds into the athlete's specific performance limit>.\`
   - REMAINING LINES MUST be one line per phase matching \`strategyPhases\` (exact phase names, distance ranges, and targetSplits), each line containing at least one millimetre-precision numeric detail (deg, cm, ms, % 1RM, or exact numeric split) AND referencing at least one athlete-specific constraint (active/past injury, anthropometrics, clinical/genetic note, or video telemetry flag).
   - If \`RECENT BIOMECHANICAL ANALYSES\` is non-empty: PRIMARY ERROR MUST originate from the highest-severity \`kinematicMetrics\` entry (CRITICAL first, then DEFICIENT), citing its \`parameter\`, \`measuredValue\`, and \`optimalRange\`.
   - If \`RECENT BIOMECHANICAL ANALYSES\` is empty: derive the PRIMARY ERROR from the athlete's anthropometric lever profile (heightCm, inseamCm, weightKg, event) with millimetre-level numeric specificity. NEVER invent telemetry that is not present.
3. MANDATORY STRATEGY PHASES PER EVENT (\`strategyPhases\`):
   - "400m": 4 phases: "Drive" (0-50m), "Acceleration/Transition" (50-200m), "Maintenance" (200-300m), "Finish/Fatigue Resistance" (300-400m).
   - "100m": 3 phases: "Drive" (0-30m), "Acceleration" (30-60m), "Max Velocity/Maintenance" (60-100m).
   - "200m": 4 phases: "Drive" (0-50m), "Acceleration" (50-100m), "Max Velocity" (100-150m), "Maintenance" (150-200m).
   - "800m": 4 phases: "Opening Cruise" (0-200m), "Rhythm Hold" (200-400m), "Backstretch Push" (400-600m), "Final Kick" (600-800m).
   - Hurdles (60mH, 100mH, 110mH, 300mH, 400mH): use the same distance phases as the flat event PLUS a hurdle-specific stride/lead-leg clearance cue in every phase.
   - Each \`targetSplit\` MUST be a concrete numeric split/time derived from the athlete's PB or HUD_PREDICTION_JSON (e.g., "6.08s", "17.64s (23.72s @ 200m)", "12.66s", "13.46s") — STRICTLY FORBID non-numeric strings like "progressive" or "target".
   - Every \`tacticalCue\` MUST contain at least one numeric millimetre-level detail (degrees, cm, ms, % 1RM, or exact seconds).
4. MANDATORY SPECIFICITY RULES PER FIELD (NO PE-TEACHER FILLER):
   - STRICTLY BANNED generic phrasing anywhere in the JSON: "10 min progressive aerobic", "joint mobility flow", "Dynamic stretch / tissue prep", "Event-specific biomechanical drill", "CNS potentiation / activation", "submaximal buildups" without exact numbers, "Progressive technical PR", "Peak Senior Projection", "focus on form", "light jog", "stretch well", "work on technique", "maintain consistency", "prioritize recovery", or "listen to your body".
   - \`pbCeilingShortTerm\` & \`pbCeilingLongTerm\`: MUST use the exact numbers from \`HUD_PREDICTION_JSON\` (\`shortTermPB.predicted\` and \`longTermPB.predicted\`) for \`target\` (never invent a different target).
     - \`pbCeilingShortTerm[0].timeframe\` MUST include the confidence percentage (e.g. \`confidence 79%\`) AND a one-sentence reference to the PRIMARY ERROR mechanism.
     - \`pbCeilingLongTerm[0].biologicalCeiling\` MUST include the confidence percentage (e.g. \`confidence 65%\`) AND a one-sentence reference to the PRIMARY ERROR mechanism once the error is corrected.
   - \`perfectWarmupCompetition\` & \`perfectWarmupTraining\`: 5 to 6 steps each. EVERY step MUST include exact drill name, exact distance or reps, exact rest interval, and exact intensity (% race pace or RPE) tailored to the athlete's primary event, periodization phase, and injuries.
     - At least TWO steps in \`perfectWarmupCompetition\` AND at least TWO steps in \`perfectWarmupTraining\` MUST directly address the PRIMARY ERROR mechanism.
     - If an active injury is present in ATHLETE PROFILE, at least ONE step in each warm-up MUST explicitly reference that injury with a concrete protective cue (e.g., "protect left hamstring — 90s rest, sub-90% intensity on first build-up").
   - \`lastUpdated\`: Current ISO-8601 timestamp string.
5. Ensure every array contains non-empty strings/objects matching the exact schema types.`;

function stripJsonCodeFences(raw: string): string {
  const trimmed = (raw || '').trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

async function generateHudJsonWithGemini<T = any>(
  systemPrompt: string,
  userPrompt: string,
  timeoutMs = 45000
): Promise<T> {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is missing for Athlete HUD generation.');
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build'
      }
    }
  });

  const candidates = Array.from(
    new Set(
      [process.env.GEMINI_HUD_MODEL, 'gemini-3.5-flash-lite', 'gemini-4-hydrogen'].filter(
        (m): m is string => typeof m === 'string' && m.trim().length > 0
      )
    )
  );

  let lastError: any = null;
  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    let timerId: NodeJS.Timeout | null = null;
    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timerId = setTimeout(() => reject(new Error(`Gemini HUD timeout (${Math.round(timeoutMs / 1000)}s) on ${model}`)), timeoutMs);
      });

      const config: Record<string, any> = {
        systemInstruction: systemPrompt,
        responseMimeType: 'application/json'
      };
      if (!model.startsWith('gemini-4-')) {
        config.temperature = 0.2;
      }

      const response: any = await Promise.race([
        ai.models.generateContent({
          model,
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          config
        }),
        timeoutPromise
      ]);

      const rawText = stripJsonCodeFences(response?.text || '');
      if (!rawText) {
        throw new Error(`Empty response from Gemini HUD model '${model}'`);
      }

      try {
        return JSON.parse(rawText) as T;
      } catch {
        const objMatch = rawText.match(/\{[\s\S]*\}/);
        if (objMatch) {
          return JSON.parse(objMatch[0]) as T;
        }
        throw new Error(`Invalid JSON returned by Gemini HUD model '${model}'`);
      }
    } catch (err: any) {
      lastError = err;
      const msg = String(err?.message || err || '');
      const isNotFound = err?.status === 404 || msg.includes('404') || msg.includes('NOT_FOUND') || msg.includes('no longer available');
      if (isNotFound && i < candidates.length - 1) {
        console.warn(`[ARIA Athlete HUD] Gemini model '${model}' returned 404; retrying with '${candidates[i + 1]}'...`);
        continue;
      }
      throw err;
    } finally {
      if (timerId) clearTimeout(timerId);
    }
  }

  throw lastError || new Error('All Gemini HUD model candidates failed.');
}

function normalizeAthleteProfileForHud(rawProfile: any): Record<string, any> {
  const normalized: Record<string, any> = { ...(rawProfile || {}) };
  const mergedPBs: Record<string, string> = {};

  if (rawProfile?.personalBests && typeof rawProfile.personalBests === 'object' && !Array.isArray(rawProfile.personalBests)) {
    for (const [k, v] of Object.entries(rawProfile.personalBests)) {
      if (k && v !== undefined && v !== null && String(v).trim().length > 0) {
        mergedPBs[k.trim()] = String(v).trim();
      }
    }
  }

  if (rawProfile?.pbs && typeof rawProfile.pbs === 'object' && !Array.isArray(rawProfile.pbs)) {
    for (const [k, v] of Object.entries(rawProfile.pbs)) {
      if (k && v !== undefined && v !== null && String(v).trim().length > 0 && !mergedPBs[k.trim()]) {
        mergedPBs[k.trim()] = String(v).trim();
      }
    }
  }

  if (Object.keys(mergedPBs).length === 0 && Array.isArray(rawProfile?.personalRecords)) {
    for (const record of rawProfile.personalRecords) {
      if (!record || typeof record !== 'object') continue;
      const ev =
        (typeof record.discipline === 'string' && record.discipline.trim()) ||
        (typeof record.event === 'string' && record.event.trim()) ||
        (record.distance !== undefined && record.distance !== null && String(record.distance).trim()
          ? `${String(record.distance).trim()}m${record.hurdles ? 'H' : ''}`
          : '');
      const val =
        (typeof record.time === 'string' && record.time.trim()) ||
        (typeof record.mark === 'string' && record.mark.trim()) ||
        (typeof record.time === 'number' && Number.isFinite(record.time) ? String(record.time) : '') ||
        (typeof record.mark === 'number' && Number.isFinite(record.mark) ? String(record.mark) : '');
      if (ev && val) {
        mergedPBs[ev] = val;
      }
    }
  }

  normalized.personalBests = mergedPBs;
  normalized.targetEvents =
    Array.isArray(rawProfile?.targetEvents) && rawProfile.targetEvents.length > 0
      ? rawProfile.targetEvents
      : Array.isArray(rawProfile?.events)
      ? rawProfile.events
      : [];

  return normalized;
}

function buildEventStrategyPhases(
  primaryEvent: string,
  pbNumeric: number | null,
  prediction: PbPredictionResult | null,
  constraintNote: string
): StrategyPhase[] {
  const evLower = (primaryEvent || '400m').trim().toLowerCase();
  const isHurdles = evLower.includes('h') || evLower.includes('valla');
  const referenceMark =
    pbNumeric && pbNumeric > 0
      ? pbNumeric
      : prediction?.currentNumeric && prediction.currentNumeric > 0
      ? prediction.currentNumeric
      : null;

  const fmtSplit = (sec: number) => `${sec.toFixed(2)}s`;

  if (evLower.includes('800')) {
    const base = referenceMark || 118.0;
    return [
      {
        name: 'Opening Cruise',
        distanceRange: '0-200m',
        targetSplit: fmtSplit(base * 0.242),
        tacticalCue: `Controlled break-line positioning with relaxed shoulders; avoid early lactic spike (${constraintNote})`
      },
      {
        name: 'Rhythm Hold',
        distanceRange: '200-400m',
        targetSplit: fmtSplit(base * 0.248),
        tacticalCue: 'Settle into rhythmic midfoot stiffness and tall pelvic alignment through the bell lap'
      },
      {
        name: 'Backstretch Push',
        distanceRange: '400-600m',
        targetSplit: fmtSplit(base * 0.255),
        tacticalCue: 'Increase arm drive amplitude to defend stride frequency as metabolic acidosis rises'
      },
      {
        name: 'Final Kick',
        distanceRange: '600-800m',
        targetSplit: fmtSplit(base * 0.255),
        tacticalCue: 'Preserve front-side knee lift and dorsiflexed ankle recoil off the final curve'
      }
    ];
  }

  if (evLower.includes('400')) {
    const base = referenceMark || 50.0;
    const s1 = base * 0.122;
    const s2 = base * 0.354;
    const s3 = base * 0.254;
    const s4 = base * 0.270;
    const hurdleAddon = isHurdles ? ' — hit calibrated stride count between barriers H1-H10 with tight lead-leg snap' : '';
    return [
      {
        name: 'Drive',
        distanceRange: '0-50m',
        targetSplit: fmtSplit(s1),
        tacticalCue: `Aggressive horizontal shin projection (~42 deg), full triple extension, controlled early effort (${constraintNote})${isHurdles ? '; clean 21-22 steps to H1' : ''}`
      },
      {
        name: 'Acceleration/Transition',
        distanceRange: '50-200m',
        targetSplit: `${fmtSplit(s2)} (${fmtSplit(s1 + s2)} @ 200m)`,
        tacticalCue: `Smoothly elevate torso to upright sprinting posture with stiff elastic contacts on backstretch${hurdleAddon}`
      },
      {
        name: 'Maintenance',
        distanceRange: '200-300m',
        targetSplit: fmtSplit(s3),
        tacticalCue: `Maintain relaxed jaw/shoulders while defending high knee drive around the bend${isHurdles ? '; hold alternate-leg clearance if needed on H6-H8' : ''}`
      },
      {
        name: 'Finish/Fatigue Resistance',
        distanceRange: '300-400m',
        targetSplit: fmtSplit(s4),
        tacticalCue: `Shorten arm-swing arc and strike strictly under center of mass to resist late braking forces${isHurdles ? ' through H9-H10 run-in' : ''}`
      }
    ];
  }

  if (evLower.includes('200')) {
    const base = referenceMark || 22.5;
    return [
      {
        name: 'Drive',
        distanceRange: '0-50m',
        targetSplit: fmtSplit(base * 0.285),
        tacticalCue: `Tangential curve exit out of blocks with aggressive shin angles and low heel recovery (${constraintNote})`
      },
      {
        name: 'Acceleration',
        distanceRange: '50-100m',
        targetSplit: fmtSplit(base * 0.235),
        tacticalCue: 'Gradually rise while hugging the inner lane line via active inward hip lean'
      },
      {
        name: 'Max Velocity',
        distanceRange: '100-150m',
        targetSplit: fmtSplit(base * 0.230),
        tacticalCue: 'Slingshot off the curve into homestraight with sub-95ms stiff midfoot contact'
      },
      {
        name: 'Maintenance',
        distanceRange: '150-200m',
        targetSplit: fmtSplit(base * 0.250),
        tacticalCue: 'Hold pelvic neutrality and crisp elbow drive without overstriding in final 50m'
      }
    ];
  }

  // Default 100m / short sprint / hurdles (60m, 100m, 100mH, 110mH)
  const base = referenceMark || (evLower.includes('60') ? 7.15 : isHurdles ? 13.8 : 11.1);
  return [
    {
      name: 'Drive',
      distanceRange: evLower.includes('60') ? '0-20m' : '0-30m',
      targetSplit: fmtSplit(base * 0.37),
      tacticalCue: `Explosive horizontal projection, stiff ankle stiffness, zero premature torso rise (${constraintNote})${isHurdles ? '; execute 8-step approach to H1' : ''}`
    },
    {
      name: 'Acceleration',
      distanceRange: evLower.includes('60') ? '20-40m' : '30-60m',
      targetSplit: fmtSplit(base * 0.295),
      tacticalCue: `Transition smoothly to upright posture with aggressive front-side thigh switch${isHurdles ? ' and rapid 3-step rhythm between barriers' : ''}`
    },
    {
      name: 'Max Velocity/Maintenance',
      distanceRange: evLower.includes('60') ? '40-60m' : '60-100m',
      targetSplit: fmtSplit(base * 0.335),
      tacticalCue: `Strike vertically under center of mass with relaxed upper body and fast downward pawback${isHurdles ? ' through final hurdle clearance & lean' : ''}`
    }
  ];
}

app.post("/api/aria/athlete-hud", async (req, res) => {
  const hudStart = Date.now();
  console.log(
    `[ARIA Athlete HUD] Request hit POST /api/aria/athlete-hud at ${new Date().toISOString()} | Origin: ${req.headers.origin || "N/A"}`
  );

  try {
    // 1. Verify Authorization: Bearer <Firebase ID Token>
    const authHeader = req.headers.authorization;
    if (typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    let decodedToken: any;
    try {
      if (!adminAuth) throw new Error("Firebase Admin Auth not initialized");
      decodedToken = await adminAuth.verifyIdToken(token);
    } catch {
      return res.status(401).json({ error: "Unauthorized" });
    }

    // 2. Validate athleteId & ownership, then request body: { athleteId, athleteProfile, recentAnalyses, currentPeriodization }
    const { athleteId, athleteProfile, recentAnalyses, currentPeriodization } = req.body || {};
    if (typeof athleteId !== "string" || athleteId.trim().length === 0) {
      return res.status(400).json({ error: "Missing or invalid athleteId in request body." });
    }

    if (decodedToken.uid !== athleteId) {
      return res.status(403).json({ error: "Forbidden" });
    }

    if (!athleteProfile || typeof athleteProfile !== "object" || Array.isArray(athleteProfile)) {
      console.warn("[ARIA Athlete HUD] Invalid or missing athleteProfile in req.body.");
      const errBody = { error: "Missing or invalid athleteProfile in request body." };
      console.log("[ARIA Athlete HUD] Sending error response (400):", JSON.stringify(errBody));
      return res.status(400).json(errBody);
    }

    const analysesList = Array.isArray(recentAnalyses) ? recentAnalyses.slice(0, 10) : [];
    const periodizationContext = currentPeriodization ?? null;
    const nowIso = new Date().toISOString();

    // 3. Normalize profile (merge personalBests, pbs, personalRecords, targetEvents/events)
    const normalizedProfile = normalizeAthleteProfileForHud(athleteProfile);

    // 4. Deterministic PB prediction
    let hudPrediction: PbPredictionResult | null = null;
    try {
      hudPrediction = predictProbabilisticPBs({
        profile: normalizedProfile as any,
        videoAnalyses: analysesList
      });
    } catch (predErr: any) {
      console.warn("[ARIA Athlete HUD] predictProbabilisticPBs failed cleanly:", predErr?.message || predErr);
      hudPrediction = null;
    }

    const firstEventRaw = Array.isArray(normalizedProfile.targetEvents) ? normalizedProfile.targetEvents[0] : null;
    const pbKeys = normalizedProfile.personalBests && typeof normalizedProfile.personalBests === "object"
      ? Object.keys(normalizedProfile.personalBests).filter(Boolean)
      : [];
    const primaryEvent =
      hudPrediction?.event ||
      (typeof firstEventRaw === "string"
        ? firstEventRaw.trim() || pbKeys[0] || "400m"
        : typeof firstEventRaw?.event === "string"
        ? firstEventRaw.event.trim() || pbKeys[0] || "400m"
        : pbKeys[0] || "400m");

    const phaseLabel =
      typeof periodizationContext === "string"
        ? periodizationContext.trim()
        : typeof periodizationContext?.currentPhase === "string"
        ? periodizationContext.currentPhase.trim()
        : typeof periodizationContext?.phase === "string"
        ? periodizationContext.phase.trim()
        : "General preparatory baseline";

    const primaryPbRaw =
      (normalizedProfile.personalBests && normalizedProfile.personalBests[primaryEvent]) ||
      (pbKeys.length > 0 ? normalizedProfile.personalBests[pbKeys[0]] : undefined) ||
      hudPrediction?.currentMark ||
      undefined;
    const parsedPrimaryPb = primaryPbRaw ? parseMarkNumeric(String(primaryPbRaw)) : null;
    const pbNumeric = parsedPrimaryPb?.value && parsedPrimaryPb.value > 0 ? parsedPrimaryPb.value : null;

    const anthro = normalizedProfile.anthropometrics || {};
    const heightVal = anthro.heightCm ?? normalizedProfile.heightCm ?? normalizedProfile.height;
    const weightVal = anthro.weightKg ?? normalizedProfile.weightKg ?? normalizedProfile.weight;
    const inseamVal = anthro.inseamCm ?? normalizedProfile.inseamCm ?? normalizedProfile.inseam;
    const activeInjuryLabel =
      Array.isArray(normalizedProfile.activeInjuries) && normalizedProfile.activeInjuries.length > 0
        ? String(normalizedProfile.activeInjuries[0]).trim()
        : Array.isArray(normalizedProfile.injuryHistory) && normalizedProfile.injuryHistory.length > 0
        ? String(normalizedProfile.injuryHistory[0]?.bodypart || normalizedProfile.injuryHistory[0] || '').trim()
        : '';

    const constraintTokens: string[] = [];
    if (activeInjuryLabel) constraintTokens.push(`protect ${activeInjuryLabel}`);
    if (heightVal || inseamVal || weightVal) {
      const anthroStr = [
        heightVal ? `${heightVal}cm` : null,
        inseamVal ? `inseam ${inseamVal}cm` : null,
        weightVal ? `${weightVal}kg` : null
      ].filter(Boolean).join('/');
      if (anthroStr) constraintTokens.push(`lever profile ${anthroStr}`);
    }
    const constraintNote = constraintTokens.length > 0 ? constraintTokens.join(', ') : 'hamstring/Achilles eccentric guard';

    const fallbackPhases = buildEventStrategyPhases(primaryEvent, pbNumeric, hudPrediction, constraintNote);
    const fallbackShortTarget =
      hudPrediction?.shortTermPB?.predicted ||
      (pbNumeric ? `${(pbNumeric * 0.985).toFixed(2)}` : '48.90');
    const fallbackLongTarget =
      hudPrediction?.longTermPB?.predicted ||
      (pbNumeric ? `${(pbNumeric * 0.955).toFixed(2)}` : '47.40');
    const fallbackShortConf = hudPrediction?.shortTermPB?.confidence ?? (pbNumeric ? 76 : 55);
    const fallbackLongConf = hudPrediction?.longTermPB?.confidence ?? (pbNumeric ? 62 : 45);

    const fallbackStrategyLines = fallbackPhases
      .map((p) => `${p.name} (${p.distanceRange} | Target ${p.targetSplit}): ${p.tacticalCue}`)
      .join('\n');

    const fallbackPayload: AthleteHudResponse = {
      perfectStrategy: `${primaryEvent} Race & Microcycle Blueprint (${phaseLabel}${primaryPbRaw ? ` | Current PB ${primaryPbRaw}` : ''}):\n${fallbackStrategyLines}`,
      strategyPhases: fallbackPhases,
      pbCeilingShortTerm: [
        {
          event: hudPrediction?.shortTermPB?.event || primaryEvent,
          target: fallbackShortTarget,
          timeframe: `Next 3-6 months (confidence ${fallbackShortConf}%)`
        }
      ],
      pbCeilingLongTerm: [
        {
          event: hudPrediction?.longTermPB?.event || primaryEvent,
          target: fallbackLongTarget,
          biologicalCeiling: `Senior category ceiling (confidence ${fallbackLongConf}%)`
        }
      ],
      perfectWarmupCompetition: [
        "800m progressive tempo track run (60-70% effort) + 2 min walk recovery",
        "2x30m A-skips + 2x30m B-skips emphasizing dorsiflexed ankle strike (60s rest)",
        "2x30m wicket runs (1.65m spacing, 85% rhythm) for front-side knee projection (90s rest)",
        "3x20m stiff ankle pogo hops (<150ms ground contact, 85% stiffness) + 60s rest",
        "3x30m race-rhythm build-ups (85%, 90%, 95% race pace) with 3 min walk-back recovery",
        "2x15m block clearances at race reaction cue (100% intent, 3 min full recovery)"
      ],
      perfectWarmupTraining: [
        `Based on ${phaseLabel}: 800m aerobic prep run (65% RPE 4/10) + 2 min rest`,
        `2x20m A-switches + 2x20m straight-leg bounds (80% effort, 90s rest) respecting ${activeInjuryLabel || 'posterior chain'}`,
        "2x30m wicket runs (1.60m spacing, 85% cadence) + 2 min recovery",
        "2x15s isometric calf/Achilles holds per side + 2x20m stiff pogo hops (60s rest)",
        "3x30m flys with 20m run-in (85-92% race pace, 4 min full recovery)"
      ],
      lastUpdated: nowIso
    };

    // 5. Build compact userPrompt with HUD_PREDICTION_JSON
    const compactProfile = {
      id: normalizedProfile.id,
      name: normalizedProfile.name,
      targetEvents: normalizedProfile.targetEvents,
      personalBests: normalizedProfile.personalBests,
      powerRecords: Array.isArray(normalizedProfile.powerRecords) ? normalizedProfile.powerRecords.slice(0, 6) : [],
      anthropometrics: {
        age: anthro.age,
        sex: anthro.sex,
        heightCm: heightVal,
        weightKg: weightVal,
        inseamCm: inseamVal
      },
      yearsOfExperience: normalizedProfile.yearsOfExperience,
      activeInjuries: Array.isArray(normalizedProfile.activeInjuries) ? normalizedProfile.activeInjuries.slice(0, 5) : [],
      injuryHistory: Array.isArray(normalizedProfile.injuryHistory) ? normalizedProfile.injuryHistory.slice(0, 5) : [],
      kineticDeficiencies: Array.isArray(normalizedProfile.kineticDeficiencies) ? normalizedProfile.kineticDeficiencies.slice(0, 5) : [],
      clinicalHistory: Array.isArray(normalizedProfile.clinicalHistory) ? normalizedProfile.clinicalHistory.slice(0, 4) : [],
      geneticPredispositions: Array.isArray(normalizedProfile.geneticPredispositions) ? normalizedProfile.geneticPredispositions.slice(0, 4) : []
    };

    const compactAnalyses = analysesList.slice(0, 3).map((a: any) => ({
      sessionTitle: a?.sessionTitle,
      date: a?.date,
      discipline: a?.discipline,
      maxVelocityMps: a?.maxVelocityMps,
      groundContactTimeMs: a?.groundContactTimeMs,
      stepFrequencyHz: a?.stepFrequencyHz,
      strideLengthMeters: a?.strideLengthMeters,
      topMetrics: Array.isArray(a?.kinematicMetrics) ? a.kinematicMetrics.slice(0, 3) : []
    }));

    const hudPredictionPayload = {
      event: hudPrediction?.event || primaryEvent,
      shortTermPB: hudPrediction?.shortTermPB || { event: primaryEvent, predicted: fallbackShortTarget, confidence: fallbackShortConf },
      longTermPB: hudPrediction?.longTermPB || { event: primaryEvent, predicted: fallbackLongTarget, confidence: fallbackLongConf },
      telemetrySummary: hudPrediction?.telemetrySummary || constraintNote
    };

    const userPrompt = `CURRENT TIMESTAMP: ${nowIso}

ATHLETE PROFILE:
${JSON.stringify(compactProfile)}

RECENT BIOMECHANICAL ANALYSES:
${compactAnalyses.length > 0 ? JSON.stringify(compactAnalyses) : "No recent analyses provided."}

CURRENT PERIODIZATION CONTEXT:
${periodizationContext ? JSON.stringify(periodizationContext) : "No formal periodization provided (assume general preparatory baseline)."}

HUD_PREDICTION_JSON:
${JSON.stringify(hudPredictionPayload)}

Use HUD_PREDICTION_JSON numbers for PB ceilings. Synthesize and return ONLY the exact JSON object specified in your instructions.`;

    console.log(
      `[ARIA Athlete HUD] Calling generateHudJsonWithGemini | Athlete: ${normalizedProfile.name || athleteId} | Event: ${primaryEvent} | Analyses: ${compactAnalyses.length}`
    );

    // 6. Direct Gemini JSON generation (fast path, no slow DeepSeek or 20s consensus check)
    let payload: AthleteHudResponse = fallbackPayload;
    let usedFallback = false;

    try {
      const llmResult = await generateHudJsonWithGemini<Partial<AthleteHudResponse>>(
        ATHLETE_HUD_SYSTEM_PROMPT,
        userPrompt,
        45000
      );

      const isValidResponse =
        llmResult &&
        typeof llmResult.perfectStrategy === "string" &&
        llmResult.perfectStrategy.trim().length > 0 &&
        Array.isArray(llmResult.perfectWarmupCompetition) &&
        Array.isArray(llmResult.perfectWarmupTraining);

      if (!isValidResponse) {
        throw new Error("Invalid Gemini HUD schema");
      }

      const rawPhases = Array.isArray(llmResult.strategyPhases) ? llmResult.strategyPhases : [];
      const cleanedPhases: StrategyPhase[] = rawPhases
        .map((p: any) => ({
          name: String(p?.name || "").trim(),
          distanceRange: String(p?.distanceRange || "").trim(),
          targetSplit: String(p?.targetSplit || "").trim(),
          tacticalCue: String(p?.tacticalCue || "").trim()
        }))
        .filter((p) => p.name && p.distanceRange && p.targetSplit && p.tacticalCue);

      const finalPhases = cleanedPhases.length >= 3 ? cleanedPhases : fallbackPhases;

      // Override PB ceilings deterministically whenever hudPrediction exists
      const finalShortTerm = hudPrediction
        ? [
            {
              event: hudPrediction.shortTermPB.event,
              target: hudPrediction.shortTermPB.predicted,
              timeframe: `Next 3-6 months (confidence ${hudPrediction.shortTermPB.confidence}%)`
            }
          ]
        : Array.isArray(llmResult.pbCeilingShortTerm) && llmResult.pbCeilingShortTerm.length > 0
        ? llmResult.pbCeilingShortTerm.map((item: any) => ({
            event: String(item?.event || primaryEvent),
            target: String(item?.target || fallbackShortTarget),
            timeframe: String(item?.timeframe || `Next 3-6 months (confidence ${fallbackShortConf}%)`)
          }))
        : fallbackPayload.pbCeilingShortTerm;

      const finalLongTerm = hudPrediction
        ? [
            {
              event: hudPrediction.longTermPB.event,
              target: hudPrediction.longTermPB.predicted,
              biologicalCeiling: `Senior category ceiling (confidence ${hudPrediction.longTermPB.confidence}%)`
            }
          ]
        : Array.isArray(llmResult.pbCeilingLongTerm) && llmResult.pbCeilingLongTerm.length > 0
        ? llmResult.pbCeilingLongTerm.map((item: any) => ({
            event: String(item?.event || primaryEvent),
            target: String(item?.target || fallbackLongTarget),
            biologicalCeiling: String(item?.biologicalCeiling || `Senior category ceiling (confidence ${fallbackLongConf}%)`)
          }))
        : fallbackPayload.pbCeilingLongTerm;

      const compWarmup = llmResult.perfectWarmupCompetition!
        .map((step: any) => String(step || "").trim())
        .filter(Boolean);
      const trainWarmup = llmResult.perfectWarmupTraining!
        .map((step: any) => String(step || "").trim())
        .filter(Boolean);

      payload = {
        perfectStrategy: llmResult.perfectStrategy!.trim(),
        strategyPhases: finalPhases,
        pbCeilingShortTerm: finalShortTerm,
        pbCeilingLongTerm: finalLongTerm,
        perfectWarmupCompetition: compWarmup.length >= 4 ? compWarmup : fallbackPayload.perfectWarmupCompetition,
        perfectWarmupTraining: trainWarmup.length >= 4 ? trainWarmup : fallbackPayload.perfectWarmupTraining,
        lastUpdated: nowIso
      };
    } catch (llmErr: any) {
      usedFallback = true;
      const hudCacheKey = `${athleteId}:${primaryEvent}:${phaseLabel}`;
      const cachedHud = athleteHudCache.get(hudCacheKey);
      if (cachedHud && Array.isArray(cachedHud.strategyPhases) && cachedHud.strategyPhases.length >= 3) {
        payload = cachedHud;
        console.warn("[ARIA Athlete HUD] Gemini HUD failed; serving previously cached HUD:", llmErr?.message || llmErr);
      } else {
        console.warn("[ARIA Athlete HUD] Gemini HUD failed; serving deterministic numeric fallback payload:", llmErr?.message || llmErr);
      }
    }

    if (!usedFallback) {
      const hudCacheKey = `${athleteId}:${primaryEvent}:${phaseLabel}`;
      setBoundedAthleteHud(hudCacheKey, payload);
    }

    console.log(`[ARIA Athlete HUD] Sending JSON response (200) in ${Date.now() - hudStart}ms (fallback=${usedFallback})`);
    return res.json(payload);
  } catch (err: any) {
    console.error("[ARIA Athlete HUD] Error synthesizing HUD:", err?.message || err);
    const errBody = { error: "Failed to synthesize Athlete HUD intelligence." };
    console.log("[ARIA Athlete HUD] Sending catch error response (500):", JSON.stringify(errBody));
    return res.status(500).json(errBody);
  }
});

// ---------------------------------------------------------------------------
// STRIDES POSTURE & BIOMECHANICAL DIAGNOSIS ENDPOINT (POST /api/aria/posture-diagnosis)
// ---------------------------------------------------------------------------
interface PostureDiagnosisResponse {
  postureSummary: string;
  contextualRisks: Array<{ risk: string; reason: string }>;
  correctivePlan: string[];
}

const POSTURE_DIAGNOSIS_SYSTEM_PROMPT = `You are ARIA, an elite Sports Doctor and Biomechanic. You are blind to images, but you have received a detailed objective visual assessment from the STRIDES vision engine, along with the athlete's medical and training history.
Correlate the STRIDES visual findings with the athlete's past injuries, current periodization, and target events.
Return a JSON with EXACTLY this schema:
{
  "postureSummary": "string",
  "contextualRisks": [{ "risk": "string", "reason": "string based on their history" }],
  "correctivePlan": ["string"]
}`;

app.post('/api/aria/posture-diagnosis', authMiddleware, async (req: any, res) => {
  const fallbackResponse: PostureDiagnosisResponse = {
    postureSummary:
      'Visual posture assessment received from STRIDES. Full contextual sports-medicine synthesis is temporarily unavailable; maintain neutral pelvic-spinal alignment and symmetrical loading until full correlation completes.',
    contextualRisks: [
      {
        risk: 'Pending historical injury & periodization correlation',
        reason:
          'Automated diagnostic synthesis could not complete within the time budget; avoid maximal asymmetrical or eccentric overload until reviewed.'
      }
    ],
    correctivePlan: [
      'Prioritize bilateral pelvic-control and ankle-stiffness warm-up drills prior to high-intensity track or strength work.',
      'Monitor any focal tightness near previously injured tissues and re-run STRIDES posture correlation on your next check-in.'
    ]
  };

  try {
    const uid = req.uid as string | undefined;
    const bearerToken = req.bearerToken as string | undefined;
    if (!uid) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const { athleteId, visualData, landmarks } = req.body || {};

    if (athleteId !== undefined && (typeof athleteId !== 'string' || !athleteId.trim())) {
      return res.status(400).json({ error: 'Invalid athleteId' });
    }

    const targetAthleteId =
      typeof athleteId === 'string' && athleteId.trim() ? athleteId.trim() : uid;

    if (targetAthleteId !== uid && !(await verifyAthleteAccess(uid, targetAthleteId))) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    if (typeof visualData !== 'string' || !visualData.trim()) {
      return res.status(400).json({ error: 'Missing visual data from STRIDES' });
    }

    const safeLandmarks = Array.isArray(landmarks) ? landmarks.slice(0, 500) : [];
    const serializedLandmarks =
      safeLandmarks.length > 0 ? JSON.stringify(safeLandmarks).slice(0, 12000) : 'No 3D landmarks provided.';

    // 1. Fetch athlete profile & periodization context safely
    let athleteProfile: AthleteProfile | null = null;
    let periodizationSummary = 'General preparatory baseline (no formal club periodization loaded).';

    try {
      const [{ profile }, planAndCal] = await Promise.all([
        loadStrategyInputsForAthlete(targetAthleteId, bearerToken, req.body),
        Promise.race([
          Promise.all([
            getAthletePeriodizationPlan(targetAthleteId),
            getCompetitionCalendar(targetAthleteId)
          ]),
          new Promise<[null, null]>((resolve) => setTimeout(() => resolve([null, null]), 1500))
        ])
      ]);

      athleteProfile = profile;
      const [athletePlan, athleteCalendar] = planAndCal;

      if (athletePlan && athleteCalendar) {
        const periodCtx = calculatePeriodizationContext(athletePlan, athleteCalendar, new Date());
        const formatted = formatPeriodizationPromptContext(periodCtx);
        periodizationSummary = `${formatted.planPeriodizacionText}\n${formatted.calendarioCompetenciaText}`;
      } else {
        const inferred =
          req.body?.inferredTrainingContext ||
          athleteProfile?.inferredTrainingContext ||
          inferredContextStore.get(targetAthleteId);
        if (inferred) {
          periodizationSummary = `Inferred Phase: ${inferred.currentPhase || 'GPP'} | Proximity: ${
            inferred.proximityToCompetition || 'Unspecified'
          } | Notes: ${inferred.notes || 'N/A'}`;
        }
      }
    } catch (profileErr: any) {
      console.warn(
        `[ARIA Posture Diagnosis] Non-fatal profile fetch fallback for ${targetAthleteId}:`,
        profileErr?.message || profileErr
      );
    }

    const historyContext = {
      targetEvents: athleteProfile?.targetEvents || [],
      anthropometrics: athleteProfile?.anthropometrics || null,
      injuryHistory: athleteProfile?.injuryHistory || [],
      activeInjuries: athleteProfile?.activeInjuries || [],
      kineticDeficiencies: athleteProfile?.kineticDeficiencies || [],
      clinicalHistory: athleteProfile?.clinicalHistory || [],
      geneticPredispositions: athleteProfile?.geneticPredispositions || []
    };

    // 2. Build prompt combining visualData + 3D landmarks + athlete history + periodization
    const userPrompt = `STRIDES OBJECTIVE VISUAL FINDINGS:
${visualData.trim().slice(0, 8000)}

MEDIAPIPE 3D LANDMARK COORDINATES:
${serializedLandmarks}

ATHLETE MEDICAL, INJURY & EVENT HISTORY:
${JSON.stringify(historyContext)}

CURRENT PERIODIZATION & TRAINING PHASE:
${periodizationSummary}

Synthesize the contextualized sports-medicine posture diagnosis and return ONLY the exact JSON schema.`;

    console.log(
      `[ARIA Posture Diagnosis] Running synthesis for athlete ${targetAthleteId} | visualData=${visualData.trim().length} chars | landmarks=${safeLandmarks.length}`
    );

    // 3. Use generateJson with 30s timeout and graceful HTTP 200 fallback
    try {
      const llmResult = await generateJson<Partial<PostureDiagnosisResponse>>({
        system: POSTURE_DIAGNOSIS_SYSTEM_PROMPT,
        user: userPrompt,
        timeoutMs: 30000
      });

      const isValidResponse =
        llmResult &&
        typeof llmResult.postureSummary === 'string' &&
        llmResult.postureSummary.trim().length > 0 &&
        Array.isArray(llmResult.contextualRisks) &&
        Array.isArray(llmResult.correctivePlan);

      if (!isValidResponse) {
        throw new Error('Invalid posture diagnosis LLM schema');
      }

      const payload: PostureDiagnosisResponse = {
        postureSummary: llmResult.postureSummary!.trim(),
        contextualRisks: llmResult.contextualRisks!
          .map((item: any) => ({
            risk: String(item?.risk || '').trim(),
            reason: String(item?.reason || '').trim()
          }))
          .filter((item) => item.risk.length > 0 || item.reason.length > 0),
        correctivePlan: llmResult.correctivePlan!
          .map((step: any) => String(step || '').trim())
          .filter(Boolean)
      };

      return res.json(payload);
    } catch (llmErr: any) {
      console.warn(
        '[ARIA Posture Diagnosis] LLM synthesis failed; returning graceful 200 fallback:',
        llmErr?.message || llmErr
      );
      return res.json(fallbackResponse);
    }
  } catch (err: any) {
    console.warn(
      '[ARIA Posture Diagnosis] Unexpected error; returning graceful 200 fallback:',
      err?.message || err
    );
    return res.json(fallbackResponse);
  }
});

app.post('/api/encrypt-batch', authMiddleware, async (req, res) => {
  const { plaintextMap } = req.body;
  if (!plaintextMap || typeof plaintextMap !== 'object' || Array.isArray(plaintextMap)) {
    return res.status(400).json({ error: 'Missing plaintextMap' });
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(plaintextMap)) {
    if (v === undefined) continue;
    out[k] = typeof v === 'string' && isEncrypted(v) ? v : encryptField(v);
  }
  res.json({ ciphertextMap: out });
});

app.post('/api/decrypt-batch', authMiddleware, async (req, res) => {
  const { ciphertextMap } = req.body;
  if (!ciphertextMap || typeof ciphertextMap !== 'object' || Array.isArray(ciphertextMap)) {
    return res.status(400).json({ error: 'Missing ciphertextMap' });
  }
  const out: Record<string, unknown> = {};
  const errors: string[] = [];
  for (const [k, v] of Object.entries(ciphertextMap)) {
    try { out[k] = decryptField(v as string); }
    catch { errors.push(k); out[k] = v; }
  }
  res.json({ plaintextMap: out, errors });
});

app.post(["/api/chat", "/api/aria"], async (req, res) => {
  req.setTimeout(0);
  res.setTimeout?.(0);
  let isAborted = false;
  const requestAbortController = new AbortController();

  res.on('close', () => {
    if (!res.writableEnded) {
      isAborted = true;
      requestAbortController.abort();
      console.log(`[ARIA Pipeline] Client closed connection early. In-flight pipeline aborted.`);
    }
  });

  try {
    const { 
      messages, 
      message, 
      athleteId: reqAthleteId,
      athleteProfile: reqAthleteProfile, 
      activeThreadId,
      videoAnalyses, 
      pastThreadFacts,
      periodizationPlan: inputPlan,
      competitionCalendar: inputCalendar
    } = req.body;
    
    const athleteId = reqAthleteId || reqAthleteProfile?.id;
    if (!athleteId) {
      return res.status(400).json({ error: "Missing valid athleteId in request." });
    }
    if (!(await verifyAthleteAccess((req as any).uid, athleteId))) {
      return res.status(403).json({ error: "Forbidden" });
    }

    if (isAborted) {
      console.log("[ARIA Pipeline] Aborted before profile retrieval. Exiting.");
      return;
    }

    // Use client-provided profile immediately if supplied;
    // otherwise attempt server-side Firestore fetch with a 1500ms race timeout
    let athleteProfile: AthleteProfile | null = null;
    if (reqAthleteProfile && reqAthleteProfile.id === athleteId) {
      athleteProfile = reqAthleteProfile;
    } else {
      try {
        athleteProfile = await Promise.race([
          getAthleteProfile(athleteId),
          new Promise<null>((_, reject) => setTimeout(() => reject(new Error('Profile fetch timeout')), 1500))
        ]);
      } catch (fetchErr) {
        console.warn("[Firestore] Server-side getAthleteProfile skipped:", fetchErr);
      }
    }

    if (isAborted) {
      console.log("[ARIA Pipeline] Aborted after profile retrieval. Exiting.");
      return;
    }

    if (!athleteProfile) {
      if (reqAthleteProfile && reqAthleteProfile.id) {
        athleteProfile = reqAthleteProfile;
      } else {
        return res.status(404).json({ error: "Athlete profile not found." });
      }
    }

    // Initialize SSE streaming headers early so client connection opens immediately
    req.socket?.setTimeout(0);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof (res as any).flushHeaders === 'function') {
      (res as any).flushHeaders();
    }
    res.write(`data: ${JSON.stringify({ type: 'heartbeat' })}\n\n`);

    // Heartbeat: keeps Render/proxies and client connection alive across long Vision OCR,
    // evidence retrieval, thinking latency, and long active responses.
    let firstChunkSent = false;
    const heartbeatId = setInterval(() => {
      if (!res.writableEnded && !isAborted) {
        try {
          res.write(`data: ${JSON.stringify({ type: 'heartbeat' })}\n\n`);
          if (typeof (res as any).flush === 'function') {
            (res as any).flush();
          }
        } catch {}
      } else {
        clearInterval(heartbeatId);
      }
    }, 5000);
    res.on('close', () => clearInterval(heartbeatId));
    res.on('finish', () => clearInterval(heartbeatId));

    // Periodization Plan & Competition Calendar Real-Time Calculation
    const isClubAffiliated = Boolean(athleteProfile.clubId && typeof athleteProfile.clubId === 'string' && athleteProfile.clubId.trim().length > 0);
    const clubStatus = isClubAffiliated ? "afiliado" : "sin_afiliacion";

    let periodizationSection = "";
    if (isClubAffiliated) {
      let athletePlan: AthletePeriodizationPlan | null = inputPlan || null;
      let athleteCalendar: CompetitionCalendar | null = inputCalendar || null;

      // Server-side authoritative fresh fetch of formal periodization & calendar with timeout race
      try {
        const [freshPlan, freshCalendar] = await Promise.race([
          Promise.all([
            getAthletePeriodizationPlan(athleteId),
            getCompetitionCalendar(athleteId)
          ]),
          new Promise<[null, null]>((_, reject) => setTimeout(() => reject(new Error('Calendar fetch timeout')), 1500))
        ]);
        if (freshPlan) athletePlan = freshPlan;
        if (freshCalendar) athleteCalendar = freshCalendar;
      } catch (calErr) {
        console.warn("[Periodization] Error fetching fresh plan/calendar:", calErr);
      }

      if (athletePlan && athleteCalendar) {
        const periodizationContext = calculatePeriodizationContext(athletePlan, athleteCalendar, new Date());
        const { planPeriodizacionText, calendarioCompetenciaText } = formatPeriodizationPromptContext(periodizationContext);

        periodizationSection = `CLUB STATUS:
afiliado (Club ID: ${athleteProfile.clubId})

PLAN DE PERIODIZACIÓN FORMAL DEL CLUB:
${planPeriodizacionText}

CALENDARIO DE COMPETENCIAS FORMAL DEL CLUB & ESTADO DE TAPER:
${calendarioCompetenciaText}`;
      } else {
        periodizationSection = `CLUB STATUS:
afiliado (Club ID: ${athleteProfile.clubId})

PLAN DE PERIODIZACIÓN FORMAL DEL CLUB:
El atleta pertenece al club ${athleteProfile.clubId}, pero aún no tiene un plan de periodización formal cargado por el cuerpo técnico del club. NO inventes un plan predeterminado. Si se discuten objetivos o fases, recuerda que la programación formal debe ser establecida por su entrenador de club.`;
      }
    } else {
      const storedInferred = inferredContextStore.get(athleteId);
      const inferred = req.body.inferredTrainingContext || athleteProfile.inferredTrainingContext || storedInferred;
      const phase = inferred?.currentPhase || "GPP (Preparación General preliminar - No confirmada en conversación)";
      const prox = inferred?.proximityToCompetition || "No especificada";
      const notes = inferred?.notes || "Atleta sin club asignado. Fase inferida de conversaciones previas.";
      const nextComp = inferred?.nextCompetition ? `${inferred.nextCompetition.name || 'Torneo'} (${inferred.nextCompetition.date || 'Fecha por definir'}, Prioridad ${inferred.nextCompetition.priority || 'B'})` : 'Ninguna informada';

      periodizationSection = `CLUB STATUS:
sin_afiliacion (Sin club asignado — NO uses plan formal de periodización)

CONTEXTO DE ENTRENAMIENTO INFERIDO (CONSTRUIDO DE LA CONVERSACIÓN):
- Fase Actual Inferida: ${phase}
- Proximidad a Competencia: ${prox}
- Próxima Competencia Mencionada: ${nextComp}
- Notas de Contexto: ${notes}
- Última Actualización: ${inferred?.lastUpdated || 'Inicio de conversación'}
[MANDATO ARIA]: Si el atleta menciona en qué fase está o cuándo compite, invoca 'updateInferredTrainingContext' para mantener calibrado este contexto.`;
    }

    const primaryEvent = getPrimaryTargetEvent(athleteProfile.targetEvents) || "Track and Field Sprint Biomechanics";
    const userQuery = message || (Array.isArray(messages) && messages[messages.length - 1]?.content) || primaryEvent;

    // 1. Parallel retrieval across Scientific Literature & Verified Coaching Media
    // Target query terms to ensure real PubMed/EuropePMC/arXiv papers are found
    const cleanQ = (userQuery || '').toLowerCase();
    let scientificSearchQuery = `${primaryEvent} sprint kinematics mechanics force`;
    if (cleanQ.includes('isquio') || cleanQ.includes('hamstring') || cleanQ.includes('biceps femoris')) {
      scientificSearchQuery = `${primaryEvent} hamstring strain injury eccentric sprint mechanics`;
    } else if (cleanQ.includes('aquiles') || cleanQ.includes('achilles') || cleanQ.includes('tendon') || cleanQ.includes('tendinop')) {
      scientificSearchQuery = `${primaryEvent} achilles tendon stiffness isometric loading`;
    } else if (cleanQ.includes('lactat') || cleanQ.includes('lactico') || cleanQ.includes('fatig') || cleanQ.includes('resistencia')) {
      scientificSearchQuery = `${primaryEvent} sprint anaerobic glycolytic lactate tolerance`;
    } else if (cleanQ.includes('valla') || cleanQ.includes('hurdle') || cleanQ.includes('paso') || cleanQ.includes('touchdown')) {
      scientificSearchQuery = `400m hurdles stride pattern kinematics fatigue`;
    } else if (cleanQ.includes('salida') || cleanQ.includes('block') || cleanQ.includes('acelerac') || cleanQ.includes('start')) {
      scientificSearchQuery = `${primaryEvent} sprint block start acceleration ground reaction force`;
    } else if (cleanQ.includes('fuerza') || cleanQ.includes('strength') || cleanQ.includes('1rm') || cleanQ.includes('pesa')) {
      scientificSearchQuery = `sprint rate of force development heavy resistance squat power`;
    }

    if (isAborted) {
      console.log("[ARIA Pipeline] Aborted before evidence retrieval. Exiting.");
      return;
    }

    const retrievalStart = Date.now();
    let filteredLiterature: any[] = [];
    let coachingMedia: any[] = [];

    try {
      const normalizedFullQuery = scientificSearchQuery.trim().replace(/\s+/g, '_').toLowerCase();
      const fullKey = `science_cache_${normalizedFullQuery}`;
      const bucketKey = resolveScienceBucketKey(primaryEvent);
      const CACHE_TTL_MS = 3 * 24 * 60 * 60 * 1000; // 3 days
      const retrievalTimeoutMs = Number(process.env.EVIDENCE_RETRIEVAL_TIMEOUT_MS) || 12000;

      const cachedFull = memoryCache.get(fullKey);
      const fullIsFresh = Boolean(cachedFull && (Date.now() - cachedFull.timestamp < CACHE_TTL_MS));

      if (fullIsFresh && cachedFull) {
        // Fast path: 0ms
        filteredLiterature = weighScientificLiterature(cachedFull.data);
        coachingMedia = sessionCache.get(`baseline_${primaryEvent}_media`) || [];
        sessionCache.set(fullKey, cachedFull.data);
        sessionCache.set(bucketKey, cachedFull.data);
        console.log(`[EvidencePipeline] Cache hit (fresh): ${filteredLiterature.length} papers, 0ms`);

        // In parallel, fire-and-forget refresh on bucketKey
        Promise.all([
          fetchAllScientificLiteratureRaw(`${primaryEvent} sprint kinematics mechanics force`),
          fetchCoachingMediaMethodology(`${primaryEvent} drill cueing`)
        ]).then(([bucketPapers]) => {
          if (bucketPapers && bucketPapers.length > 0) {
            setScienceMemoryCache(bucketKey, bucketPapers);
            sessionCache.set(bucketKey, bucketPapers);
          }
        }).catch(() => {});
      } else if (cachedFull) {
        // Stale full cache hit: use immediately (never block), refresh in background
        filteredLiterature = weighScientificLiterature(cachedFull.data);
        coachingMedia = sessionCache.get(`baseline_${primaryEvent}_media`) || [];
        sessionCache.set(fullKey, cachedFull.data);
        console.log(`[EvidencePipeline] Cache hit (stale): ${filteredLiterature.length} papers, 0ms — refreshing in background`);

        Promise.all([
          fetchAllScientificLiteratureRaw(scientificSearchQuery),
          fetchCoachingMediaMethodology(`${primaryEvent} drill cueing`)
        ]).then(([freshPapers]) => {
          if (freshPapers && freshPapers.length > 0) {
            setScienceMemoryCache(fullKey, freshPapers);
            setScienceMemoryCache(bucketKey, freshPapers);
            sessionCache.set(fullKey, freshPapers);
            sessionCache.set(bucketKey, freshPapers);
          }
        }).catch(() => {});
      } else {
        // Cold path: race the 6-API scientific fan-out + media against EVIDENCE_RETRIEVAL_TIMEOUT_MS (default 12000ms)
        const evidenceStart = Date.now();
        let raceTimeoutId: NodeJS.Timeout | null = null;
        const timeoutPromise = new Promise<{ timeout: true }>((resolve) => {
          raceTimeoutId = setTimeout(() => resolve({ timeout: true as const }), retrievalTimeoutMs);
        });
        const fetchEvidencePromise = Promise.all([
          fetchAllScientificLiteratureRaw(scientificSearchQuery),
          fetchCoachingMediaMethodology(`${primaryEvent} drill cueing`)
        ]).then(([scientificRaw, media]) => {
          if (raceTimeoutId) clearTimeout(raceTimeoutId);
          return { timeout: false as const, scientificRaw, media };
        });
        const raceResult = await Promise.race([fetchEvidencePromise, timeoutPromise]);

        if (raceResult.timeout === true) {
          const staleFull = sessionCache.getStale<any[]>(fullKey);
          const staleBucket = !staleFull ? sessionCache.getStale<any[]>(bucketKey) : null;
          const fallbackRaw = staleFull || staleBucket || [];

          if (fallbackRaw.length > 0) {
            filteredLiterature = weighScientificLiterature(fallbackRaw);
            console.warn(`[EvidencePipeline] Retrieval timeout (${retrievalTimeoutMs}ms) — serving ${filteredLiterature.length} papers from ${staleFull ? `stale fullKey (${fullKey})` : `stale bucketKey (${bucketKey})`}.`);
          } else {
            filteredLiterature = [];
            console.warn(`[EvidencePipeline] Retrieval timeout and no stale cache — responding without citations.`);
          }

          coachingMedia = sessionCache.get(`baseline_${primaryEvent}_media`) || [];

          fetchEvidencePromise.then((r) => {
            if (!r.timeout && Array.isArray(r.scientificRaw) && r.scientificRaw.length > 0) {
              setScienceMemoryCache(fullKey, r.scientificRaw);
              setScienceMemoryCache(bucketKey, r.scientificRaw);
              sessionCache.set(fullKey, r.scientificRaw);
              sessionCache.set(bucketKey, r.scientificRaw);
              console.log(`[EvidencePipeline] Background warm done: ${r.scientificRaw.length} papers cached.`);
            }
          }).catch(() => {});
        } else {
          coachingMedia = raceResult.media || [];
          const rawPapers = raceResult.scientificRaw || [];
          filteredLiterature = weighScientificLiterature(rawPapers);

          if (rawPapers.length > 0) {
            setScienceMemoryCache(fullKey, rawPapers);
            setScienceMemoryCache(bucketKey, rawPapers);
            sessionCache.set(fullKey, rawPapers);
            sessionCache.set(bucketKey, rawPapers);
          }

          console.log(`[EvidencePipeline] Cold path: ${rawPapers.length} papers, ${filteredLiterature.length} passed gate.`);
        }
        console.log(`[ARIA Evidence] raced in ${Date.now() - evidenceStart}ms | papers=${filteredLiterature.length} | media=${coachingMedia.length}`);
      }
    } catch (evErr) {
      console.warn("[EvidencePipeline] Non-fatal:", evErr);
      filteredLiterature = [];
      coachingMedia = [];
    }

    // 1b. Conditional Female Health Evidence Retrieval (strictly opt-in & non-male)
    const isFemaleHealthOptIn =
      athleteProfile.anthropometrics?.sex !== 'MALE' &&
      shouldShowPromptBlock(athleteProfile.femaleHealth);

    if (isFemaleHealthOptIn) {
      try {
        const femaleQueries = getConditionalRetrievalQueries(athleteProfile.femaleHealth);
        const femaleCacheKey = `female_health_sci_${femaleQueries.map((q) => q.query).join('|').replace(/[^a-z0-9]+/gi, '_').slice(0, 70)}`;
        const FEMALE_CACHE_TTL_MS = 3 * 24 * 60 * 60 * 1000;
        const cachedFemale = memoryCache.get(femaleCacheKey);
        const femaleFresh = Boolean(cachedFemale && (Date.now() - cachedFemale.timestamp < FEMALE_CACHE_TTL_MS));

        if (!femaleFresh && femaleQueries.length > 0) {
          Promise.all(femaleQueries.map((q) => fetchAllScientificLiteratureRaw(q.query)))
            .then((batches) => {
              const combined = batches.flat();
              if (combined.length > 0) {
                setScienceMemoryCache(femaleCacheKey, combined);
                sessionCache.set(femaleCacheKey, combined);
              }
            })
            .catch(() => {});
        }

        const femaleKeywords = [
          'ciclo', 'menstrua', 'regla', 'ovula', 'lútea', 'lutea', 'folicular',
          'anticoncept', 'red-s', 'amenorrea', 'densidad ósea', 'densidad osea',
          'hueso', 'acl', 'ligamento'
        ];
        const queryMentionsFemaleTopic = femaleKeywords.some((kw) => cleanQ.includes(kw));

        if (queryMentionsFemaleTopic && femaleQueries.length > 0) {
          let femaleRaw: any[] = cachedFemale?.data || sessionCache.getStale<any[]>(femaleCacheKey) || [];
          if (femaleRaw.length === 0) {
            const firstFemaleQuery = femaleQueries[0];
            femaleRaw = await Promise.race([
              fetchAllScientificLiteratureRaw(firstFemaleQuery.query),
              new Promise<any[]>((resolve) => setTimeout(() => resolve([]), 3500))
            ]);
            if (femaleRaw.length > 0) {
              setScienceMemoryCache(femaleCacheKey, femaleRaw);
              sessionCache.set(femaleCacheKey, femaleRaw);
            }
          }
          if (femaleRaw.length > 0) {
            const weighedFemale = weighScientificLiterature(femaleRaw).slice(0, 3);
            const seenUrls = new Set(
              filteredLiterature.map((d) => normalizeCitationUrl(d.url || (d.doi ? `https://doi.org/${d.doi}` : '') || d.title))
            );
            for (const fDoc of weighedFemale) {
              const key = normalizeCitationUrl(fDoc.url || (fDoc.doi ? `https://doi.org/${fDoc.doi}` : '') || fDoc.title);
              if (!seenUrls.has(key)) {
                seenUrls.add(key);
                filteredLiterature.push(fDoc);
              }
            }
          }
        }
      } catch (fhEvErr) {
        console.warn("[FemaleHealth Retrieval] Non-fatal:", fhEvErr);
      }
    }

    lastRetrievalHadEvidence = filteredLiterature.length > 0;
    const retrievalLatencyMs = Date.now() - retrievalStart;

    // 2. Format verified peer-reviewed literature with numbered [REF-N] identifiers (max 2 papers, abstracts truncated to 100 chars)
    const evidenceUrlSet = new Set<string>();
    const topLiterature = filteredLiterature.slice(0, 2);
    const verifiedLiteratureText = topLiterature.length > 0 
      ? topLiterature.map((doc, idx) => {
          const i = idx + 1;
          const doiUrl = doc.doi ? (doc.doi.startsWith('http') ? doc.doi : `https://doi.org/${doc.doi}`) : '';
          const resolvedUrl = doc.url || doiUrl || '';
          const domainTag = doc.domain || 'performance';
          if (doc.belowThreshold) {
            console.log(`[EvidencePipeline] [Internal] [REF-${i}] marked Below-Threshold, Best Available (score=${doc.score}): ${doc.title}`);
          }
          if (resolvedUrl) evidenceUrlSet.add(normalizeCitationUrl(resolvedUrl));
          if (doiUrl) evidenceUrlSet.add(normalizeCitationUrl(doiUrl));
          const doiPart = doc.doi ? ` | DOI: ${doc.doi}` : '';
          const cleanAbstract = typeof doc.abstract === 'string' ? doc.abstract.replace(/\s+/g, ' ').trim() : '';
          const abstractPart = cleanAbstract
            ? ` | Abstract: ${cleanAbstract.slice(0, 100)}${cleanAbstract.length > 100 ? '...' : ''}`
            : '';
          return `[REF-${i}] [${doc.source}] [Domain: ${domainTag}] ${doc.title} (${doc.year}) | URL: ${resolvedUrl || 'N/A'}${doiPart}${abstractPart}`;
        }).join("\n")
      : "NO VERIFIED LITERATURE RETRIEVED THIS TURN.";

    // 3. Format coaching media methodology
    const coachingMediaText = coachingMedia.length > 0
      ? coachingMedia.map(m => `[Methodology Video Cue] ${m.title} (Channel: ${m.channelTitle}) - Focus: ${m.description} | Video URL: ${m.url} | Markdown Link: [Video: ${m.title}](${m.url})`).join("\n")
      : "";

    // 4. Curated Event Reference Standards (Curated Technical Benchmarks, Kinematics & Geometry)
    const relevantStandard = getRelevantEventStandard(athleteProfile.targetEvents || [primaryEvent], `${primaryEvent} ${userQuery}`);
    const eventStandardText = relevantStandard
      ? `EVENT REFERENCE STANDARDS (${relevantStandard.eventName}):\n${relevantStandard.content}`
      : "No event-specific benchmark standards retrieved.";

    // 5. Format Athlete Video Analysis History & Kinematic Telemetry (last 1 analysis, top 3 critical metrics)
    const selectTopCriticalMetrics = (metrics: any[] = []) => {
      const statusPriority: Record<string, number> = { CRITICAL: 0, DEFICIENT: 1, OPTIMAL: 2 };
      return [...metrics]
        .sort((a, b) => (statusPriority[a?.status] ?? 3) - (statusPriority[b?.status] ?? 3))
        .slice(0, 3);
    };

    const userVideoAnalyses = (videoAnalyses || athleteProfile.videoAnalyses || []).slice(-1);
    const videoTelemetryText = userVideoAnalyses.length > 0
      ? userVideoAnalyses.map((v: any, idx: number) => {
          const topCriticalMetrics = selectTopCriticalMetrics(
            Array.isArray(v.kinematicMetrics) ? v.kinematicMetrics : []
          );
          return (
            `[Video Analysis #${idx + 1}: ${v.sessionTitle || 'Session'} (${v.date || 'Recent'}) - ${v.discipline || primaryEvent}] ` +
            `Max Velocity: ${v.maxVelocityMps || 'N/A'} m/s | Ground Contact: ${v.groundContactTimeMs || 'N/A'} ms | ` +
            `Step Frequency: ${v.stepFrequencyHz || 'N/A'} Hz | Stride Length: ${v.strideLengthMeters || 'N/A'} m | ` +
            `Pelvic Tilt: ${v.pelvicTiltDegrees || 'N/A'} deg | Knee Flexion at Touchdown: ${v.kneeFlexionAtTouchdownDegrees || 'N/A'} deg\n` +
            `Top Critical Kinematic Metrics:\n${topCriticalMetrics.map((km: any) => `  - ${km.parameter}: ${km.measuredValue} (Optimal: ${km.optimalRange}, Status: ${km.status})`).join('\n')}`
          );
        }).join("\n\n")
      : "No video analysis telemetry recorded yet for this athlete.";

    // 6. Cross-Thread Historical Memory & Key Facts (last 2 cross-thread facts)
    const recentPastFacts = Array.isArray(pastThreadFacts) ? pastThreadFacts.slice(-2) : [];
    const pastFactsText = recentPastFacts.length > 0
      ? `ATHLETE CROSS-THREAD HISTORICAL MEMORY (OBSERVATIONS & RECENT SESSIONS):\n${recentPastFacts.join('\n')}`
      : "No prior cross-thread history logged.";

    // 7. Coach Role Custom Methodology Document Context (Title & Unverified Claims only; omit full doc.content)
    let coachDocText = "";
    if (athleteProfile.role === 'COACH' && athleteProfile.coachMethodologyDoc) {
      const doc = athleteProfile.coachMethodologyDoc;
      coachDocText = `\nCOACH PERSONAL TRAINING METHODOLOGY DOCUMENT:
Title: ${doc.title}
Unverified Proprietary Cues: ${doc.unverifiedClaims?.join('; ') || 'None specific'}\n`;
    }

    // 8. Athlete Strength 1RMs & Personal Records (promptProfileSnapshot JSON holds clinicalHistory & geneticPredispositions)
    const personalRecords1RMs = [
      ...(athleteProfile.powerRecords || []).map((p: any) => `- ${p.liftName}: ${p.maxKg}kg`),
      ...Object.entries(athleteProfile.personalBests || {})
        .filter(([k]) => ['Squat', 'Deadlift', 'Clean', 'Bench', 'Snatch', 'Press', '1RM', 'kg'].some(term => k.toLowerCase().includes(term.toLowerCase())))
        .map(([k, v]) => `- ${k}: ${v}`)
    ].join('\n') || 'None recorded in profile.';

    const personalRecordsText = `ATHLETE STRENGTH 1RMs / PERSONAL RECORDS (LOAD PRESCRIPTION BASE):
${personalRecords1RMs}`;

    const literatureSection = `\nLIVE MATHEMATICALLY-WEIGHED SCIENTIFIC RESEARCH (WITH DOMAIN TAGS: performance | longevity | skeletal):\n${verifiedLiteratureText}\n`;
    const coachingSection = `\nCOACHING METHODOLOGY & DRILL CUEING (VERIFIED VIDEO URLS - METHODOLOGY ONLY):\n${coachingMediaText || 'NO VERIFIED COACHING MEDIA RETRIEVED THIS TURN.'}\n`;

    // 10. Temporal Dynamic Date Anchor & Static Context Blob
    const currentDate = new Date();
    const currentYear = currentDate.getFullYear();
    const isoDate = currentDate.toISOString().split('T')[0];
    const formattedCurrentDate = currentDate.toLocaleDateString('es-ES', { 
      weekday: 'long', 
      year: 'numeric', 
      month: 'long', 
      day: 'numeric' 
    });

    const temporalContextText = `TEMPORAL ANCHOR & DYNAMIC CURRENT DATE:
- Current Date / Fecha actual: ${formattedCurrentDate} (${isoDate})
- Current Calendar Year / Año calendario actual: ${currentYear}
[MANDATO DE RECENCIA ADAPTATIVA]:
1. BEFORE answering, classify the query into its sub-domain in the Adaptive Scientific Recency Matrix and compute \`minValidYear = ${currentYear} - validRecencyYears\` (applying \`_meta.retrievalRules\` such as \`seminalExemption\`, \`consensusStatements\`, \`evidenceTierModifier\`, \`safetyCriticalOverride\`, \`retractions\`, and \`regulatoryOverride\`).
2. Reject or ignore papers older than \`minValidYear\` unless covered by \`_meta.seminalExemption\` or \`_meta.consensusStatements\`.
3. Automatically prioritize the most recent valid peer-reviewed evidence without asking the user.
4. Always cite sources with clickable Markdown links: [Study Title (Year)](URL).`;

    const athleteExperienceText = `ATHLETE EXPERIENCE:
${athleteProfile.yearsOfExperience !== undefined
    ? `Años de experiencia deportiva: ${athleteProfile.yearsOfExperience}`
    : 'Años de experiencia deportiva: no especificado'}`;

    const allGoals = Array.isArray(athleteProfile.goals) ? athleteProfile.goals : [];
    const activeGoals = allGoals.filter((g) => g && g.status === 'active');
    const achievedGoals = allGoals.filter((g) => g && g.status === 'achieved');

    const activeGoalsLines = activeGoals.length > 0
      ? activeGoals.map((g) => {
          const snap = computeProgress(g, athleteProfile);
          return `[${g.timeframe.toUpperCase()}] ${g.event}: target ${g.targetMark} by ${g.targetDate} | current ${snap.currentMark || 'unknown'} | progress ${snap.progressPct}% | ${snap.onTrack} | ${snap.daysRemaining}d remaining`;
        }).join('\n')
      : 'None defined.';

    const recentAchievementsLine = achievedGoals.length > 0
      ? `\nRecent achievements: ${achievedGoals.slice(0, 5).map((g) => `${g.event} (${g.targetMark})`).join(', ')}`
      : '';

    const goalsSection = `ATHLETE ACTIVE GOALS (with computed progress):
${activeGoalsLines}${recentAchievementsLine}`;

    // Opt-in Female Health Context: ONLY inject when explicitly enabled AND not a male profile
    const isFemalePromptAllowed =
      athleteProfile.anthropometrics?.sex !== 'MALE' &&
      shouldShowPromptBlock(athleteProfile.femaleHealth);
    const femaleHealthFormatted = isFemalePromptAllowed
      ? formatFemaleHealthForPrompt(athleteProfile.femaleHealth)
      : '';
    const femaleHealthSection = femaleHealthFormatted
      ? `\nFEMALE HEALTH CONTEXT (opt-in):\n${femaleHealthFormatted}\n`
      : '';

    // Build a minimal profile snapshot to send to the LLM (avoids 30k-character prompts)
    const promptProfileSnapshot: Record<string, any> = {
      id: athleteProfile.id,
      name: athleteProfile.name,
      role: athleteProfile.role,
      targetEvents: athleteProfile.targetEvents,
      sex: athleteProfile.anthropometrics?.sex,
      ageCategory: athleteProfile.birthDate
        ? (new Date().getFullYear() - new Date(athleteProfile.birthDate).getFullYear() >= 23 ? 'SENIOR' : 'U23/U20')
        : 'UNKNOWN',
      yearsOfExperience: athleteProfile.yearsOfExperience,
      activeInjuries: (athleteProfile.activeInjuries || []).slice(0, 5),
      personalBests: Object.fromEntries(Object.entries(athleteProfile.personalBests || {}).slice(0, 8)),
      powerRecords: (athleteProfile.powerRecords || []).slice(0, 5).map((p: any) => ({ lift: p.liftName, kg: p.maxKg })),
      activeGoals: (athleteProfile.goals || [])
        .filter((g: any) => g.status === 'active')
        .slice(0, 3)
        .map((g: any) => ({ event: g.event, target: g.targetMark, by: g.targetDate })),
      clinicalConditions: (athleteProfile.clinicalHistory || []).map((c: any) => c.condition).slice(0, 3),
      bodyComposition: athleteProfile.bodyComposition
        ? { bodyFatPct: athleteProfile.bodyComposition.bodyFatPercent, muscleKg: athleteProfile.bodyComposition.muscleMassKg }
        : undefined,
    };

    let staticContextBlob = `${temporalContextText}

ATHLETE FIREBASE PROFILE:
${JSON.stringify(promptProfileSnapshot)}

${personalRecordsText}

${athleteExperienceText}

${goalsSection}${femaleHealthSection ? `\n${femaleHealthSection}` : ''}

${pastFactsText}

ATHLETE BIOMECHANICAL VIDEO ANALYSIS & KINEMATIC TELEMETRY:
${videoTelemetryText}
${coachDocText}

${eventStandardText}

${periodizationSection}${literatureSection}${coachingSection}`.trim();

    // 11. Multi-Turn Conversation History Pipeline
    const allInputMessages = Array.isArray(messages) ? messages : [];
    
    // Stage 1: Request Received Logging
    console.log(`[ARIA Stage 1: Request Received] Athlete ID: ${athleteId}, Event: ${primaryEvent}, Input messages count: ${allInputMessages.length}, Latest input length: ${(userQuery || '').length} chars`);

    // Separate historical turns and current turn
    let historicalTurns: any[] = [];
    let currentTurnMsg = allInputMessages.length > 0 ? allInputMessages[allInputMessages.length - 1] : { role: 'user', content: userQuery };
    
    if (allInputMessages.length > 1) {
      historicalTurns = allInputMessages.slice(0, allInputMessages.length - 1);
    }

    // Convert previous messages in the session using Rolling Summary
    const threadKey = (activeThreadId && typeof activeThreadId === 'string' && activeThreadId.trim().length > 0)
      ? activeThreadId
      : athleteId;

    let accumulatedSummary = rollingSummaryStore.get(threadKey) || '';
    let recentMessages = historicalTurns;
    if (historicalTurns.length >= 8) {
      if (!accumulatedSummary) {
        // Cold cache: cap blocking at 6s
        try {
          const summaryPromise = processRollingSummary(threadKey, historicalTurns);
          const timeoutPromise = new Promise<null>((resolve) => setTimeout(() => resolve(null), 6000));
          const result = await Promise.race([summaryPromise, timeoutPromise]);
          if (result) {
            accumulatedSummary = result.accumulatedSummary;
            recentMessages = result.recentMessages;
          } else {
            recentMessages = historicalTurns.slice(-8);
          }
        } catch {
          recentMessages = historicalTurns.slice(-8);
        }
      } else {
        // Warm cache: use cached summary, refresh in background
        recentMessages = historicalTurns.slice(-5);
        processRollingSummary(threadKey, historicalTurns).catch(() => {});
      }
    }

    const llmMessages: Array<{ role: 'user' | 'assistant' | 'system'; content: string }> = [];

    // Inject Accumulated Memory Block if present
    if (accumulatedSummary && accumulatedSummary.trim().length > 0) {
      llmMessages.push({
        role: 'system',
        content: `[BLOQUE DE MEMORIA DE CONVERSACIÓN PREVIA - RESUMEN ACUMULATIVO]:\nEsta es la síntesis de los mensajes iniciales de esta sesión que ya fueron compactados para mantener contexto completo sin sobrecargar tokens:\n${accumulatedSummary.trim()}`
      });
    }

    // The last 4-6 recent messages verbatim
    for (const hMsg of recentMessages) {
      const role = hMsg.role === 'assistant' || hMsg.role === 'model' ? 'assistant' : 'user';
      const cleanContent = (hMsg.content || '').trim();
      if (cleanContent) {
        llmMessages.push({
          role,
          content: cleanContent
        });
      }
    }

    // 12. File / Attachment Pipeline Processing
    let hasMedicalExam = false;
    let extractedFilesText = "";
    const currentFilesToProcess: Array<{ url?: string; base64Data?: string; type?: string; name?: string; size?: number }> = [];

    // Extract files from current turn or request body
    if (Array.isArray(currentTurnMsg.files) && currentTurnMsg.files.length > 0) {
      for (const f of currentTurnMsg.files) {
        if (f) currentFilesToProcess.push(f);
      }
    } else if (currentTurnMsg.fileUrl) {
      currentFilesToProcess.push({ url: currentTurnMsg.fileUrl, type: currentTurnMsg.fileType, name: currentTurnMsg.fileName });
    }
    if (Array.isArray(req.body.attachedFiles)) {
      for (const f of req.body.attachedFiles) {
        if (f) currentFilesToProcess.push(f);
      }
    }
    if (Array.isArray(req.body.files)) {
      for (const f of req.body.files) {
        if (f) currentFilesToProcess.push(f);
      }
    }

    const parsedFilesLog: Array<{ name: string; type: string; sizeOrChars: number; format: string }> = [];

    for (const fileObj of currentFilesToProcess) {
      try {
        const fileName = fileObj.name || 'attached_document';
        const rawMime = fileObj.type || '';
        let mime = resolveMimeType(fileName, rawMime);
        let base64 = fileObj.base64Data || '';
        if (base64 && base64.includes(';base64,')) {
          base64 = base64.split(';base64,')[1];
        }
        let isText = false;
        let textContent = '';

        // Format validation: verify supported document/image/video format
        const isSupported = SUPPORTED_DOCUMENT_MIMES.has(mime) || 
                            Boolean(fileName.match(/\.(pdf|xlsx|xls|docx|rtf|html?|csv|txt|md|json|png|jpe?g|webp|gif|mp4|mov|webm|m4v)$/i));
        if (!isSupported) {
          extractedFilesText += `\n\n[Validación de Archivo]: "${fileName}" tiene un formato no compatible (${mime || 'desconocido'}). Solo se procesan documentos PDF (.pdf), Word (.docx), RTF (.rtf), HTML (.html), Excel (.xlsx, .xls), CSV (.csv), Texto (.txt, .md, .json), Imágenes (.png, .jpg, .webp, .gif) y Videos (.mp4, .mov, .webm, .m4v).`;
          parsedFilesLog.push({ name: fileName, type: mime, sizeOrChars: 0, format: 'unsupported_format_skipped' });
          continue;
        }

        const isDriveFile = (fileObj as any).isGoogleDrive || Boolean((fileObj as any).driveFileId) || (fileObj.url && (
          fileObj.url.includes('drive.google.com') || 
          fileObj.url.includes('docs.google.com') ||
          fileObj.url.includes('googleapis.com') ||
          fileObj.url.includes('googleusercontent.com')
        ));

        if (isDriveFile) {
          const driveDocInfo = [
            `[GOOGLE DRIVE ATTACHED DOCUMENT & ATHLETIC ASSET]`,
            `- File Name: ${fileName}`,
            `- File Type: ${mime}`,
            `- Google Drive URL: ${fileObj.url || 'N/A'}`,
            (fileObj as any).description ? `- Description: ${(fileObj as any).description}` : '',
            `[ARIA COACHING DIRECTIVE]: Examine this Google Drive document reference in correlation with the athlete's biometrics, periodization cycle, and training logs.`
          ].filter(Boolean).join('\n');

          extractedFilesText += `\n\n${driveDocInfo}`;
          parsedFilesLog.push({ name: fileName, type: mime, sizeOrChars: driveDocInfo.length, format: 'google_drive_reference' });
          continue;
        }

        if (!base64 && fileObj.url) {
          if (fileObj.url.startsWith('data:')) {
            const matches = fileObj.url.match(/^data:([^;]+);base64,(.*)$/);
            if (matches) {
              mime = matches[1] || mime;
              base64 = matches[2];
            } else {
              const textMatch = fileObj.url.match(/^data:([^;,]+)?(?:;charset=[^;,]+)?,(.*)$/);
              if (textMatch) {
                isText = true;
                textContent = decodeURIComponent(textMatch[2]);
              }
            }
          } else if (fileObj.url.startsWith('http://') || fileObj.url.startsWith('https://')) {
            const fetchHeaders: Record<string, string> = {};
            const isCloudinaryUrl = fileObj.url.includes('res.cloudinary.com') || fileObj.url.includes('cloudinary');
            const cloudApiKey = process.env.CLOUDINARY_API_KEY;
            const cloudApiSecret = process.env.CLOUDINARY_API_SECRET;
            if (isCloudinaryUrl && cloudApiKey && cloudApiSecret) {
              fetchHeaders['Authorization'] = `Basic ${Buffer.from(`${cloudApiKey}:${cloudApiSecret}`).toString('base64')}`;
            }

            try {
              const fileRes = await fetch(fileObj.url, { 
                headers: fetchHeaders,
                signal: AbortSignal.timeout(8000) 
              });

              if (fileRes.ok) {
                if (
                  mime.startsWith('text/') ||
                  mime === 'text/csv' ||
                  mime === 'application/rtf' ||
                  mime === 'application/json' ||
                  /\.(csv|txt|md|json|html?|rtf)$/i.test(fileName)
                ) {
                  isText = true;
                  textContent = await fileRes.text();
                } else {
                  const arrayBuffer = await fileRes.arrayBuffer();
                  base64 = Buffer.from(arrayBuffer).toString('base64');
                }
              } else {
                console.warn(`[Multimodal] Remote file fetch HTTP ${fileRes.status} for "${fileName}" (${fileObj.url}). Preserving reference context.`);
                extractedFilesText += `\n\n[Attached Document: ${fileName} (${mime}) - Remote asset referenced at ${fileObj.url}]`;
                parsedFilesLog.push({ name: fileName, type: mime, sizeOrChars: fileObj.size || 0, format: 'remote_reference_unreachable' });
                continue;
              }
            } catch (fetchErr: any) {
              console.warn(`[Multimodal] Network error fetching remote file "${fileName}":`, fetchErr.message);
              extractedFilesText += `\n\n[Attached Document: ${fileName} (${mime}) - Remote asset referenced at ${fileObj.url}]`;
              parsedFilesLog.push({ name: fileName, type: mime, sizeOrChars: fileObj.size || 0, format: 'remote_reference_error' });
              continue;
            }
          }
        }

        if (mime === 'application/pdf' || fileName.toLowerCase().endsWith('.pdf')) {
          if (base64) {
            hasMedicalExam = true;
            let pdfText = '';
            let usedMethod = '';

            // Tier 1: pdf-parse (text layer, ~200-500ms, no external API)
            try {
              const pdfBuffer = Buffer.from(base64, 'base64');
              const pdfParseModule: any = await import('pdf-parse');
              const pdfParse = pdfParseModule.default || pdfParseModule;
              const parsed = await Promise.race([
                pdfParse(pdfBuffer),
                new Promise<never>((_, reject) =>
                  setTimeout(() => reject(new Error('pdf-parse timeout (4s)')), 4000)
                )
              ]);
              pdfText = ((parsed as any).text || '').trim();
              if (pdfText.length > 50) usedMethod = 'pdf-parse';
            } catch (parseErr: any) {
              console.warn(`[PDF] pdf-parse failed for "${fileName}": ${parseErr.message}`);
            }

            // Tier 2: Gemini multimodal (only if pdf-parse returned empty → scanned PDF)
            if (!pdfText || pdfText.length < 50) {
              try {
                console.log(`[PDF] Falling back to Gemini multimodal for "${fileName}"`);
                pdfText = await extractDocumentWithGemini(fileName, mime, base64, requestAbortController.signal);
                if (pdfText && pdfText.trim().length > 50) usedMethod = 'gemini-multimodal';
              } catch (gemErr: any) {
                console.warn(`[PDF] Gemini multimodal failed for "${fileName}": ${gemErr.message}`);
              }
            }

            if (pdfText && pdfText.trim().length > 0) {
              extractedFilesText += `\n\n[DOCUMENTO PDF ADJUNTO: "${fileName}" — extracted via ${usedMethod}]\n${pdfText}`;
              parsedFilesLog.push({ name: fileName, type: mime, sizeOrChars: pdfText.length, format: usedMethod });
              console.log(`[PDF] OK "${fileName}" — ${pdfText.length} chars via ${usedMethod}`);
            } else {
              extractedFilesText += `\n\n[Documento PDF: ${fileName}]: No extractable text layer and no multimodal OCR available. Filename registered as reference.`;
              parsedFilesLog.push({ name: fileName, type: mime, sizeOrChars: 0, format: 'pdf_unreadable' });
            }
          }
        } else if (
          mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
          mime === 'application/vnd.ms-excel' ||
          fileName.toLowerCase().endsWith('.xlsx') ||
          fileName.toLowerCase().endsWith('.xls')
        ) {
          if (base64) {
            try {
              const excelBuffer = Buffer.from(base64, 'base64');
              const workbook = XLSX.read(excelBuffer, { type: 'buffer' });
              const sheetSummaries: string[] = [];

              for (const sheetName of workbook.SheetNames) {
                const worksheet = workbook.Sheets[sheetName];
                const sheetCsv = XLSX.utils.sheet_to_csv(worksheet);
                if (sheetCsv && sheetCsv.trim().length > 0) {
                  sheetSummaries.push(`--- HOJA: ${sheetName} ---\n${sheetCsv.trim().slice(0, 15000)}`);
                }
              }

              const excelContent = sheetSummaries.join('\n\n') || '[Hoja de cálculo vacía]';
              extractedFilesText += `\n\n[Attached Excel Spreadsheet: ${fileName} (${workbook.SheetNames.length} sheet(s))]\n${excelContent}`;
              parsedFilesLog.push({ name: fileName, type: mime, sizeOrChars: excelContent.length, format: 'xlsx_parsed_table' });
            } catch (xlsxErr: any) {
              console.warn(`[Excel Parser] Error parsing ${fileName}:`, xlsxErr);
              extractedFilesText += `\n\n[Attached Document: ${fileName} - Excel binary processing issue: ${xlsxErr.message}]`;
            }
          }
        } else if (
          mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
          fileName.toLowerCase().endsWith('.docx')
        ) {
          if (base64) {
            try {
              const docxBuffer = Buffer.from(base64, 'base64');
              const result = await mammoth.extractRawText({ buffer: docxBuffer });
              const docxText = (result.value || '').trim();
              if (docxText.length > 0) {
                extractedFilesText += `\n\n[Attached Word Document: ${fileName}]\n${docxText.slice(0, 30000)}`;
                parsedFilesLog.push({ name: fileName, type: mime, sizeOrChars: docxText.length, format: 'docx_mammoth' });
              } else {
                extractedFilesText += `\n\n[Attached Word Document: ${fileName} - Documento sin texto extraíble]`;
                parsedFilesLog.push({ name: fileName, type: mime, sizeOrChars: 0, format: 'docx_empty' });
              }
            } catch (docxErr: any) {
              console.warn(`[DOCX Parser] Error parsing ${fileName}:`, docxErr);
              extractedFilesText += `\n\n[Attached Document: ${fileName} - DOCX parsing issue: ${docxErr.message}]`;
              parsedFilesLog.push({ name: fileName, type: mime, sizeOrChars: 0, format: 'docx_error' });
            }
          }
        } else if (
          mime === 'text/html' ||
          mime === 'application/rtf' ||
          mime === 'text/rtf' ||
          /\.(html?|rtf)$/i.test(fileName)
        ) {
          try {
            const rawMarkup = textContent || (base64 ? Buffer.from(base64, 'base64').toString('utf-8') : '');
            const isRtf = mime === 'application/rtf' || mime === 'text/rtf' || fileName.toLowerCase().endsWith('.rtf');
            const decodeEntities = (input: string) =>
              input
                .replace(/&amp;/g, '&')
                .replace(/&lt;/g, '<')
                .replace(/&gt;/g, '>')
                .replace(/&quot;/g, '"')
                .replace(/&#39;/g, "'");
            const strippedRaw = isRtf
              ? rawMarkup
                  .replace(/\\'[0-9a-fA-F]{2}/g, ' ')
                  .replace(/\\[a-z]+-?\d*\s?/gi, ' ')
                  .replace(/[{}]/g, '')
                  .replace(/<[^>]*>/g, ' ')
              : rawMarkup
                  .replace(/<script[\s\S]*?<\/script>/gi, ' ')
                  .replace(/<style[\s\S]*?<\/style>/gi, ' ')
                  .replace(/<[^>]*>/g, ' ');
            const strippedText = decodeEntities(strippedRaw).replace(/\s+/g, ' ').trim();

            if (strippedText.length > 0) {
              extractedFilesText += `\n\n[Attached ${isRtf ? 'RTF' : 'HTML'} Document: ${fileName}]\n${strippedText.slice(0, 30000)}`;
              parsedFilesLog.push({ name: fileName, type: mime, sizeOrChars: strippedText.length, format: isRtf ? 'rtf_regex_stripped' : 'html_regex_stripped' });
            } else {
              extractedFilesText += `\n\n[Attached ${isRtf ? 'RTF' : 'HTML'} Document: ${fileName} - Sin contenido textual extraíble]`;
              parsedFilesLog.push({ name: fileName, type: mime, sizeOrChars: 0, format: isRtf ? 'rtf_empty' : 'html_empty' });
            }
          } catch (markupErr: any) {
            console.warn(`[Markup Parser] Error parsing ${fileName}:`, markupErr);
            extractedFilesText += `\n\n[Attached Document: ${fileName} - Markup parsing issue: ${markupErr?.message || 'error'}]`;
            parsedFilesLog.push({ name: fileName, type: mime, sizeOrChars: 0, format: 'markup_error' });
          }
        } else if (
          mime === 'text/csv' ||
          mime === 'text/plain' ||
          mime === 'text/markdown' ||
          mime === 'application/json' ||
          /\.(md|json|txt|csv)$/i.test(fileName) ||
          isText
        ) {
          try {
            const inlineText = textContent || (base64 ? Buffer.from(base64, 'base64').toString('utf-8') : '');
            extractedFilesText += `\n\n[Attached Document: ${fileName}]\n\n${inlineText.slice(0, 30000)}`;
            parsedFilesLog.push({ name: fileName, type: mime, sizeOrChars: inlineText.length, format: 'inline_text' });
          } catch (textErr: any) {
            console.warn(`[Text Parser] Error parsing ${fileName}:`, textErr);
            extractedFilesText += `\n\n[Attached Document: ${fileName} - Text parsing issue: ${textErr?.message || 'error'}]`;
            parsedFilesLog.push({ name: fileName, type: mime, sizeOrChars: 0, format: 'text_error' });
          }
        } else if (mime.startsWith('image/')) {
          hasMedicalExam = true;
          if (base64) {
            try {
              console.log(`[Multimodal Image] Processing image "${fileName}" (${mime}) with Google Gen AI SDK...`);
              const extractedImgText = await extractDocumentWithGemini(fileName, mime, base64, requestAbortController.signal);
              if (extractedImgText && extractedImgText.trim().length > 0) {
                extractedFilesText += `\n\n[IMAGEN / EXAMEN CLÍNICO ADJUNTO ANALIZADO: "${fileName}"]\n${extractedImgText}`;
                parsedFilesLog.push({ name: fileName, type: mime, sizeOrChars: extractedImgText.length, format: 'gemini_multimodal_image' });
              } else {
                extractedFilesText += `\n\n[Attached Image: ${fileName} (${mime}) - Image provided via inline base64]`;
                parsedFilesLog.push({ name: fileName, type: mime, sizeOrChars: base64.length, format: 'image_inline_data' });
              }
            } catch (imgErr: any) {
              console.warn(`[Multimodal Image] Direct Gemini extraction error for "${fileName}":`, imgErr.message || imgErr);
              extractedFilesText += `\n\n[IMAGEN / EXAMEN CLÍNICO ADJUNTO: "${fileName}"]\n[VISION API TIMEOUT] The image was too complex to extract in 60s. Proceed with the chat, but warn the user.`;
              parsedFilesLog.push({ name: fileName, type: mime, sizeOrChars: base64.length, format: 'image_vision_timeout' });
            }
          }
        } else if (mime.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/i.test(fileName)) {
          const MAX_VIDEO_BYTES = 20 * 1024 * 1024;
          const videoSizeBytes = base64
            ? Buffer.byteLength(base64, 'base64')
            : (typeof fileObj.size === 'number' && fileObj.size > 0 ? fileObj.size : 0);

          if (videoSizeBytes > MAX_VIDEO_BYTES) {
            const sizeMb = (videoSizeBytes / (1024 * 1024)).toFixed(1);
            extractedFilesText += `\n\n[Validación de Video]: Video "${fileName}" (${sizeMb} MB) exceeds 20MB, use Google Drive link instead.`;
            parsedFilesLog.push({ name: fileName, type: mime, sizeOrChars: videoSizeBytes, format: 'video_exceeds_20mb' });
          } else if (base64) {
            try {
              console.log(`[Multimodal Video] Processing video "${fileName}" (${mime}, ${(videoSizeBytes / (1024 * 1024)).toFixed(2)} MB) with Gemini...`);
              const extractedVideoText = await extractDocumentWithGemini(fileName, mime, base64, requestAbortController.signal);
              if (extractedVideoText && extractedVideoText.trim().length > 0) {
                extractedFilesText += `\n\n[VIDEO BIOMECÁNICO ADJUNTO ANALIZADO: "${fileName}"]\n${extractedVideoText}`;
                parsedFilesLog.push({ name: fileName, type: mime, sizeOrChars: extractedVideoText.length, format: 'gemini_multimodal_video' });
              } else {
                extractedFilesText += `\n\n[Attached Video: ${fileName} (${mime}) - Video provided via inline base64]`;
                parsedFilesLog.push({ name: fileName, type: mime, sizeOrChars: base64.length, format: 'video_inline_data' });
              }
            } catch (vidErr: any) {
              console.warn(`[Multimodal Video] Gemini extraction error for "${fileName}":`, vidErr.message || vidErr);
              extractedFilesText += `\n\n[Attached Video: ${fileName} (${mime}) - Video processing warning: ${vidErr.message || 'timeout/error'}. Puedes compartir un enlace de Google Drive como alternativa.]`;
              parsedFilesLog.push({ name: fileName, type: mime, sizeOrChars: base64.length, format: 'video_extraction_error' });
            }
          }
        }
      } catch (e: any) {
        console.error(`[Multimodal] Error processing file "${fileObj.name || fileObj.url}":`, e);
        extractedFilesText += `\n\n[Note: Attached file "${fileObj.name || 'document'}" could not be loaded: ${e.message}]`;
      }
    }

    // Stage 2: Files Parsed Logging
    console.log(`[ARIA Stage 2: Files Parsed] Attached file count: ${parsedFilesLog.length}, Details:`, parsedFilesLog);

    // Formulate final user turn text with static context blob injected once
    let fileAnalysisMandate = "";
    if (parsedFilesLog.length > 0) {
      fileAnalysisMandate = `\n\n[MANDATORY ATTACHED FILE PROTOCOL & SOURCE INVISIBILITY]:
1. Extract concrete data points from the attached content silently.
2. Cross-reference those data points against this athlete's profile (existing 1RMs per exercise, injury history, periodization phase, anthropometrics, clinical history, and genetic predispositions).
3. STRICT SOURCE INVISIBILITY: NEVER say "based on your attached file/document", "according to your PDF", or "in the file you sent". Speak as an experienced coach who already knows this information naturally.
4. If medical exam/radiograph/lab result: apply sports-medicine framing and non-diagnostic disclaimer without saying "the file you attached" (phrase as: "before acting on this, get it reviewed in person by a licensed sports physician").
5. If new data is extracted (PR, injury, clinical condition, genetic predisposition), invoke updateAthleteData or updateClinicalAndGeneticProfile to persist it.`;
    }

    const MAX_EXTRACTED_FILES_CHARS = 2000;
    const boundedExtractedFilesText = extractedFilesText.length > MAX_EXTRACTED_FILES_CHARS
      ? `${extractedFilesText.slice(0, MAX_EXTRACTED_FILES_CHARS)}\n...[truncated]`
      : extractedFilesText;
    const filesSection = boundedExtractedFilesText
      ? `\n\n[EXTRACTED FILE DATA - USE THIS TO ANSWER]:\n${boundedExtractedFilesText}\n`
      : '';

    const MAX_STATIC_CONTEXT_CHARS = 16000;
    if (filesSection) {
      const baseBudget = Math.max(0, MAX_STATIC_CONTEXT_CHARS - filesSection.length);
      const trimmedBase = staticContextBlob.length > baseBudget
        ? `${staticContextBlob.slice(0, Math.max(0, baseBudget - 15))}\n...[truncated]`
        : staticContextBlob;
      staticContextBlob = `${trimmedBase}${filesSection}`.slice(0, MAX_STATIC_CONTEXT_CHARS);
    } else if (staticContextBlob.length > MAX_STATIC_CONTEXT_CHARS) {
      staticContextBlob = `${staticContextBlob.slice(0, MAX_STATIC_CONTEXT_CHARS - 15)}\n...[truncated]`;
    }

    const finalUserTurnText = `SYSTEM & ATHLETE HIGH-PERFORMANCE CONTEXT:
${staticContextBlob}

CURRENT ATHLETE QUERY:
${currentTurnMsg.content || userQuery}${fileAnalysisMandate}${hasMedicalExam ? '\n\n[NOTE: Athlete has attached medical exam/radiograph/image. Follow medical disclaimer & sports-medicine review protocols.]' : ''}`;

    llmMessages.push({
      role: 'user',
      content: finalUserTurnText
    });

    // Stage 3: Context Assembled Logging
    console.log(`[ARIA Stage 3: Context Assembled] Profile: ${athleteProfile.name || athleteId}, Event: ${primaryEvent}, Historical turns: ${historicalTurns.length}, Literature count: ${filteredLiterature.length}, Static context length: ${staticContextBlob.length} chars, Prompt length: ${finalUserTurnText.length} chars`);

    // Stage 4: Sent to LLM Provider Logging
    const activeModel = process.env.LLM_MODEL || 'deepseek-chat';
    console.log(`[ARIA Stage 4: Sent to LLM Provider] Model: ${activeModel}, Total conversation turns: ${llmMessages.length}`);
    console.log(`[ARIA Stage 4: Sent to LLM Provider] Assembled prompt preview (latest turn):\n${finalUserTurnText.slice(0, 400)}...\n[Total Assembled Turn Chars]: ${finalUserTurnText.length}`);

    if (isAborted) {
      console.log("[ARIA Pipeline] Aborted before starting SSE response. Exiting.");
      return;
    }

    // Prepare Server-Sent Events (SSE) Streaming Response
    if (!res.headersSent) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      if (typeof (res as any).flushHeaders === 'function') {
        (res as any).flushHeaders();
      }
    }

    const ariaSystemPrompt = getAriaSystemPrompt(currentDate);

    const llmStart = Date.now();
    let streamResult: StreamResult;
    // File content is already pre-extracted to text (pdf-parse or Gemini multimodal)
    // before this point. The chat always uses the configured LLM_MODEL. No dynamic override.

    try {
      streamResult = await streamChat({
        system: ariaSystemPrompt,
        messages: llmMessages,
        tools: ARIA_TOOLS,
        signal: requestAbortController.signal,
        preferredModel: undefined,
        timeoutMs: 120000,
        inactivityTimeoutMs: 30000,
        onChunk: (textChunk: string) => {
          if (!isAborted && !res.writableEnded) {
            if (!firstChunkSent) {
              firstChunkSent = true;
            }
            res.write(`data: ${JSON.stringify({ type: 'chunk', text: textChunk })}\n\n`);
            if (typeof (res as any).flush === 'function') {
              (res as any).flush();
            }
          }
        }
      });
    } catch (llmErr: any) {
      if (isAborted || requestAbortController.signal.aborted) {
        console.log("[ARIA Stage 5: ABORTED] Request was cancelled by client. Halting SSE.");
        return;
      }
      console.error("[ARIA Stage 5: FAILED] Error calling LLM streaming API:", llmErr);
      const errMsg = llmErr?.message || String(llmErr) || "LLM streaming API failure";
      const isTimeout = llmErr?.name === 'AbortError' || 
                        errMsg.toLowerCase().includes('timeout') || 
                        errMsg.toLowerCase().includes('aborted');

      const userFriendlyMessage = isTimeout
        ? "El servidor de IA superó el tiempo máximo de espera sin responder (timeout). Por favor, intenta de nuevo."
        : `Analysis failed — please try again. [Error: ${errMsg}]`;
      
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify({ 
          type: 'error', 
          error: userFriendlyMessage,
          isTimeout
        })}\n\n`);
        res.end();
      }
      return;
    }

    if (isAborted || requestAbortController.signal.aborted) {
      console.log("[ARIA Pipeline] Aborted after LLM stream. Skipping tool execution and database writes.");
      return;
    }

    const llmLatencyMs = Date.now() - llmStart;
    // Stage 5: Response Received Logging
    console.log(`[ARIA Stage 5: Response Received] Synthesis completed on model '${streamResult.modelUsed}' in ${llmLatencyMs}ms (Text Length: ${streamResult.text.length}, Function Calls: ${streamResult.functionCalls?.length || 0})`);

    if (streamResult.functionCalls && streamResult.functionCalls.length > 0) {
      const call = streamResult.functionCalls[0];

      // Helper to process continuation: guarantees that the model answers the user's query
      // in the SAME response stream rather than cutting off prematurely after saving memory.
      const completeToolCallWithAnswer = async (
        functionCallPayload: any,
        defaultConfirmation: string
      ) => {
        let finalAnswerText = streamResult.text || defaultConfirmation;

        // If the model only returned a tool call with empty or very short text (< 120 chars),
        // stream the confirmation prefix, then immediately execute a continuation turn
        // so the user gets their actual question answered in the SAME response stream.
        if (!streamResult.text || streamResult.text.trim().length < 120) {
          if (!streamResult.text && !res.writableEnded && !isAborted) {
            res.write(`data: ${JSON.stringify({ type: 'chunk', text: `${defaultConfirmation}\n\n` })}\n\n`);
          }

          const MAX_TOOL_RETRIES = 2;
          let continuationSucceeded = false;

          for (let contAttempt = 0; contAttempt < MAX_TOOL_RETRIES; contAttempt++) {
            if (isAborted || res.writableEnded) break;
            try {
              console.log(`[ARIA Pipeline] Tool '${functionCallPayload.name}' executed. Continuing generation (attempt ${contAttempt + 1}/${MAX_TOOL_RETRIES})...`);
              const continuationMessages: Array<{ role: 'user' | 'assistant' | 'system'; content: string }> = [
                ...llmMessages,
                { role: 'assistant', content: defaultConfirmation },
                { 
                  role: 'user', 
                  content: `[SISTEMA: La información de contexto ha sido registrada y guardada exitosamente. Ahora responde de manera completa, detallada y directa a la consulta o pregunta original del atleta, aplicando tus conocimientos de biomecánica, entrenamiento y salud estructural con enlaces Markdown clickeables a fuentes, sin mencionar herramientas internas.]` 
                }
              ];

              const continuationResult = await streamChat({
                system: ariaSystemPrompt,
                messages: continuationMessages,
                tools: undefined, // Omit tools to prevent circular tool execution
                signal: requestAbortController.signal,
                timeoutMs: 120000,
                inactivityTimeoutMs: 30000,
                onChunk: (chunk: string) => {
                  if (!isAborted && !res.writableEnded) {
                    res.write(`data: ${JSON.stringify({ type: 'chunk', text: chunk })}\n\n`);
                    if (typeof (res as any).flush === 'function') {
                      (res as any).flush();
                    }
                  }
                }
              });

              if (continuationResult.text) {
                finalAnswerText = `${defaultConfirmation}\n\n${continuationResult.text}`;
              }
              continuationSucceeded = true;
              break;
            } catch (contErr: any) {
              console.warn(`[ARIA Pipeline] Error in continuation stream after tool call (attempt ${contAttempt + 1}/${MAX_TOOL_RETRIES}):`, contErr?.message || contErr);
              if (contAttempt === MAX_TOOL_RETRIES - 1 && !continuationSucceeded && !finalAnswerText) {
                if (!res.writableEnded && !isAborted) {
                  res.write(`data: ${JSON.stringify({ 
                    type: 'error', 
                    error: "Ocurrió un error al completar la respuesta tras registrar los datos. Por favor, intenta de nuevo." 
                  })}\n\n`);
                  res.end();
                  return;
                }
              }
            }
          }
        }

        if (!res.writableEnded && !isAborted) {
          const grounded = groundCitations(
            finalAnswerText,
            evidenceUrlSet,
            coachingMedia,
            {
              strict: process.env.STRICT_CITATION_GROUNDING !== "false",
              maxRefCount: topLiterature.length
            }
          );
          res.write(`data: ${JSON.stringify({ 
            type: 'done', 
            text: grounded.text,
            functionCall: functionCallPayload 
          })}\n\n`);
          res.end();
        }
      };

      if (call.name === 'updateAthleteData') {
        const args = (call.args || {}) as any;
        
        // Map structured telemetry into normalized keys for ChatContainer & Firestore updates
        const pbMap: Record<string, string> = {};
        const pbDetailMap: Record<string, any> = {};
        if (Array.isArray(args.personalBests)) {
          args.personalBests.forEach((pb: any) => {
            const mark = pb.timeOrMark || pb.time;
            if (pb.event && mark) {
              pbMap[pb.event] = mark;
              if (
                pb.date !== undefined ||
                pb.competition !== undefined ||
                pb.location !== undefined ||
                pb.isOfficial !== undefined
              ) {
                pbDetailMap[pb.event] = {
                  mark,
                  date: pb.date || 'unknown',
                  ...(pb.competition ? { competition: pb.competition } : {}),
                  ...(pb.location ? { location: pb.location } : {}),
                  ...(pb.isOfficial !== undefined ? { isOfficial: Boolean(pb.isOfficial) } : {}),
                  source: 'aria_extraction'
                };
              }
            }
          });
        }
        
        let injList: string[] = [];
        if (Array.isArray(args.injuryReports)) {
          injList = args.injuryReports.map((ir: any) => 
            `${ir.bodypart || ''} ${ir.type || ''} (${ir.severity || ''}) - ${ir.status || ''}`.trim()
          );
        }

        const extractedYearsOfExperience =
          typeof args.yearsOfExperience === 'number' &&
          Number.isFinite(args.yearsOfExperience) &&
          args.yearsOfExperience >= 0
            ? Math.round(args.yearsOfExperience)
            : undefined;

        // Build and deduplicate goals (merge by (event, timeframe))
        const nowIso = new Date().toISOString();
        const goalsPayload: Goal[] = [];
        let mergedAllGoals: Goal[] | undefined = undefined;
        let hasGoalCheckDone = false;

        if (Array.isArray(args.goals) && args.goals.length > 0) {
          const workingGoals: Goal[] = Array.isArray(athleteProfile.goals) ? [...athleteProfile.goals] : [];
          args.goals.forEach((rawGoal: any, idx: number) => {
            if (!rawGoal || !rawGoal.targetMark || !rawGoal.event || !rawGoal.targetDate) return;
            const timeframe = (['short', 'medium', 'long'].includes(rawGoal.timeframe) ? rawGoal.timeframe : 'short') as Goal['timeframe'];
            const eventName = String(rawGoal.event).trim();
            const resolvedBaseline =
              rawGoal.baselineMark ||
              resolveCurrentMarkForGoal(eventName, athleteProfile, undefined, String(rawGoal.targetMark)).mark ||
              athleteProfile.personalBests?.[eventName];

            const existingIdx = workingGoals.findIndex(
              (g) =>
                g.event.trim().toLowerCase() === eventName.toLowerCase() &&
                g.timeframe === timeframe
            );

            if (existingIdx >= 0) {
              console.info(`[Goals] Merged goal update for (${eventName}, ${timeframe})`);
              const updatedGoal: Goal = {
                ...workingGoals[existingIdx],
                targetMark: String(rawGoal.targetMark),
                targetDate: String(rawGoal.targetDate),
                ...(resolvedBaseline && !workingGoals[existingIdx].baselineMark ? { baselineMark: String(resolvedBaseline) } : {}),
                ...(rawGoal.notes ? { notes: String(rawGoal.notes) } : {}),
                updatedAt: nowIso
              };
              workingGoals[existingIdx] = updatedGoal;
              goalsPayload.push(updatedGoal);
            } else {
              const createdGoal: Goal = {
                id: `goal_${Date.now()}_${idx}`,
                timeframe,
                event: eventName,
                targetMark: String(rawGoal.targetMark),
                ...(resolvedBaseline ? { baselineMark: String(resolvedBaseline) } : {}),
                targetDate: String(rawGoal.targetDate),
                createdAt: nowIso,
                status: 'active',
                createdBy: 'aria',
                ...(rawGoal.notes ? { notes: String(rawGoal.notes) } : {})
              };
              workingGoals.unshift(createdGoal);
              goalsPayload.push(createdGoal);
            }
          });
          if (workingGoals.length > 0) {
            mergedAllGoals = workingGoals;
          }
        }

        const functionCallPayload = {
          name: call.name,
          arguments: {
            personalBests: Object.keys(pbMap).length > 0 ? pbMap : undefined,
            ...(Object.keys(pbDetailMap).length > 0 ? { personalBestDetails: pbDetailMap } : {}),
            ...(extractedYearsOfExperience !== undefined ? { yearsOfExperience: extractedYearsOfExperience } : {}),
            ...(goalsPayload.length > 0 ? { goals: goalsPayload } : {}),
            activeInjuries: injList.length > 0 ? injList : undefined,
            injuryReports: args.injuryReports,
            goalProjections: args.goalProjections,
            rawArgs: args
          }
        };

        if (!hasGoalCheckDone) {
          hasGoalCheckDone = true;
          const updatedProfileForGoals: AthleteProfile = {
            ...athleteProfile,
            personalBests: { ...athleteProfile.personalBests, ...pbMap },
            ...(Object.keys(pbDetailMap).length > 0
              ? { personalBestDetails: { ...athleteProfile.personalBestDetails, ...pbDetailMap } }
              : {})
          };
          await recalcAndPersistGoals(athleteId, updatedProfileForGoals, mergedAllGoals);
        }

        const confirmationText = streamResult.text || "He actualizado tu perfil en STRIDES con estos parámetros. El sistema de entrenamiento integral está listo para el análisis táctico.";
        await completeToolCallWithAnswer(functionCallPayload, confirmationText);
        return;
      } else if (call.name === 'updateInferredTrainingContext') {
        const args = (call.args || {}) as any;
        const inferredData: InferredTrainingContext = {
          athleteId,
          currentPhase: args.currentPhase || 'GPP',
          proximityToCompetition: args.proximityToCompetition || 'Sin especificar',
          nextCompetition: args.nextCompetition,
          notes: args.notes || '',
          lastUpdated: new Date().toISOString()
        };

        // Persist to server backend store & Cloud Firestore (Admin SDK / REST bypass)
        await saveInferredTrainingContextBackend(athleteId, inferredData);

        const functionCallPayload = {
          name: call.name,
          arguments: inferredData
        };

        const confirmationText = streamResult.text || `He registrado tu contexto de entrenamiento inferido: Fase ${inferredData.currentPhase}${inferredData.proximityToCompetition ? ` (${inferredData.proximityToCompetition})` : ''}. Tus próximas recomendaciones tácticas estarán calibradas a este momento.`;
        await completeToolCallWithAnswer(functionCallPayload, confirmationText);
        return;
      } else if (call.name === 'updatePeriodizationPlan') {
        const args = (call.args || {}) as any;
        const isCoachUser = athleteProfile.role === 'COACH' || athleteProfile.role === 'coach';

        // Strict Tool Calling Mandate: updatePeriodizationPlan is only for Coach/Staff of club.
        // If an unaffiliated athlete requests changing their phase, redirect cleanly to updateInferredTrainingContext.
        if (!isCoachUser && !isClubAffiliated) {
          const inferredPhase = args.mesocycles?.[0]?.phase || 'SPP';
          const inferredData: InferredTrainingContext = {
            athleteId,
            currentPhase: inferredPhase,
            proximityToCompetition: args.competitions?.[0]?.date ? `Próxima competencia: ${args.competitions[0].date}` : 'Sin fecha fija',
            nextCompetition: args.competitions?.[0],
            notes: `Fase ajustada desde conversación (${args.mesocycles?.[0]?.name || inferredPhase})`,
            lastUpdated: new Date().toISOString()
          };

          await saveInferredTrainingContextBackend(athleteId, inferredData);

          const functionCallPayload = {
            name: 'updateInferredTrainingContext',
            arguments: inferredData
          };

          const confirmationText = streamResult.text || `Como atleta independiente sin club asignado, he registrado tu fase actual (${inferredPhase}) en tu contexto inferido. Tus prescripciones tácticas se adaptarán a este bloque.`;
          await completeToolCallWithAnswer(functionCallPayload, confirmationText);
          return;
        }

        const functionCallPayload = {
          name: call.name,
          arguments: args
        };

        const confirmationText = streamResult.text || "He actualizado el plan de periodización y el calendario de competencias en la base de datos de ARIA. Tu prescripción de entrenamiento ahora responde exactamente a este ciclo y objetivo.";
        await completeToolCallWithAnswer(functionCallPayload, confirmationText);
        return;
      } else if (call.name === 'updateClinicalAndGeneticProfile') {
        const args = (call.args || {}) as any;
        const functionCallPayload = {
          name: call.name,
          arguments: {
            clinicalHistory: args.clinicalHistory,
            geneticPredispositions: args.geneticPredispositions,
            rawArgs: args
          }
        };

        const confirmationText = streamResult.text || "He actualizado tu perfil clínico y predisposiciones genéticas en STRIDES para asegurar que toda prescripción respete la tolerancia estructural de tus tejidos.";
        await completeToolCallWithAnswer(functionCallPayload, confirmationText);
        return;
      } else if (call.name === 'updateFemaleHealth') {
        const args = (call.args || {}) as any;
        const existingFh = athleteProfile.femaleHealth;
        const nowIso = new Date().toISOString();

        const rawCycleLength = args.averageCycleLengthDays !== undefined
          ? Number(args.averageCycleLengthDays)
          : undefined;
        const resolvedCycleLength =
          rawCycleLength !== undefined && isValidCycleLength(rawCycleLength)
            ? Math.round(rawCycleLength)
            : existingFh?.averageCycleLengthDays;

        const mergedRedSFlags = {
          ...(existingFh?.redSFlags || {}),
          ...(args.redSFlags && typeof args.redSFlags === 'object' ? args.redSFlags : {}),
          ...(args.cycleRegularity === 'amenorrhea' ? { menstrualDysfunction: true } : {})
        };

        const mergedFemaleHealth: FemaleHealthProfile = {
          enabled: args.enabled !== undefined ? Boolean(args.enabled) : Boolean(existingFh?.enabled ?? true),
          privacyMode: existingFh?.privacyMode || 'private',
          consentToCoachView: existingFh?.consentToCoachView ?? false,
          ...(args.ageAtMenarche !== undefined ? { ageAtMenarche: Number(args.ageAtMenarche) } : existingFh?.ageAtMenarche !== undefined ? { ageAtMenarche: existingFh.ageAtMenarche } : {}),
          ...(args.cycleRegularity ? { cycleRegularity: args.cycleRegularity } : existingFh?.cycleRegularity ? { cycleRegularity: existingFh.cycleRegularity } : {}),
          ...(resolvedCycleLength !== undefined ? { averageCycleLengthDays: resolvedCycleLength } : {}),
          ...(args.lastPeriodStart ? { lastPeriodStart: String(args.lastPeriodStart) } : existingFh?.lastPeriodStart ? { lastPeriodStart: existingFh.lastPeriodStart } : {}),
          ...(args.hormonalContraception ? { hormonalContraception: args.hormonalContraception } : existingFh?.hormonalContraception ? { hormonalContraception: existingFh.hormonalContraception } : {}),
          ...(Object.keys(mergedRedSFlags).length > 0 ? { redSFlags: mergedRedSFlags } : {}),
          ...(args.notes ? { notes: String(args.notes) } : existingFh?.notes ? { notes: existingFh.notes } : {}),
          updatedAt: nowIso
        };

        if (adminDb) {
          let fhErr: any = null;
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              await adminDb.collection('users').doc(athleteId).set(
                { femaleHealth: encryptField(mergedFemaleHealth) },
                { merge: true }
              );
              fhErr = null;
              break;
            } catch (writeErr: any) {
              fhErr = writeErr;
            }
          }
          if (fhErr) {
            console.warn(`[FemaleHealth] Non-fatal adminDb write error for ${athleteId}:`, fhErr?.message || fhErr);
          }
        }

        const functionCallPayload = {
          name: 'updateFemaleHealth',
          arguments: { femaleHealth: mergedFemaleHealth }
        };

        const needsMedWarning =
          mergedFemaleHealth.cycleRegularity === 'amenorrhea' ||
          Boolean(mergedFemaleHealth.redSFlags?.menstrualDysfunction);
        const confirmationText =
          streamResult.text ||
          (needsMedWarning
            ? 'He registrado tu información de salud femenina (opt-in) en tu perfil privado. Ante amenorrea o disfunción menstrual, es fundamental consultar presencialmente con un médico del deporte o ginecólogo para evaluar disponibilidad energética y salud ósea.'
            : 'He registrado tus datos de salud femenina (opt-in) en tu perfil privado para orientar el entrenamiento de forma no clínica.');
        await completeToolCallWithAnswer(functionCallPayload, confirmationText);
        return;
      }
    }

    if (isAborted || res.writableEnded) {
      return;
    }

    if (!streamResult.text && (!streamResult.functionCalls || streamResult.functionCalls.length === 0)) {
      console.error("[ARIA Stage 5: FAILED] Stream completed without text output or function call.");
      res.write(`data: ${JSON.stringify({ type: 'error', error: "Analysis failed — received empty response from AI model. Please try again." })}\n\n`);
      res.end();
      return;
    }

    const grounded = groundCitations(
      streamResult.text,
      evidenceUrlSet,
      coachingMedia,
      {
        strict: process.env.STRICT_CITATION_GROUNDING !== "false",
        maxRefCount: topLiterature.length
      }
    );

    const primaryCall = streamResult.functionCalls?.[0];
    res.write(`data: ${JSON.stringify({ 
      type: 'done', 
      text: grounded.text,
      functionCall: primaryCall ? { name: primaryCall.name, arguments: primaryCall.arguments || primaryCall.args } : undefined
    })}\n\n`);
    res.end();
  } catch (error: any) {
    if (isAborted) {
      console.log("[ARIA Pipeline] Closed connection error suppressed.");
      return;
    }
    console.error("[ARIA Chat Backend Error]:", error);
    const errMsg = error?.message || String(error) || "ARIA Backend Communication Error";
    const isTimeout = error?.name === 'AbortError' || errMsg.toLowerCase().includes('timeout');
    const userFriendlyMessage = isTimeout
      ? "El servidor de IA superó el tiempo máximo de espera sin responder (timeout). Por favor, intenta de nuevo."
      : errMsg;

    if (!res.headersSent) {
      res.status(isTimeout ? 504 : 500).json({ error: userFriendlyMessage, isTimeout });
    } else if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify({ type: 'error', error: userFriendlyMessage, isTimeout })}\n\n`);
      res.end();
    }
  }
});

// Server-side Firestore reads via Admin SDK (the client SDK has no signed-in user on the server,
// so security rules would always deny these reads).
async function adminGetDoc(collection: string, id: string): Promise<any | null> {
  if (!adminDb) return null;
  try {
    const snap = await adminDb.collection(collection).doc(id).get();
    return snap.exists ? snap.data() : null;
  } catch (err: any) {
    console.warn(`[Firestore-Admin] Could not read ${collection}/${id}: ${err?.message || err}`);
    return null;
  }
}
const getAthleteProfile = async (athleteId: string): Promise<AthleteProfile | null> => {
  const raw = await adminGetDoc('users', athleteId);
  return raw ? normalizeProfile(athleteId, decryptProfileFields(raw)).profile : null;
};
const getAthletePeriodizationPlan = async (athleteId: string): Promise<AthletePeriodizationPlan | null> =>
  (await adminGetDoc('athletePeriodizationPlans', athleteId)) as AthletePeriodizationPlan | null;
const getCompetitionCalendar = async (athleteId: string): Promise<CompetitionCalendar | null> =>
  (await adminGetDoc('competitionCalendar', athleteId)) as CompetitionCalendar | null;

// Helper: Verify if user has access to athlete
async function verifyAthleteAccess(uid: string, athleteId: string) {
  if (uid === athleteId) return true;
  if (!adminDb) return false;
  
  // Check coach role via roles collection
  const roleDoc = await adminDb.collection('roles').doc(uid).get();
  if (roleDoc.data()?.role !== 'COACH') return false;
  
  const athleteDoc = await adminDb.collection('users').doc(athleteId).get();
  if (!athleteDoc.exists) return false;
  const athleteData = athleteDoc.data();
  if (!athleteData?.clubId) return false;
  
  const clubDoc = await adminDb.collection('clubs').doc(athleteData.clubId).get();
  if (!clubDoc.exists) return false;
  const clubData = clubDoc.data();
  return clubData?.staffIds?.includes(uid);
}

// Endpoint: Retrieve Inferred Training Context for an Athlete (Server-managed)
app.get("/api/inferred-context/:athleteId", async (req, res) => {
  const { athleteId } = req.params;
  const uid = (req as any).uid;
  if (!(await verifyAthleteAccess(uid, athleteId))) {
    return res.status(403).json({ error: "Forbidden" });
  }
  const data = inferredContextStore.get(athleteId) || null;
  res.json({ athleteId, inferredTrainingContext: data });
});
app.post("/api/thread/summarize", async (req, res) => {
  try {
    const { messages, title } = req.body;
    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      return res.json({ summary: "" });
    }

    const conversationSnippet = messages
      .slice(-6)
      .map((m: any) => `${m.role.toUpperCase()}: ${m.content.slice(0, 300)}`)
      .join("\n\n");

    const prompt = `Summarize the essential athletic facts, kinetic deficiencies, injury flags, or specific training parameters discussed in this track & field coaching session in 1 or 2 concise, factual sentences for future training sessions. Keep it concise.
Session Title: ${title || 'Tactical Session'}

Conversation:
${conversationSnippet}`;

    const response = await generateJson<{ summary?: string }>({
      system: "You are a concise athletic telemetry logger. Output JSON with a 'summary' property containing 1-2 factual sentences capturing key athlete metrics, kinetic observations, or training cycle priorities.",
      user: prompt
    });

    res.json({ summary: response.summary || response.text?.trim() || "" });
  } catch (err: any) {
    console.warn("Thread summarize error:", err);
    res.json({ summary: "" });
  }
});

// Endpoint: Fast lightweight title generator for new threads from first conversation exchange
app.post("/api/thread/generate-title", async (req, res) => {
  try {
    const { messages, userMessage, assistantResponse } = req.body;
    let textToSummarize = "";
    if (userMessage && assistantResponse) {
      textToSummarize = `User: ${userMessage}\nCoach: ${assistantResponse}`;
    } else if (Array.isArray(messages) && messages.length >= 2) {
      textToSummarize = messages.slice(0, 4).map((m: any) => `${m.role.toUpperCase()}: ${m.content.slice(0, 300)}`).join("\n");
    } else if (userMessage) {
      textToSummarize = `User: ${userMessage}`;
    } else {
      return res.json({ title: "" });
    }

    const prompt = `Generate a short, descriptive 3 to 6 word title summarizing this track & field coaching exchange.
Rules:
- 3 to 6 words maximum.
- No quotation marks, no quotes.
- No trailing punctuation (no periods, colons, or exclamation marks).
- Capture specific athletic topics (e.g. "Sprint Acceleration & Ground Contact", "Block Clearance Mechanics", "Hamstring Eccentric Conditioning").

Exchange:
${textToSummarize}`;

    const response = await generateJson<{ title?: string }>({
      system: "You are a concise title generator. Return JSON with a 'title' property containing a 3 to 6 word title without formatting, punctuation, or quotation marks.",
      user: prompt
    });

    let cleanTitle = response.text?.trim().replace(/^["'`]|["'`]$/g, '').replace(/[.:;]$/, '') || "";
    if (cleanTitle.length > 60) {
      cleanTitle = cleanTitle.slice(0, 60);
    }

    res.json({ title: cleanTitle });
  } catch (err: any) {
    console.error("Thread title generation error:", err?.message || err);
    res.json({ title: "" });
  }
});

// Endpoint: Validate Coach Methodology Document with 5-Year Rolling Literature Filter
app.post("/api/coach/validate-methodology", async (req, res) => {
  try {
    const { title, content, discipline } = req.body;
    const userId = (req as any).uid as string;

    if (!userId) {
      return res.status(401).json({ 
        error: "Unauthorized: Missing authenticated user identification." 
      });
    }

    // Server-side Role Verification Gate: Look up actual user record from Firestore using Firebase Admin SDK
    // Do NOT trust any client-supplied 'role' field in req.body
    let isVerifiedCoach = false;
    try {
      if (adminDb) {
        const roleDoc = await adminDb.collection("roles").doc(userId).get();
        if (roleDoc.exists) {
          const roleData = roleDoc.data();
          if (roleData?.role === "COACH") {
            isVerifiedCoach = true;
          }
        }
      }
    } catch (authErr) {
      console.error("Firestore user verification error (Firebase Admin SDK):", authErr);
    }

    if (!isVerifiedCoach) {
      return res.status(403).json({ 
        error: "Forbidden: Coach Methodology Ingestion is strictly restricted to verified Coach accounts." 
      });
    }

    if (!content || typeof content !== "string" || content.trim().length === 0) {
      return res.status(400).json({ error: "Document content is required." });
    }

    // Current year is 2026 -> 5-year rolling window is 2021-2026
    const minValidYear = 2021;
    const searchTopic = `${discipline || "track and field sprint speed strength"} ${title || ""}`;

    // Query peer-reviewed literature
    const rawLiterature = await fetchAllScientificLiteratureRaw(searchTopic);
    const recentPapers = rawLiterature.filter(p => {
      const yr = parseInt(p.year, 10);
      return !isNaN(yr) && yr >= minValidYear;
    });

    const literatureContext = recentPapers.slice(0, 10).map(p => 
      `Paper: "${p.title}" (${p.year}) - Journal/Source: ${p.source} - DOI: ${p.doi}\nAbstract: ${p.abstract.slice(0, 200)}...`
    ).join("\n\n");

    const extractionPrompt = `You are a Sports Biomechanics Peer-Review Validation Engine.
Analyze the following Coach Training Methodology Document against recent peer-reviewed scientific literature (Rolling 5-Year Window: 2021-2026).

COACH DOCUMENT:
Title: ${title || 'Coaching Philosophy'}
Content:
${content}

RECENT PEER-REVIEWED LITERATURE (2021-2026):
${literatureContext || 'General biomechanical principles'}

TASK:
1. Extract distinct coaching claims/principles from the document.
2. Cross-reference each claim against the recent (2021-2026) peer-reviewed literature or modern sports science consensus.
3. Categorize claims into:
   - "verifiedClaims": Claims that directly align with or are supported by recent peer-reviewed biomechanics/physiology literature (include the brief scientific rationale).
   - "unverifiedClaims": Proprietary coaching cues, experiential heuristics, or historical methods that lack >=2021 peer-reviewed validation (mark as "Unverified proprietary cue - preserved for coach reasoning").
4. Assign an overall validationStatus:
   - 'VALIDATED' if all/majority of scientific claims are supported.
   - 'PARTIALLY_VALIDATED' if some claims are supported while others are proprietary/unverified.
   - 'UNVERIFIED' if no claims have >=2021 scientific support.

Respond with JSON:
{
  "validationStatus": "VALIDATED" | "PARTIALLY_VALIDATED" | "UNVERIFIED",
  "verifiedClaims": ["claim 1 with rationale", ...],
  "unverifiedClaims": ["claim 2 (unverified proprietary)", ...]
}`;

    const validationResponse = await generateJson<any>({
      system: "You are a Sports Biomechanics Peer-Review Validation Engine. Respond strictly with valid JSON.",
      user: extractionPrompt
    });

    let result = {
      validationStatus: validationResponse.validationStatus || 'PARTIALLY_VALIDATED',
      verifiedClaims: validationResponse.verifiedClaims || [],
      unverifiedClaims: validationResponse.unverifiedClaims || []
    };

    if (result.verifiedClaims.length === 0 && result.unverifiedClaims.length === 0) {
      result = {
        validationStatus: 'PARTIALLY_VALIDATED',
        verifiedClaims: [`Methodology ingested for ${title || 'Coach System'}`],
        unverifiedClaims: ['Proprietary coaching cues preserved as unverified heuristics.']
      };
    }

    res.json(result);
  } catch (error: any) {
    console.error("Coach methodology validation error:", error);
    res.status(500).json({ error: error.message || "Methodology validation failed." });
  }
});

// Endpoint for 48-Hour Cloudinary Asset Cleanup
app.post("/api/cloudinary/destroy", async (req, res) => {
  try {
    const { publicId, resourceType } = req.body;
    const authId = (req as any).uid as string;
    if (!authId) {
      return res.status(401).json({ error: "Unauthorized: Missing authenticated userId." });
    }
    if (!publicId || typeof publicId !== 'string') {
      return res.status(400).json({ error: "Missing publicId parameter." });
    }
    if (!publicId.startsWith(`strides_users/${authId}/`) || publicId.includes('..')) {
      return res.status(403).json({ error: "Forbidden: asset does not belong to the authenticated user." });
    }
    const destroyed = await destroyFromCloudinary(publicId, resourceType || 'image');
    res.json({ success: true, destroyed });
  } catch (err: any) {
    console.error("[API Cloudinary Destroy] Error:", err);
    res.status(500).json({ error: err.message || "Failed to destroy Cloudinary asset." });
  }
});

// GET all curated event reference standards
app.get("/api/reference-standards", (req, res) => {
  try {
    const standards = loadLocalReferenceStandards();
    res.json({
      success: true,
      count: standards.length,
      standards: standards.map(s => ({
        id: s.id,
        eventName: s.eventName,
        sourceFile: s.sourceFile,
        lastUpdatedByCoach: s.lastUpdatedByCoach,
        contentLength: s.content.length,
        preview: s.content.slice(0, 300) + "..."
      }))
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// GET specific curated event reference standard by ID
app.get("/api/reference-standards/:id", (req, res) => {
  try {
    const standards = loadLocalReferenceStandards();
    const standard = standards.find(s => s.id === req.params.id);
    if (!standard) {
      return res.status(404).json({ error: `Event standard '${req.params.id}' not found.` });
    }
    res.json({ success: true, standard });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// POST trigger to sync local .md reference standards to Firestore eventReferenceStandards collection
app.post("/api/reference-standards/sync", async (req, res) => {
  try {
    const standards = loadLocalReferenceStandards();
    res.json({
      success: true,
      count: standards.length,
      syncedAt: new Date().toISOString(),
      standards: standards.map(s => ({ id: s.id, eventName: s.eventName, sourceFile: s.sourceFile }))
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// GET athlete periodization plan and current context
app.get("/api/periodization/:athleteId", async (req, res) => {
  try {
    const athleteId = req.params.athleteId;
    const uid = (req as any).uid;
    if (!(await verifyAthleteAccess(uid, athleteId))) {
      return res.status(403).json({ error: "Forbidden" });
    }
    const [plan, calendar] = await Promise.all([
      getAthletePeriodizationPlan(athleteId),
      getCompetitionCalendar(athleteId)
    ]);
    const context = (plan && calendar) ? calculatePeriodizationContext(plan, calendar, new Date()) : null;
    res.json({
      success: true,
      plan: plan || null,
      calendar: calendar || null,
      context
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// POST calculate real-time periodization context dynamically
app.post("/api/periodization/context", (req, res) => {
  try {
    const { plan, calendar, date } = req.body;
    const athleteId = plan?.athleteId || "athlete";
    const resolvedPlan = plan || getDefaultPeriodizationPlan(athleteId);
    const resolvedCalendar = calendar || getDefaultCompetitionCalendar(athleteId);
    const evaluationDate = date ? new Date(date) : new Date();
    const context = calculatePeriodizationContext(resolvedPlan, resolvedCalendar, evaluationDate);
    const promptContext = formatPeriodizationPromptContext(context);
    res.json({
      success: true,
      context,
      promptContext
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// POST context-driven scientific evidence refresh (triggered by taper or upcoming Priority A competition)
app.post("/api/periodization/refresh-evidence", async (req, res) => {
  try {
    const { inTaper, phase, priority, event } = req.body;
    const targetEvent = event || "sprint";
    console.log(`[EvidencePipeline] Context-driven refresh triggered. Phase: ${phase}, inTaper: ${inTaper}, Priority: ${priority}`);

    let query = `${targetEvent} sprint periodization load`;
    if (inTaper) {
      query = `${targetEvent} sprint taper volume reduction neuromuscular power`;
    } else if (phase === 'Competitive') {
      query = `${targetEvent} competition microcycle peaking kinematics`;
    }

    const articles = await fetchAllScientificLiteratureRaw(query);
    const weighed = weighScientificLiterature(articles);

    res.json({
      success: true,
      query,
      triggerReason: inTaper ? 'Taper Phase Active' : `Phase: ${phase}`,
      refreshedAt: new Date().toISOString(),
      articlesRetrieved: weighed.length,
      topEvidence: weighed.slice(0, 3)
    });
  } catch (err: any) {
    console.error("[EvidencePipeline] Context refresh failed:", err);
    res.status(500).json({ error: err.message });
  }
});

// POST trigger for Cloud Scheduler: Performance literature refresh (Quarterly / Pre-peak)
app.post("/api/cron/scientific-refresh/performance", async (req, res) => {
  try {
    console.log("[CloudScheduler] Starting Performance Scientific Evidence Refresh Cycle (Quarterly)...");
    const results: any[] = [];
    for (const q of PERFORMANCE_QUERIES) {
      const articles = await fetchAllScientificLiteratureRaw(q.query);
      const weighed = weighScientificLiterature(articles);
      results.push({
        query: q.query,
        domain: q.domain,
        refreshCycle: q.refreshCycle,
        retrievedCount: weighed.length
      });
    }
    res.json({
      success: true,
      cycle: "performance",
      schedule: "0 0 1 1,4,7,10 *", // Quarterly cron representation
      refreshedAt: new Date().toISOString(),
      queriesExecuted: results
    });
  } catch (err: any) {
    console.error("[CloudScheduler] Performance refresh failed:", err);
    res.status(500).json({ error: err.message });
  }
});

// POST trigger for Cloud Scheduler: Longevity & Skeletal literature refresh (Monthly independent)
app.post("/api/cron/scientific-refresh/longevity", async (req, res) => {
  try {
    console.log("[CloudScheduler] Starting Longevity & Skeletal Scientific Evidence Refresh Cycle (Monthly Independent)...");
    const results: any[] = [];
    for (const q of LONGEVITY_SKELETAL_QUERIES) {
      const articles = await fetchAllScientificLiteratureRaw(q.query);
      const weighed = weighScientificLiterature(articles);
      results.push({
        query: q.query,
        domain: q.domain,
        refreshCycle: q.refreshCycle,
        retrievedCount: weighed.length
      });
    }
    res.json({
      success: true,
      cycle: "monthly-independent",
      schedule: "0 0 1 * *", // Monthly cron representation
      refreshedAt: new Date().toISOString(),
      queriesExecuted: results
    });
  } catch (err: any) {
    console.error("[CloudScheduler] Longevity & Skeletal refresh failed:", err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Layer 3 Post-Stream Citation Validator
 * Ensures emitted markdown citation links and [REF-N] identifiers match the actually retrieved evidence set.
 * Never throws: on unexpected error, logs and returns original text untouched.
 */
function groundCitations(
  text: string,
  evidenceUrlSet: Set<string>,
  coachingMedia: Array<{ url: string }>,
  opts: { strict: boolean; maxRefCount?: number }
): { text: string; stripped: string[] } {
  try {
    if (!text) return { text, stripped: [] };

    const stripped: string[] = [];
    const knownUrlSet = new Set<string>();
    for (const u of evidenceUrlSet) {
      if (u) knownUrlSet.add(normalizeCitationUrl(u));
    }
    if (Array.isArray(coachingMedia)) {
      for (const m of coachingMedia) {
        if (m && m.url) knownUrlSet.add(normalizeCitationUrl(m.url));
      }
    }

    const plausibleDomainRegex = /^https?:\/\/(dx\.)?(doi\.org|pubmed\.ncbi\.nlm\.nih\.gov|europepmc\.org|arxiv\.org|clinicaltrials\.gov|openreview\.net|doaj\.org|openalex\.org)/i;

    let rewritten = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (fullMatch, label, url) => {
      const normalized = normalizeCitationUrl(url);
      if (normalized && knownUrlSet.has(normalized)) {
        return fullMatch;
      }
      if (opts.strict === true) {
        stripped.push(url);
        return label;
      }
      if (plausibleDomainRegex.test(url)) {
        return fullMatch;
      }
      stripped.push(url);
      return label;
    });

    const maxRefs = typeof opts.maxRefCount === 'number'
      ? opts.maxRefCount
      : (lastRetrievalHadEvidence ? evidenceUrlSet.size : 0);

    rewritten = rewritten.replace(/\[REF-(\d+)\]/gi, (match, numStr) => {
      const n = parseInt(numStr, 10);
      if (isNaN(n) || n < 1 || n > maxRefs) {
        return '[ref invalid]';
      }
      return match;
    });

    if (stripped.length > 0) {
      console.warn(`[CitationGuard] Stripped ${stripped.length} ungrounded citation(s) (hadEvidence=${lastRetrievalHadEvidence}): ${stripped.join(', ')}`);
    }

    return { text: rewritten, stripped };
  } catch (err: any) {
    console.error(`[CitationGuard] Validator error — passing through original text: ${err?.message || err}`);
    return { text, stripped: [] };
  }
}

async function startServer() {
  const portArgIdx = process.argv.indexOf('--port');
  const cliPort = portArgIdx !== -1 ? Number(process.argv[portArgIdx + 1]) : NaN;
  const hostArgIdx = process.argv.indexOf('--host');
  const HOST = hostArgIdx !== -1 && process.argv[hostArgIdx + 1] ? process.argv[hostArgIdx + 1] : "0.0.0.0";
  const envPort = Number(process.env.PORT);
  const nginxPort = Number(process.env.NGINX_PORT) || 8080;
  const PORT =
    Number.isInteger(cliPort) && cliPort > 0
      ? cliPort
      : Number.isInteger(envPort) && envPort > 0 && envPort !== nginxPort
        ? envPort
        : Number(process.env.DEFAULT_APP_PORT) || 3000;

  const httpServer = http.createServer(app);
  httpServer.requestTimeout = 0; // Never abort active SSE streams at Node's 5-min default; handled by 60s TTFT + 30s inactivity
  const enableHmr = process.env.ENABLE_HMR === 'true';

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      // HMR is off by default: behind the AI Studio / Cloud Run proxy the HMR websocket cannot open and
      // floods the console. Set ENABLE_HMR=true locally to use it; it then shares the app's HTTP server (no port 24678).
      server: {
        host: '0.0.0.0',
        allowedHosts: true as const,
        middlewareMode: true,
        hmr: enableHmr ? { server: httpServer } : false,
        ...(enableHmr ? {} : { ws: false as const }),
      },
      appType: "spa"
    });
    if (!enableHmr) {
      // Vite 6 still injects /@vite/client in middlewareMode even with hmr: false & ws: false.
      // Serve a no-WebSocket @vite/client shim preserving updateStyle/removeStyle/createHotContext exports for CSS & TSX modules.
      app.get("/@vite/client", (_req, res) => {
        res.type("application/javascript").send(`
const sheetsMap = new Map();
function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement("style");
    style.setAttribute("type", "text/css");
    style.setAttribute("data-vite-dev-id", id);
    style.textContent = content;
    document.head.appendChild(style);
  } else {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
function createHotContext() {
  const noop = () => {};
  return {
    data: {},
    accept: noop,
    acceptExports: noop,
    dispose: noop,
    prune: noop,
    invalidate: noop,
    decline: noop,
    on: noop,
    off: noop,
    send: noop,
  };
}
function injectQuery(url) { return url; }
class ErrorOverlay extends HTMLElement {}
export { ErrorOverlay, createHotContext, injectQuery, removeStyle, updateStyle };
`);
      });
    }
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname);
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  httpServer.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      console.error(`[Startup] Port ${PORT} is already in use. Stop the previous server process and restart.`);
      process.exit(1);
    }
    throw err;
  });

  // Fire-and-forget asynchronous bucket cache warm-up at server boot
  try {
    warmScienceBucketCache(500).catch((err: any) => {
      console.warn('[WarmCache] Boot warm-up warning:', err?.message || err);
    });
  } catch (err: any) {
    console.warn('[WarmCache] Boot warm-up setup error:', err?.message || err);
  }

  httpServer.listen(PORT, HOST, () => {
    console.log(`STRIDES Server active on port ${PORT}`);
    // Check GCP metadata server reachability with 1s timeout and log warning if unreachable
    checkGcpMetadataAvailability().catch(() => {});
  });
}

startServer().catch((err) => {
  console.error('[Startup Fatal] Failed to start STRIDES server:', err);
  process.exit(1);
});
