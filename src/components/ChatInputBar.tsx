import React, {
  useState,
  useEffect,
  useRef,
  forwardRef,
  useImperativeHandle,
  memo
} from 'react';
import {
  Send,
  AlertTriangle,
  Paperclip,
  Mic,
  MicOff,
  Volume2
} from 'lucide-react';

interface VoiceVisualizerProps {
  bars: number[];
  volume: number;
}

const VoiceVisualizer = memo<VoiceVisualizerProps>(({ bars, volume }) => {
  return (
    <div className="flex items-center gap-[3px] h-5 px-0.5" aria-hidden="true">
      {bars.map((bar, idx) => {
        const isActiveLevel = volume > 5;
        const barHeight = isActiveLevel
          ? Math.max(4, Math.round((bar / 100) * 18))
          : 4;
        return (
          <span
            key={idx}
            className="w-1 rounded-full transition-all duration-75"
            style={{
              height: `${barHeight}px`,
              backgroundColor:
                volume > 50
                  ? '#34d399'
                  : volume > 15
                    ? '#10b981'
                    : '#065f46',
              boxShadow:
                volume > 15 ? '0 0 6px rgba(52,211,153,0.6)' : 'none',
            }}
          />
        );
      })}
    </div>
  );
});
VoiceVisualizer.displayName = 'VoiceVisualizer';

export interface ChatInputBarHandle {
  setText: (value: string) => void;
  focus: () => void;
  stopVoice: () => void;
}

interface ChatInputBarProps {
  disabled: boolean;
  hasAttachments: boolean;
  attachmentCount: number;
  isAttachmentPanelOpen: boolean;
  isOpeningPicker: boolean;
  onToggleAttachmentPanel: () => void;
  onOpenGooglePicker: () => void;
  onSend: (text: string) => void;
}

