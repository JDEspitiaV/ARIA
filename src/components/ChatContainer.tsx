import React, { useState, useEffect, useRef, useCallback, memo, lazy, Suspense } from 'react';
import { 
  AlertTriangle, 
  Cpu, 
  Sparkles, 
  X,
  FileText,
  Image as ImageIcon,
  Clock,
  UploadCloud
} from 'lucide-react';
import { 
  AthleteProfile, 
  ChatMessage, 
  AttachedFile, 
  OnboardingGateDecision,
  AthletePeriodizationPlan,
  CompetitionCalendar,
  InferredTrainingContext,
  getTargetEventNames,
  getPrimaryTargetEvent
} from '../types';
import { normalizeTargetEvents } from '../lib/normalizeProfile';
import {
  compressImage,
  dataUrlToFile,
  fileToBase64,
  getBase64ByteSize,
  isImageAlreadyCompressed,
  markImageCompressed
} from '../lib/imageCompression';
import { ChatMessageItem } from './ChatMessageItem';
import { ChatInputBar, ChatInputBarHandle } from './ChatInputBar';
import { 
  getAthleteProfile,
  updateAthleteProfile, 
  saveChatMessage, 
  saveThreadMessage, 
  saveChatThread, 
  getUserPastThreadFacts, 
  uploadChatFiles,
  deleteThreadMessages,
  saveAthletePeriodizationPlan,
  saveCompetitionCalendar,
  requestDriveAccessToken
} from '../lib/firebase';
import { showGoogleDrivePicker } from '../lib/googlePicker';
import { authFetch } from '../lib/authFetch';

const AttachmentTabs = lazy(() =>
  import('./AttachmentTabs').then((m) => ({ default: m.AttachmentTabs }))
);

/**
 * ============================================================================
 * ARCHITECTURAL NOTICE: MONETIZATION ON STANDBY
 * ============================================================================
 * Status: ON STANDBY (Do NOT implement billing flows, paywalls, or mock checkouts).
 * Planned Integration: dLocal GO (Primary) with Paddle (Secondary/Fallback).
 * Explicit Restriction: DO NOT IMPLEMENT STRIPE under any circumstances.
 * Subscription flags in AthleteProfile (e.g. isSubscribed, subscriptionTier)
 * are read-only profile properties and must NOT trigger blocking payment gates.
 * ============================================================================
 */

interface ChatMessageListProps {
  messages: ChatMessage[];
  streamingAssistantId: string | null;
  onSelectInjuryPrompt: (promptText: string) => void;
  onEditMessage: (message: ChatMessage) => void;
  onRegenerateResponse: (message: ChatMessage) => void;
}

const ChatMessageList = memo<ChatMessageListProps>(
  ({
    messages,
    streamingAssistantId,
    onSelectInjuryPrompt,
    onEditMessage,
    onRegenerateResponse
  }) => {
    return (
      <>
        {messages.map((msg, idx) => (
          <ChatMessageItem
            key={msg.id}
            message={msg}
            messageIndex={idx}
            isStreaming={msg.id === streamingAssistantId}
            onSelectInjuryPrompt={onSelectInjuryPrompt}
            onEditMessage={onEditMessage}
            onRegenerateResponse={onRegenerateResponse}
          />
        ))}
      </>
    );
  }
);
ChatMessageList.displayName = 'ChatMessageList';

interface ChatContainerProps {
  athlete: AthleteProfile;
  setAthlete: React.Dispatch<React.SetStateAction<AthleteProfile>>;
  messages: ChatMessage[];
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  activeThreadId?: string | null;
  gateDecision: OnboardingGateDecision;
  periodizationPlan?: AthletePeriodizationPlan | null;
  competitionCalendar?: CompetitionCalendar | null;
  inferredContext?: InferredTrainingContext | null;
  onPeriodizationPlanUpdated?: (newPlan: AthletePeriodizationPlan, newCalendar: CompetitionCalendar) => void;
  onInferredContextUpdated?: (context: InferredTrainingContext) => void;
  onResetInjuries: () => void;
  onThreadTitleUpdated?: (threadId: string, newTitle: string) => void;
  onRequireThread?: (greetingMsgToSave?: ChatMessage) => Promise<string>;
}

