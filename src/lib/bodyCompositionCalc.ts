import { Anthropometrics, BodyComposition, BodyMeasurements } from '../types';
import { MEASUREMENT_REFERENCE } from '../data/measurementReference';

export const DEFAULT_ACTIVITY_FACTOR = 1.55;

export function computeBMI(heightCm: number, weightKg: number): number | null {
  if (!Number.isFinite(heightCm) || !Number.isFinite(weightKg) || heightCm <= 0 || weightKg <= 0) {
    return null;
  }
  const heightM = heightCm / 100;
  const bmi = weightKg / (heightM * heightM);
  return Math.round(bmi * 10) / 10;
}

export function computeBMRMifflinStJeor(
  sex: 'MALE' | 'FEMALE' | string | undefined,
  age: number,
  heightCm: number,
  weightKg: number
): number | null {
  if (
    !Number.isFinite(age) ||
    !Number.isFinite(heightCm) ||
    !Number.isFinite(weightKg) ||
    age <= 0 ||
    heightCm <= 0 ||
    weightKg <= 0
  ) {
    return null;
  }

  const normalizedSex = String(sex || '').trim().toUpperCase();
  if (normalizedSex === 'MALE' || normalizedSex === 'M') {
    return Math.round(10 * weightKg + 6.25 * heightCm - 5 * age + 5);
  }
  if (normalizedSex === 'FEMALE' || normalizedSex === 'F') {
    return Math.round(10 * weightKg + 6.25 * heightCm - 5 * age - 161);
  }
  return null;
}

export function computeTDEE(
  bmrKcal: number | null,
  activityFactor: number = DEFAULT_ACTIVITY_FACTOR
): number | null {
  if (
    bmrKcal === null ||
    !Number.isFinite(bmrKcal) ||
    bmrKcal <= 0 ||
    !Number.isFinite(activityFactor) ||
    activityFactor <= 0
  ) {
    return null;
  }
  return Math.round(bmrKcal * activityFactor);
}

export function getEffectiveBMR(
  bodyComposition: BodyComposition | undefined,
  anthropometrics: Anthropometrics
): { value: number | null; source: 'computed' | 'override' } {
  if (
    typeof bodyComposition?.bmrKcal === 'number' &&
    Number.isFinite(bodyComposition.bmrKcal) &&
    bodyComposition.bmrKcal > 0
  ) {
    return {
      value: Math.round(bodyComposition.bmrKcal),
      source: 'override'
    };
  }

  return {
    value: computeBMRMifflinStJeor(
      anthropometrics?.sex,
      anthropometrics?.age,
      anthropometrics?.heightCm,
      anthropometrics?.weightKg
    ),
    source: 'computed'
  };
}

export function getEffectiveTDEE(
  bodyComposition: BodyComposition | undefined,
  anthropometrics: Anthropometrics
): { value: number | null; source: 'computed' | 'override'; activityFactor: number } {
  const activityFactor =
    typeof bodyComposition?.activityFactor === 'number' &&
    Number.isFinite(bodyComposition.activityFactor) &&
    bodyComposition.activityFactor > 0
      ? bodyComposition.activityFactor
      : DEFAULT_ACTIVITY_FACTOR;

  if (
    typeof bodyComposition?.tdeeKcal === 'number' &&
    Number.isFinite(bodyComposition.tdeeKcal) &&
    bodyComposition.tdeeKcal > 0
  ) {
    return {
      value: Math.round(bodyComposition.tdeeKcal),
      source: 'override',
      activityFactor
    };
  }

  const effectiveBmr = getEffectiveBMR(bodyComposition, anthropometrics).value;
  return {
    value: computeTDEE(effectiveBmr, activityFactor),
    source: 'computed',
    activityFactor
  };
}