export const ChatInputBar = memo(
  forwardRef<ChatInputBarHandle, ChatInputBarProps>(
    (
      {
        disabled,
        hasAttachments,
        attachmentCount,
        isAttachmentPanelOpen,
        isOpeningPicker,
        onToggleAttachmentPanel,
        onOpenGooglePicker,
        onSend
      },
      ref
    ) => {
      const [inputMessage, setInputMessage] = useState('');
      const inputRef = useRef<HTMLInputElement>(null);

      // Voice Recording (Web Speech API) & Live Audio Waveform / Volume Meter
      const [isListening, setIsListening] = useState(false);
      const [speechError, setSpeechError] = useState<string | null>(null);
      const [audioVolume, setAudioVolume] = useState<number>(0);
      const [waveformBars, setWaveformBars] = useState<number[]>([
        15, 20, 25, 30, 25, 20, 15, 12
      ]);
      const recognitionRef = useRef<any>(null);
      const silenceTimeoutRef = useRef<any>(null);
      const baseTextBeforeSpeechRef = useRef<string>('');
      const accumulatedSpeechRef = useRef<string>('');
      const isListeningRef = useRef<boolean>(false);
      const audioContextRef = useRef<AudioContext | null>(null);
      const mediaStreamRef = useRef<MediaStream | null>(null);
      const analyserRef = useRef<AnalyserNode | null>(null);
      const animationFrameRef = useRef<number | null>(null);
      const simulatedTimerRef = useRef<any>(null);
      const speechErrorTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
      const [isSpeechSupported, setIsSpeechSupported] = useState(false);

      const showTransientSpeechError = (msg: string, durationMs = 4000) => {
        setSpeechError(msg);
        if (speechErrorTimeoutRef.current) {
          clearTimeout(speechErrorTimeoutRef.current);
        }
        speechErrorTimeoutRef.current = setTimeout(() => {
          speechErrorTimeoutRef.current = null;
          setSpeechError(null);
        }, durationMs);
      };

      useEffect(() => {
        try {
          const hasSpeech =
            typeof window !== 'undefined' &&
            Boolean(
              (window as any).SpeechRecognition ||
                (window as any).webkitSpeechRecognition
            );
          setIsSpeechSupported(hasSpeech);
        } catch {
          setIsSpeechSupported(false);
        }
      }, []);

      const stopAudioVisualizer = () => {
        if (animationFrameRef.current) {
          cancelAnimationFrame(animationFrameRef.current);
          animationFrameRef.current = null;
        }
        if (simulatedTimerRef.current) {
          clearInterval(simulatedTimerRef.current);
          simulatedTimerRef.current = null;
        }
        if (mediaStreamRef.current) {
          try {
            mediaStreamRef.current.getTracks().forEach((track) => track.stop());
          } catch {}
          mediaStreamRef.current = null;
        }
        if (audioContextRef.current) {
          try {
            audioContextRef.current.close();
          } catch {}
          audioContextRef.current = null;
        }
        analyserRef.current = null;
        setAudioVolume(0);
        setWaveformBars([12, 16, 20, 16, 12, 16, 12, 10]);
      };

      const startSimulatedVisualizer = () => {
        let tick = 0;
        if (simulatedTimerRef.current) clearInterval(simulatedTimerRef.current);
        simulatedTimerRef.current = setInterval(() => {
          if (!isListeningRef.current) {
            clearInterval(simulatedTimerRef.current);
            return;
          }
          tick++;
          const base = 25 + Math.sin(tick * 0.45) * 18;
          const bars = [
            Math.max(12, Math.round(base * 0.7 + Math.sin(tick * 0.6) * 14)),
            Math.max(14, Math.round(base * 1.1 + Math.cos(tick * 0.8) * 22)),
            Math.max(18, Math.round(base * 1.4 + Math.sin(tick * 0.5) * 28)),
            Math.max(20, Math.round(base * 1.8 + Math.cos(tick * 0.7) * 36)),
            Math.max(18, Math.round(base * 1.5 + Math.sin(tick * 0.9) * 26)),
            Math.max(14, Math.round(base * 1.2 + Math.cos(tick * 0.4) * 22)),
            Math.max(12, Math.round(base * 0.9 + Math.sin(tick * 0.7) * 16)),
            Math.max(10, Math.round(base * 0.6 + Math.cos(tick * 0.5) * 12))
          ];
          setWaveformBars(bars);
          setAudioVolume(Math.min(95, Math.round(base * 1.4)));
        }, 85);
      };

      const startAudioVisualizer = async () => {
        stopAudioVisualizer();
        try {
          if (
            typeof window === 'undefined' ||
            typeof navigator === 'undefined' ||
            !navigator.mediaDevices?.getUserMedia
          ) {
            startSimulatedVisualizer();
            return;
          }

          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          if (!isListeningRef.current) {
            try {
              stream.getTracks().forEach((track) => track.stop());
            } catch {}
            return;
          }
          mediaStreamRef.current = stream;

          const AudioCtx =
            window.AudioContext || (window as any).webkitAudioContext;
          if (!AudioCtx) {
            startSimulatedVisualizer();
            return;
          }

          const ctx = new AudioCtx();
          audioContextRef.current = ctx;
          if (ctx.state === 'suspended') {
            await ctx.resume();
          }

          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 64;
          analyser.smoothingTimeConstant = 0.65;
          source.connect(analyser);
          analyserRef.current = analyser;

          const dataArray = new Uint8Array(analyser.frequencyBinCount);

          const renderFrame = () => {
            if (!isListeningRef.current || !analyserRef.current) return;
            analyserRef.current.getByteFrequencyData(dataArray);

            let sum = 0;
            for (let i = 0; i < dataArray.length; i++) {
              sum += dataArray[i];
            }
            const avg = sum / dataArray.length;
            const normalizedVol = Math.min(100, Math.round((avg / 135) * 100));
            setAudioVolume(normalizedVol);

            const binStep = Math.max(1, Math.floor(dataArray.length / 8));
            const bars: number[] = [];
            for (let i = 0; i < 8; i++) {
              const val = dataArray[i * binStep] || 0;
              const barH = Math.max(
                12,
                Math.min(100, Math.round((val / 200) * 100))
              );
              bars.push(barH);
            }
            setWaveformBars(bars);

            animationFrameRef.current = requestAnimationFrame(renderFrame);
          };

          animationFrameRef.current = requestAnimationFrame(renderFrame);
        } catch (err) {
          console.warn('[WebAudio] Fallback to simulated audio waveform:', err);
          startSimulatedVisualizer();
        }
      };

      const stopListening = () => {
        if (silenceTimeoutRef.current) {
          clearTimeout(silenceTimeoutRef.current);
          silenceTimeoutRef.current = null;
        }
        isListeningRef.current = false;
        setIsListening(false);
        stopAudioVisualizer();
        if (recognitionRef.current) {
          try {
            recognitionRef.current.stop();
          } catch {}
        }
      };

      const resetSilenceTimer = () => {
        if (silenceTimeoutRef.current) {
          clearTimeout(silenceTimeoutRef.current);
        }
        silenceTimeoutRef.current = setTimeout(() => {
          stopListening();
        }, 3500);
      };

      const startListening = () => {
        setSpeechError(null);
        try {
          const SpeechRecognition =
            (typeof window !== 'undefined' &&
              ((window as any).SpeechRecognition ||
                (window as any).webkitSpeechRecognition)) ||
            null;

          if (!SpeechRecognition) {
            showTransientSpeechError('Web Speech API no está soportada en este navegador.', 4000);
            return;
          }

          if (recognitionRef.current) {
            try {
              recognitionRef.current.abort();
            } catch {}
          }

          const recognition = new SpeechRecognition();
          recognitionRef.current = recognition;
          recognition.continuous = true;
          recognition.interimResults = true;
          recognition.lang =
            typeof navigator !== 'undefined' && navigator.language
              ? navigator.language
              : 'es-ES';

          baseTextBeforeSpeechRef.current = inputMessage;
          accumulatedSpeechRef.current = '';

          recognition.onstart = () => {
            isListeningRef.current = true;
            setIsListening(true);
            resetSilenceTimer();
            startAudioVisualizer();
          };

          recognition.onresult = (event: any) => {
            resetSilenceTimer();
            let interim = '';
            let newFinal = '';
            for (let i = event.resultIndex; i < event.results.length; ++i) {
              const item = event.results[i];
              const transcript = item[0]?.transcript || '';
              if (item.isFinal) {
                newFinal += transcript;
              } else {
                interim += transcript;
              }
            }

            if (newFinal) {
              accumulatedSpeechRef.current +=
                (accumulatedSpeechRef.current ? ' ' : '') + newFinal.trim();
            }

            const spokenSoFar = (
              accumulatedSpeechRef.current +
              (interim ? ' ' + interim.trim() : '')
            ).trim();
            const base = baseTextBeforeSpeechRef.current.trim();
            const updated = base ? `${base} ${spokenSoFar}` : spokenSoFar;
            setInputMessage(updated);
          };

          recognition.onerror = (event: any) => {
            console.warn('[WebSpeech] Recognition error:', event.error);
            if (
              event.error === 'not-allowed' ||
              event.error === 'service-not-allowed'
            ) {
              showTransientSpeechError(
                'Acceso al micrófono denegado. Permite el micrófono en tu navegador.',
                5000
              );
              stopListening();
            } else if (event.error === 'no-speech') {
              // Athlete paused; normal lifecycle
            } else {
              showTransientSpeechError(`Aviso de voz: ${event.error}`, 4000);
            }
          };

          recognition.onend = () => {
            if (isListeningRef.current) {
              stopListening();
            }
          };

          recognition.start();
        } catch (err: any) {
          console.error('[WebSpeech] Failed to start recognition:', err);
          showTransientSpeechError(err?.message || 'No se pudo activar el micrófono.', 4000);
          setIsListening(false);
          isListeningRef.current = false;
          stopAudioVisualizer();
        }
      };

      const toggleVoiceRecording = () => {
        if (isListening) {
          stopListening();
          inputRef.current?.focus();
        } else {
          startListening();
        }
      };

      useEffect(() => {
        return () => {
          if (silenceTimeoutRef.current) {
            clearTimeout(silenceTimeoutRef.current);
            silenceTimeoutRef.current = null;
          }
          if (speechErrorTimeoutRef.current) {
            clearTimeout(speechErrorTimeoutRef.current);
            speechErrorTimeoutRef.current = null;
          }
          if (recognitionRef.current) {
            try {
              recognitionRef.current.abort();
            } catch {}
          }
          stopAudioVisualizer();
        };
      }, []);

      useImperativeHandle(
        ref,
        () => ({
          setText: (value: string) => setInputMessage(value),
          focus: () => inputRef.current?.focus(),
          stopVoice: () => {
            if (isListeningRef.current) {
              stopListening();
            }
          }
        }),
        []
      );

      const handleSubmit = () => {
        if (disabled) return;
        if (!inputMessage.trim() && !hasAttachments) return;
        if (isListeningRef.current) {
          stopListening();
        }
        const textToSend = inputMessage;
        setInputMessage('');
        onSend(textToSend);
      };

      return (
        <>
          {/* Voice recording live badge indicator */}
          {isListening && (
            <div className="flex items-center gap-2 px-3 py-1 bg-emerald-950/60 border border-emerald-500/40 rounded-lg text-xs text-emerald-400 mb-1.5 font-mono shadow-[0_0_12px_rgba(16,185,129,0.15)]">
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
              </span>
              <span className="text-[11px] font-semibold tracking-wide text-emerald-300">
                ARIA Voice Live:
              </span>
              <div className="flex items-center gap-0.5 h-3">
                {waveformBars.slice(0, 5).map((bar, idx) => (
                  <span
                    key={idx}
                    className="w-0.5 rounded-full bg-emerald-400 transition-all duration-75"
                    style={{
                      height: `${Math.max(3, Math.round((bar / 100) * 12))}px`
                    }}
                  />
                ))}
              </div>
              <span className="text-[11px] text-zinc-300 truncate max-w-xs sm:max-w-md">
                {inputMessage.trim()
                  ? `"${inputMessage}"`
                  : 'Habla ahora para registrar tu entrenamiento...'}
              </span>
              <div className="ml-auto flex items-center gap-2">
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-900/60 text-emerald-300 border border-emerald-500/30">
                  Mic {audioVolume}%
                </span>
                <span className="text-[10px] text-emerald-500/80 hidden sm:inline">
                  Pausa o toca el mic para terminar
                </span>
              </div>
            </div>
          )}

          {/* Voice recording error banner */}
          {speechError && (
            <div className="flex items-center gap-2 px-3 py-1 bg-rose-950/50 border border-rose-500/40 rounded-lg text-xs text-rose-300 mb-1.5 font-mono">
              <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
              <span className="text-[11px]">{speechError}</span>
            </div>
          )}

          {/* Input Box Bar */}
          <div className="mt-1 relative flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleAttachmentPanel}
              disabled={disabled}
              className={`relative cursor-pointer p-2.5 rounded-lg border transition-colors shrink-0 flex items-center justify-center disabled:opacity-50 ${
                isAttachmentPanelOpen || attachmentCount > 0
                  ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-400'
                  : 'bg-zinc-800 hover:bg-zinc-700 border-transparent text-zinc-400 hover:text-emerald-400'
              }`}
              title="Adjuntar archivos (Documentos, Imágenes, Videos, Enlaces)"
            >
              <Paperclip className="w-4 h-4" />
              {attachmentCount > 0 && (
                <span className="absolute -top-1.5 -right-1.5 min-w-[16px] h-4 px-1 rounded-full bg-emerald-500 text-zinc-950 text-[9px] font-bold flex items-center justify-center">
                  {attachmentCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={onOpenGooglePicker}
              disabled={disabled || isOpeningPicker}
              title="Adjuntar desde Google Drive (Google Picker)"
              className="cursor-pointer p-2.5 rounded-lg bg-zinc-800 hover:bg-blue-950/60 text-zinc-400 hover:text-blue-400 border border-transparent hover:border-blue-500/40 transition-colors shrink-0 flex items-center justify-center disabled:opacity-50"
            >
              <svg
                className={`w-4 h-4 ${isOpeningPicker ? 'animate-spin' : ''}`}
                viewBox="0 0 24 24"
                fill="none"
              >
                <path d="M8.27 4.5l5.5 9.5-2.75 4.75L5.52 9.25 8.27 4.5z" fill="#4285F4" />
                <path d="M15.73 4.5h5.5l-5.5 9.5h-5.5l5.5-9.5z" fill="#FBBC05" />
                <path d="M2.75 18.75l2.77-4.75h11l-2.77 4.75H2.75z" fill="#34A853" />
              </svg>
            </button>
            {isSpeechSupported && (
              <button
                type="button"
                onClick={toggleVoiceRecording}
                disabled={disabled}
                title={
                  isListening
                    ? 'Detener grabación de voz (o esperar silencio)'
                    : 'Dictar actualización verbal a ARIA con micrófono'
                }
                className={`cursor-pointer p-2.5 rounded-lg border transition-all shrink-0 flex items-center justify-center disabled:opacity-50 ${
                  isListening
                    ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300 ring-2 ring-emerald-500/50 shadow-[0_0_14px_rgba(52,211,153,0.45)]'
                    : 'bg-zinc-800 hover:bg-zinc-700 border-transparent text-zinc-400 hover:text-emerald-400'
                }`}
              >
                {isListening ? (
                  <MicOff className="w-4 h-4 text-emerald-300 animate-pulse" />
                ) : (
                  <Mic className="w-4 h-4" />
                )}
              </button>
            )}
            <div
              className={`relative flex-1 rounded-xl transition-all duration-300 ${
                isListening
                  ? 'ring-2 ring-emerald-400/90 shadow-[0_0_22px_rgba(52,211,153,0.4)]'
                  : ''
              }`}
            >
              <input
                ref={inputRef}
                type="text"
                value={inputMessage}
                disabled={disabled}
                onChange={(e) => setInputMessage(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSubmit();
                  }
                }}
                placeholder={
                  isListening
                    ? 'Escuchando voz para ARIA... Di tu reporte de entrenamiento...'
                    : 'Instruct ARIA (e.g. "Completed 6x200m track session, felt smooth")...'
                }
                className={`w-full bg-zinc-900 border rounded-xl px-4 py-3 text-zinc-100 text-xs sm:text-sm font-mono placeholder-zinc-500 focus:outline-none transition-all shadow-inner disabled:opacity-50 ${
                  isListening
                    ? 'border-emerald-400/90 bg-emerald-950/20 text-emerald-100 pr-36 sm:pr-44'
                    : 'border-zinc-700/80 focus:border-emerald-500 pr-12'
                }`}
              />

              {/* Animated Waveform and Live Volume Level Indicator inside Input Field */}
              {isListening && (
                <div
                  className="absolute right-12 top-1/2 -translate-y-1/2 flex items-center gap-2 px-2.5 py-1 rounded-lg bg-zinc-900/90 border border-emerald-500/50 backdrop-blur-sm pointer-events-none select-none shadow-[0_0_12px_rgba(16,185,129,0.25)]"
                  title={`Volumen detectado: ${audioVolume}%`}
                >
                  <VoiceVisualizer bars={waveformBars} volume={audioVolume} />

                  <div className="flex items-center gap-1.5 pl-1.5 border-l border-emerald-500/30">
                    <Volume2
                      className={`w-3.5 h-3.5 transition-colors ${
                        audioVolume > 10
                          ? 'text-emerald-400'
                          : 'text-emerald-600/70'
                      }`}
                    />
                    <span className="text-[11px] font-mono font-bold tracking-tight text-emerald-400 min-w-[28px] text-right">
                      {audioVolume}%
                    </span>
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={handleSubmit}
                disabled={(!inputMessage.trim() && !hasAttachments) || disabled}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:bg-zinc-800 text-zinc-950 disabled:text-zinc-600 transition-colors shadow-md"
                title="Enviar mensaje a ARIA"
              >
                <Send className="w-4 h-4" />
              </button>
            </div>
          </div>
        </>
      );
    }
  )
);
ChatInputBar.displayName = 'ChatInputBar';
