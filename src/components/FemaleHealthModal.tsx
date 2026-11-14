import React, { useEffect, useMemo, useState } from 'react';
import { AthleteProfile, FemaleHealthProfile, PrivacyMode } from '../types';
import {
  estimateCyclePhase,
  getTrainingAdjustments,
  isValidCycleLength
} from '../services/femaleHealthService';
import { updateAthleteProfile } from '../lib/firebase';
import {
  HeartPulse,
  X,
  ShieldAlert,
  Lock,
  CheckCircle2,
  AlertTriangle,
  Calendar,
  Activity
} from 'lucide-react';

interface FemaleHealthModalProps {
  athlete: AthleteProfile;
  setAthlete: React.Dispatch<React.SetStateAction<AthleteProfile | null>>;
  isOpen: boolean;
  onClose: () => void;
}

type ModalTab = 'cycle' | 'reds' | 'privacy';

const buildInitialDraft = (fh?: FemaleHealthProfile): FemaleHealthProfile => ({
  enabled: Boolean(fh?.enabled),
  consentToCoachView: fh?.consentToCoachView ?? false,
  privacyMode: fh?.privacyMode || 'private',
  ageAtMenarche: fh?.ageAtMenarche,
  cycleRegularity: fh?.cycleRegularity || 'regular',
  averageCycleLengthDays: fh?.averageCycleLengthDays ?? 28,
  lastPeriodStart: fh?.lastPeriodStart || '',
  hormonalContraception: fh?.hormonalContraception || 'none',
  redSFlags: {
    menstrualDysfunction: Boolean(fh?.redSFlags?.menstrualDysfunction),
    lowEnergyAvailability: Boolean(fh?.redSFlags?.lowEnergyAvailability),
    recurrentBoneStress: Boolean(fh?.redSFlags?.recurrentBoneStress),
    lowFerritinOrAnemia: Boolean(fh?.redSFlags?.lowFerritinOrAnemia)
  },
  lastMedicalCheckDate: fh?.lastMedicalCheckDate || '',
  notes: fh?.notes || '',
  updatedAt: fh?.updatedAt || new Date().toISOString()
});

const PHASE_LABELS: Record<string, { label: string; badgeClass: string }> = {
  menstrual: {
    label: 'Fase Menstrual',
    badgeClass: 'bg-rose-950/70 border-rose-700/60 text-rose-300'
  },
  follicular: {
    label: 'Fase Folicular',
    badgeClass: 'bg-emerald-950/70 border-emerald-700/60 text-emerald-300'
  },
  ovulatory: {
    label: 'Ventana Ovulatoria',
    badgeClass: 'bg-cyan-950/70 border-cyan-700/60 text-cyan-300'
  },
  luteal: {
    label: 'Fase Lútea',
    badgeClass: 'bg-amber-950/70 border-amber-700/60 text-amber-300'
  },
  unknown: {
    label: 'Sin estimación de fase',
    badgeClass: 'bg-zinc-800 border-zinc-700 text-zinc-300'
  }
};