export const ChatContainer: React.FC<ChatContainerProps> = ({
  athlete,
  setAthlete,
  messages,
  setMessages,
  activeThreadId,
  gateDecision,
  periodizationPlan,
  competitionCalendar,
  inferredContext,
  onPeriodizationPlanUpdated,
  onInferredContextUpdated,
  onResetInjuries,
  onThreadTitleUpdated,
  onRequireThread
}) => {
  const [attachedFiles, setAttachedFiles] = useState<File[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [attachedDriveFiles, setAttachedDriveFiles] = useState<AttachedFile[]>([]);
  const [isAttachmentPanelOpen, setIsAttachmentPanelOpen] = useState(false);
  const [isOpeningPicker, setIsOpeningPicker] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isPreloading, setIsPreloading] = useState(false);
  const [statusLog, setStatusLog] = useState<string>('');
  const [lastFailedPrompt, setLastFailedPrompt] = useState<string | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [isSlowWarning, setIsSlowWarning] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const chatInputRef = useRef<ChatInputBarHandle>(null);
  const isSendingRef = useRef(false);
  const activeAbortControllerRef = useRef<AbortController | null>(null);
  const streamingAssistantIdRef = useRef<string | null>(null);
  const messagesRef = useRef<ChatMessage[]>(messages);
  messagesRef.current = messages;
  const handleSendMessageRef = useRef<typeof handleSendMessage>(null as any);

  // Clean up any in-flight SSE request when ChatContainer unmounts
  useEffect(() => {
    return () => {
      if (activeAbortControllerRef.current) {
        try {
          activeAbortControllerRef.current.abort(new Error('Component unmounted'));
        } catch {}
        activeAbortControllerRef.current = null;
      }
      isSendingRef.current = false;
    };
  }, []);

  // Timer for tracking active query duration (triggers non-blocking notice at >20s)
  useEffect(() => {
    let interval: any = null;
    if (isLoading) {
      setElapsedSeconds(0);
      interval = setInterval(() => {
        setElapsedSeconds(prev => prev + 1);
      }, 1000);
    } else {
      setElapsedSeconds(0);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [isLoading]);

  // Auto scroll
  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ 
      behavior: isLoading ? 'auto' : 'smooth',
      block: 'end'
    });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, statusLog, isLoading]);

  // Initial System Onboarding / Welcome Message driven strictly by gateDecision from App.tsx
  // CRITICAL: NEVER overwrite existing user messages or active conversation
  useEffect(() => {
    if (!athlete) return;
    if (messages.length > 0) return; // Keep existing conversation intact!

    if (gateDecision.mode === 'partial') {
      // mode 'partial' (hasCoreData: true, hasInjuryHistory: false)
      const content = `### STRIDES HIGH-PERFORMANCE SYSTEM
**Profile & Performance Data Calibrated**

*Declara tu estado físico a continuación o haz clic en **"EDIT INJURIES"** en la barra superior.*`;

      const initialPartialMsg: ChatMessage = {
        id: 'init-partial-1',
        role: 'assistant',
        content,
        timestamp: new Date().toISOString(),
        metadata: {
          isInjuryOnboardingResponse: true
        }
      };
      setMessages([initialPartialMsg]);

    } else if (gateDecision.mode === 'full') {
      // mode 'full' (!hasCoreData) -> full calibration required
      const content = `### STRIDES HIGH-PERFORMANCE SYSTEM
**Calibration Required**

To configure your ARIA integral tactical programming, complete your initial setup:
1. **Biometrics & Discipline Targets** (Anthropometrics, primary events)
2. **Performance Benchmarks** (Current PBs/marks & key 1RMs)
3. **Kinetic History** (Active tissue flags or injury status)

*Use the guided onboarding modal or message directly below.*`;

      const initialFullMsg: ChatMessage = {
        id: 'init-full-1',
        role: 'assistant',
        content,
        timestamp: new Date().toISOString(),
        metadata: {
          isUnsubscribedOnboardingPrompt: true
        }
      };
      setMessages([initialFullMsg]);

    } else {
      // mode 'none' (hasCoreData && hasInjuryHistory both true)
      const eventNames = getTargetEventNames(athlete.targetEvents);
      const targetSummary = eventNames.length > 0
        ? eventNames.join(' / ')
        : 'Track & Field';

      const content = `### STRIDES HIGH-PERFORMANCE SYSTEM
**Entrenador Integral Activo** • ${targetSummary}

La programación táctica del evento, el desarrollo de fuerza y el resguardo estructural están calibrados. ¿Qué sesión, objetivo de microciclo o consulta técnica vamos a abordar hoy?`;

      const initialReadyMsg: ChatMessage = {
        id: 'init-ready-1',
        role: 'assistant',
        content,
        timestamp: new Date().toISOString(),
        metadata: {}
      };
      setMessages([initialReadyMsg]);
    }
  }, [athlete?.id, gateDecision?.mode, messages.length]);

  // Handle Quick Action Pill Clicks with Instant Persistence
  const handleSelectInjuryPrompt = useCallback(async (prompt: string) => {
    // Explicitly update Firestore with reviewed status to ensure persistence
    if (prompt.includes("100% healthy") || prompt.includes("No active injuries") || prompt.includes("100% Saludable")) {
      const updates: Partial<AthleteProfile> = {
        injuryHistory: [],
        activeInjuries: ['None reported (Tissue Ready / Fully Cleared)'],
        kineticDeficiencies: [],
        injuryHistoryReviewed: true,
        onboardingComplete: true
      };
      await updateAthleteProfile(athlete.id, updates);
      setAthlete(prev => ({ ...prev, ...updates }));
    }

    // Call chat API
    handleSendMessageRef.current(prompt);
  }, [athlete.id, setAthlete]);

  // Handle Multi-file selection & Drag-and-Drop with client-side image compression (max 1024x1024, JPEG 0.7)
  const processSelectedFiles = async (selectedList: File[]) => {
    const MAX_FILE_COUNT = 10;
    const MAX_SINGLE_FILE_SIZE = 15 * 1024 * 1024; // 15MB
    const MAX_VIDEO_FILE_SIZE = 20 * 1024 * 1024; // 20MB
    const MAX_COMBINED_SIZE = 50 * 1024 * 1024; // 50MB

    setFileError(null);

    if (attachedFiles.length + selectedList.length > MAX_FILE_COUNT) {
      setFileError(`Puedes subir un máximo de ${MAX_FILE_COUNT} archivos por mensaje.`);
      return;
    }

    const compressedList = await Promise.all(
      selectedList.map(async (file) => {
        const mime = (file.type || '').toLowerCase();
        const isGif = mime === 'image/gif' || /\.gif$/i.test(file.name);
        const isRasterImage =
          !isGif &&
          (mime.startsWith('image/') || /\.(jpe?g|png|webp|bmp|heic|heif|avif)$/i.test(file.name));
        if (!isRasterImage || isImageAlreadyCompressed(file)) {
          return file;
        }
        try {
          const compressedBase64 = await compressImage(file, {
            maxWidth: 1024,
            maxHeight: 1024,
            quality: 0.7
          });
          const compressedFile = dataUrlToFile(compressedBase64, file.name, file.type || 'image/jpeg');
          markImageCompressed(compressedFile);
          return compressedFile;
        } catch (err) {
          console.warn(`[ChatContainer] Image compression failed for "${file.name}", falling back to original file:`, err);
          return file;
        }
      })
    );

    const currentTotalSize = attachedFiles.reduce((acc, f) => acc + f.size, 0);
    let newBatchSize = 0;
    const validFiles: File[] = [];
    const errors: string[] = [];

    for (const f of compressedList) {
      const isVideo = f.type.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/i.test(f.name);
      if (isVideo && f.size > MAX_VIDEO_FILE_SIZE) {
        errors.push(`El video "${f.name}" supera el límite de 20MB. Por favor súbelo a Google Drive y adjunta el enlace usando la pestaña Enlaces (Google Drive).`);
      } else if (!isVideo && f.size > MAX_SINGLE_FILE_SIZE) {
        errors.push(`El archivo "${f.name}" excede el límite individual de 15MB.`);
      } else if (currentTotalSize + newBatchSize + f.size > MAX_COMBINED_SIZE) {
        errors.push(`El tamaño total de adjuntos excede el límite combinado de 50MB.`);
        break;
      } else {
        validFiles.push(f);
        newBatchSize += f.size;
      }
    }

    if (errors.length > 0) {
      setFileError(errors[0]);
    }

    if (validFiles.length > 0) {
      setAttachedFiles(prev => [...prev, ...validFiles]);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      processSelectedFiles(Array.from(e.dataTransfer.files));
    }
  };

  const removeAttachedFile = (index: number) => {
    setAttachedFiles(prev => prev.filter((_, i) => i !== index));
  };

  const removeAttachedDriveFile = (index: number) => {
    setAttachedDriveFiles(prev => prev.filter((_, i) => i !== index));
  };

  const handleAddDriveLink = (url: string, label?: string) => {
    setFileError(null);
    const cleanUrl = url.trim();
    if (!cleanUrl) return;
    const isDrive =
      cleanUrl.includes('drive.google.com') ||
      cleanUrl.includes('docs.google.com') ||
      cleanUrl.includes('googleapis.com');
    const newLink: AttachedFile = {
      url: cleanUrl,
      type: 'text/uri-list',
      name: label?.trim() || cleanUrl,
      isGoogleDrive: isDrive,
      uploadedAt: new Date().toISOString()
    };
    setAttachedDriveFiles(prev => [...prev, newLink]);
  };

  const handleOpenGooglePicker = useCallback(async () => {
    if (isLoading || isUploading || isPreloading || isOpeningPicker) return;
    try {
      setIsOpeningPicker(true);
      setStatusLog('Conectando con Google Drive...');
      const token = await requestDriveAccessToken();
      await showGoogleDrivePicker({
        accessToken: token,
        multiselect: true,
        onPick: (files) => {
          setIsOpeningPicker(false);
          const newDriveAttachments: AttachedFile[] = files.map(df => ({
            url: df.url,
            type: df.mimeType || 'application/vnd.google-apps.document',
            name: df.name,
            size: df.sizeBytes || 0,
            driveFileId: df.id,
            thumbnailUrl: df.thumbnailUrl,
            iconUrl: df.iconUrl,
            embedUrl: df.embedUrl,
            mimeType: df.mimeType,
            isGoogleDrive: true,
            description: df.description,
            uploadedAt: new Date().toISOString()
          }));
          setAttachedDriveFiles(prev => [...prev, ...newDriveAttachments]);
        },
        onCancel: () => {
          setIsOpeningPicker(false);
        }
      });
    } catch (err: any) {
      console.error('Error opening Google Drive picker:', err);
      setIsOpeningPicker(false);
      alert(`No se pudo conectar con Google Drive: ${err?.message || 'Error de autenticación'}`);
    }
  }, [isLoading, isUploading, isPreloading, isOpeningPicker]);

  // Edit message handler: Truncates thread back to edited message and loads into input
  const handleEditMessage = useCallback(async (msg: ChatMessage) => {
    const currentMsgs = messagesRef.current;
    const msgIndex = currentMsgs.findIndex(m => m.id === msg.id);
    if (msgIndex === -1) return;

    // Load message text into input bar without re-rendering message list
    chatInputRef.current?.setText(msg.content);
    chatInputRef.current?.focus();

    // Collect IDs of this message and any subsequent messages to purge from Firestore
    const messagesToPurge = currentMsgs.slice(msgIndex);
    const idsToPurge = messagesToPurge.map(m => m.id);

    // Update local state immediately
    const remainingMessages = currentMsgs.slice(0, msgIndex);
    setMessages(remainingMessages);

    // Delete purged messages from Firestore
    if (activeThreadId && idsToPurge.length > 0) {
      await deleteThreadMessages(athlete.id, activeThreadId, idsToPurge);
    }
  }, [activeThreadId, athlete.id, setMessages]);

  // Regenerate response handler: Removes assistant response and triggers re-generation
  const handleRegenerateResponse = useCallback(async (assistantMsg: ChatMessage) => {
    const currentMsgs = messagesRef.current;
    const assistantIndex = currentMsgs.findIndex(m => m.id === assistantMsg.id);
    if (assistantIndex === -1) return;

    // Find preceding user message
    let precedingUserMsg: ChatMessage | null = null;
    for (let i = assistantIndex - 1; i >= 0; i--) {
      if (currentMsgs[i].role === 'user') {
        precedingUserMsg = currentMsgs[i];
        break;
      }
    }

    if (!precedingUserMsg) return;

    // Remove assistant message and any subsequent messages from state and Firestore
    const messagesToPurge = currentMsgs.slice(assistantIndex);
    const idsToPurge = messagesToPurge.map(m => m.id);

    const remainingMessages = currentMsgs.slice(0, assistantIndex);
    setMessages(remainingMessages);

    if (activeThreadId && idsToPurge.length > 0) {
      await deleteThreadMessages(athlete.id, activeThreadId, idsToPurge);
    }

    // Re-dispatch synthesis for that user prompt without duplicating the existing user message
    handleSendMessageRef.current(precedingUserMsg.content, remainingMessages, { isRegenerate: true });
  }, [activeThreadId, athlete.id, setMessages]);

  // Function to handle user message submission
  async function handleSendMessage(
    textToSend?: string, 
    customBaseMessages?: ChatMessage[],
    options?: { isRegenerate?: boolean; includeAttachments?: boolean }
  ) {
    chatInputRef.current?.stopVoice();
    const isRegenerate = Boolean(options?.isRegenerate);
    const includeAttachments = Boolean(options?.includeAttachments);
    const text = textToSend || '';
    const hasFiles = includeAttachments && (attachedFiles.length > 0 || attachedDriveFiles.length > 0);
    if ((!text.trim() && !hasFiles && !isRegenerate) || isLoading || isUploading || isSendingRef.current) return;

    isSendingRef.current = true;
    setIsLoading(true);

    let currentThreadId = activeThreadId;
    if (!currentThreadId && onRequireThread) {
      // Lazy create thread if it doesn't exist
      const existingGreeting = messages.find(m => m.role === 'assistant');
      currentThreadId = await onRequireThread(existingGreeting);
    }

    let newMessages: ChatMessage[];
    if (isRegenerate) {
      newMessages = customBaseMessages || messages;
    } else {
      let uploadedFiles: AttachedFile[] = [];
      
      if (attachedFiles.length > 0 && includeAttachments) { // Only upload attached local files for new user messages
        setIsUploading(true);
        setStatusLog(`Procesando ${attachedFiles.length} archivo(s)...`);
        try {
          uploadedFiles = await uploadChatFiles(athlete.id, attachedFiles);
        } catch (err: any) {
          console.warn('File upload encountered an issue, fallback to local data URIs:', err);
          uploadedFiles = await Promise.all(
            attachedFiles.map(async (file) => {
              const mime = (file.type || '').toLowerCase();
              const isGif = mime === 'image/gif' || /\.gif$/i.test(file.name);
              const isImage = !isGif && (mime.startsWith('image/') || /\.(jpe?g|png|webp|bmp|heic|heif|avif)$/i.test(file.name));
              let base64Data = '';
              let resolvedType = file.type || 'application/octet-stream';
              let resolvedName = file.name;
              let resolvedSize = file.size;

              if (isImage) {
                try {
                  base64Data = await compressImage(file, {
                    maxWidth: 1024,
                    maxHeight: 1024,
                    quality: 0.7
                  });
                  const mimeMatch = base64Data.match(/^data:([^;]+);base64,/);
                  if (mimeMatch?.[1]) resolvedType = mimeMatch[1];
                  if (resolvedType === 'image/jpeg' && !/\.jpe?g$/i.test(resolvedName)) {
                    resolvedName = `${resolvedName.replace(/\.[^.]+$/, '') || 'image'}.jpg`;
                  }
                  const byteSize = getBase64ByteSize(base64Data);
                  if (byteSize > 0) resolvedSize = byteSize;
                } catch (compressErr) {
                  console.warn(`[ChatContainer] Image compression fallback failed for "${file.name}", reading original Base64:`, compressErr);
                  base64Data = await fileToBase64(file).catch(() => '');
                }
              } else {
                base64Data = await fileToBase64(file).catch(() => '');
              }

              return {
                url: base64Data,
                name: resolvedName,
                type: resolvedType,
                size: resolvedSize,
                uploadedAt: new Date().toISOString()
              };
            })
          );
        }
        setIsUploading(false);
      }

      if (attachedDriveFiles.length > 0 && includeAttachments) {
        uploadedFiles = [...uploadedFiles, ...attachedDriveFiles];
      }

      const fileSummary = uploadedFiles.map(f => f.name).join(', ');
      const userMsg: ChatMessage = {
        id: `user-${Date.now()}`,
        role: 'user',
        content: text || (fileSummary ? `[Attached Files: ${fileSummary}]` : ''),
        timestamp: new Date().toISOString(),
        ...(uploadedFiles.length > 0 && {
          files: uploadedFiles,
          // Legacy single-file fields for backward compatibility
          fileUrl: uploadedFiles[0].url,
          fileType: uploadedFiles[0].type,
          fileName: uploadedFiles[0].name
        })
      };

      const baseList = customBaseMessages || messages;
      newMessages = [...baseList, userMsg];
      setMessages(newMessages);

      if (includeAttachments) {
        setAttachedFiles([]);
        setAttachedDriveFiles([]);
        setIsAttachmentPanelOpen(false);
      }

      // Save user message to Firebase Firestore
      saveChatMessage(athlete.id, userMsg);
      if (currentThreadId) {
        await saveThreadMessage(athlete.id, currentThreadId, userMsg);
      }
    }

    // Step-by-step telemetry status logs
    let streamingAssistantId: string | null = null;
    const requestStartTime = Date.now();
    const abortController = new AbortController();
    activeAbortControllerRef.current = abortController;

    // 60-second Time-To-First-Token (TTFT) + 30-second inter-chunk Inactivity Timeout (no 120s hard cap on active streams)
    const TTFT_TIMEOUT_MS = 60000;
    const INACTIVITY_TIMEOUT_MS = 30000;
    let hasReceivedFirstContentChunk = false;

    let inactivityTimerId: ReturnType<typeof setTimeout> | null = null;
    const clearInactivityTimer = () => {
      if (inactivityTimerId) {
        clearTimeout(inactivityTimerId);
        inactivityTimerId = null;
      }
    };
    const resetInactivityTimer = () => {
      clearInactivityTimer();
      inactivityTimerId = setTimeout(() => {
        try {
          abortController.abort(new Error('TIMEOUT_INACTIVITY_30S'));
        } catch {}
      }, INACTIVITY_TIMEOUT_MS);
    };

    // Wait up to 60s for initial response / first SSE packet, then reset on every packet
    let ttftTimerId: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      if (!hasReceivedFirstContentChunk) {
        try {
          abortController.abort(new Error('TIMEOUT_TTFT_60S'));
        } catch {}
      }
    }, TTFT_TIMEOUT_MS);
    const clearTtftTimer = () => {
      if (ttftTimerId) {
        clearTimeout(ttftTimerId);
        ttftTimerId = null;
      }
    };

    // 25-second client-side watchdog timer: alerts athlete if no first chunk arrives
    const WATCHDOG_MS = 25000;
    let watchdogTimer: any = setTimeout(() => {
      setIsSlowWarning(true);
      setStatusLog('Esto está tardando más de lo normal...');
    }, WATCHDOG_MS);

    try {
      setStatusLog('Consultando perfil del atleta...');
      
      // Ensure athlete profile is fresh from Firestore on the authenticated client before dispatch
      let profileToSend = athlete;
      try {
        const freshProfile = await getAthleteProfile(athlete.id);
        if (freshProfile) {
          profileToSend = freshProfile;
          setAthlete(freshProfile);
        }
      } catch (profileErr) {
        console.warn('Could not refresh profile from Firestore on client:', profileErr);
      }

      // Retrieve past thread key facts for cross-session continuity
      const pastFacts = await getUserPastThreadFacts(athlete.id, currentThreadId || undefined);

      setStatusLog('Analizando evidencia biomecánica y metodológica...');
      setStatusLog('Sintetizando prescripción táctica y salud estructural...');

      // Call Express server-side backend API route `/api/chat` with AbortController signal
      const res = await authFetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abortController.signal,
        body: JSON.stringify({
          messages: newMessages.map((m, idx) => {
            const isLatestTurn = idx === newMessages.length - 1;
            const sanitizedFiles = Array.isArray(m.files)
              ? m.files.map((f) => {
                  const isDataUri = typeof f.url === 'string' && f.url.startsWith('data:');
                  if (isLatestTurn) {
                    return {
                      url: f.url,
                      name: f.name,
                      type: f.type,
                      size: f.size,
                      isGoogleDrive: f.isGoogleDrive,
                      driveFileId: f.driveFileId,
                      description: f.description
                    };
                  }
                  // Older historical messages: strip multi-MB data URIs & base64Data to prevent RAM & payload bloat
                  return {
                    url: isDataUri ? '' : f.url,
                    name: f.name,
                    type: f.type,
                    size: f.size,
                    isGoogleDrive: f.isGoogleDrive,
                    driveFileId: f.driveFileId
                  };
                })
              : undefined;
            const keepFileUrl =
              m.fileUrl && (isLatestTurn || !m.fileUrl.startsWith('data:'))
                ? m.fileUrl
                : undefined;
            return {
              role: m.role,
              content: m.content,
              files: sanitizedFiles,
              ...(keepFileUrl && { fileUrl: keepFileUrl, fileType: m.fileType, fileName: m.fileName })
            };
          }),
          athleteId: athlete.id,
          activeThreadId: currentThreadId || undefined,
          athleteProfile: profileToSend,
          videoAnalyses: profileToSend.videoAnalyses || athlete.videoAnalyses,
          pastThreadFacts: pastFacts,
          periodizationPlan: periodizationPlan || undefined,
          competitionCalendar: competitionCalendar || undefined,
          inferredTrainingContext: profileToSend.inferredTrainingContext || athlete.inferredTrainingContext || inferredContext || undefined
        })
      });

      if (!res.ok) {
        let errDetails = `HTTP ${res.status}`;
        try {
          const errData = await res.json();
          if (errData?.error) errDetails = errData.error;
        } catch {}
        throw new Error(errDetails);
      }

      setLastFailedPrompt(null);

      // Create streaming placeholder assistant message
      streamingAssistantId = `assistant-${Date.now()}`;
      streamingAssistantIdRef.current = streamingAssistantId;
      let accumulatedContent = '';
      let functionCallPayload: any = null;

      // Add empty assistant message to thread immediately so chunks render character-by-character
      const initialAssistantMsg: ChatMessage = {
        id: streamingAssistantId,
        role: 'assistant',
        content: '',
        timestamp: new Date().toISOString()
      };
      setMessages(prev => [...prev, initialAssistantMsg]);

      // Read SSE stream
      const reader = res.body?.getReader();
      const decoder = new TextDecoder('utf-8');

      if (reader) {
        // Headers received; start 30s inactivity watchdog (reset on every chunk or heartbeat ping)
        resetInactivityTimer();
        let buffer = '';
        let pendingBuffer = '';
        let flushTimer: NodeJS.Timeout | null = null;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          resetInactivityTimer();

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          // Keep last incomplete line in buffer
          buffer = lines.pop() || '';

          for (const line of lines) {
            const trimmed = line.trim();
            if (trimmed.startsWith('data: ')) {
              try {
                const eventData = JSON.parse(trimmed.slice(6));
                if (eventData.type === 'chunk' && typeof eventData.text === 'string') {
                  if (!hasReceivedFirstContentChunk) {
                    hasReceivedFirstContentChunk = true;
                    clearTtftTimer();
                  }
                  // Cancel watchdog on first received chunk
                  if (watchdogTimer) {
                    clearTimeout(watchdogTimer);
                    watchdogTimer = null;
                  }
                  setIsSlowWarning(false);

                  accumulatedContent += eventData.text;
                  pendingBuffer = accumulatedContent;
                  if (!flushTimer) {
                    flushTimer = setTimeout(() => {
                      flushTimer = null;
                      setMessages(prev => 
                        prev.map(m => m.id === streamingAssistantId ? { ...m, content: pendingBuffer } : m)
                      );
                    }, 50);
                  }
                } else if (typeof eventData.text === 'string' && !eventData.type) {
                  // Standard SSE text payload fallback
                  if (!hasReceivedFirstContentChunk) {
                    hasReceivedFirstContentChunk = true;
                    clearTtftTimer();
                  }
                  if (watchdogTimer) {
                    clearTimeout(watchdogTimer);
                    watchdogTimer = null;
                  }
                  setIsSlowWarning(false);

                  accumulatedContent += eventData.text;
                  pendingBuffer = accumulatedContent;
                  if (!flushTimer) {
                    flushTimer = setTimeout(() => {
                      flushTimer = null;
                      setMessages(prev => 
                        prev.map(m => m.id === streamingAssistantId ? { ...m, content: pendingBuffer } : m)
                      );
                    }, 50);
                  }
                } else if (eventData.type === 'heartbeat') {
                  clearTtftTimer();
                } else if (eventData.type === 'done') {
                  hasReceivedFirstContentChunk = true;
                  clearTtftTimer();
                  clearInactivityTimer();
                  if (flushTimer) {
                    clearTimeout(flushTimer);
                    flushTimer = null;
                  }
                  if (eventData.text && !accumulatedContent) {
                    accumulatedContent = eventData.text;
                  }
                  setMessages(prev => 
                    prev.map(m => m.id === streamingAssistantId ? { ...m, content: accumulatedContent } : m)
                  );
                  if (eventData.functionCall) {
                    functionCallPayload = eventData.functionCall;
                  }
                } else if (eventData.type === 'error') {
                  hasReceivedFirstContentChunk = true;
                  clearTtftTimer();
                  clearInactivityTimer();
                  const errorToThrow: any = new Error(eventData.error || 'Streaming error');
                  if (eventData.isTimeout) {
                    errorToThrow.isTimeout = true;
                  }
                  throw errorToThrow;
                }
              } catch (parseErr: any) {
                if (parseErr.message && !parseErr.message.includes('JSON')) {
                  throw parseErr;
                }
              }
            }
          }
        }
        clearInactivityTimer();
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
          setMessages(prev => 
            prev.map(m => m.id === streamingAssistantId ? { ...m, content: pendingBuffer } : m)
          );
        }
      }

      // Stage 6: Response Rendered Logging
      console.log(`[ARIA Stage 6: Response Rendered] Accumulated characters: ${accumulatedContent.length}, Function call executed: ${functionCallPayload ? functionCallPayload.name : 'none'}`);

      // If nothing was accumulated and no function call, trigger honest error state
      if (!accumulatedContent && !functionCallPayload) {
        throw new Error("Analysis failed — received empty response from AI model. Please try again.");
      }

      // Optimistic UI updates based on structured function call
      if (functionCallPayload && functionCallPayload.name === 'updateAthleteData') {
        const args = functionCallPayload.arguments || {};
        
        const updates: Partial<AthleteProfile> = {};
        if (args.personalBests) updates.personalBests = { ...athlete.personalBests, ...args.personalBests };
        if (args.personalBestDetails) updates.personalBestDetails = { ...athlete.personalBestDetails, ...args.personalBestDetails };
        if (typeof args.yearsOfExperience === 'number' && args.yearsOfExperience >= 0) {
          updates.yearsOfExperience = Math.round(args.yearsOfExperience);
        }
        if (args.activeInjuries) updates.activeInjuries = args.activeInjuries;
        if (args.kineticDeficiencies) updates.kineticDeficiencies = args.kineticDeficiencies;
        if (args.targetEvents) updates.targetEvents = normalizeTargetEvents(args.targetEvents).events;
        if (args.injuryReports) updates.injuryHistory = args.injuryReports;
        
        updates.onboardingComplete = true;
        updates.injuryHistoryReviewed = true;

        setStatusLog('Sincronizando telemetría del atleta...');
        await updateAthleteProfile(athlete.id, updates);
        setAthlete(prev => ({ ...prev, ...updates }));
      } else if (functionCallPayload && functionCallPayload.name === 'updatePeriodizationPlan') {
        const args = functionCallPayload.arguments || {};
        setStatusLog('Sincronizando plan de periodización...');

        let newPlan = periodizationPlan;
        let newCal = competitionCalendar;

        if (args.macrocycle || args.mesocycles || args.season) {
          newPlan = {
            athleteId: athlete.id,
            season: args.season || periodizationPlan?.season || '2026',
            createdBy: 'coach',
            lastUpdated: new Date().toISOString(),
            macrocycle: args.macrocycle || periodizationPlan?.macrocycle || {
              startDate: '2026-01-06',
              endDate: '2026-11-15',
              goal: 'Juegos Nacionales / Selección'
            },
            mesocycles: args.mesocycles || periodizationPlan?.mesocycles || []
          };
          await saveAthletePeriodizationPlan(athlete.id, newPlan);
        }

        if (args.competitions) {
          newCal = {
            athleteId: athlete.id,
            competitions: args.competitions
          };
          await saveCompetitionCalendar(athlete.id, newCal);
        }

        if (onPeriodizationPlanUpdated && newPlan && newCal) {
          onPeriodizationPlanUpdated(newPlan, newCal);
        }
      } else if (functionCallPayload && functionCallPayload.name === 'updateInferredTrainingContext') {
        const args = functionCallPayload.arguments || {};
        setStatusLog('Actualizando contexto de entrenamiento...');
        const updatedInferred: InferredTrainingContext = {
          athleteId: athlete.id,
          currentPhase: args.currentPhase || 'GPP',
          proximityToCompetition: args.proximityToCompetition || 'Sin especificar',
          nextCompetition: args.nextCompetition,
          notes: args.notes || '',
          lastUpdated: args.lastUpdated || new Date().toISOString()
        };
        // Update local state (Firestore writes for inferredContext are restricted to backend only)
        setAthlete(prev => ({
          ...prev,
          inferredTrainingContext: updatedInferred
        }));
        if (onInferredContextUpdated) {
          onInferredContextUpdated(updatedInferred);
        }
      } else if (functionCallPayload && functionCallPayload.name === 'updateClinicalAndGeneticProfile') {
        const args = functionCallPayload.arguments || {};
        setStatusLog('Sincronizando perfil clínico y genético...');
        const updates: Partial<AthleteProfile> = {};
        if (args.clinicalHistory && Array.isArray(args.clinicalHistory)) {
          updates.clinicalHistory = [
            ...(athlete.clinicalHistory || []),
            ...args.clinicalHistory
          ];
        }
        if (args.geneticPredispositions && Array.isArray(args.geneticPredispositions)) {
          updates.geneticPredispositions = [
            ...(athlete.geneticPredispositions || []),
            ...args.geneticPredispositions
          ];
        }
        if (Object.keys(updates).length > 0) {
          await updateAthleteProfile(athlete.id, updates);
          setAthlete(prev => ({ ...prev, ...updates }));
        }
      } else if (functionCallPayload && functionCallPayload.name === 'updateFemaleHealth') {
        const args = functionCallPayload.arguments || {};
        if (args.femaleHealth) {
          setStatusLog('Guardando salud femenina (opt-in)...');
          try {
            await updateAthleteProfile(athlete.id, { femaleHealth: args.femaleHealth });
            setAthlete(prev => prev ? ({ ...prev, femaleHealth: args.femaleHealth }) : prev);
          } catch (fhErr: any) {
            console.warn('Error saving femaleHealth from ARIA tool:', fhErr);
            setStatusLog(`Error al guardar salud femenina: ${fhErr?.message || 'Error de red'}`);
          }
        }
      }

      const finalAssistantMsg: ChatMessage = {
        id: streamingAssistantId,
        role: 'assistant',
        content: accumulatedContent,
        timestamp: new Date().toISOString()
      };

      const updatedChat = [...newMessages, finalAssistantMsg];
      saveChatMessage(athlete.id, finalAssistantMsg);
      if (currentThreadId) {
        await saveThreadMessage(athlete.id, currentThreadId, finalAssistantMsg);

        // Auto-generate concise 3-6 word title for this new thread after first exchange
        if (updatedChat.length <= 3) {
          authFetch('/api/thread/generate-title', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              userMessage: text,
              assistantResponse: finalAssistantMsg.content,
              messages: updatedChat
            })
          })
          .then(r => r.json())
          .then(titleData => {
            if (titleData.title && typeof titleData.title === 'string' && titleData.title.trim().length > 0) {
              const cleanTitle = titleData.title.trim();
              saveChatThread(athlete.id, {
                id: currentThreadId,
                title: cleanTitle
              });
              if (onThreadTitleUpdated) {
                onThreadTitleUpdated(currentThreadId, cleanTitle);
              }
            }
          })
          .catch(err => {
            console.warn('Auto title generation failed, preserving default title:', err);
          });
        }

        // Periodically summarize key facts asynchronously for cross-session continuity
        if (updatedChat.length >= 2 && updatedChat.length % 2 === 0) {
          authFetch('/api/thread/summarize', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ messages: updatedChat })
          })
          .then(r => r.json())
          .then(summaryData => {
            if (summaryData.summary) {
              saveChatThread(athlete.id, {
                id: currentThreadId,
                keyFactSummary: summaryData.summary
              });
            }
          })
          .catch(() => {});
        }
      }

    } catch (err: any) {
      console.error('[ARIA Stage 6: FAILED] Error during chat processing:', err);
      setLastFailedPrompt(text);

      const isTimeout = Boolean(
        err?.isTimeout || 
        err?.name === 'AbortError' || 
        err?.message === 'TIMEOUT_60S' || 
        err?.message === 'TIMEOUT_TTFT_60S' || 
        err?.message === 'TIMEOUT_INACTIVITY_30S' || 
        abortController.signal.aborted ||
        (err?.message && (
          err.message.toLowerCase().includes('timeout') ||
          err.message.toLowerCase().includes('tardó') ||
          err.message.toLowerCase().includes('tiempo máximo')
        ))
      );

      // Clean up incomplete or empty streaming message placeholder safely
      setMessages(prev => prev.filter(m => m.id !== streamingAssistantId || (Boolean(m.content) && typeof m.content === 'string' && m.content.trim().length > 0)));
      
      const safeErrorDetail = typeof err?.message === 'string' && err.message.trim().length > 0
        ? err.message.trim()
        : 'Server connection error';

      const errorMsg: ChatMessage = {
        id: `err-${Date.now()}`,
        role: 'assistant',
        content: isTimeout
          ? `### ⏱️ La solicitud tardó demasiado, intenta de nuevo\n\nEl servidor superó el tiempo máximo de espera sin completar la respuesta.\n\n*Hacé clic en **"Reintentar consulta"** para volver a intentarlo.*`
          : `### ❌ Analysis failed — please try again\n\n**Error details**: \`${safeErrorDetail}\`\n\n*Click **"Retry Query"** below to re-submit your message.*`,
        timestamp: new Date().toISOString()
      };
      setMessages(prev => [...prev, errorMsg]);
    } finally {
      streamingAssistantIdRef.current = null;
      clearTtftTimer();
      clearInactivityTimer();
      if (watchdogTimer) clearTimeout(watchdogTimer);
      activeAbortControllerRef.current = null;
      setIsSlowWarning(false);
      setIsLoading(false);
      setIsUploading(false);
      isSendingRef.current = false;
      setStatusLog('');
    }
  }

  handleSendMessageRef.current = handleSendMessage;

  const handleToggleAttachmentPanel = useCallback(() => {
    setIsAttachmentPanelOpen((prev) => !prev);
  }, []);

  const handleInputSend = useCallback((text: string) => {
    handleSendMessageRef.current(text, undefined, { includeAttachments: true });
  }, []);

  return (
    <div 
      className="flex flex-col flex-1 min-h-0 md:h-[calc(100dvh-65px)] max-w-5xl mx-auto w-full px-2 sm:px-4 py-3 font-sans relative"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Drag and Drop Visual Highlight Overlay */}
      {isDragging && (
        <div className="absolute inset-0 z-50 bg-zinc-950/90 backdrop-blur-xs border-2 border-dashed border-emerald-500 rounded-2xl flex flex-col items-center justify-center p-6 text-center animate-fadeIn pointer-events-none">
          <UploadCloud className="w-14 h-14 text-emerald-400 mb-3 animate-bounce" />
          <p className="text-xl font-bold text-zinc-100 font-mono">Arrastrá tus archivos acá</p>
          <p className="text-sm text-zinc-300 mt-1 max-w-md">
            Hasta 10 archivos (imágenes, videos cinemáticos, PDFs de analíticas, resonancias o laboratorios)
          </p>
          <div className="mt-3 px-3 py-1 bg-emerald-950/70 border border-emerald-500/40 rounded-full text-emerald-300 text-xs font-mono">
            {attachedFiles.length}/10 archivos actualmente adjuntos
          </div>
        </div>
      )}

      {/* Messages Thread Window */}
      <div className="flex-1 overflow-y-auto space-y-4 pr-1 scrollbar-thin scrollbar-thumb-zinc-800">
        <ChatMessageList
          messages={messages}
          streamingAssistantId={streamingAssistantIdRef.current}
          onSelectInjuryPrompt={handleSelectInjuryPrompt}
          onEditMessage={handleEditMessage}
          onRegenerateResponse={handleRegenerateResponse}
        />

        {/* Preloading Progress Log */}
        {isPreloading && !isLoading && (
          <div className="p-4 rounded-xl bg-zinc-900 border border-purple-500/30 flex items-center gap-3 text-purple-400 font-mono text-xs sm:text-sm animate-pulse">
            <Sparkles className="w-5 h-5 text-purple-400 animate-spin" />
            <div>
              <p className="font-bold text-purple-300">PRIMING STRIDES CONTEXT ENGINE...</p>
              <p className="text-zinc-400 text-xs">Pre-loading biometric and scientific context...</p>
            </div>
          </div>
        )}

        {/* Loading Progress Log */}
        {(isLoading || isUploading) && (
          <div className="space-y-2">
            <div className="p-4 rounded-xl bg-zinc-900 border border-emerald-500/30 flex items-center gap-3 text-emerald-400 font-mono text-xs sm:text-sm animate-pulse">
              <Cpu className="w-5 h-5 text-emerald-400 animate-spin" />
              <div>
                <p className="font-bold text-emerald-300">ARIA COMPUTING INTEGRAL ANALYSIS... ({elapsedSeconds}s)</p>
                <p className="text-zinc-400 text-xs">{statusLog || 'Processing tactical mechanics & multi-source evidence...'}</p>
              </div>
            </div>

            {/* 15s Watchdog Warning for first chunk delay */}
            {isSlowWarning && (
              <div className="p-3 rounded-lg bg-amber-950/60 border border-amber-500/70 flex items-center gap-3 text-amber-300 text-xs font-mono animate-fadeIn">
                <Clock className="w-4 h-4 text-amber-400 shrink-0 animate-spin" />
                <div>
                  <span className="font-bold text-amber-200">Esto está tardando más de lo normal...</span>
                  <span className="text-amber-300/90 ml-1">
                    Conectando con el modelo y consolidando la prescripción. Aguarda unos segundos más.
                  </span>
                </div>
              </div>
            )}

            {/* Non-Blocking Time Warning for queries taking > 20s */}
            {elapsedSeconds >= 20 && !isSlowWarning && (
              <div className="p-3 rounded-lg bg-cyan-950/40 border border-cyan-700/60 flex items-center gap-3 text-cyan-300 text-xs font-mono animate-fadeIn">
                <Clock className="w-4 h-4 text-cyan-400 shrink-0 animate-spin" />
                <div>
                  <span className="font-bold text-cyan-200">🔬 Multi-Source Evidence Retrieval in Progress:</span>
                  <span className="text-cyan-300/90 ml-1">
                    Analizando literatura biomecánica (PubMed/Crossref), doctrina de entrenadores y bases cinemáticas. La respuesta se completará en breve.
                  </span>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Retry Banner on Error */}
        {lastFailedPrompt && !isLoading && (
          <div className="p-3 rounded-lg bg-rose-950/40 border border-rose-800/60 flex items-center justify-between gap-3 text-rose-300 text-xs font-mono">
            <div className="truncate">
              <span className="font-bold text-rose-400">Consulta no completada:</span> "{lastFailedPrompt}"
            </div>
            <button
              onClick={() => {
                const promptToRetry = lastFailedPrompt;
                setLastFailedPrompt(null);
                handleSendMessage(promptToRetry);
              }}
              className="px-3 py-1.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs whitespace-nowrap transition shadow-xs flex items-center gap-1.5 cursor-pointer"
            >
              <span>Reintentar consulta</span>
              <span>⟳</span>
            </button>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Quick Prompt Suggestions */}
      <div className="mt-2 mb-1 flex items-center gap-2 overflow-x-auto py-1 scrollbar-none text-xs font-mono">
        <span className="text-zinc-500 text-[10px] uppercase font-bold shrink-0">Tactical Prompts:</span>
        <button
          onClick={() => {
            const eventNames = getTargetEventNames(athlete.targetEvents);
            const prompt = `Calculate 7-day microcycle peaking taper for my target events (${eventNames.join(', ') || 'sprints'}), factoring in current kinetic strain.`;
            handleSendMessage(prompt);
          }}
          className="px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 hover:text-emerald-400 shrink-0 text-xs"
        >
          ⚡ Peaking Taper Microcycle
        </button>
        <button
          onClick={() => {
            const prompt = `Prescribe an integrated RFD gym session with cross-disciplinary transfer (weightlifting & gymnastics SSC) for tendon stiffness and structural health.`;
            handleSendMessage(prompt);
          }}
          className="px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 hover:text-cyan-400 shrink-0 text-xs"
        >
          🏋️ RFD & Cross-Disciplinary Gym
        </button>
        <button
          onClick={() => {
            const prompt = `Analyze biomechanical ground contact time and deceleration phase mechanics for ${getPrimaryTargetEvent(athlete.targetEvents) || '100m'}.`;
            handleSendMessage(prompt);
          }}
          className="px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 hover:text-amber-400 shrink-0 text-xs"
        >
          🔬 Biomechanical Kinematics
        </button>
      </div>

      {/* Multi-file Staged Preview Chips (Local Files & Google Drive Files) */}
      {(attachedFiles.length > 0 || attachedDriveFiles.length > 0) && (
        <div className="mb-2 p-2 bg-zinc-900 border border-zinc-800 rounded-lg flex flex-wrap gap-2 text-xs font-mono text-zinc-300">
          {/* Local files */}
          {attachedFiles.map((file, idx) => {
            const isImage = file.type.startsWith('image/');
            const formattedSize = file.size < 1024 * 1024 
              ? `${(file.size / 1024).toFixed(0)} KB` 
              : `${(file.size / (1024 * 1024)).toFixed(1)} MB`;
            return (
              <div 
                key={`local-${idx}`}
                className="flex items-center gap-1.5 px-2.5 py-1 bg-zinc-800 border border-zinc-700/80 rounded-md text-xs"
              >
                {isImage ? (
                  <ImageIcon className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                ) : (
                  <FileText className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                )}
                <span className="truncate max-w-[140px] sm:max-w-[200px] text-zinc-200">{file.name}</span>
                <span className="text-[10px] text-zinc-500">({formattedSize})</span>
                <button 
                  onClick={() => removeAttachedFile(idx)} 
                  className="ml-1 text-zinc-500 hover:text-rose-400 transition-colors cursor-pointer"
                  title="Eliminar archivo"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}

          {/* Google Drive files */}
          {attachedDriveFiles.map((file, idx) => {
            return (
              <div 
                key={`drive-${idx}`}
                className="flex items-center gap-2 px-2.5 py-1 bg-blue-950/40 border border-blue-600/40 rounded-md text-xs"
              >
                {file.thumbnailUrl ? (
                  <img
                    src={file.thumbnailUrl}
                    alt={file.name}
                    className="w-4 h-4 rounded object-cover shrink-0"
                    onError={(e) => {
                      (e.target as HTMLElement).style.display = 'none';
                    }}
                  />
                ) : (
                  <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none">
                    <path d="M8.27 4.5l5.5 9.5-2.75 4.75L5.52 9.25 8.27 4.5z" fill="#4285F4"/>
                    <path d="M15.73 4.5h5.5l-5.5 9.5h-5.5l5.5-9.5z" fill="#FBBC05"/>
                    <path d="M2.75 18.75l2.77-4.75h11l-2.77 4.75H2.75z" fill="#34A853"/>
                  </svg>
                )}
                <span className="text-[10px] font-bold text-blue-400 uppercase tracking-wider">Drive</span>
                <span className="truncate max-w-[140px] sm:max-w-[200px] text-zinc-200">{file.name}</span>
                <button 
                  onClick={() => removeAttachedDriveFile(idx)} 
                  className="ml-1 text-zinc-500 hover:text-rose-400 transition-colors cursor-pointer"
                  title="Eliminar archivo de Drive"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}

          <div className="text-[11px] text-zinc-500 self-center ml-auto">
            {attachedFiles.length + attachedDriveFiles.length}/10 archivos
          </div>
        </div>
      )}

      {/* File validation error banner */}
      {fileError && (
        <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-rose-950/60 border border-rose-500/40 rounded-lg text-xs text-rose-200 mb-1.5 font-mono">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
            <span className="text-[11px]">{fileError}</span>
          </div>
          <button
            type="button"
            onClick={() => setFileError(null)}
            className="text-rose-400 hover:text-rose-200 shrink-0"
            title="Cerrar aviso"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Organized Multi-file Attachment Tabs Panel */}
      {isAttachmentPanelOpen && (
        <Suspense fallback={null}>
          <AttachmentTabs
            files={attachedFiles}
            driveFiles={attachedDriveFiles}
            onAddFiles={processSelectedFiles}
            onRemoveFile={removeAttachedFile}
            onAddDriveLink={handleAddDriveLink}
            onRemoveDriveFile={removeAttachedDriveFile}
            onOpenGooglePicker={handleOpenGooglePicker}
            isOpeningPicker={isOpeningPicker}
            isDisabled={isLoading || isUploading || isPreloading}
            onClose={() => setIsAttachmentPanelOpen(false)}
          />
        </Suspense>
      )}

      <ChatInputBar
        ref={chatInputRef}
        disabled={isLoading || isUploading || isPreloading}
        hasAttachments={attachedFiles.length > 0 || attachedDriveFiles.length > 0}
        attachmentCount={attachedFiles.length + attachedDriveFiles.length}
        isAttachmentPanelOpen={isAttachmentPanelOpen}
        isOpeningPicker={isOpeningPicker}
        onToggleAttachmentPanel={handleToggleAttachmentPanel}
        onOpenGooglePicker={handleOpenGooglePicker}
        onSend={handleInputSend}
      />
    </div>
  );
};