export function formatBodyComposition(
  bodyComposition: BodyComposition | undefined,
  anthropometrics: Anthropometrics
): string {
  const lines: string[] = [];
  const bmi = computeBMI(anthropometrics?.heightCm, anthropometrics?.weightKg);
  const bmr = getEffectiveBMR(bodyComposition, anthropometrics);
  const tdee = getEffectiveTDEE(bodyComposition, anthropometrics);

  if (bmi !== null) {
    lines.push(`- IMC (calculado): ${bmi} kg/m²`);
  }
  if (bmr.value !== null) {
    lines.push(
      `- BMR: ${bmr.value} kcal/día (${bmr.source === 'override' ? 'ajuste manual' : 'calculado Mifflin-St Jeor'})`
    );
  }
  if (tdee.value !== null) {
    lines.push(
      `- TDEE estimado: ${tdee.value} kcal/día (factor ${tdee.activityFactor}, ${tdee.source === 'override' ? 'ajuste manual' : 'calculado'})`
    );
  }

  if (bodyComposition) {
    if (typeof bodyComposition.bodyFatPercent === 'number') {
      lines.push(`- Grasa corporal (manual): ${bodyComposition.bodyFatPercent}%`);
    }
    if (typeof bodyComposition.boneMassKg === 'number') {
      lines.push(`- Masa ósea (manual): ${bodyComposition.boneMassKg} kg`);
    }
    if (typeof bodyComposition.muscleMassKg === 'number') {
      const pct =
        typeof bodyComposition.muscleMassPercent === 'number'
          ? ` (${bodyComposition.muscleMassPercent}%)`
          : '';
      lines.push(`- Masa muscular (manual): ${bodyComposition.muscleMassKg} kg${pct}`);
    }
    if (typeof bodyComposition.waterKg === 'number') {
      lines.push(`- Agua corporal total: ${bodyComposition.waterKg} kg`);
    }
    if (typeof bodyComposition.waterPercent === 'number') {
      lines.push(`- Porcentaje de agua: ${bodyComposition.waterPercent}%`);
    }
    if (bodyComposition.measurementMethod) {
      lines.push(`- Método de composición: ${bodyComposition.measurementMethod.toUpperCase()}`);
    }
    if (typeof bodyComposition.vo2maxMlKgMin === 'number') {
      lines.push(`- VO2max (manual): ${bodyComposition.vo2maxMlKgMin} ml/kg/min`);
    }
    if (typeof bodyComposition.lactateThresholdMmolL === 'number') {
      lines.push(`- Umbral de lactato (manual): ${bodyComposition.lactateThresholdMmolL} mmol/L`);
    }
    if (bodyComposition.notes && bodyComposition.notes.trim().length > 0) {
      lines.push(`- Notas: ${bodyComposition.notes.trim()}`);
    }
  }

  return lines.length > 0 ? lines.join('\n') : 'Sin datos registrados.';
}

export function formatBodyMeasurements(bodyMeasurements: BodyMeasurements | undefined): string {
  if (!bodyMeasurements || typeof bodyMeasurements !== 'object') {
    return 'Sin medidas corporales registradas.';
  }

  const lines: string[] = [];
  for (const ref of MEASUREMENT_REFERENCE) {
    const rawVal = bodyMeasurements[ref.key];
    if (rawVal === undefined || rawVal === null) continue;

    if (ref.bilateral && typeof rawVal === 'object') {
      const pair = rawVal as { left?: number; right?: number };
      const parts: string[] = [];
      if (typeof pair.left === 'number' && Number.isFinite(pair.left)) {
        parts.push(`Izq. ${pair.left} ${ref.unit}`);
      }
      if (typeof pair.right === 'number' && Number.isFinite(pair.right)) {
        parts.push(`Der. ${pair.right} ${ref.unit}`);
      }
      if (parts.length > 0) {
        lines.push(`- ${ref.labelEs}: ${parts.join(' / ')}`);
      }
    } else if (!ref.bilateral && typeof rawVal === 'number' && Number.isFinite(rawVal)) {
      lines.push(`- ${ref.labelEs}: ${rawVal} ${ref.unit}`);
    }
  }

  return lines.length > 0 ? lines.join('\n') : 'Sin medidas corporales registradas.';
}
