import React, { useState, useEffect } from 'react';
import {
  User,
  Trophy,
  Calendar,
  X,
  Plus,
  Trash2,
  Edit2,
  Save,
  CheckCircle2,
  AlertCircle,
  Activity
} from 'lucide-react';
import {
  AthleteProfile,
  PersonalBestDetail,
  PowerRecord
} from '../types';
import { updateAthleteProfile } from '../lib/firebase';
import { BodyCompositionSection } from './BodyCompositionSection';

interface AthleteProfileModalProps {
  athlete: AthleteProfile;
  setAthlete: React.Dispatch<React.SetStateAction<AthleteProfile>>;
  isOpen: boolean;
  onClose: () => void;
}

type ProfileTab = 'identidad' | 'composicion' | 'pbs' | 'experiencia';

function buildInitialPbDetails(athlete: AthleteProfile): Record<string, PersonalBestDetail> {
  const merged: Record<string, PersonalBestDetail> = {};
  if (athlete.personalBests) {
    for (const [event, mark] of Object.entries(athlete.personalBests)) {
      if (typeof mark === 'string' && mark.trim().length > 0) {
        merged[event] = {
          mark,
          date: 'unknown',
          source: 'manual'
        };
      }
    }
  }
  if (athlete.personalBestDetails) {
    for (const [event, detail] of Object.entries(athlete.personalBestDetails)) {
      if (detail && typeof detail === 'object' && detail.mark) {
        merged[event] = {
          mark: detail.mark,
          date: detail.date || 'unknown',
          ...(detail.competition ? { competition: detail.competition } : {}),
          ...(detail.location ? { location: detail.location } : {}),
          ...(detail.isOfficial !== undefined ? { isOfficial: detail.isOfficial } : {}),
          source: detail.source || 'manual'
        };
      }
    }
  }
  return merged;
}

