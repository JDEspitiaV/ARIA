import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Droplets,
  Info,
  Ruler,
  Save,
  Scale
} from 'lucide-react';
import {
  Anthropometrics,
  AthleteProfile,
  BodyComposition,
  BodyMeasurements
} from '../types';
import {
  MEASUREMENT_REFERENCE,
  getMeasurementsForEvents
} from '../data/measurementReference';
import {
  DEFAULT_ACTIVITY_FACTOR,
  computeBMI,
  computeBMRMifflinStJeor,
  computeTDEE
} from '../lib/bodyCompositionCalc';
import { updateAthleteProfile } from '../lib/firebase';

interface BodyCompositionSectionProps {
  athlete: AthleteProfile;
  setAthlete: React.Dispatch<React.SetStateAction<AthleteProfile>>;
}

type BilateralFormValue = { left: string; right: string };
type MeasurementsFormState = Record<string, string | BilateralFormValue>;

function parseOptionalFloat(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parsed = parseFloat(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function buildMeasurementsForm(measurements?: BodyMeasurements): MeasurementsFormState {
  const state: MeasurementsFormState = {};
  for (const entry of MEASUREMENT_REFERENCE) {
    const rawVal = measurements ? measurements[entry.key] : undefined;
    if (entry.bilateral) {
      const pair =
        rawVal && typeof rawVal === 'object' ? (rawVal as { left?: number; right?: number }) : undefined;
      state[entry.key] = {
        left: typeof pair?.left === 'number' && Number.isFinite(pair.left) ? String(pair.left) : '',
        right: typeof pair?.right === 'number' && Number.isFinite(pair.right) ? String(pair.right) : ''
      };
    } else {
      state[entry.key] = typeof rawVal === 'number' && Number.isFinite(rawVal) ? String(rawVal) : '';
    }
  }
  return state;
}

export const BodyCompositionSection: React.FC<BodyCompositionSectionProps> = ({
  athlete,
  setAthlete
}) => {
  const bc = athlete.bodyComposition;
  const anthro = athlete.anthropometrics;

  // Base physical metrics (moved from Identity to Composition hub)
  const [heightCmInput, setHeightCmInput] = useState<string>(
    anthro?.heightCm && anthro.heightCm > 0 ? String(anthro.heightCm) : ''
  );
  const [weightKgInput, setWeightKgInput] = useState<string>(
    anthro?.weightKg && anthro.weightKg > 0 ? String(anthro.weightKg) : ''
  );
  const [inseamCmInput, setInseamCmInput] = useState<string>(
    anthro?.inseamCm !== null && anthro?.inseamCm !== undefined && anthro.inseamCm > 0
      ? String(anthro.inseamCm)
      : ''
  );

  // Composition & physiological metrics
  const [bodyFatPercent, setBodyFatPercent] = useState<string>(
    bc?.bodyFatPercent !== undefined ? String(bc.bodyFatPercent) : ''
  );
  const [boneMassKg, setBoneMassKg] = useState<string>(
    bc?.boneMassKg !== undefined ? String(bc.boneMassKg) : ''
  );
  const [muscleMassKg, setMuscleMassKg] = useState<string>(
    bc?.muscleMassKg !== undefined ? String(bc.muscleMassKg) : ''
  );
  const [waterKg, setWaterKg] = useState<string>(
    bc?.waterKg !== undefined ? String(bc.waterKg) : ''
  );
  const [waterPercent, setWaterPercent] = useState<string>(
    bc?.waterPercent !== undefined ? String(bc.waterPercent) : ''
  );
  const [measurementMethod, setMeasurementMethod] = useState<'dexa' | 'bia'>(
    bc?.measurementMethod || 'bia'
  );

  const [vo2maxMlKgMin, setVo2maxMlKgMin] = useState<string>(
    bc?.vo2maxMlKgMin !== undefined ? String(bc.vo2maxMlKgMin) : ''
  );
  const [lactateThresholdMmolL, setLactateThresholdMmolL] = useState<string>(
    bc?.lactateThresholdMmolL !== undefined ? String(bc.lactateThresholdMmolL) : ''
  );
  const [activityFactorInput, setActivityFactorInput] = useState<string>(
    bc?.activityFactor !== undefined ? String(bc.activityFactor) : String(DEFAULT_ACTIVITY_FACTOR)
  );
  const [bmrOverrideEnabled, setBmrOverrideEnabled] = useState<boolean>(
    typeof bc?.bmrKcal === 'number' && Number.isFinite(bc.bmrKcal)
  );
  const [bmrKcalInput, setBmrKcalInput] = useState<string>(
    bc?.bmrKcal !== undefined ? String(bc.bmrKcal) : ''
  );
  const [tdeeOverrideEnabled, setTdeeOverrideEnabled] = useState<boolean>(
    typeof bc?.tdeeKcal === 'number' && Number.isFinite(bc.tdeeKcal)
  );
  const [tdeeKcalInput, setTdeeKcalInput] = useState<string>(
    bc?.tdeeKcal !== undefined ? String(bc.tdeeKcal) : ''
  );
  const [notes, setNotes] = useState<string>(bc?.notes || '');

  const [measurementsForm, setMeasurementsForm] = useState<MeasurementsFormState>(() =>
    buildMeasurementsForm(athlete.bodyMeasurements)
  );
  const [howToMeasureOpen, setHowToMeasureOpen] = useState<boolean>(false);

  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);
  const saveSuccessTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const nextAnthro = athlete.anthropometrics;
    setHeightCmInput(
      nextAnthro?.heightCm && nextAnthro.heightCm > 0 ? String(nextAnthro.heightCm) : ''
    );
    setWeightKgInput(
      nextAnthro?.weightKg && nextAnthro.weightKg > 0 ? String(nextAnthro.weightKg) : ''
    );
    setInseamCmInput(
      nextAnthro?.inseamCm !== null && nextAnthro?.inseamCm !== undefined && nextAnthro.inseamCm > 0
        ? String(nextAnthro.inseamCm)
        : ''
    );

    const nextBc = athlete.bodyComposition;
    setBodyFatPercent(nextBc?.bodyFatPercent !== undefined ? String(nextBc.bodyFatPercent) : '');
    setBoneMassKg(nextBc?.boneMassKg !== undefined ? String(nextBc.boneMassKg) : '');
    setMuscleMassKg(nextBc?.muscleMassKg !== undefined ? String(nextBc.muscleMassKg) : '');
    setWaterKg(nextBc?.waterKg !== undefined ? String(nextBc.waterKg) : '');
    setWaterPercent(nextBc?.waterPercent !== undefined ? String(nextBc.waterPercent) : '');
    setMeasurementMethod(nextBc?.measurementMethod || 'bia');
    setVo2maxMlKgMin(nextBc?.vo2maxMlKgMin !== undefined ? String(nextBc.vo2maxMlKgMin) : '');
    setLactateThresholdMmolL(
      nextBc?.lactateThresholdMmolL !== undefined ? String(nextBc.lactateThresholdMmolL) : ''
    );
    setActivityFactorInput(
      nextBc?.activityFactor !== undefined
        ? String(nextBc.activityFactor)
        : String(DEFAULT_ACTIVITY_FACTOR)
    );
    setBmrOverrideEnabled(typeof nextBc?.bmrKcal === 'number' && Number.isFinite(nextBc.bmrKcal));
    setBmrKcalInput(nextBc?.bmrKcal !== undefined ? String(nextBc.bmrKcal) : '');
    setTdeeOverrideEnabled(typeof nextBc?.tdeeKcal === 'number' && Number.isFinite(nextBc.tdeeKcal));
    setTdeeKcalInput(nextBc?.tdeeKcal !== undefined ? String(nextBc.tdeeKcal) : '');
    setNotes(nextBc?.notes || '');
    setMeasurementsForm(buildMeasurementsForm(athlete.bodyMeasurements));
  }, [athlete]);

  // Live auto-calculated metrics using live form height & weight
  const heightCm = parseOptionalFloat(heightCmInput) ?? (athlete.anthropometrics?.heightCm || 0);
  const weightKg = parseOptionalFloat(weightKgInput) ?? (athlete.anthropometrics?.weightKg || 0);
  const age = athlete.anthropometrics?.age || 0;
  const sex = athlete.anthropometrics?.sex;

  const computedBmi = computeBMI(heightCm, weightKg);
  const computedBmr = computeBMRMifflinStJeor(sex, age, heightCm, weightKg);

  const parsedMuscleKg = parseOptionalFloat(muscleMassKg);
  const muscleMassPercent: number | null =
    parsedMuscleKg !== undefined && parsedMuscleKg > 0 && weightKg > 0
      ? Math.round((parsedMuscleKg / weightKg) * 1000) / 10
      : typeof bc?.muscleMassPercent === 'number' && Number.isFinite(bc.muscleMassPercent)
        ? bc.muscleMassPercent
        : null;

  const parsedBmrOverride = bmrOverrideEnabled ? parseOptionalFloat(bmrKcalInput) : undefined;
  const effectiveBmr =
    bmrOverrideEnabled && parsedBmrOverride !== undefined && parsedBmrOverride > 0
      ? Math.round(parsedBmrOverride)
      : computedBmr;

  const parsedActivityFactor = parseOptionalFloat(activityFactorInput);
  const effectiveActivityFactor =
    parsedActivityFactor !== undefined && parsedActivityFactor > 0
      ? parsedActivityFactor
      : DEFAULT_ACTIVITY_FACTOR;

  const computedTdee = computeTDEE(effectiveBmr, effectiveActivityFactor);
  const parsedTdeeOverride = tdeeOverrideEnabled ? parseOptionalFloat(tdeeKcalInput) : undefined;
  const effectiveTdee =
    tdeeOverrideEnabled && parsedTdeeOverride !== undefined && parsedTdeeOverride > 0
      ? Math.round(parsedTdeeOverride)
      : computedTdee;

  const eventMeasurements = getMeasurementsForEvents(athlete.targetEvents);
  const lengthMeasurements = eventMeasurements.filter((e) => e.measurementType === 'length');
  const widthMeasurements = eventMeasurements.filter((e) => e.measurementType === 'width');

  const handleToggleBmrOverride = (checked: boolean) => {
    setBmrOverrideEnabled(checked);
    if (checked && !bmrKcalInput.trim() && computedBmr !== null) {
      setBmrKcalInput(String(computedBmr));
    }
    if (!checked) {
      setBmrKcalInput('');
    }
  };

  const handleToggleTdeeOverride = (checked: boolean) => {
    setTdeeOverrideEnabled(checked);
    if (checked && !tdeeKcalInput.trim() && computedTdee !== null) {
      setTdeeKcalInput(String(computedTdee));
    }
    if (!checked) {
      setTdeeKcalInput('');
    }
  };

  const handleSingleMeasurementChange = (key: string, value: string) => {
    setMeasurementsForm((prev) => ({ ...prev, [key]: value }));
  };

  const handleBilateralMeasurementChange = (
    key: string,
    side: 'left' | 'right',
    value: string
  ) => {
    setMeasurementsForm((prev) => {
      const current = prev[key];
      const pair: BilateralFormValue =
        current && typeof current === 'object' ? current : { left: '', right: '' };
      return {
        ...prev,
        [key]: {
          ...pair,
          [side]: value
        }
      };
    });
  };

  const handleSave = async () => {
    setIsSaving(true);
    setSaveError(null);
    setSaveSuccess(null);

    try {
      const nowIso = new Date().toISOString();

      const parsedHeight = parseOptionalFloat(heightCmInput);
      const parsedWeight = parseOptionalFloat(weightKgInput);
      const parsedInseam = parseOptionalFloat(inseamCmInput);

      const nextAnthropometrics: Anthropometrics = {
        ...athlete.anthropometrics,
        heightCm: parsedHeight !== undefined && parsedHeight > 0 ? parsedHeight : 0,
        weightKg: parsedWeight !== undefined && parsedWeight > 0 ? parsedWeight : 0,
        inseamCm: parsedInseam !== undefined && parsedInseam > 0 ? parsedInseam : null
      };

      // Note: BMI is strictly display-only and NEVER included in BodyComposition payload
      const nextBodyComposition: BodyComposition = {
        ...(athlete.bodyComposition || {}),
        measurementMethod,
        updatedAt: nowIso
      };

      const fatVal = parseOptionalFloat(bodyFatPercent);
      if (fatVal !== undefined) nextBodyComposition.bodyFatPercent = fatVal;
      else delete nextBodyComposition.bodyFatPercent;

      const boneVal = parseOptionalFloat(boneMassKg);
      if (boneVal !== undefined) nextBodyComposition.boneMassKg = boneVal;
      else delete nextBodyComposition.boneMassKg;

      const muscleVal = parseOptionalFloat(muscleMassKg);
      if (muscleVal !== undefined) {
        nextBodyComposition.muscleMassKg = muscleVal;
        if (nextAnthropometrics.weightKg > 0 && muscleVal > 0) {
          nextBodyComposition.muscleMassPercent =
            Math.round((muscleVal / nextAnthropometrics.weightKg) * 1000) / 10;
        } else {
          delete nextBodyComposition.muscleMassPercent;
        }
      } else {
        delete nextBodyComposition.muscleMassKg;
        delete nextBodyComposition.muscleMassPercent;
      }

      const waterKgVal = parseOptionalFloat(waterKg);
      if (waterKgVal !== undefined) nextBodyComposition.waterKg = waterKgVal;
      else delete nextBodyComposition.waterKg;

      const waterPctVal = parseOptionalFloat(waterPercent);
      if (waterPctVal !== undefined) nextBodyComposition.waterPercent = waterPctVal;
      else delete nextBodyComposition.waterPercent;

      const vo2Val = parseOptionalFloat(vo2maxMlKgMin);
      if (vo2Val !== undefined) nextBodyComposition.vo2maxMlKgMin = vo2Val;
      else delete nextBodyComposition.vo2maxMlKgMin;

      const lactateVal = parseOptionalFloat(lactateThresholdMmolL);
      if (lactateVal !== undefined) nextBodyComposition.lactateThresholdMmolL = lactateVal;
      else delete nextBodyComposition.lactateThresholdMmolL;

      if (parsedActivityFactor !== undefined && parsedActivityFactor > 0) {
        nextBodyComposition.activityFactor = parsedActivityFactor;
      }

      if (bmrOverrideEnabled && parsedBmrOverride !== undefined && parsedBmrOverride > 0) {
        nextBodyComposition.bmrKcal = Math.round(parsedBmrOverride);
      } else {
        delete nextBodyComposition.bmrKcal;
      }

      if (tdeeOverrideEnabled && parsedTdeeOverride !== undefined && parsedTdeeOverride > 0) {
        nextBodyComposition.tdeeKcal = Math.round(parsedTdeeOverride);
      } else {
        delete nextBodyComposition.tdeeKcal;
      }

      if (notes.trim()) {
        nextBodyComposition.notes = notes.trim();
      } else {
        delete nextBodyComposition.notes;
      }

      const nextMeasurements: BodyMeasurements = {
        ...(athlete.bodyMeasurements || {}),
        updatedAt: nowIso
      };

      for (const entry of eventMeasurements) {
        const rawFormVal = measurementsForm[entry.key];
        if (entry.bilateral) {
          const pair =
            rawFormVal && typeof rawFormVal === 'object'
              ? (rawFormVal as BilateralFormValue)
              : { left: '', right: '' };
          const leftVal = parseOptionalFloat(pair.left);
          const rightVal = parseOptionalFloat(pair.right);
          if (leftVal !== undefined || rightVal !== undefined) {
            (nextMeasurements as Record<string, any>)[entry.key] = {
              ...(leftVal !== undefined ? { left: leftVal } : {}),
              ...(rightVal !== undefined ? { right: rightVal } : {})
            };
          } else {
            delete (nextMeasurements as Record<string, any>)[entry.key];
          }
        } else if (typeof rawFormVal === 'string') {
          const singleVal = parseOptionalFloat(rawFormVal);
          if (singleVal !== undefined) {
            (nextMeasurements as Record<string, any>)[entry.key] = singleVal;
          } else {
            delete (nextMeasurements as Record<string, any>)[entry.key];
          }
        }
      }

      await updateAthleteProfile(athlete.id, {
        anthropometrics: nextAnthropometrics,
        bodyComposition: nextBodyComposition,
        bodyMeasurements: nextMeasurements
      });

      setAthlete((prev) => ({
        ...prev,
        anthropometrics: nextAnthropometrics,
        bodyComposition: nextBodyComposition,
        bodyMeasurements: nextMeasurements
      }));

      setSaveSuccess('Antropometría base, composición y medidas guardadas de forma cifrada.');
      if (saveSuccessTimerRef.current) clearTimeout(saveSuccessTimerRef.current);
      saveSuccessTimerRef.current = setTimeout(() => {
        saveSuccessTimerRef.current = null;
        setSaveSuccess(null);
      }, 3500);
    } catch (err: any) {
      setSaveError(err?.message || 'Error guardando composición corporal en Firestore.');
    } finally {
      setIsSaving(false);
    }
  };

  React.useEffect(() => {
    return () => {
      if (saveSuccessTimerRef.current) {
        clearTimeout(saveSuccessTimerRef.current);
        saveSuccessTimerRef.current = null;
      }
    };
  }, []);

  const renderMeasurementCards = (entries: typeof eventMeasurements) => (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
      {entries.map((entry) => {
        const rawFormVal = measurementsForm[entry.key];

        if (entry.bilateral) {
          const pair: BilateralFormValue =
            rawFormVal && typeof rawFormVal === 'object'
              ? (rawFormVal as BilateralFormValue)
              : { left: '', right: '' };

          return (
            <div
              key={entry.key}
              className="p-2.5 rounded-lg bg-zinc-900/60 border border-zinc-800 space-y-1.5"
            >
              <label
                className="flex items-center justify-between gap-1 text-[11px] text-zinc-200 cursor-help"
                title={`${entry.landmarkEs} — ${entry.howToMeasureEs}`}
              >
                <span className="font-semibold">{entry.labelEs}</span>
                <Info className="w-3 h-3 text-zinc-500 shrink-0" />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <span className="block text-[10px] text-zinc-400 mb-0.5">Izq. (cm)</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    value={pair.left}
                    onChange={(e) =>
                      handleBilateralMeasurementChange(entry.key, 'left', e.target.value)
                    }
                    placeholder="cm"
                    className="w-full bg-zinc-950 border border-zinc-700 rounded px-2 py-1 text-zinc-100 tabular-nums focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <div>
                  <span className="block text-[10px] text-zinc-400 mb-0.5">Der. (cm)</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    value={pair.right}
                    onChange={(e) =>
                      handleBilateralMeasurementChange(entry.key, 'right', e.target.value)
                    }
                    placeholder="cm"
                    className="w-full bg-zinc-950 border border-zinc-700 rounded px-2 py-1 text-zinc-100 tabular-nums focus:border-emerald-500 focus:outline-none"
                  />
                </div>
              </div>
            </div>
          );
        }

        const singleStr = typeof rawFormVal === 'string' ? rawFormVal : '';
        return (
          <div
            key={entry.key}
            className="p-2.5 rounded-lg bg-zinc-900/60 border border-zinc-800 space-y-1.5"
          >
            <label
              className="flex items-center justify-between gap-1 text-[11px] text-zinc-200 cursor-help"
              title={`${entry.landmarkEs} — ${entry.howToMeasureEs}`}
            >
              <span className="font-semibold">{entry.labelEs} (cm)</span>
              <Info className="w-3 h-3 text-zinc-500 shrink-0" />
            </label>
            <input
              type="number"
              step="0.1"
              min="0"
              value={singleStr}
              onChange={(e) => handleSingleMeasurementChange(entry.key, e.target.value)}
              placeholder="cm"
              className="w-full bg-zinc-950 border border-zinc-700 rounded px-2 py-1 text-zinc-100 tabular-nums focus:border-emerald-500 focus:outline-none"
            />
          </div>
        );
      })}
    </div>
  );

  return (
    <div className="space-y-5">
      {/* Inline Status Feedback */}
      {saveError && (
        <div className="p-2.5 rounded-lg bg-red-950/70 border border-red-700 text-red-200 text-xs font-mono flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
          <span>{saveError}</span>
        </div>
      )}
      {saveSuccess && (
        <div className="p-2.5 rounded-lg bg-emerald-950/70 border border-emerald-600/60 text-emerald-200 text-xs font-mono flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{saveSuccess}</span>
        </div>
      )}

      {/* Hub Base Anthropometrics: Height, Weight, Inseam */}
      <div className="p-4 rounded-xl bg-zinc-950 border border-zinc-800 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
            <Scale className="w-3.5 h-3.5" />
            <span>Métricas Antropométricas Base</span>
          </h3>
          <span className="text-[10px] text-zinc-400">STRIDES Sync (anthropometrics)</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] text-zinc-400 mb-1">Estatura / Height (cm)</label>
            <input
              type="number"
              step="0.1"
              min="0"
              value={heightCmInput}
              onChange={(e) => setHeightCmInput(e.target.value)}
              placeholder="Ej. 178"
              className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 tabular-nums focus:border-emerald-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-[11px] text-zinc-400 mb-1">Peso / Weight (kg)</label>
            <input
              type="number"
              step="0.1"
              min="0"
              value={weightKgInput}
              onChange={(e) => setWeightKgInput(e.target.value)}
              placeholder="Ej. 72.5"
              className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 tabular-nums focus:border-emerald-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-[11px] text-zinc-400 mb-1">Entrepierna / Inseam (cm)</label>
            <input
              type="number"
              step="0.1"
              min="0"
              value={inseamCmInput}
              onChange={(e) => setInseamCmInput(e.target.value)}
              placeholder="Opcional (ej. 84)"
              className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 tabular-nums focus:border-emerald-500 focus:outline-none"
            />
          </div>
        </div>
      </div>

      {/* Body Composition & DEXA/BIA Method Toggle */}
      <div className="p-4 rounded-xl bg-zinc-950 border border-zinc-800 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3
            className="text-xs font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5"
            title="Datos fisiológicos opcionales"
          >
            <Activity className="w-3.5 h-3.5" />
            <span>Composición corporal</span>
          </h3>
          <span
            className="text-[10px] text-zinc-400 flex items-center gap-1 cursor-help"
            title="Datos fisiológicos opcionales"
          >
            <Info className="w-3 h-3 text-zinc-500" />
            <span>Opcional · Cifrado</span>
          </span>
        </div>

        {/* Measurement Method Toggle (DEXA vs. BIA) */}
        <div className="p-3 rounded-lg bg-zinc-900/50 border border-zinc-800">
          <div className="text-[10px] text-zinc-400 uppercase tracking-wider mb-1.5">
            Método de Medición (Measurement Method)
          </div>
          <div className="inline-flex w-full sm:w-80 rounded-lg bg-zinc-950 p-1 border border-zinc-800">
            <button
              type="button"
              onClick={() => setMeasurementMethod('dexa')}
              className={`flex-1 py-1.5 px-2.5 rounded-md text-[11px] font-bold transition-colors ${
                measurementMethod === 'dexa'
                  ? 'bg-emerald-500 text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              DEXA Scan
            </button>
            <button
              type="button"
              onClick={() => setMeasurementMethod('bia')}
              className={`flex-1 py-1.5 px-2.5 rounded-md text-[11px] font-bold transition-colors ${
                measurementMethod === 'bia'
                  ? 'bg-emerald-500 text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              BIA (Bioimpedancia)
            </button>
          </div>
        </div>

        {/* Auto-calculated Telemetry Strip (Readouts) */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {/* IMC (Display Only, NEVER persisted) */}
          <div className="p-3 rounded-lg bg-zinc-900/70 border border-zinc-800 flex flex-col justify-between">
            <div className="flex items-center justify-between text-[10px] text-zinc-400 uppercase tracking-wider">
              <span>IMC (calculado)</span>
              <span className="text-zinc-500">Solo lectura</span>
            </div>
            <div className="mt-1.5 flex items-baseline gap-1.5 tabular-nums">
              <span className="text-lg font-bold text-zinc-100">
                {computedBmi !== null ? computedBmi.toFixed(1) : '—'}
              </span>
              <span className="text-[11px] text-zinc-400">kg/m²</span>
            </div>
            <div className="mt-1 text-[10px] text-zinc-500">
              Derivado de estatura y peso base. No se almacena.
            </div>
          </div>

          {/* BMR (Mifflin-St Jeor + Optional Override) */}
          <div className="p-3 rounded-lg bg-zinc-900/70 border border-zinc-800 flex flex-col justify-between">
            <div className="flex items-center justify-between text-[10px] text-zinc-400 uppercase tracking-wider">
              <span>Tasa Metabólica Basal (BMR)</span>
              <label className="flex items-center gap-1 text-[10px] normal-case text-cyan-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={bmrOverrideEnabled}
                  onChange={(e) => handleToggleBmrOverride(e.target.checked)}
                  className="accent-emerald-500"
                />
                <span>Ajuste manual</span>
              </label>
            </div>
            {bmrOverrideEnabled ? (
              <div className="mt-1.5 flex items-center gap-1.5">
                <input
                  type="number"
                  step="1"
                  min="0"
                  value={bmrKcalInput}
                  onChange={(e) => setBmrKcalInput(e.target.value)}
                  placeholder={computedBmr !== null ? String(computedBmr) : 'kcal'}
                  className="w-full bg-zinc-950 border border-zinc-700 rounded px-2 py-1 text-sm font-bold text-zinc-100 tabular-nums focus:border-emerald-500 focus:outline-none"
                />
                <span className="text-[11px] text-zinc-400 shrink-0">kcal/día</span>
              </div>
            ) : (
              <div className="mt-1.5 flex items-baseline gap-1.5 tabular-nums">
                <span className="text-lg font-bold text-zinc-100">
                  {effectiveBmr !== null ? effectiveBmr : '—'}
                </span>
                <span className="text-[11px] text-zinc-400">kcal/día</span>
              </div>
            )}
            <div className="mt-1 text-[10px] text-zinc-500">
              {bmrOverrideEnabled
                ? computedBmr !== null
                  ? `Override activo (Mifflin-St Jeor: ${computedBmr})`
                  : 'Override manual activo'
                : 'Fórmula Mifflin-St Jeor'}
            </div>
          </div>

          {/* TDEE (Default Factor 1.55 + Optional Override) */}
          <div className="p-3 rounded-lg bg-zinc-900/70 border border-zinc-800 flex flex-col justify-between">
            <div className="flex items-center justify-between text-[10px] text-zinc-400 uppercase tracking-wider">
              <span>Gasto Energético (TDEE)</span>
              <label className="flex items-center gap-1 text-[10px] normal-case text-cyan-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={tdeeOverrideEnabled}
                  onChange={(e) => handleToggleTdeeOverride(e.target.checked)}
                  className="accent-emerald-500"
                />
                <span>Ajuste manual</span>
              </label>
            </div>
            {tdeeOverrideEnabled ? (
              <div className="mt-1.5 flex items-center gap-1.5">
                <input
                  type="number"
                  step="1"
                  min="0"
                  value={tdeeKcalInput}
                  onChange={(e) => setTdeeKcalInput(e.target.value)}
                  placeholder={computedTdee !== null ? String(computedTdee) : 'kcal'}
                  className="w-full bg-zinc-950 border border-zinc-700 rounded px-2 py-1 text-sm font-bold text-zinc-100 tabular-nums focus:border-emerald-500 focus:outline-none"
                />
                <span className="text-[11px] text-zinc-400 shrink-0">kcal/día</span>
              </div>
            ) : (
              <div className="mt-1.5 flex items-baseline gap-1.5 tabular-nums">
                <span className="text-lg font-bold text-zinc-100">
                  {effectiveTdee !== null ? effectiveTdee : '—'}
                </span>
                <span className="text-[11px] text-zinc-400">kcal/día</span>
              </div>
            )}
            <div className="mt-1 text-[10px] text-zinc-500">
              {tdeeOverrideEnabled
                ? 'Override manual activo'
                : `Factor actividad ${effectiveActivityFactor} (base 1.55)`}
            </div>
          </div>
        </div>

        {/* Manual Physiological & Hydration Inputs */}
        <div className="pt-3 border-t border-zinc-800 grid grid-cols-1 sm:grid-cols-4 gap-3">
          <div>
            <label
              className="flex items-center gap-1 text-[11px] text-zinc-400 mb-1 cursor-help"
              title="Valor medido con báscula especializada (BIA/DEXA)"
            >
              <span>Grasa corporal (%)</span>
              <Info className="w-3 h-3 text-zinc-500" />
            </label>
            <input
              type="number"
              step="0.1"
              min="0"
              max="80"
              value={bodyFatPercent}
              onChange={(e) => setBodyFatPercent(e.target.value)}
              placeholder="Ej. 11.4"
              className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 tabular-nums focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label
              className="flex items-center gap-1 text-[11px] text-zinc-400 mb-1 cursor-help"
              title="Masa muscular esquelética registrada manualmente (BIA/DEXA)"
            >
              <span>Masa muscular (kg)</span>
              <Info className="w-3 h-3 text-zinc-500" />
            </label>
            <div className="flex items-center gap-2">
              <input
                type="number"
                step="0.1"
                min="0"
                value={muscleMassKg}
                onChange={(e) => setMuscleMassKg(e.target.value)}
                placeholder="Ej. 36.2"
                className="min-w-0 flex-1 bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 tabular-nums focus:border-emerald-500 focus:outline-none"
              />
              <span
                className="px-2 py-1.5 rounded-lg bg-zinc-900/80 border border-zinc-800 text-[11px] font-bold text-emerald-300 tabular-nums shrink-0"
                title="Porcentaje de masa muscular auto-calculado (solo lectura)"
              >
                {muscleMassPercent !== null ? `${muscleMassPercent.toFixed(1)}%` : '—%'}
              </span>
            </div>
          </div>

          <div>
            <label
              className="flex items-center gap-1 text-[11px] text-zinc-400 mb-1 cursor-help"
              title="Masa ósea medida por DEXA o bioimpedancia (BIA)"
            >
              <span>Masa ósea (kg)</span>
              <Info className="w-3 h-3 text-zinc-500" />
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              value={boneMassKg}
              onChange={(e) => setBoneMassKg(e.target.value)}
              placeholder="Ej. 3.4"
              className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 tabular-nums focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label
              className="flex items-center gap-1 text-[11px] text-zinc-400 mb-1 cursor-help"
              title="Agua corporal total absoluta en kilogramos (TBW)"
            >
              <Droplets className="w-3 h-3 text-cyan-400" />
              <span>Agua corporal total (kg)</span>
            </label>
            <input
              type="number"
              step="0.1"
              min="0"
              value={waterKg}
              onChange={(e) => setWaterKg(e.target.value)}
              placeholder="Ej. 44.5"
              className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 tabular-nums focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label
              className="flex items-center gap-1 text-[11px] text-zinc-400 mb-1 cursor-help"
              title="Porcentaje de hidratación corporal total (%)"
            >
              <Droplets className="w-3 h-3 text-cyan-400" />
              <span>Porcentaje de agua (%)</span>
            </label>
            <input
              type="number"
              step="0.1"
              min="0"
              max="100"
              value={waterPercent}
              onChange={(e) => setWaterPercent(e.target.value)}
              placeholder="Ej. 61.5"
              className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 tabular-nums focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label
              className="flex items-center gap-1 text-[11px] text-zinc-400 mb-1 cursor-help"
              title="Consumo máximo de oxígeno medido o estimado en prueba de esfuerzo"
            >
              <span>VO2max (ml/kg/min)</span>
              <Info className="w-3 h-3 text-zinc-500" />
            </label>
            <input
              type="number"
              step="0.1"
              min="0"
              value={vo2maxMlKgMin}
              onChange={(e) => setVo2maxMlKgMin(e.target.value)}
              placeholder="Ej. 62.5"
              className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 tabular-nums focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label
              className="flex items-center gap-1 text-[11px] text-zinc-400 mb-1 cursor-help"
              title="Concentración de lactato en umbral anaeróbico (test incremental)"
            >
              <span>Umbral de lactato (mmol/L)</span>
              <Info className="w-3 h-3 text-zinc-500" />
            </label>
            <input
              type="number"
              step="0.1"
              min="0"
              value={lactateThresholdMmolL}
              onChange={(e) => setLactateThresholdMmolL(e.target.value)}
              placeholder="Ej. 4.0"
              className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 tabular-nums focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label
              className="flex items-center gap-1 text-[11px] text-zinc-400 mb-1 cursor-help"
              title="Factor multiplicador de actividad sobre el BMR (por defecto 1.55)"
            >
              <span>Factor de actividad</span>
              <Info className="w-3 h-3 text-zinc-500" />
            </label>
            <input
              type="number"
              step="0.05"
              min="1.0"
              max="3.0"
              value={activityFactorInput}
              onChange={(e) => setActivityFactorInput(e.target.value)}
              placeholder="1.55"
              className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 tabular-nums focus:border-emerald-500 focus:outline-none"
            />
          </div>
        </div>

        <div>
          <label className="block text-[11px] text-zinc-400 mb-1">
            Notas fisiológicas (equipo de medición, fecha de DEXA/BIA, etc.)
          </label>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Ej. Medición BIA matutina en ayunas, DEXA anual..."
            className="w-full bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-zinc-100 focus:border-emerald-500 focus:outline-none"
          />
        </div>
      </div>

      {/* Collapsible Measurement Reference Guide (Filtered by athlete targetEvents) */}
      <div className="rounded-xl bg-zinc-950 border border-zinc-800 overflow-hidden">
        <button
          type="button"
          onClick={() => setHowToMeasureOpen((prev) => !prev)}
          className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-zinc-900/60 transition-colors"
        >
          <span className="text-xs font-bold text-cyan-300 flex items-center gap-2">
            <span>📏 Cómo medir (Antropometría Específica por Evento)</span>
            <span className="text-[10px] font-normal text-zinc-400">
              Guía anatómica ({eventMeasurements.length} puntos para tus eventos)
            </span>
          </span>
          {howToMeasureOpen ? (
            <ChevronUp className="w-4 h-4 text-zinc-400" />
          ) : (
            <ChevronDown className="w-4 h-4 text-zinc-400" />
          )}
        </button>

        {howToMeasureOpen && (
          <div className="px-4 pb-4 pt-1 border-t border-zinc-800 overflow-x-auto">
            <table className="w-full text-left border-collapse text-[11px]">
              <thead>
                <tr className="border-b border-zinc-800 text-[10px] text-zinc-400 uppercase">
                  <th className="py-2 pr-3">Categoría</th>
                  <th className="py-2 pr-3">Medida</th>
                  <th className="py-2 pr-3">Referencia anatómica</th>
                  <th className="py-2 pr-3">Cómo medir</th>
                  <th className="py-2">Lateralidad</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {eventMeasurements.map((entry) => (
                  <tr key={entry.key}>
                    <td className="py-2 pr-3 whitespace-nowrap">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                          entry.measurementType === 'length'
                            ? 'bg-cyan-950 text-cyan-300 border border-cyan-800/60'
                            : 'bg-emerald-950 text-emerald-300 border border-emerald-800/60'
                        }`}
                      >
                        {entry.measurementType === 'length' ? 'Longitud' : 'Ancho / Per.'}
                      </span>
                    </td>
                    <td className="py-2 pr-3 font-semibold text-zinc-200 whitespace-nowrap">
                      {entry.labelEs}
                    </td>
                    <td className="py-2 pr-3 text-zinc-300">{entry.landmarkEs}</td>
                    <td className="py-2 pr-3 text-zinc-400">{entry.howToMeasureEs}</td>
                    <td className="py-2 text-zinc-400 whitespace-nowrap">
                      {entry.bilateral ? 'Bilateral (Izq./Der.)' : 'Única (cm)'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Event-Filtered Body Measurements Grid Grouped by measurementType */}
      <div className="p-4 rounded-xl bg-zinc-950 border border-zinc-800 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-cyan-400 flex items-center gap-1.5">
            <Ruler className="w-3.5 h-3.5" />
            <span>Biomecánica y Antropometría Funcional (cm)</span>
          </h3>
          <span className="text-[10px] text-zinc-400">
            Filtrado según tus eventos objetivo ({eventMeasurements.length} medidas)
          </span>
        </div>

        {/* Group 1: Lengths */}
        {lengthMeasurements.length > 0 && (
          <div className="space-y-2.5">
            <div className="flex items-center gap-2 pb-1 border-b border-zinc-800/80">
              <span className="text-[11px] font-bold uppercase tracking-wider text-cyan-300">
                1. Longitudes Óseas y Palancas (Lengths)
              </span>
              <span className="text-[10px] text-zinc-500">({lengthMeasurements.length})</span>
            </div>
            {renderMeasurementCards(lengthMeasurements)}
          </div>
        )}

        {/* Group 2: Widths & Circumferences */}
        {widthMeasurements.length > 0 && (
          <div className="space-y-2.5">
            <div className="flex items-center gap-2 pb-1 border-b border-zinc-800/80">
              <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">
                2. Anchos y Perímetros Propulsivos (Widths &amp; Circumferences)
              </span>
              <span className="text-[10px] text-zinc-500">({widthMeasurements.length})</span>
            </div>
            {renderMeasurementCards(widthMeasurements)}
          </div>
        )}
      </div>

      {/* Save Action */}
      <div className="flex justify-end">
        <button
          type="button"
          disabled={isSaving}
          onClick={handleSave}
          className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold text-xs flex items-center gap-2 disabled:opacity-50"
        >
          <Save className="w-4 h-4" />
          <span>{isSaving ? 'Guardando...' : 'Guardar Composición y Medidas'}</span>
        </button>
      </div>
    </div>
  );
};
