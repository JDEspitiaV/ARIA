import React, { useState, useEffect, lazy, Suspense } from 'react';
import {
  User,
  Trophy,
  X,
  Plus,
  Trash2,
  Edit2,
  Save,
  CheckCircle2,
  AlertCircle,
  Activity,
  Lock,
  Stethoscope,
  ChevronDown,
  ChevronRight,
  ShieldAlert,
  HeartPulse
} from 'lucide-react';
import {
  ALL_DISCIPLINES,
  AthleteProfile,
  MarkType,
  PersonalBestDetail,
  PowerRecord,
  SEX_RESTRICTED_DISCIPLINES,
  TargetEvent,
  TimingType
} from '../types';
import { updateAthleteProfile } from '../lib/firebase';
import { calculateAgeFromBirthDate } from '../lib/normalizeProfile';
import { formatPbMark } from '../lib/timeUtils';
import { ErrorBoundary } from './ErrorBoundary';

const BodyCompositionSection = lazy(() =>
  import('./BodyCompositionSection').then((m) => ({ default: m.BodyCompositionSection }))
);

interface AthleteProfileModalProps {
  athlete: AthleteProfile;
  setAthlete: React.Dispatch<React.SetStateAction<AthleteProfile>>;
  isOpen: boolean;
  onClose: () => void;
  onEditInjuries?: () => void;
  onOpenFemaleHealth?: () => void;
}

type ProfileTab = 'identidad' | 'composicion' | 'clinicos' | 'pbs';

function buildInitialPbDetails(athlete: AthleteProfile): Record<string, PersonalBestDetail> {
  const merged: Record<string, PersonalBestDetail> = {};
  if (athlete.personalBests) {
    for (const [event, mark] of Object.entries(athlete.personalBests)) {
      if (typeof mark === 'string' && mark.trim().length > 0) {
        merged[event] = {
          mark,
          date: 'unknown',
          markType: 'official',
          timingType: 'electronic',
          source: 'manual'
        };
      }
    }
  }
  if (athlete.personalBestDetails) {
    for (const [event, detail] of Object.entries(athlete.personalBestDetails)) {
      if (detail && typeof detail === 'object' && detail.mark) {
        const resolvedMarkType: MarkType =
          detail.markType || (detail.isOfficial === true ? 'official' : 'training');
        merged[event] = {
          mark: detail.mark,
          date: detail.date || 'unknown',
          ...(detail.competition ? { competition: detail.competition } : {}),
          ...(detail.location ? { location: detail.location } : {}),
          ...(detail.isOfficial !== undefined ? { isOfficial: detail.isOfficial } : {}),
          markType: resolvedMarkType,
          timingType: detail.timingType || 'electronic',
          source: detail.source || 'manual'
        };
      }
    }
  }
  return merged;
}

function getSortedTargetEvents(targetEvents?: Array<TargetEvent | string>): TargetEvent[] {
  if (!Array.isArray(targetEvents)) return [];
  return [...targetEvents]
    .map((item, idx) =>
      typeof item === 'string'
        ? { event: item.trim(), priority: idx + 1 }
        : { event: String(item?.event || '').trim(), priority: Number(item?.priority) || idx + 1 }
    )
    .filter((item) => item.event.length > 0)
    .sort((a, b) => a.priority - b.priority)
    .slice(0, 3);
}

const MARK_TYPE_LABELS: Record<MarkType, string> = {
  official: 'Oficial',
  training: 'Entrenamiento',
  test: 'Test / Control'
};

const TIMING_TYPE_LABELS: Record<TimingType, string> = {
  electronic: 'Electrónico',
  manual: 'Manual'
};