export const AthleteProfileModal: React.FC<AthleteProfileModalProps> = ({
  athlete,
  setAthlete,
  isOpen,
  onClose
}) => {
  const [activeTab, setActiveTab] = useState<ProfileTab>('identidad');
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);

  // Tab 1: Identidad state
  const [isEditingIdentity, setIsEditingIdentity] = useState(false);
  const [name, setName] = useState(athlete.name || '');
  const [sex, setSex] = useState(athlete.anthropometrics?.sex || 'MALE');
  const [age, setAge] = useState<number>(athlete.anthropometrics?.age || 0);
  const [heightCm, setHeightCm] = useState<number>(athlete.anthropometrics?.heightCm || 0);
  const [weightKg, setWeightKg] = useState<number>(athlete.anthropometrics?.weightKg || 0);
  const [inseamCm, setInseamCm] = useState<string>(
    athlete.anthropometrics?.inseamCm !== null && athlete.anthropometrics?.inseamCm !== undefined
      ? String(athlete.anthropometrics.inseamCm)
      : ''
  );

  // Tab 2: PBs / PRs state
  const [pbDetails, setPbDetails] = useState<Record<string, PersonalBestDetail>>(() =>
    buildInitialPbDetails(athlete)
  );
  const [newPbEvent, setNewPbEvent] = useState('');
  const [newPbMark, setNewPbMark] = useState('');
  const [newPbDate, setNewPbDate] = useState('');
  const [newPbComp, setNewPbComp] = useState('');
  const [newPbLoc, setNewPbLoc] = useState('');
  const [newPbOfficial, setNewPbOfficial] = useState(false);

  const [powerRecords, setPowerRecords] = useState<PowerRecord[]>(athlete.powerRecords || []);
  const [newLiftName, setNewLiftName] = useState('');
  const [newLiftKg, setNewLiftKg] = useState('');
  const [newLiftDate, setNewLiftDate] = useState('');

  // Tab 4: Experiencia state (single optional integer)
  const [yearsOfExperience, setYearsOfExperience] = useState<number | undefined>(
    athlete.yearsOfExperience
  );

  useEffect(() => {
    if (!isOpen) return;
    setSaveError(null);
    setSaveSuccess(null);
    setIsEditingIdentity(false);

    setName(athlete.name || '');
    setSex(athlete.anthropometrics?.sex || 'MALE');
    setAge(athlete.anthropometrics?.age || 0);
    setHeightCm(athlete.anthropometrics?.heightCm || 0);
    setWeightKg(athlete.anthropometrics?.weightKg || 0);
    setInseamCm(
      athlete.anthropometrics?.inseamCm !== null && athlete.anthropometrics?.inseamCm !== undefined
        ? String(athlete.anthropometrics.inseamCm)
        : ''
    );

    setPbDetails(buildInitialPbDetails(athlete));
    setPowerRecords(athlete.powerRecords || []);
    setYearsOfExperience(athlete.yearsOfExperience);
  }, [isOpen, athlete]);

  if (!isOpen) return null;

  const notifySaved = (msg: string) => {
    setSaveError(null);
    setSaveSuccess(msg);
    setTimeout(() => setSaveSuccess(null), 3000);
  };

  // Save Tab 1: Identidad
  const handleSaveIdentity = async () => {
    setIsSaving(true);
    setSaveError(null);
    try {
      const parsedInseam = inseamCm.trim() ? parseFloat(inseamCm) : null;
      const updates: Partial<AthleteProfile> = {
        name: name.trim() || athlete.name,
        anthropometrics: {
          ...athlete.anthropometrics,
          sex,
          age: Number(age) || 0,
          heightCm: Number(heightCm) || 0,
          weightKg: Number(weightKg) || 0,
          inseamCm: parsedInseam && !isNaN(parsedInseam) && parsedInseam > 0 ? parsedInseam : null
        }
      };

      await updateAthleteProfile(athlete.id, updates);
      setAthlete(prev => ({
        ...prev,
        ...updates,
        anthropometrics: updates.anthropometrics!
      }));
      setIsEditingIdentity(false);
      notifySaved('Identidad y biometría guardadas.');
    } catch (err: any) {
      setSaveError(err?.message || 'Error guardando identidad en Firestore.');
    } finally {
      setIsSaving(false);
    }
  };

  // Tab 2 helpers
  const handleUpdatePbField = (
    eventKey: string,
    field: keyof PersonalBestDetail,
    value: string | boolean
  ) => {
    setPbDetails(prev => ({
      ...prev,
      [eventKey]: {
        ...prev[eventKey],
        [field]: value
      }
    }));
  };

  const handleDeletePb = (eventKey: string) => {
    setPbDetails(prev => {
      const next = { ...prev };
      delete next[eventKey];
      return next;
    });
  };

  const handleAddPb = () => {
    const ev = newPbEvent.trim();
    const mark = newPbMark.trim();
    if (!ev || !mark) return;
    setPbDetails(prev => ({
      ...prev,
      [ev]: {
        mark,
        date: newPbDate || 'unknown',
        ...(newPbComp.trim() ? { competition: newPbComp.trim() } : {}),
        ...(newPbLoc.trim() ? { location: newPbLoc.trim() } : {}),
        isOfficial: newPbOfficial,
        source: 'manual'
      }
    }));
    setNewPbEvent('');
    setNewPbMark('');
    setNewPbDate('');
    setNewPbComp('');
    setNewPbLoc('');
    setNewPbOfficial(false);
  };

  const handleUpdatePowerRecord = (index: number, field: keyof PowerRecord, value: string | number) => {
    setPowerRecords(prev =>
      prev.map((rec, i) => (i === index ? { ...rec, [field]: value } : rec))
    );
  };

  const handleDeletePowerRecord = (index: number) => {
    setPowerRecords(prev => prev.filter((_, i) => i !== index));
  };

  const handleAddPowerRecord = () => {
    const lift = newLiftName.trim();
    const kg = parseFloat(newLiftKg);
    if (!lift || isNaN(kg)) return;
    setPowerRecords(prev => [
      ...prev,
      {
        liftName: lift,
        maxKg: kg,
        ...(newLiftDate ? { date: newLiftDate } : {})
      }
    ]);
    setNewLiftName('');
    setNewLiftKg('');
    setNewLiftDate('');
  };

  const handleSavePbsAndPrs = async () => {
    setIsSaving(true);
    setSaveError(null);
    try {
      const cleanDetails: Record<string, PersonalBestDetail> = {};
      const cleanFlatPbs: Record<string, string> = {};

      for (const [k, detail] of Object.entries(pbDetails)) {
        const mark = (detail?.mark || '').trim();
        if (!mark) continue;
        cleanFlatPbs[k] = mark;
        cleanDetails[k] = {
          mark,
          date: (detail.date || '').trim() || 'unknown',
          ...(detail.competition?.trim() ? { competition: detail.competition.trim() } : {}),
          ...(detail.location?.trim() ? { location: detail.location.trim() } : {}),
          ...(detail.isOfficial !== undefined ? { isOfficial: Boolean(detail.isOfficial) } : {}),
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

      const cleanPowerRecords = powerRecords
        .filter(r => r.liftName.trim() && !isNaN(Number(r.maxKg)))
        .map(r => ({
          liftName: r.liftName.trim(),
          maxKg: Number(r.maxKg),
          ...(r.date?.trim() ? { date: r.date.trim() } : {})
        }));

      await updateAthleteProfile(athlete.id, {
        personalBests: firestoreFlatPbs,
        personalBestDetails: firestoreDetails,
        powerRecords: cleanPowerRecords
      });

      setAthlete(prev => ({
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

  // Tab 4 helper: Experiencia
  const handleSaveExperience = async () => {
    setIsSaving(true);
    setSaveError(null);
    try {
      const normalizedYears =
        yearsOfExperience !== undefined && Number.isFinite(yearsOfExperience)
          ? Math.max(0, Math.min(60, Math.round(yearsOfExperience)))
          : undefined;

      await updateAthleteProfile(
        athlete.id,
        normalizedYears !== undefined ? { yearsOfExperience: normalizedYears } : {}
      );

      setAthlete((prev) => {
        if (normalizedYears !== undefined) {
          return { ...prev, yearsOfExperience: normalizedYears };
        }
        const next = { ...prev };
        delete next.yearsOfExperience;
        return next;
      });
      notifySaved('Experiencia deportiva guardada.');
    } catch (err: any) {
      setSaveError(err?.message || 'Error guardando experiencia en Firestore.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-zinc-950/90 backdrop-blur-md flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="w-full max-w-4xl bg-zinc-900 border border-emerald-500/40 rounded-2xl shadow-2xl p-5 sm:p-6 my-6 font-sans text-zinc-100">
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
          <button
            type="button"
            onClick={() => setActiveTab('experiencia')}
            className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 border transition-colors ${
              activeTab === 'experiencia'
                ? 'bg-emerald-500 text-zinc-950 border-emerald-400 font-bold'
                : 'bg-zinc-950 text-zinc-300 border-zinc-800 hover:bg-zinc-800'
            }`}
          >
            <Calendar className="w-3.5 h-3.5" />
            <span>Experiencia</span>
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
          {/* TAB 1: IDENTIDAD */}
          {activeTab === 'identidad' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-400">
                  Identidad y Biometría Base
                </h3>
                <button
                  type="button"
                  onClick={() => setIsEditingIdentity(prev => !prev)}
                  className="px-3 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 flex items-center gap-1.5 text-[11px]"
                >
                  {isEditingIdentity ? <X className="w-3.5 h-3.5" /> : <Edit2 className="w-3.5 h-3.5" />}
                  <span>{isEditingIdentity ? 'CANCEL' : 'EDIT'}</span>
                </button>
              </div>

              {!isEditingIdentity ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 p-4 rounded-xl bg-zinc-950 border border-zinc-800">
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
                    <div className="text-emerald-400 font-semibold mt-0.5">{athlete.role || 'ATHLETE'}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-zinc-500 uppercase">Sexo</div>
                    <div className="text-zinc-100 mt-0.5">{athlete.anthropometrics?.sex || 'N/A'}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-zinc-500 uppercase">Edad</div>
                    <div className="text-zinc-100 mt-0.5">{athlete.anthropometrics?.age || 0} años</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-zinc-500 uppercase">Estatura</div>
                    <div className="text-zinc-100 mt-0.5">{athlete.anthropometrics?.heightCm || 0} cm</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-zinc-500 uppercase">Peso</div>
                    <div className="text-zinc-100 mt-0.5">{athlete.anthropometrics?.weightKg || 0} kg</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-zinc-500 uppercase">Entrepierna (Inseam)</div>
                    <div className="text-zinc-100 mt-0.5">
                      {athlete.anthropometrics?.inseamCm ? `${athlete.anthropometrics.inseamCm} cm` : 'N/A'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-zinc-500 uppercase">Eventos</div>
                    <div className="text-cyan-300 mt-0.5">{(athlete.targetEvents || []).join(', ') || 'N/A'}</div>
                  </div>
                </div>
              ) : (
                <div className="p-4 rounded-xl bg-zinc-950 border border-zinc-800 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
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
                      <label className="block text-[11px] text-zinc-400 mb-1">Sexo</label>
                      <select
                        value={sex}
                        onChange={(e) => setSex(e.target.value)}
                        className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                      >
                        <option value="MALE">MALE</option>
                        <option value="FEMALE">FEMALE</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] text-zinc-400 mb-1">Edad (años)</label>
                      <input
                        type="number"
                        value={age}
                        onChange={(e) => setAge(parseInt(e.target.value, 10) || 0)}
                        className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-zinc-400 mb-1">Estatura (cm)</label>
                      <input
                        type="number"
                        value={heightCm}
                        onChange={(e) => setHeightCm(parseFloat(e.target.value) || 0)}
                        className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-zinc-400 mb-1">Peso (kg)</label>
                      <input
                        type="number"
                        value={weightKg}
                        onChange={(e) => setWeightKg(parseFloat(e.target.value) || 0)}
                        className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-zinc-400 mb-1">Entrepierna / Inseam (cm)</label>
                      <input
                        type="number"
                        value={inseamCm}
                        onChange={(e) => setInseamCm(e.target.value)}
                        placeholder="Opcional"
                        className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                      />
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
            <BodyCompositionSection athlete={athlete} setAthlete={setAthlete} />
          )}

          {/* TAB 3: PBs / PRs */}
          {activeTab === 'pbs' && (
            <div className="space-y-5">
              {/* Track PBs Table */}
              <div className="p-4 rounded-xl bg-zinc-950 border border-zinc-800 space-y-3">
                <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-400">
                  Marcas Personales (PBs de Pista y Campo)
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-zinc-800 text-[10px] text-zinc-400 uppercase">
                        <th className="py-2 pr-2">Evento</th>
                        <th className="py-2 pr-2">Marca</th>
                        <th className="py-2 pr-2">Fecha</th>
                        <th className="py-2 pr-2">Competencia</th>
                        <th className="py-2 pr-2">Ciudad / Sede</th>
                        <th className="py-2 pr-2 text-center">Oficial</th>
                        <th className="py-2 text-right">Eliminar</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/70">
                      {Object.entries(pbDetails).length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-3 text-zinc-500 text-center">
                            No hay PBs registrados todavía.
                          </td>
                        </tr>
                      ) : (
                        Object.entries(pbDetails).map(([eventKey, detail]) => (
                          <tr key={eventKey} className="align-middle">
                            <td className="py-2 pr-2 font-bold text-cyan-300 whitespace-nowrap">{eventKey}</td>
                            <td className="py-2 pr-2">
                              <input
                                type="text"
                                value={detail.mark}
                                onChange={(e) => handleUpdatePbField(eventKey, 'mark', e.target.value)}
                                className="w-24 bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                              />
                            </td>
                            <td className="py-2 pr-2">
                              <input
                                type="date"
                                value={detail.date && detail.date !== 'unknown' ? detail.date : ''}
                                onChange={(e) => handleUpdatePbField(eventKey, 'date', e.target.value || 'unknown')}
                                className="w-32 bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-200 focus:border-emerald-500 focus:outline-none"
                              />
                            </td>
                            <td className="py-2 pr-2">
                              <input
                                type="text"
                                value={detail.competition || ''}
                                onChange={(e) => handleUpdatePbField(eventKey, 'competition', e.target.value)}
                                placeholder="Campeonato..."
                                className="w-36 bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                              />
                            </td>
                            <td className="py-2 pr-2">
                              <input
                                type="text"
                                value={detail.location || ''}
                                onChange={(e) => handleUpdatePbField(eventKey, 'location', e.target.value)}
                                placeholder="Ciudad..."
                                className="w-28 bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                              />
                            </td>
                            <td className="py-2 pr-2 text-center">
                              <input
                                type="checkbox"
                                checked={Boolean(detail.isOfficial)}
                                onChange={(e) => handleUpdatePbField(eventKey, 'isOfficial', e.target.checked)}
                                className="accent-emerald-500 w-4 h-4"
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
                        ))
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Add PB Row */}
                <div className="pt-3 border-t border-zinc-800 grid grid-cols-2 sm:grid-cols-6 gap-2 items-center">
                  <input
                    type="text"
                    value={newPbEvent}
                    onChange={(e) => setNewPbEvent(e.target.value)}
                    placeholder="Evento (ej. 100m)"
                    className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={newPbMark}
                    onChange={(e) => setNewPbMark(e.target.value)}
                    placeholder="Marca (ej. 10.45s)"
                    className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                  />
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
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={newPbLoc}
                      onChange={(e) => setNewPbLoc(e.target.value)}
                      placeholder="Sede"
                      className="w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                    />
                    <label className="flex items-center gap-1 text-[10px] text-zinc-400 shrink-0">
                      <input
                        type="checkbox"
                        checked={newPbOfficial}
                        onChange={(e) => setNewPbOfficial(e.target.checked)}
                        className="accent-emerald-500"
                      />
                      Of.
                    </label>
                  </div>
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
                        <th className="py-2 pr-2">Fecha</th>
                        <th className="py-2 text-right">Eliminar</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/70">
                      {powerRecords.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="py-3 text-zinc-500 text-center">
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
                                onChange={(e) => handleUpdatePowerRecord(idx, 'liftName', e.target.value)}
                                className="w-44 bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                              />
                            </td>
                            <td className="py-2 pr-2">
                              <input
                                type="number"
                                value={rec.maxKg}
                                onChange={(e) => handleUpdatePowerRecord(idx, 'maxKg', parseFloat(e.target.value) || 0)}
                                className="w-24 bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                              />
                            </td>
                            <td className="py-2 pr-2">
                              <input
                                type="text"
                                value={rec.date || ''}
                                onChange={(e) => handleUpdatePowerRecord(idx, 'date', e.target.value)}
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
                <div className="pt-3 border-t border-zinc-800 grid grid-cols-1 sm:grid-cols-4 gap-2">
                  <input
                    type="text"
                    value={newLiftName}
                    onChange={(e) => setNewLiftName(e.target.value)}
                    placeholder="Ejercicio (ej. Hang Clean)"
                    className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                  />
                  <input
                    type="number"
                    value={newLiftKg}
                    onChange={(e) => setNewLiftKg(e.target.value)}
                    placeholder="Peso (kg)"
                    className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none"
                  />
                  <input
                    type="date"
                    value={newLiftDate}
                    onChange={(e) => setNewLiftDate(e.target.value)}
                    className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-zinc-200 focus:border-emerald-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleAddPowerRecord}
                    className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-cyan-400 font-bold flex items-center justify-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add PR</span>
                  </button>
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

          {/* TAB 4: EXPERIENCIA DEPORTIVA */}
          {activeTab === 'experiencia' && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-zinc-950 border border-zinc-800 space-y-3">
                <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-400">
                  Experiencia Deportiva
                </h3>
                <div className="max-w-xs">
                  <label className="block text-[11px] text-zinc-300 mb-1">
                    Años de experiencia deportiva
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="60"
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
                    className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 tabular-nums focus:border-emerald-500 focus:outline-none"
                  />
                  <p className="text-xs text-zinc-500 mt-1.5">
                    Número entero de años entrenando atletismo. Sin fechas, sin hitos.
                  </p>
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={handleSaveExperience}
                  className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold text-xs flex items-center gap-2 disabled:opacity-50"
                >
                  <Save className="w-4 h-4" />
                  <span>{isSaving ? 'Guardando...' : 'Guardar Experiencia'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
