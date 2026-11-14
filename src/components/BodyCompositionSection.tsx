import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Info,
  Ruler,
  Save
} from 'lucide-react';
import { AthleteProfile, BodyComposition, BodyMeasurements } from '../types';
import { MEASUREMENT_REFERENCE } from '../data/measurementReference';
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

  const [bodyFatPercent, setBodyFatPercent] = useState<string>(
    bc?.bodyFatPercent !== undefined ? String(bc.bodyFatPercent) : ''
  );
  const [boneMassKg, setBoneMassKg] = useState<string>(
    bc?.boneMassKg !== undefined ? String(bc.boneMassKg) : ''
  );
  const [muscleMassKg, setMuscleMassKg] = useState<string>(
    bc?.muscleMassKg !== undefined ? String(bc.muscleMassKg) : ''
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

  useEffect(() => {
    const nextBc = athlete.bodyComposition;
    setBodyFatPercent(nextBc?.bodyFatPercent !== undefined ? String(nextBc.bodyFatPercent) : '');
    setBoneMassKg(nextBc?.boneMassKg !== undefined ? String(nextBc.boneMassKg) : '');
    setMuscleMassKg(nextBc?.muscleMassKg !== undefined ? String(nextBc.muscleMassKg) : '');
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

  // Live auto-calculated metrics (BMI is display-only, never persisted)
  const heightCm = athlete.anthropometrics?.heightCm || 0;
  const weightKg = athlete.anthropometrics?.weightKg || 0;
  const age = athlete.anthropometrics?.age || 0;
  const sex = athlete.anthropometrics?.sex;

  const computedBmi = computeBMI(heightCm, weightKg);
  const computedBmr = computeBMRMifflinStJeor(sex, age, heightCm, weightKg);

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

      // Note: BMI is strictly display-only and NEVER included in BodyComposition payload
      const nextBodyComposition: BodyComposition = {
        updatedAt: nowIso
      };

      const fatVal = parseOptionalFloat(bodyFatPercent);
      if (fatVal !== undefined) nextBodyComposition.bodyFatPercent = fatVal;

      const boneVal = parseOptionalFloat(boneMassKg);
      if (boneVal !== undefined) nextBodyComposition.boneMassKg = boneVal;

      const muscleVal = parseOptionalFloat(muscleMassKg);
      if (muscleVal !== undefined) nextBodyComposition.muscleMassKg = muscleVal;

      const vo2Val = parseOptionalFloat(vo2maxMlKgMin);
      if (vo2Val !== undefined) nextBodyComposition.vo2maxMlKgMin = vo2Val;

      const lactateVal = parseOptionalFloat(lactateThresholdMmolL);
      if (lactateVal !== undefined) nextBodyComposition.lactateThresholdMmolL = lactateVal;

      if (parsedActivityFactor !== undefined && parsedActivityFactor > 0) {
        nextBodyComposition.activityFactor = parsedActivityFactor;
      }

      if (bmrOverrideEnabled && parsedBmrOverride !== undefined && parsedBmrOverride > 0) {
        nextBodyComposition.bmrKcal = Math.round(parsedBmrOverride);
      }

      if (tdeeOverrideEnabled && parsedTdeeOverride !== undefined && parsedTdeeOverride > 0) {
        nextBodyComposition.tdeeKcal = Math.round(parsedTdeeOverride);
      }

      if (notes.trim()) {
        nextBodyComposition.notes = notes.trim();
      }

      const nextMeasurements: BodyMeasurements = {
        updatedAt: nowIso
      };

      for (const entry of MEASUREMENT_REFERENCE) {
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
          }
        } else if (typeof rawFormVal === 'string') {
          const singleVal = parseOptionalFloat(rawFormVal);
          if (singleVal !== undefined) {
            (nextMeasurements as Record<string, any>)[entry.key] = singleVal;
          }
        }
      }

      await updateAthleteProfile(athlete.id, {
        bodyComposition: nextBodyComposition,
        bodyMeasurements: nextMeasurements
      });

      setAthlete((prev) => ({
        ...prev,
        bodyComposition: nextBodyComposition,
        bodyMeasurements: nextMeasurements
      }));

      setSaveSuccess('Composición corporal y medidas guardadas de forma cifrada.');
      setTimeout(() => setSaveSuccess(null), 3500);
    } catch (err: any) {
      setSaveError(err?.message || 'Error guardando composición corporal en Firestore.');
    } finally {
      setIsSaving(false);
    }
  };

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

      {/* Auto-calculated Telemetry Strip (Readouts) */}
      <div className="p-4 rounded-xl bg-zinc-950 border border-zinc-800 space-y-3">
        <div className="flex items-center justify-between gap-2">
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

        {/* Manual Physiological Inputs */}
        <div className="pt-3 border-t border-zinc-800 grid grid-cols-1 sm:grid-cols-3 gap-3">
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
              title="Masa muscular esquelética registrada manualmente (BIA/DEXA)"
            >
              <span>Masa muscular (kg)</span>
              <Info className="w-3 h-3 text-zinc-500" />
            </label>
            <input
              type="number"
              step="0.1"
              min="0"
              value={muscleMassKg}
              onChange={(e) => setMuscleMassKg(e.target.value)}
              placeholder="Ej. 36.2"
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

      {/* Collapsible Measurement Reference Guide */}
      <div className="rounded-xl bg-zinc-950 border border-zinc-800 overflow-hidden">
        <button
          type="button"
          onClick={() => setHowToMeasureOpen((prev) => !prev)}
          className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-zinc-900/60 transition-colors"
        >
          <span className="text-xs font-bold text-cyan-300 flex items-center gap-2">
            <span>📏 Cómo medir</span>
            <span className="text-[10px] font-normal text-zinc-400">
              Guía anatómica de referencia ({MEASUREMENT_REFERENCE.length} puntos)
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
                  <th className="py-2 pr-3">Medida</th>
                  <th className="py-2 pr-3">Referencia anatómica</th>
                  <th className="py-2 pr-3">Cómo medir</th>
                  <th className="py-2">Tipo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {MEASUREMENT_REFERENCE.map((entry) => (
                  <tr key={entry.key}>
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

      {/* Body Measurements Inputs Grid */}
      <div className="p-4 rounded-xl bg-zinc-950 border border-zinc-800 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-bold uppercase tracking-wider text-cyan-400 flex items-center gap-1.5">
            <Ruler className="w-3.5 h-3.5" />
            <span>Medidas corporales (cm)</span>
          </h3>
          <span className="text-[10px] text-zinc-400">
            Pasa el cursor sobre cada etiqueta para ver la referencia anatómica
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {MEASUREMENT_REFERENCE.map((entry) => {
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