export const AthleteProfileModal: React.FC<AthleteProfileModalProps> = ({
  athlete,
  setAthlete,
  isOpen,
  onClose,
  onEditInjuries,
  onOpenFemaleHealth
}) => {
  const [activeTab, setActiveTab] = useState<ProfileTab>('identidad');
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);
  const [openClinicalSections, setOpenClinicalSections] = useState({
    exams: true,
    injuries: true,
    femaleHealth: true
  });

  // Tab 1: Identidad state (Name, Immutable Sex, Birth Date, Prioritized Target Events P1-P3, Experience)
  const existingSex = athlete.anthropometrics?.sex ? String(athlete.anthropometrics.sex) : '';
  const isSexLocked = Boolean(existingSex);
  const isBirthDateLocked = Boolean(athlete.birthDate);
  const manualExpEdits = athlete.manualExperienceEdits ?? 0;
  const isExperienceLocked = manualExpEdits >= 2;

  const [isEditingIdentity, setIsEditingIdentity] = useState(false);
  const [name, setName] = useState(athlete.name || '');
  const [sex, setSex] = useState<string>(existingSex);
  const [birthDate, setBirthDate] = useState<string>(athlete.birthDate || '');
  const [yearsOfExperience, setYearsOfExperience] = useState<number | undefined>(
    athlete.yearsOfExperience
  );

  const initialEvents = getSortedTargetEvents(athlete.targetEvents);
  const [primaryEvent, setPrimaryEvent] = useState<string>(initialEvents[0]?.event || '');
  const [secondaryEvent, setSecondaryEvent] = useState<string>(initialEvents[1]?.event || '');
  const [tertiaryEvent, setTertiaryEvent] = useState<string>(initialEvents[2]?.event || '');

  // Tab 3: PBs / PRs state
  const [pbDetails, setPbDetails] = useState<Record<string, PersonalBestDetail>>(() =>
    buildInitialPbDetails(athlete)
  );
  const [newPbEvent, setNewPbEvent] = useState('');
  const [newPbMark, setNewPbMark] = useState('');
  const [newPbDate, setNewPbDate] = useState('');
  const [newPbComp, setNewPbComp] = useState('');
  const [newPbLoc, setNewPbLoc] = useState('');
  const [newPbMarkType, setNewPbMarkType] = useState<MarkType>('official');
  const [newPbTimingType, setNewPbTimingType] = useState<TimingType>('electronic');

  const [powerRecords, setPowerRecords] = useState<PowerRecord[]>(athlete.powerRecords || []);
  const [newLiftName, setNewLiftName] = useState('');
  const [newLiftKg, setNewLiftKg] = useState('');
  const [newLiftDate, setNewLiftDate] = useState('');
  const [newLiftMarkType, setNewLiftMarkType] = useState<MarkType>('training');
  const [newLiftTimingType, setNewLiftTimingType] = useState<TimingType>('manual');

  useEffect(() => {
    if (!isOpen) return;
    setSaveError(null);
    setSaveSuccess(null);
    setIsEditingIdentity(false);

    setName(athlete.name || '');
    setSex(athlete.anthropometrics?.sex ? String(athlete.anthropometrics.sex) : '');
    setBirthDate(athlete.birthDate || '');

    const sorted = getSortedTargetEvents(athlete.targetEvents);
    setPrimaryEvent(sorted[0]?.event || '');
    setSecondaryEvent(sorted[1]?.event || '');
    setTertiaryEvent(sorted[2]?.event || '');

    setPbDetails(buildInitialPbDetails(athlete));
    setPowerRecords(athlete.powerRecords || []);
    setYearsOfExperience(athlete.yearsOfExperience);
  }, [isOpen, athlete]);

  const saveSuccessTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (saveSuccessTimerRef.current) {
        clearTimeout(saveSuccessTimerRef.current);
        saveSuccessTimerRef.current = null;
      }
    };
  }, []);

  if (!isOpen) return null;

  const notifySaved = (msg: string) => {
    setSaveError(null);
    setSaveSuccess(msg);
    if (saveSuccessTimerRef.current) clearTimeout(saveSuccessTimerRef.current);
    saveSuccessTimerRef.current = setTimeout(() => {
      saveSuccessTimerRef.current = null;
      setSaveSuccess(null);
    }, 3000);
  };

  const displayTargetEvents = getSortedTargetEvents(athlete.targetEvents);
  const computedDisplayAge = athlete.birthDate
    ? calculateAgeFromBirthDate(athlete.birthDate)
    : athlete.anthropometrics?.age || 0;
  const effectiveSexForFilter = (isSexLocked ? existingSex : sex) || 'MALE';

  // Save Tab 1: Identidad
  const handleSaveIdentity = async () => {
    if (!primaryEvent.trim()) {
      setSaveError('El evento principal (Prioridad 1) es obligatorio.');
      return;
    }
    if (!isSexLocked && !sex.trim()) {
      setSaveError('Selecciona el sexo biológico antes de guardar (no podrá modificarse después).');
      return;
    }

    setIsSaving(true);
    setSaveError(null);
    try {
      // Sex is strictly immutable once present on profile
      const finalSex = isSexLocked ? existingSex : sex.trim();
      // Birth Date is read-only once set on profile
      const finalBirthDate = isBirthDateLocked
        ? athlete.birthDate!
        : birthDate.trim();
      const computedAge = finalBirthDate
        ? calculateAgeFromBirthDate(finalBirthDate)
        : athlete.anthropometrics?.age || 0;

      // Build up to 3 deduplicated prioritized targetEvents
      const rawSelections = [
        { event: primaryEvent.trim(), priority: 1 },
        ...(secondaryEvent.trim() ? [{ event: secondaryEvent.trim(), priority: 2 }] : []),
        ...(tertiaryEvent.trim() ? [{ event: tertiaryEvent.trim(), priority: 3 }] : [])
      ];
      const seenEvents = new Set<string>();
      const finalTargetEvents: TargetEvent[] = [];
      for (const item of rawSelections) {
        const key = item.event.toLowerCase();
        if (!seenEvents.has(key)) {
          seenEvents.add(key);
          finalTargetEvents.push({
            event: item.event,
            priority: finalTargetEvents.length + 1
          });
        }
      }

      const normalizedYears =
        yearsOfExperience !== undefined && Number.isFinite(yearsOfExperience)
          ? Math.max(0, Math.min(60, Math.round(yearsOfExperience)))
          : undefined;
      const didExperienceChange =
        !isExperienceLocked &&
        normalizedYears !== undefined &&
        normalizedYears !== athlete.yearsOfExperience;

      const updates: Partial<AthleteProfile> = {
        name: name.trim() || athlete.name,
        ...(finalBirthDate ? { birthDate: finalBirthDate } : {}),
        targetEvents: finalTargetEvents,
        anthropometrics: {
          ...athlete.anthropometrics,
          ...(finalSex ? { sex: finalSex } : {}),
          age: computedAge
        },
        ...(didExperienceChange
          ? {
              yearsOfExperience: normalizedYears,
              manualExperienceEdits: manualExpEdits + 1,
              lastExperienceUpdate: new Date().toISOString()
            }
          : {})
      };

      await updateAthleteProfile(athlete.id, updates);
      setAthlete((prev) => ({
        ...prev,
        ...updates,
        anthropometrics: updates.anthropometrics!
      }));
      setIsEditingIdentity(false);
      notifySaved('Identidad y eventos prioritarios guardados.');
    } catch (err: any) {
      setSaveError(err?.message || 'Error guardando identidad en Firestore.');
    } finally {
      setIsSaving(false);
    }
  };

  // Tab 3 helpers
  const handleUpdatePbField = (
    eventKey: string,
    field: keyof PersonalBestDetail,
    value: string | boolean
  ) => {
    setPbDetails((prev) => ({
      ...prev,
      [eventKey]: {
        ...prev[eventKey],
        [field]: value,
        ...(field === 'markType' ? { isOfficial: value === 'official' } : {})
      }
    }));
  };

  const handleDeletePb = (eventKey: string) => {
    setPbDetails((prev) => {
      const next = { ...prev };
      delete next[eventKey];
      return next;
    });
  };

  const handleAddPb = () => {
    const ev = newPbEvent.trim();
    const rawMark = newPbMark.trim();
    if (!ev || !rawMark) return;
    const formattedMark = formatPbMark(ev, rawMark);

    setPbDetails((prev) => ({
      ...prev,
      [ev]: {
        mark: formattedMark,
        date: newPbDate || 'unknown',
        ...(newPbComp.trim() ? { competition: newPbComp.trim() } : {}),
        ...(newPbLoc.trim() ? { location: newPbLoc.trim() } : {}),
        markType: newPbMarkType,
        timingType: newPbTimingType,
        isOfficial: newPbMarkType === 'official',
        source: 'manual'
      }
    }));
    setNewPbEvent('');
    setNewPbMark('');
    setNewPbDate('');
    setNewPbComp('');
    setNewPbLoc('');
    setNewPbMarkType('official');
    setNewPbTimingType('electronic');
  };

  const handleUpdatePowerRecord = (
    index: number,
    field: keyof PowerRecord,
    value: string | number
  ) => {
    setPowerRecords((prev) =>
      prev.map((rec, i) => (i === index ? { ...rec, [field]: value } : rec))
    );
  };

  const handleDeletePowerRecord = (index: number) => {
    setPowerRecords((prev) => prev.filter((_, i) => i !== index));
  };

  const handleAddPowerRecord = () => {
    const lift = newLiftName.trim();
    const kg = parseFloat(newLiftKg);
    if (!lift || isNaN(kg)) return;
    setPowerRecords((prev) => [
      ...prev,
      {
        liftName: lift,
        maxKg: kg,
        ...(newLiftDate ? { date: newLiftDate } : {}),
        markType: newLiftMarkType,
        timingType: newLiftTimingType
      }
    ]);
    setNewLiftName('');
    setNewLiftKg('');
    setNewLiftDate('');
    setNewLiftMarkType('training');
    setNewLiftTimingType('manual');
  };

  const handleSavePbsAndPrs = async () => {
    setIsSaving(true);
    setSaveError(null);
    try {
      const cleanDetails: Record<string, PersonalBestDetail> = {};
      const cleanFlatPbs: Record<string, string> = {};

      for (const [k, detail] of Object.entries(pbDetails)) {
        const rawMark = (detail?.mark || '').trim();
        if (!rawMark) continue;
        const formattedMark = formatPbMark(k, rawMark);
        const resolvedMarkType: MarkType =
          detail.markType || (detail.isOfficial === true ? 'official' : 'training');
        const resolvedTimingType: TimingType = detail.timingType || 'electronic';

        cleanFlatPbs[k] = formattedMark;
        cleanDetails[k] = {
          mark: formattedMark,
          date: (detail.date || '').trim() || 'unknown',
          ...(detail.competition?.trim() ? { competition: detail.competition.trim() } : {}),
          ...(detail.location?.trim() ? { location: detail.location.trim() } : {}),
          markType: resolvedMarkType,
          timingType: resolvedTimingType,
          isOfficial: resolvedMarkType === 'official',
          source: detail.source || 'manual'
        };
      }

      // Preserve Firestore deletion for removed keys under merge: true
      const firestoreFlatPbs: Record<string, any> = { ...cleanFlatPbs };
      const firestoreDetails: Record<string, any> = { ...cleanDetails };
      for (const oldKey of Object.keys(athlete.personalBests || {})) {
        if (!cleanFlatPbs[oldKey]) firestoreFlatPbs[oldKey] = null;
      }
      for (const oldKey of Object.keys(athlete.personalBestDetails || {})) {
        if (!cleanDetails[oldKey]) firestoreDetails[oldKey] = null;
      }

      const cleanPowerRecords: PowerRecord[] = powerRecords
        .filter((r) => r.liftName.trim() && !isNaN(Number(r.maxKg)))
        .map((r) => ({
          liftName: r.liftName.trim(),
          maxKg: Number(r.maxKg),
          ...(r.date?.trim() ? { date: r.date.trim() } : {}),
          markType: r.markType || 'training',
          timingType: r.timingType || 'manual'
        }));

      await updateAthleteProfile(athlete.id, {
        personalBests: firestoreFlatPbs,
        personalBestDetails: firestoreDetails,
        powerRecords: cleanPowerRecords
      });

      setPbDetails(cleanDetails);
      setPowerRecords(cleanPowerRecords);
      setAthlete((prev) => ({
        ...prev,
        personalBests: cleanFlatPbs,
        personalBestDetails: cleanDetails,
        powerRecords: cleanPowerRecords
      }));
      notifySaved('PBs y Power Records guardados.');
    } catch (err: any) {
      setSaveError(err?.message || 'Error guardando PBs / PRs en Firestore.');
    } finally {
      setIsSaving(false);
    }
  };

  const renderDisciplineOptions = () =>
    ALL_DISCIPLINES.map((group) => (
      <optgroup key={group.category} label={group.category}>
        {group.disciplines.map((disc) => {
          const restrictedTo = SEX_RESTRICTED_DISCIPLINES[disc];
          const isRestricted = Boolean(restrictedTo && restrictedTo !== effectiveSexForFilter);
          return (
            <option key={disc} value={disc} disabled={isRestricted}>
              {disc}
              {isRestricted ? ` (${restrictedTo})` : ''}
            </option>
          );
        })}
      </optgroup>
    ));

  return (
    <div className="fixed inset-0 z-50 bg-zinc-950/90 backdrop-blur-md flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="w-full max-w-5xl bg-zinc-900 border border-emerald-500/40 rounded-2xl shadow-2xl p-5 sm:p-6 my-6 font-sans text-zinc-100">
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-3 pb-4 border-b border-zinc-800">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-emerald-950/80 border border-emerald-500/40 text-emerald-400">
              <User className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-mono font-bold text-base sm:text-lg tracking-wider text-zinc-100">
                MI PERFIL DEPORTIVO
              </h2>
              <p className="text-xs font-mono text-zinc-400">
                {athlete.name} · {athlete.email}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-400 hover:text-zinc-100 border border-zinc-700 transition-colors"
            title="Cerrar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex flex-wrap gap-2 py-3 border-b border-zinc-800 font-mono text-xs">
          <button
            type="button"
            onClick={() => setActiveTab('identidad')}
            className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 border transition-colors ${
              activeTab === 'identidad'
                ? 'bg-emerald-500 text-zinc-950 border-emerald-400 font-bold'
                : 'bg-zinc-950 text-zinc-300 border-zinc-800 hover:bg-zinc-800'
            }`}
          >
            <User className="w-3.5 h-3.5" />
            <span>Identidad</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('composicion')}
            className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 border transition-colors ${
              activeTab === 'composicion'
                ? 'bg-emerald-500 text-zinc-950 border-emerald-400 font-bold'
                : 'bg-zinc-950 text-zinc-300 border-zinc-800 hover:bg-zinc-800'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>Composición</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('clinicos')}
            className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 border transition-colors ${
              activeTab === 'clinicos'
                ? 'bg-emerald-500 text-zinc-950 border-emerald-400 font-bold'
                : 'bg-zinc-950 text-zinc-300 border-zinc-800 hover:bg-zinc-800'
            }`}
          >
            <Stethoscope className="w-3.5 h-3.5" />
            <span>Clínicos</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('pbs')}
            className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 border transition-colors ${
              activeTab === 'pbs'
                ? 'bg-emerald-500 text-zinc-950 border-emerald-400 font-bold'
                : 'bg-zinc-950 text-zinc-300 border-zinc-800 hover:bg-zinc-800'
            }`}
          >
            <Trophy className="w-3.5 h-3.5" />
            <span>PBs / PRs</span>
          </button>
        </div>

        {/* Status Banners */}
        {saveError && (
          <div className="mt-3 p-2.5 rounded-lg bg-red-950/70 border border-red-700 text-red-200 text-xs font-mono flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
            <span>{saveError}</span>
          </div>
        )}
        {saveSuccess && (
          <div className="mt-3 p-2.5 rounded-lg bg-emerald-950/70 border border-emerald-600/60 text-emerald-200 text-xs font-mono flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{saveSuccess}</span>
          </div>
        )}

        {/* Tab Content */}
        <div className="mt-4 max-h-[65vh] overflow-y-auto pr-1 space-y-5 font-mono text-xs">
          {/* TAB 1: IDENTIDAD (Minimalist: Name, Immutable Sex, Birth Date, Prioritized Target Events) */}
          {activeTab === 'identidad' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-400">
                  Identidad del Atleta
                </h3>
                <button
                  type="button"
                  onClick={() => setIsEditingIdentity((prev) => !prev)}
                  className="px-3 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 flex items-center gap-1.5 text-[11px]"
                >
                  {isEditingIdentity ? <X className="w-3.5 h-3.5" /> : <Edit2 className="w-3.5 h-3.5" />}
                  <span>{isEditingIdentity ? 'CANCEL' : 'EDIT'}</span>
                </button>
              </div>

              {!isEditingIdentity ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 p-4 rounded-xl bg-zinc-950 border border-zinc-800">
                  <div>
                    <div className="text-[10px] text-zinc-500 uppercase">Nombre</div>
                    <div className="text-zinc-100 font-semibold mt-0.5">{athlete.name}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-zinc-500 uppercase">Email</div>
                    <div className="text-zinc-300 truncate mt-0.5">{athlete.email}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-zinc-500 uppercase">Rol</div>
                    <div className="text-emerald-400 font-semibold mt-0.5">
                      {athlete.role || 'ATHLETE'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-zinc-500 uppercase">Sexo (Inmutable)</div>
                    <div className="mt-1">
                      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-zinc-200 text-[11px]">
                        <Lock className="w-3 h-3 text-emerald-400" />
                        <span>{existingSex || 'No definido'}</span>
                      </span>
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-zinc-500 uppercase">Fecha de Nacimiento</div>
                    <div className="text-zinc-100 mt-0.5 flex items-center gap-1.5">
                      <span>{athlete.birthDate || 'No registrada'}</span>
                      {computedDisplayAge > 0 && (
                        <span className="text-[11px] text-zinc-400">({computedDisplayAge} años)</span>
                      )}
                      {isBirthDateLocked && (
                        <span title="Fecha de nacimiento bloqueada tras registro inicial">
                          <Lock className="w-3 h-3 text-zinc-500" />
                        </span>
                      )}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-zinc-500 uppercase">Años de Experiencia</div>
                    <div className="text-zinc-100 mt-0.5 flex items-center gap-1.5">
                      <span>
                        {athlete.yearsOfExperience !== undefined
                          ? `${athlete.yearsOfExperience} años`
                          : 'No registrado'}
                      </span>
                      {isExperienceLocked && (
                        <span title="La experiencia se actualiza automáticamente cada 31 de enero. Has alcanzado el límite de ediciones manuales.">
                          <Lock className="w-3 h-3 text-amber-400" />
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="sm:col-span-2">
                    <div className="text-[10px] text-zinc-500 uppercase">Eventos Objetivo (P1–P3)</div>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {displayTargetEvents.length === 0 ? (
                        <span className="text-zinc-500">N/A</span>
                      ) : (
                        displayTargetEvents.map((ev) => (
                          <span
                            key={`${ev.priority}-${ev.event}`}
                            className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${
                              ev.priority === 1
                                ? 'bg-emerald-950/70 border-emerald-500/50 text-emerald-300'
                                : 'bg-zinc-900 border-zinc-700 text-cyan-300'
                            }`}
                          >
                            P{ev.priority}: {ev.event}
                          </span>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="p-4 rounded-xl bg-zinc-950 border border-zinc-800 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div>
                      <label className="block text-[11px] text-zinc-400 mb-1">Nombre</label>
                      <input
                        type="text"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] text-zinc-400 mb-1">
                        Sexo Biológico {isSexLocked ? '(Bloqueado)' : '(Selección Única)'}
                      </label>
                      {isSexLocked ? (
                        <div className="w-full bg-zinc-900/60 border border-zinc-800 rounded-lg px-2.5 py-1.5 text-zinc-300 flex items-center justify-between">
                          <span className="font-semibold">{existingSex}</span>
                          <Lock className="w-3.5 h-3.5 text-emerald-400" />
                        </div>
                      ) : (
                        <select
                          value={sex}
                          onChange={(e) => setSex(e.target.value)}
                          className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                        >
                          <option value="">Seleccionar...</option>
                          <option value="MALE">MALE</option>
                          <option value="FEMALE">FEMALE</option>
                        </select>
                      )}
                    </div>

                    <div>
                      <label className="block text-[11px] text-zinc-400 mb-1">
                        Fecha de Nacimiento {isBirthDateLocked ? '(Bloqueada)' : ''}
                      </label>
                      <div className="relative">
                        <input
                          type="date"
                          value={birthDate}
                          disabled={isBirthDateLocked}
                          onChange={(e) => setBirthDate(e.target.value)}
                          className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none disabled:opacity-60 disabled:cursor-not-allowed"
                        />
                      </div>
                      {birthDate && (
                        <p className="text-[10px] text-zinc-500 mt-1">
                          Edad calculada: {calculateAgeFromBirthDate(birthDate)} años
                          {isBirthDateLocked ? ' · Solo editable una vez' : ''}
                        </p>
                      )}
                    </div>

                    <div>
                      <label
                        className="flex items-center justify-between gap-1 text-[11px] text-zinc-400 mb-1"
                        title={
                          isExperienceLocked
                            ? 'La experiencia se actualiza automáticamente cada 31 de enero. Has alcanzado el límite de ediciones manuales.'
                            : `Ediciones manuales usadas: ${manualExpEdits}/2`
                        }
                      >
                        <span>Experiencia (años)</span>
                        {isExperienceLocked ? (
                          <span
                            className="inline-flex items-center gap-1 text-[10px] text-amber-400 cursor-help"
                            title="La experiencia se actualiza automáticamente cada 31 de enero. Has alcanzado el límite de ediciones manuales."
                          >
                            <Lock className="w-3 h-3" />
                            <span>Bloqueado</span>
                          </span>
                        ) : (
                          <span className="text-[10px] text-zinc-500">{manualExpEdits}/2</span>
                        )}
                      </label>
                      <input
                        type="number"
                        min="0"
                        max="60"
                        disabled={isExperienceLocked}
                        title={
                          isExperienceLocked
                            ? 'La experiencia se actualiza automáticamente cada 31 de enero. Has alcanzado el límite de ediciones manuales.'
                            : undefined
                        }
                        value={yearsOfExperience ?? ''}
                        onChange={(e) => {
                          const raw = e.target.value.trim();
                          if (!raw) {
                            setYearsOfExperience(undefined);
                            return;
                          }
                          const parsed = parseInt(raw, 10);
                          if (!isNaN(parsed) && parsed >= 0) {
                            setYearsOfExperience(Math.min(60, parsed));
                          }
                        }}
                        placeholder="Ej. 6"
                        className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 tabular-nums focus:border-emerald-500 focus:outline-none disabled:opacity-60 disabled:cursor-not-allowed"
                      />
                      <p className="text-[10px] text-zinc-500 mt-1">
                        {isExperienceLocked
                          ? 'Auto-incremento cada 31 de enero.'
                          : 'Máx. 2 ediciones manuales.'}
                      </p>
                    </div>
                  </div>

                  {/* Target Events Priority 1 to 3 */}
                  <div className="pt-3 border-t border-zinc-800 space-y-2">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-cyan-400">
                      Jerarquía de Eventos Objetivo (Máximo 3)
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-[11px] text-emerald-300 mb-1">
                          Primary Event (Priority 1) *
                        </label>
                        <select
                          value={primaryEvent}
                          onChange={(e) => setPrimaryEvent(e.target.value)}
                          required
                          className="w-full bg-zinc-900 border border-emerald-600/60 rounded-lg px-2.5 py-1.5 text-zinc-100 focus:border-emerald-400 focus:outline-none"
                        >
                          <option value="">Seleccionar evento principal...</option>
                          {renderDisciplineOptions()}
                        </select>
                      </div>

                      <div>
                        <label className="block text-[11px] text-zinc-400 mb-1">
                          Secondary Event (Priority 2)
                        </label>
                        <select
                          value={secondaryEvent}
                          onChange={(e) => setSecondaryEvent(e.target.value)}
                          className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                        >
                          <option value="">Opcional (Ninguno)</option>
                          {renderDisciplineOptions()}
                        </select>
                      </div>

                      <div>
                        <label className="block text-[11px] text-zinc-400 mb-1">
                          Tertiary Event (Priority 3)
                        </label>
                        <select
                          value={tertiaryEvent}
                          onChange={(e) => setTertiaryEvent(e.target.value)}
                          className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                        >
                          <option value="">Opcional (Ninguno)</option>
                          {renderDisciplineOptions()}
                        </select>
                      </div>
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={isSaving}
                      onClick={handleSaveIdentity}
                      className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold text-xs flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{isSaving ? 'Guardando...' : 'Guardar Identidad'}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: COMPOSICIÓN CORPORAL & MEDIDAS */}
          {activeTab === 'composicion' && (
            <ErrorBoundary>
              <Suspense
                fallback={
                  <div className="py-10 text-center text-xs font-mono text-zinc-400">
                    Cargando sección de composición corporal...
                  </div>
                }
              >
                <BodyCompositionSection athlete={athlete} setAthlete={setAthlete} />
              </Suspense>
            </ErrorBoundary>
          )}

          {/* TAB 3: CLÍNICOS (Exámenes Clínicos, Lesiones y Deficiencias, Salud Femenina) */}
          {activeTab === 'clinicos' && (
            <div className="space-y-4">
              {/* 1. Exámenes Clínicos (Read-only, exact verbatim values) */}
              <div className="rounded-xl bg-zinc-950 border border-zinc-800 overflow-hidden">
                <button
                  type="button"
                  onClick={() =>
                    setOpenClinicalSections((prev) => ({ ...prev, exams: !prev.exams }))
                  }
                  className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-zinc-900/60 transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <Stethoscope className="w-4 h-4 text-emerald-400" />
                    <span className="text-xs font-bold uppercase tracking-wider text-emerald-400">
                      Exámenes Clínicos ({athlete.clinicalHistory?.length || 0})
                    </span>
                  </div>
                  {openClinicalSections.exams ? (
                    <ChevronDown className="w-4 h-4 text-zinc-400" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-zinc-400" />
                  )}
                </button>

                {openClinicalSections.exams && (
                  <div className="px-4 pb-4 pt-1 border-t border-zinc-800/80 space-y-2.5">
                    {!athlete.clinicalHistory || athlete.clinicalHistory.length === 0 ? (
                      <p className="text-zinc-500 py-2">
                        No hay exámenes o condiciones clínicas registradas todavía.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {athlete.clinicalHistory.map((entry, idx) => (
                          <div
                            key={`${entry.condition}-${idx}`}
                            className="p-3 rounded-lg bg-zinc-900/70 border border-zinc-800 space-y-1"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-zinc-100">{entry.condition}</span>
                              <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-zinc-950 border border-zinc-700 text-cyan-300">
                                {entry.status}
                              </span>
                            </div>
                            <div className="flex flex-wrap gap-3 text-[11px] text-zinc-400">
                              {entry.diagnosedDate && <span>Fecha: {entry.diagnosedDate}</span>}
                              {entry.reportedVia && <span>Fuente: {entry.reportedVia}</span>}
                            </div>
                            {entry.notes && (
                              <p className="text-zinc-300 whitespace-pre-wrap">{entry.notes}</p>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* 2. Lesiones y Deficiencias (Read-only + EDIT INJURIES button) */}
              <div className="rounded-xl bg-zinc-950 border border-zinc-800 overflow-hidden">
                <button
                  type="button"
                  onClick={() =>
                    setOpenClinicalSections((prev) => ({ ...prev, injuries: !prev.injuries }))
                  }
                  className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-zinc-900/60 transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4 text-amber-400" />
                    <span className="text-xs font-bold uppercase tracking-wider text-amber-400">
                      Lesiones y Deficiencias ({(athlete.injuryHistory?.length || 0) + (athlete.activeInjuries?.length || 0)})
                    </span>
                  </div>
                  {openClinicalSections.injuries ? (
                    <ChevronDown className="w-4 h-4 text-zinc-400" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-zinc-400" />
                  )}
                </button>

                {openClinicalSections.injuries && (
                  <div className="px-4 pb-4 pt-2 border-t border-zinc-800/80 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-zinc-400">
                        Registro histórico de lesiones activas, previas y deficiencias cinéticas.
                      </span>
                      {onEditInjuries && (
                        <button
                          type="button"
                          onClick={onEditInjuries}
                          className="px-3 py-1 rounded-lg bg-amber-950/60 hover:bg-amber-900/70 text-amber-300 border border-amber-500/40 font-bold text-[11px] shrink-0"
                        >
                          EDIT INJURIES
                        </button>
                      )}
                    </div>

                    {athlete.activeInjuries && athlete.activeInjuries.length > 0 && (
                      <div className="space-y-1">
                        <div className="text-[10px] text-zinc-500 uppercase">Lesiones Activas</div>
                        <div className="flex flex-wrap gap-1.5">
                          {athlete.activeInjuries.map((inj, idx) => (
                            <span
                              key={`${inj}-${idx}`}
                              className="px-2 py-0.5 rounded bg-red-950/60 border border-red-700/60 text-red-200 text-[11px]"
                            >
                              {inj}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {athlete.injuryHistory && athlete.injuryHistory.length > 0 ? (
                      <div className="space-y-2">
                        <div className="text-[10px] text-zinc-500 uppercase">Historial Detallado</div>
                        {athlete.injuryHistory.map((item, idx) => (
                          <div
                            key={`${item.bodypart}-${item.date}-${idx}`}
                            className="p-2.5 rounded-lg bg-zinc-900/70 border border-zinc-800 space-y-1"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-zinc-100">
                                {item.bodypart} · {item.type}
                              </span>
                              <span className="text-[10px] text-zinc-300">
                                {item.severity} · {item.status}
                              </span>
                            </div>
                            <div className="text-[11px] text-zinc-400">Fecha: {item.date}</div>
                            {item.notes && (
                              <p className="text-zinc-300 whitespace-pre-wrap">{item.notes}</p>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : (
                      (!athlete.activeInjuries || athlete.activeInjuries.length === 0) && (
                        <p className="text-zinc-500">Sin lesiones registradas.</p>
                      )
                    )}

                    <div className="space-y-1">
                      <div className="text-[10px] text-zinc-500 uppercase">Deficiencias Cinéticas</div>
                      {athlete.kineticDeficiencies && athlete.kineticDeficiencies.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {athlete.kineticDeficiencies.map((def, idx) => (
                            <span
                              key={`${def}-${idx}`}
                              className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-cyan-300 text-[11px]"
                            >
                              {def}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <p className="text-zinc-500">Sin deficiencias cinéticas registradas.</p>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* 3. Salud Femenina (Solo si sex === 'FEMALE' y femaleHealth.enabled) */}
              {athlete.anthropometrics?.sex === 'FEMALE' && athlete.femaleHealth?.enabled && (
                <div className="rounded-xl bg-zinc-950 border border-rose-500/30 overflow-hidden">
                  <button
                    type="button"
                    onClick={() =>
                      setOpenClinicalSections((prev) => ({
                        ...prev,
                        femaleHealth: !prev.femaleHealth
                      }))
                    }
                    className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-zinc-900/60 transition-colors"
                  >
                    <div className="flex items-center gap-2">
                      <HeartPulse className="w-4 h-4 text-rose-400" />
                      <span className="text-xs font-bold uppercase tracking-wider text-rose-400">
                        Salud Femenina
                      </span>
                    </div>
                    {openClinicalSections.femaleHealth ? (
                      <ChevronDown className="w-4 h-4 text-zinc-400" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-zinc-400" />
                    )}
                  </button>

                  {openClinicalSections.femaleHealth && (
                    <div className="px-4 pb-4 pt-2 border-t border-zinc-800/80 space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px]">
                        <div>
                          <span className="text-zinc-500">Regularidad del ciclo: </span>
                          <span className="text-zinc-200">
                            {athlete.femaleHealth.cycleRegularity || 'No especificada'}
                          </span>
                        </div>
                        {athlete.femaleHealth.averageCycleLengthDays !== undefined && (
                          <div>
                            <span className="text-zinc-500">Duración promedio: </span>
                            <span className="text-zinc-200">
                              {athlete.femaleHealth.averageCycleLengthDays} días
                            </span>
                          </div>
                        )}
                        {athlete.femaleHealth.lastPeriodStart && (
                          <div>
                            <span className="text-zinc-500">Último inicio: </span>
                            <span className="text-zinc-200">{athlete.femaleHealth.lastPeriodStart}</span>
                          </div>
                        )}
                        {athlete.femaleHealth.hormonalContraception && (
                          <div>
                            <span className="text-zinc-500">Anticoncepción: </span>
                            <span className="text-zinc-200">
                              {athlete.femaleHealth.hormonalContraception}
                            </span>
                          </div>
                        )}
                      </div>

                      {athlete.femaleHealth.notes && (
                        <p className="text-zinc-300 text-[11px] whitespace-pre-wrap">
                          {athlete.femaleHealth.notes}
                        </p>
                      )}

                      {onOpenFemaleHealth && (
                        <div className="flex justify-end">
                          <button
                            type="button"
                            onClick={onOpenFemaleHealth}
                            className="px-3.5 py-1.5 rounded-lg bg-rose-950/60 hover:bg-rose-900/70 border border-rose-500/40 text-rose-200 font-bold text-[11px] flex items-center gap-1.5"
                          >
                            <HeartPulse className="w-3.5 h-3.5" />
                            <span>Abrir Salud Femenina</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB 4: PBs / PRs */}
          {activeTab === 'pbs' && (
            <div className="space-y-5">
              {/* Track PBs Table */}
              <div className="p-4 rounded-xl bg-zinc-950 border border-zinc-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-400">
                    Marcas Personales (PBs de Pista y Campo)
                  </h3>
                  <span className="text-[10px] text-zinc-500">
                    &gt;=400m se formatea M:SS.ms · Saltos/Lanzamientos en metros
                  </span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-zinc-800 text-[10px] text-zinc-400 uppercase">
                        <th className="py-2 pr-2">Evento</th>
                        <th className="py-2 pr-2">Marca</th>
                        <th className="py-2 pr-2">Tipo</th>
                        <th className="py-2 pr-2">Timing</th>
                        <th className="py-2 pr-2">Fecha</th>
                        <th className="py-2 pr-2">Competencia</th>
                        <th className="py-2 pr-2">Ciudad / Sede</th>
                        <th className="py-2 text-right">Eliminar</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/70">
                      {Object.entries(pbDetails).length === 0 ? (
                        <tr>
                          <td colSpan={8} className="py-3 text-zinc-500 text-center">
                            No hay PBs registrados todavía.
                          </td>
                        </tr>
                      ) : (
                        Object.entries(pbDetails).map(([eventKey, detail]) => {
                          const currentMarkType: MarkType =
                            detail.markType || (detail.isOfficial ? 'official' : 'training');
                          const currentTimingType: TimingType = detail.timingType || 'electronic';

                          return (
                            <tr key={eventKey} className="align-middle">
                              <td className="py-2 pr-2 font-bold text-cyan-300 whitespace-nowrap">
                                {eventKey}
                              </td>
                              <td className="py-2 pr-2">
                                <input
                                  type="text"
                                  value={detail.mark}
                                  onChange={(e) => handleUpdatePbField(eventKey, 'mark', e.target.value)}
                                  className="w-24 bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-100 tabular-nums focus:border-emerald-500 focus:outline-none"
                                />
                              </td>
                              <td className="py-2 pr-2">
                                <select
                                  value={currentMarkType}
                                  onChange={(e) =>
                                    handleUpdatePbField(eventKey, 'markType', e.target.value as MarkType)
                                  }
                                  className="bg-zinc-900 border border-zinc-700 rounded px-1.5 py-1 text-zinc-200 text-[11px] focus:border-emerald-500 focus:outline-none"
                                >
                                  <option value="official">{MARK_TYPE_LABELS.official}</option>
                                  <option value="training">{MARK_TYPE_LABELS.training}</option>
                                  <option value="test">{MARK_TYPE_LABELS.test}</option>
                                </select>
                              </td>
                              <td className="py-2 pr-2">
                                <select
                                  value={currentTimingType}
                                  onChange={(e) =>
                                    handleUpdatePbField(
                                      eventKey,
                                      'timingType',
                                      e.target.value as TimingType
                                    )
                                  }
                                  className="bg-zinc-900 border border-zinc-700 rounded px-1.5 py-1 text-zinc-200 text-[11px] focus:border-emerald-500 focus:outline-none"
                                >
                                  <option value="electronic">{TIMING_TYPE_LABELS.electronic}</option>
                                  <option value="manual">{TIMING_TYPE_LABELS.manual}</option>
                                </select>
                              </td>
                              <td className="py-2 pr-2">
                                <input
                                  type="date"
                                  value={detail.date && detail.date !== 'unknown' ? detail.date : ''}
                                  onChange={(e) =>
                                    handleUpdatePbField(eventKey, 'date', e.target.value || 'unknown')
                                  }
                                  className="w-32 bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-200 focus:border-emerald-500 focus:outline-none"
                                />
                              </td>
                              <td className="py-2 pr-2">
                                <input
                                  type="text"
                                  value={detail.competition || ''}
                                  onChange={(e) =>
                                    handleUpdatePbField(eventKey, 'competition', e.target.value)
                                  }
                                  placeholder="Campeonato..."
                                  className="w-32 bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                                />
                              </td>
                              <td className="py-2 pr-2">
                                <input
                                  type="text"
                                  value={detail.location || ''}
                                  onChange={(e) =>
                                    handleUpdatePbField(eventKey, 'location', e.target.value)
                                  }
                                  placeholder="Ciudad / Sede..."
                                  className="w-28 bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                                />
                              </td>
                              <td className="py-2 text-right">
                                <button
                                  type="button"
                                  onClick={() => handleDeletePb(eventKey)}
                                  className="p-1 rounded hover:bg-zinc-800 text-zinc-500 hover:text-red-400"
                                  title={`Eliminar ${eventKey}`}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Add PB Row */}
                <div className="pt-3 border-t border-zinc-800 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2 items-center">
                  <input
                    type="text"
                    value={newPbEvent}
                    onChange={(e) => setNewPbEvent(e.target.value)}
                    placeholder="Evento (ej. 800m)"
                    className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={newPbMark}
                    onChange={(e) => setNewPbMark(e.target.value)}
                    placeholder="Marca (1:52.40 / 7.92m)"
                    className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                  />
                  <select
                    value={newPbMarkType}
                    onChange={(e) => setNewPbMarkType(e.target.value as MarkType)}
                    aria-label="Mark Type"
                    className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                  >
                    <option value="official">Oficial</option>
                    <option value="training">Entrenamiento</option>
                    <option value="test">Test / Control</option>
                  </select>
                  <select
                    value={newPbTimingType}
                    onChange={(e) => setNewPbTimingType(e.target.value as TimingType)}
                    aria-label="Timing Type"
                    className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                  >
                    <option value="electronic">Electrónico</option>
                    <option value="manual">Manual</option>
                  </select>
                  <input
                    type="date"
                    value={newPbDate}
                    onChange={(e) => setNewPbDate(e.target.value)}
                    className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-zinc-200 focus:border-emerald-500 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={newPbComp}
                    onChange={(e) => setNewPbComp(e.target.value)}
                    placeholder="Competencia"
                    className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={newPbLoc}
                    onChange={(e) => setNewPbLoc(e.target.value)}
                    placeholder="Ciudad / Sede"
                    className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleAddPb}
                    className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-emerald-400 font-bold flex items-center justify-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add PB</span>
                  </button>
                </div>
              </div>

              {/* Weight Room Power Records Table */}
              <div className="p-4 rounded-xl bg-zinc-950 border border-zinc-800 space-y-3">
                <h3 className="text-xs font-bold uppercase tracking-wider text-cyan-400">
                  Power Records (Sala de Fuerza / 1RM)
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-zinc-800 text-[10px] text-zinc-400 uppercase">
                        <th className="py-2 pr-2">Ejercicio</th>
                        <th className="py-2 pr-2">Máximo (kg)</th>
                        <th className="py-2 pr-2">Tipo</th>
                        <th className="py-2 pr-2">Timing</th>
                        <th className="py-2 pr-2">Fecha</th>
                        <th className="py-2 text-right">Eliminar</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/70">
                      {powerRecords.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-3 text-zinc-500 text-center">
                            No hay Power Records registrados todavía.
                          </td>
                        </tr>
                      ) : (
                        powerRecords.map((rec, idx) => (
                          <tr key={`${rec.liftName}-${idx}`}>
                            <td className="py-2 pr-2">
                              <input
                                type="text"
                                value={rec.liftName}
                                onChange={(e) =>
                                  handleUpdatePowerRecord(idx, 'liftName', e.target.value)
                                }
                                className="w-40 bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                              />
                            </td>
                            <td className="py-2 pr-2">
                              <input
                                type="number"
                                value={rec.maxKg}
                                onChange={(e) =>
                                  handleUpdatePowerRecord(
                                    idx,
                                    'maxKg',
                                    parseFloat(e.target.value) || 0
                                  )
                                }
                                className="w-24 bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-100 tabular-nums focus:border-emerald-500 focus:outline-none"
                              />
                            </td>
                            <td className="py-2 pr-2">
                              <select
                                value={rec.markType || 'training'}
                                onChange={(e) =>
                                  handleUpdatePowerRecord(idx, 'markType', e.target.value)
                                }
                                className="bg-zinc-900 border border-zinc-700 rounded px-1.5 py-1 text-zinc-200 text-[11px] focus:border-emerald-500 focus:outline-none"
                              >
                                <option value="official">Oficial</option>
                                <option value="training">Entrenamiento</option>
                                <option value="test">Test / Control</option>
                              </select>
                            </td>
                            <td className="py-2 pr-2">
                              <select
                                value={rec.timingType || 'manual'}
                                onChange={(e) =>
                                  handleUpdatePowerRecord(idx, 'timingType', e.target.value)
                                }
                                className="bg-zinc-900 border border-zinc-700 rounded px-1.5 py-1 text-zinc-200 text-[11px] focus:border-emerald-500 focus:outline-none"
                              >
                                <option value="electronic">Electrónico</option>
                                <option value="manual">Manual</option>
                              </select>
                            </td>
                            <td className="py-2 pr-2">
                              <input
                                type="text"
                                value={rec.date || ''}
                                onChange={(e) =>
                                  handleUpdatePowerRecord(idx, 'date', e.target.value)
                                }
                                placeholder="YYYY-MM-DD"
                                className="w-32 bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-200 focus:border-emerald-500 focus:outline-none"
                              />
                            </td>
                            <td className="py-2 text-right">
                              <button
                                type="button"
                                onClick={() => handleDeletePowerRecord(idx)}
                                className="p-1 rounded hover:bg-zinc-800 text-zinc-500 hover:text-red-400"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Add PR Row */}
                <div className="pt-3 border-t border-zinc-800 grid grid-cols-1 sm:grid-cols-6 gap-2">
                  <input
                    type="text"
                    value={newLiftName}
                    onChange={(e) => setNewLiftName(e.target.value)}
                    placeholder="Ejercicio (ej. Hang Clean)"
                    className="sm:col-span-2 bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                  />
                  <input
                    type="number"
                    value={newLiftKg}
                    onChange={(e) => setNewLiftKg(e.target.value)}
                    placeholder="Peso (kg)"
                    className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                  />
                  <select
                    value={newLiftMarkType}
                    onChange={(e) => setNewLiftMarkType(e.target.value as MarkType)}
                    className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                  >
                    <option value="official">Oficial</option>
                    <option value="training">Entrenamiento</option>
                    <option value="test">Test / Control</option>
                  </select>
                  <select
                    value={newLiftTimingType}
                    onChange={(e) => setNewLiftTimingType(e.target.value as TimingType)}
                    className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                  >
                    <option value="electronic">Electrónico</option>
                    <option value="manual">Manual</option>
                  </select>
                  <div className="flex gap-2">
                    <input
                      type="date"
                      value={newLiftDate}
                      onChange={(e) => setNewLiftDate(e.target.value)}
                      className="min-w-0 flex-1 bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-zinc-200 focus:border-emerald-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleAddPowerRecord}
                      className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-cyan-400 font-bold flex items-center justify-center gap-1 shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add PR</span>
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={handleSavePbsAndPrs}
                  className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold text-xs flex items-center gap-2 disabled:opacity-50"
                >
                  <Save className="w-4 h-4" />
                  <span>{isSaving ? 'Guardando...' : 'Guardar PBs y PRs'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