export const FemaleHealthModal: React.FC<FemaleHealthModalProps> = ({
  athlete,
  setAthlete,
  isOpen,
  onClose
}) => {
  const [activeTab, setActiveTab] = useState<ModalTab>('cycle');
  const [draft, setDraft] = useState<FemaleHealthProfile>(() =>
    buildInitialDraft(athlete.femaleHealth)
  );
  const [cycleLengthInput, setCycleLengthInput] = useState<string>(
    String(athlete.femaleHealth?.averageCycleLengthDays ?? 28)
  );
  const [validationError, setValidationError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setDraft(buildInitialDraft(athlete.femaleHealth));
    setCycleLengthInput(String(athlete.femaleHealth?.averageCycleLengthDays ?? 28));
    setValidationError(null);
    setSaveError(null);
    setSaveSuccess(false);
  }, [athlete.femaleHealth, isOpen]);

  const parsedCycleLength = Number(cycleLengthInput);
  const effectiveDraft: FemaleHealthProfile = useMemo(
    () => ({
      ...draft,
      averageCycleLengthDays: Number.isFinite(parsedCycleLength)
        ? parsedCycleLength
        : draft.averageCycleLengthDays
    }),
    [draft, parsedCycleLength]
  );

  const phaseEstimate = useMemo(
    () => estimateCyclePhase(effectiveDraft),
    [effectiveDraft]
  );

  const adjustments = useMemo(
    () =>
      draft.enabled
        ? getTrainingAdjustments(phaseEstimate.phase, draft.redSFlags)
        : [],
    [draft.enabled, phaseEstimate.phase, draft.redSFlags]
  );

  // Strictly gated to female athletes
  if (!isOpen || athlete.anthropometrics?.sex !== 'FEMALE') {
    return null;
  }

  const hasRedSOrAmenorrhea = Boolean(
    draft.cycleRegularity === 'amenorrhea' ||
      draft.cycleRegularity === 'oligomenorrhea' ||
      draft.redSFlags?.menstrualDysfunction ||
      draft.redSFlags?.lowEnergyAvailability ||
      draft.redSFlags?.recurrentBoneStress ||
      draft.redSFlags?.lowFerritinOrAnemia
  );

  const handleCycleLengthChange = (val: string) => {
    setCycleLengthInput(val);
    setSaveSuccess(false);
    if (!val.trim()) {
      setValidationError(null);
      return;
    }
    const num = Number(val);
    if (!isValidCycleLength(num)) {
      setValidationError('La duración promedio del ciclo debe estar entre 15 y 60 días.');
    } else {
      setValidationError(null);
      setDraft((prev) => ({ ...prev, averageCycleLengthDays: Math.round(num) }));
    }
  };

  const handlePrivacyChange = (mode: PrivacyMode) => {
    setSaveSuccess(false);
    setDraft((prev) => ({
      ...prev,
      privacyMode: mode,
      consentToCoachView: mode === 'club_shared'
    }));
  };

  const handleSave = async () => {
    setSaveError(null);
    setSaveSuccess(false);

    if (draft.enabled) {
      const len = cycleLengthInput.trim() ? Number(cycleLengthInput) : 28;
      if (!isValidCycleLength(len)) {
        setValidationError('La duración promedio del ciclo debe estar entre 15 y 60 días.');
        setActiveTab('cycle');
        return;
      }
    }

    const payload: FemaleHealthProfile = {
      enabled: draft.enabled,
      consentToCoachView:
        draft.privacyMode === 'club_shared' ? true : Boolean(draft.consentToCoachView && draft.privacyMode !== 'private'),
      privacyMode: draft.privacyMode,
      ...(draft.ageAtMenarche !== undefined && Number.isFinite(draft.ageAtMenarche) && draft.ageAtMenarche > 0
        ? { ageAtMenarche: Math.round(draft.ageAtMenarche) }
        : {}),
      ...(draft.cycleRegularity ? { cycleRegularity: draft.cycleRegularity } : {}),
      averageCycleLengthDays: cycleLengthInput.trim()
        ? Math.round(Number(cycleLengthInput))
        : 28,
      ...(draft.lastPeriodStart ? { lastPeriodStart: draft.lastPeriodStart } : {}),
      ...(draft.hormonalContraception ? { hormonalContraception: draft.hormonalContraception } : {}),
      redSFlags: {
        menstrualDysfunction: Boolean(
          draft.redSFlags?.menstrualDysfunction || draft.cycleRegularity === 'amenorrhea'
        ),
        lowEnergyAvailability: Boolean(draft.redSFlags?.lowEnergyAvailability),
        recurrentBoneStress: Boolean(draft.redSFlags?.recurrentBoneStress),
        lowFerritinOrAnemia: Boolean(draft.redSFlags?.lowFerritinOrAnemia)
      },
      ...(draft.lastMedicalCheckDate ? { lastMedicalCheckDate: draft.lastMedicalCheckDate } : {}),
      ...(draft.notes?.trim() ? { notes: draft.notes.trim() } : {}),
      updatedAt: new Date().toISOString()
    };

    setIsSaving(true);
    let lastErr: any = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await updateAthleteProfile(athlete.id, { femaleHealth: payload });
        lastErr = null;
        break;
      } catch (err: any) {
        lastErr = err;
      }
    }
    setIsSaving(false);

    if (lastErr) {
      setSaveError(lastErr?.message || 'No se pudo guardar en Firestore. Intenta de nuevo.');
      return;
    }

    setAthlete((prev) => (prev ? { ...prev, femaleHealth: payload } : prev));
    setSaveSuccess(true);
  };

  const phaseStyle = PHASE_LABELS[phaseEstimate.phase] || PHASE_LABELS.unknown;

  return (
    <div className="fixed inset-0 z-50 bg-zinc-950/90 backdrop-blur-md flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="w-full max-w-3xl bg-zinc-900 border border-zinc-800 rounded-2xl shadow-2xl overflow-hidden my-6 flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-zinc-800 bg-zinc-950/60">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-rose-950/70 border border-rose-700/50 text-rose-300">
              <HeartPulse className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="font-mono font-bold text-sm sm:text-base text-zinc-100 uppercase tracking-wider">
                  Salud Femenina &amp; Longevidad Ósea
                </h2>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded border border-zinc-700 bg-zinc-800 text-zinc-300">
                  OPT-IN
                </span>
              </div>
              <p className="text-[11px] font-mono text-zinc-400">
                Orientación no clínica privada. Puedes activar o desactivar este módulo en cualquier momento.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-400 hover:text-zinc-200 border border-zinc-700 transition-colors"
            title="Cerrar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Opt-in Master Toggle */}
        <div className="px-5 py-3 bg-zinc-950/40 border-b border-zinc-800 flex items-center justify-between gap-4">
          <div>
            <div className="text-xs font-mono font-bold text-zinc-100">
              Activar contexto fisiológico femenino en ARIA
            </div>
            <div className="text-[11px] text-zinc-400">
              {draft.enabled
                ? 'Activo: ARIA considerará tu fase estimada y banderas RED-S (guía no clínica).'
                : 'Desactivado: ARIA no inyectará ni utilizará datos de salud femenina en el prompt.'}
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={draft.enabled}
            onClick={() => {
              setSaveSuccess(false);
              setDraft((prev) => ({ ...prev, enabled: !prev.enabled }));
            }}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
              draft.enabled ? 'bg-rose-500' : 'bg-zinc-700'
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                draft.enabled ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-zinc-800 bg-zinc-950/30 px-5 gap-2 pt-2 font-mono text-xs">
          <button
            type="button"
            onClick={() => setActiveTab('cycle')}
            className={`px-3 py-2 rounded-t-lg border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === 'cycle'
                ? 'border-rose-400 text-rose-300 bg-zinc-900'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Calendar className="w-3.5 h-3.5" />
            <span>Ciclo</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('reds')}
            className={`px-3 py-2 rounded-t-lg border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === 'reds'
                ? 'border-amber-400 text-amber-300 bg-zinc-900'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>RED-S / Hueso</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('privacy')}
            className={`px-3 py-2 rounded-t-lg border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === 'privacy'
                ? 'border-emerald-400 text-emerald-300 bg-zinc-900'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Lock className="w-3.5 h-3.5" />
            <span>Privacidad</span>
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 text-xs sm:text-sm font-sans flex-1">
          {!draft.enabled && (
            <div className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800 text-zinc-400 text-xs font-mono">
              Este módulo es 100% opcional. Activa el interruptor superior solo si deseas registrar seguimiento básico del ciclo o factores de disponibilidad energética.
            </div>
          )}

          {activeTab === 'cycle' && (
            <div className="space-y-4">
              {/* Phase Estimation Card */}
              {draft.enabled && (
                <div className="p-4 rounded-xl bg-zinc-950 border border-zinc-800 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className={`px-2.5 py-1 rounded-md border font-mono text-xs font-bold ${phaseStyle.badgeClass}`}>
                        {phaseStyle.label}
                      </span>
                      {phaseEstimate.dayOfCycle !== null && (
                        <span className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-700 font-mono text-xs text-zinc-200">
                          Día {phaseEstimate.dayOfCycle}
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] font-mono text-zinc-400">
                      Confianza: <strong className="text-zinc-200 uppercase">{phaseEstimate.confidence}</strong>
                    </span>
                  </div>

                  <p className="text-xs text-zinc-300 font-mono">{phaseEstimate.note}</p>

                  {adjustments.length > 0 && (
                    <div className="space-y-2 pt-2 border-t border-zinc-800">
                      <div className="text-[11px] font-mono uppercase text-zinc-400 font-bold">
                        Consideraciones prácticas de entrenamiento
                      </div>
                      {adjustments.map((adj, idx) => (
                        <div
                          key={idx}
                          className="p-2.5 rounded-lg bg-zinc-900/80 border border-zinc-800 text-xs text-zinc-200 leading-relaxed"
                        >
                          {adj}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Form Inputs */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 font-mono text-xs">
                <div>
                  <label className="block text-zinc-400 text-[11px] mb-1">
                    Inicio del último periodo
                  </label>
                  <input
                    type="date"
                    value={draft.lastPeriodStart || ''}
                    onChange={(e) => {
                      setSaveSuccess(false);
                      setDraft((prev) => ({ ...prev, lastPeriodStart: e.target.value }));
                    }}
                    className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2.5 py-2 text-zinc-100 focus:border-rose-400 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-zinc-400 text-[11px] mb-1">
                    Duración promedio del ciclo (días, 15–60)
                  </label>
                  <input
                    type="number"
                    min={15}
                    max={60}
                    value={cycleLengthInput}
                    onChange={(e) => handleCycleLengthChange(e.target.value)}
                    className={`w-full bg-zinc-950 border rounded-lg px-2.5 py-2 text-zinc-100 focus:outline-none ${
                      validationError ? 'border-rose-500' : 'border-zinc-700 focus:border-rose-400'
                    }`}
                  />
                  {validationError && (
                    <p className="mt-1 text-[11px] text-rose-400">{validationError}</p>
                  )}
                </div>

                <div>
                  <label className="block text-zinc-400 text-[11px] mb-1">Regularidad del ciclo</label>
                  <select
                    value={draft.cycleRegularity || 'regular'}
                    onChange={(e) => {
                      setSaveSuccess(false);
                      setDraft((prev) => ({
                        ...prev,
                        cycleRegularity: e.target.value as FemaleHealthProfile['cycleRegularity']
                      }));
                    }}
                    className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2.5 py-2 text-zinc-100 focus:border-rose-400 focus:outline-none"
                  >
                    <option value="regular">Regular</option>
                    <option value="irregular">Irregular</option>
                    <option value="oligomenorrhea">Oligomenorrea (&gt;35 días entre ciclos)</option>
                    <option value="amenorrhea">Amenorrea (ausencia &gt;= 3 meses)</option>
                    <option value="perimenopause">Perimenopausia</option>
                    <option value="prefer_not_to_say">Prefiero no indicar</option>
                  </select>
                </div>

                <div>
                  <label className="block text-zinc-400 text-[11px] mb-1">
                    Anticoncepción hormonal
                  </label>
                  <select
                    value={draft.hormonalContraception || 'none'}
                    onChange={(e) => {
                      setSaveSuccess(false);
                      setDraft((prev) => ({
                        ...prev,
                        hormonalContraception: e.target.value as FemaleHealthProfile['hormonalContraception']
                      }));
                    }}
                    className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2.5 py-2 text-zinc-100 focus:border-rose-400 focus:outline-none"
                  >
                    <option value="none">Ninguna (ciclo natural)</option>
                    <option value="combined_pill">Píldora combinada</option>
                    <option value="progestin_only">Solo progestina</option>
                    <option value="iud_hormonal">DIU hormonal</option>
                    <option value="iud_copper">DIU de cobre (sin hormonas)</option>
                    <option value="other">Otro método hormonal</option>
                    <option value="prefer_not_to_say">Prefiero no indicar</option>
                  </select>
                </div>

                <div>
                  <label className="block text-zinc-400 text-[11px] mb-1">
                    Edad de menarquia (opcional, años)
                  </label>
                  <input
                    type="number"
                    min={8}
                    max={25}
                    placeholder="Ej. 13"
                    value={draft.ageAtMenarche ?? ''}
                    onChange={(e) => {
                      setSaveSuccess(false);
                      const v = e.target.value.trim();
                      setDraft((prev) => ({
                        ...prev,
                        ageAtMenarche: v ? parseInt(v, 10) : undefined
                      }));
                    }}
                    className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2.5 py-2 text-zinc-100 focus:border-rose-400 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-zinc-400 text-[11px] mb-1">Notas personales (opcional)</label>
                  <input
                    type="text"
                    value={draft.notes || ''}
                    onChange={(e) => {
                      setSaveSuccess(false);
                      setDraft((prev) => ({ ...prev, notes: e.target.value }));
                    }}
                    placeholder="Ej. Mayor fatiga en día 1-2"
                    className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2.5 py-2 text-zinc-100 focus:border-rose-400 focus:outline-none"
                  />
                </div>
              </div>

              {draft.cycleRegularity === 'amenorrhea' && (
                <div className="p-3 rounded-xl bg-amber-950/60 border border-amber-600/60 text-amber-200 text-xs flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <strong>Aviso de consulta médica recomendado:</strong> La ausencia de menstruación en atletas de pista y campo puede asociarse con baja disponibilidad energética (RED-S) y riesgo óseo. Recomendamos evaluación presencial con médico del deporte o ginecólogo.
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'reds' && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-zinc-950 border border-zinc-800 space-y-3">
                <div className="text-xs font-mono font-bold text-amber-300 uppercase">
                  Señales de alerta RED-S, Salud Ósea y Ferritina
                </div>
                <p className="text-xs text-zinc-400">
                  Marca únicamente si deseas que ARIA considere estas banderas al modular volumen de impacto óseo, recuperación y derivación médica.
                </p>

                <div className="space-y-2.5 text-xs">
                  <label className="flex items-start gap-2.5 p-2.5 rounded-lg bg-zinc-900 border border-zinc-800 cursor-pointer hover:border-zinc-700">
                    <input
                      type="checkbox"
                      checked={Boolean(draft.redSFlags?.menstrualDysfunction)}
                      onChange={(e) => {
                        setSaveSuccess(false);
                        setDraft((prev) => ({
                          ...prev,
                          redSFlags: { ...prev.redSFlags, menstrualDysfunction: e.target.checked }
                        }));
                      }}
                      className="mt-0.5 accent-amber-500"
                    />
                    <span className="text-zinc-200">
                      Disfunción menstrual (ausencia de regla &gt;= 3 meses o ciclos &gt;35 días persistentes)
                    </span>
                  </label>

                  <label className="flex items-start gap-2.5 p-2.5 rounded-lg bg-zinc-900 border border-zinc-800 cursor-pointer hover:border-zinc-700">
                    <input
                      type="checkbox"
                      checked={Boolean(draft.redSFlags?.lowEnergyAvailability)}
                      onChange={(e) => {
                        setSaveSuccess(false);
                        setDraft((prev) => ({
                          ...prev,
                          redSFlags: { ...prev.redSFlags, lowEnergyAvailability: e.target.checked }
                        }));
                      }}
                      className="mt-0.5 accent-amber-500"
                    />
                    <span className="text-zinc-200">
                      Baja disponibilidad energética / déficit calórico prolongado
                    </span>
                  </label>

                  <label className="flex items-start gap-2.5 p-2.5 rounded-lg bg-zinc-900 border border-zinc-800 cursor-pointer hover:border-zinc-700">
                    <input
                      type="checkbox"
                      checked={Boolean(draft.redSFlags?.recurrentBoneStress)}
                      onChange={(e) => {
                        setSaveSuccess(false);
                        setDraft((prev) => ({
                          ...prev,
                          redSFlags: { ...prev.redSFlags, recurrentBoneStress: e.target.checked }
                        }));
                      }}
                      className="mt-0.5 accent-amber-500"
                    />
                    <span className="text-zinc-200">
                      Historial de lesiones por estrés óseo (periostitis recurrente o fractura por estrés)
                    </span>
                  </label>

                  <label className="flex items-start gap-2.5 p-2.5 rounded-lg bg-zinc-900 border border-zinc-800 cursor-pointer hover:border-zinc-700">
                    <input
                      type="checkbox"
                      checked={Boolean(draft.redSFlags?.lowFerritinOrAnemia)}
                      onChange={(e) => {
                        setSaveSuccess(false);
                        setDraft((prev) => ({
                          ...prev,
                          redSFlags: { ...prev.redSFlags, lowFerritinOrAnemia: e.target.checked }
                        }));
                      }}
                      className="mt-0.5 accent-amber-500"
                    />
                    <span className="text-zinc-200">
                      Ferritina baja o anemia ferropénica reportada en analítica
                    </span>
                  </label>
                </div>

                <div className="pt-2 font-mono">
                  <label className="block text-zinc-400 text-[11px] mb-1">
                    Fecha del último chequeo médico deportivo (opcional)
                  </label>
                  <input
                    type="date"
                    value={draft.lastMedicalCheckDate || ''}
                    onChange={(e) => {
                      setSaveSuccess(false);
                      setDraft((prev) => ({ ...prev, lastMedicalCheckDate: e.target.value }));
                    }}
                    className="w-full sm:w-64 bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-2 text-xs text-zinc-100 focus:border-amber-400 focus:outline-none"
                  />
                </div>
              </div>

              {hasRedSOrAmenorrhea && (
                <div className="p-3.5 rounded-xl bg-amber-950/60 border border-amber-600/60 text-amber-200 text-xs flex items-start gap-2.5">
                  <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <strong>Recomendación médica prioritaria:</strong> Estas señales requieren valoración presencial por un médico del deporte, ginecólogo y nutricionista deportivo. STRIDES / ARIA no realiza diagnósticos clínicos ni sustituye estudios de densidad ósea o laboratorio.
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'privacy' && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-zinc-950 border border-zinc-800 space-y-3">
                <div className="text-xs font-mono font-bold text-emerald-300 uppercase">
                  Control de Visibilidad y Consentimiento
                </div>

                <div className="space-y-2.5 text-xs">
                  <label className="flex items-start gap-2.5 p-3 rounded-lg bg-zinc-900 border border-zinc-800 cursor-pointer hover:border-zinc-700">
                    <input
                      type="radio"
                      name="femaleHealthPrivacy"
                      checked={draft.privacyMode === 'private'}
                      onChange={() => handlePrivacyChange('private')}
                      className="mt-0.5 accent-emerald-500"
                    />
                    <div>
                      <div className="font-bold text-zinc-100">Privado (Solo tú y ARIA)</div>
                      <div className="text-zinc-400 text-[11px]">
                        Por defecto. Los entrenadores o staff de club no deben visualizar esta sección sin tu consentimiento explícito.
                      </div>
                    </div>
                  </label>

                  <label className="flex items-start gap-2.5 p-3 rounded-lg bg-zinc-900 border border-zinc-800 cursor-pointer hover:border-zinc-700">
                    <input
                      type="radio"
                      name="femaleHealthPrivacy"
                      checked={draft.privacyMode === 'club_shared'}
                      onChange={() => handlePrivacyChange('club_shared')}
                      className="mt-0.5 accent-amber-500"
                    />
                    <div>
                      <div className="font-bold text-zinc-100">Compartido con entrenador del club</div>
                      <div className="text-zinc-400 text-[11px]">
                        Autorizas explícitamente al cuerpo técnico de tu club a considerar estos datos en la planificación.
                      </div>
                    </div>
                  </label>

                  <label className="flex items-start gap-2.5 p-3 rounded-lg bg-zinc-900 border border-zinc-800 cursor-pointer hover:border-zinc-700">
                    <input
                      type="radio"
                      name="femaleHealthPrivacy"
                      checked={draft.privacyMode === 'anonymized_for_research'}
                      onChange={() => handlePrivacyChange('anonymized_for_research')}
                      className="mt-0.5 accent-cyan-500"
                    />
                    <div>
                      <div className="font-bold text-zinc-100">Privado + métricas agregadas anonimizadas</div>
                      <div className="text-zinc-400 text-[11px]">
                        Mantiene privado tu perfil frente a terceros mientras permite referencias estadísticas sin identidad.
                      </div>
                    </div>
                  </label>
                </div>
              </div>

              {(draft.privacyMode === 'club_shared' || draft.consentToCoachView) && (
                <div className="p-3.5 rounded-xl bg-amber-950/60 border border-amber-600/60 text-amber-200 text-xs flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <strong>Atención sobre privacidad:</strong> Al compartir con el club, el cuerpo técnico autorizado podrá consultar tus notas de salud femenina para ajustar cargas. Puedes revertirlo a &ldquo;Privado&rdquo; en cualquier momento.
                  </div>
                </div>
              )}
            </div>
          )}

          {saveError && (
            <div className="p-3 rounded-lg bg-rose-950/70 border border-rose-700 text-rose-200 text-xs font-mono">
              {saveError}
            </div>
          )}

          {saveSuccess && (
            <div className="p-3 rounded-lg bg-emerald-950/70 border border-emerald-700 text-emerald-200 text-xs font-mono flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Cambios guardados correctamente en tu perfil.</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-zinc-800 bg-zinc-950/60 flex items-center justify-between gap-3">
          <span className="text-[10px] font-mono text-zinc-500">
            Guía deportiva no clínica • No constituye diagnóstico médico
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-mono text-xs transition-colors"
            >
              Cerrar
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving}
              className="px-4 py-2 rounded-xl bg-rose-500 hover:bg-rose-400 disabled:opacity-60 text-zinc-950 font-mono font-bold text-xs transition-colors"
            >
              {isSaving ? 'Guardando...' : 'Guardar Salud Femenina'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
