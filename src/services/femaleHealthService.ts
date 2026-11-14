import type { CyclePhase, FemaleHealthProfile } from '../types';
import type { ScientificQueryConfig } from './scienceRetrievalService';

const NON_CLINICAL_SUFFIX = '— non-clinical guidance, not a prescription.';

const EXOGENOUS_HORMONAL_METHODS = new Set([
  'combined_pill',
  'progestin_only',
  'iud_hormonal',
  'other'
]);

export interface CyclePhaseEstimate {
  phase: CyclePhase;
  dayOfCycle: number | null;
  confidence: 'high' | 'low' | 'none';
  note: string;
}

export function isValidCycleLength(days: number | undefined): boolean {
  return typeof days === 'number' && Number.isFinite(days) && days >= 15 && days <= 60;
}

/**
 * Estimates current menstrual cycle phase from opt-in FemaleHealthProfile.
 * Uses pure UTC calendar day arithmetic to stay deterministic across timezones.
 */
export function estimateCyclePhase(
  profile?: FemaleHealthProfile | null,
  today: Date = new Date()
): CyclePhaseEstimate {
  if (!profile || profile.enabled !== true) {
    return {
      phase: 'unknown',
      dayOfCycle: null,
      confidence: 'none',
      note: 'Opt-in cycle tracking is disabled.'
    };
  }

  if (profile.hormonalContraception && EXOGENOUS_HORMONAL_METHODS.has(profile.hormonalContraception)) {
    return {
      phase: 'unknown',
      dayOfCycle: null,
      confidence: 'none',
      note: 'Hormonal contraception alters endogenous ovulatory cycle phases; monitor subjective readiness and fatigue instead.'
    };
  }

  if (
    profile.cycleRegularity === 'amenorrhea' ||
    profile.cycleRegularity === 'perimenopause' ||
    profile.cycleRegularity === 'prefer_not_to_say'
  ) {
    return {
      phase: 'unknown',
      dayOfCycle: null,
      confidence: 'none',
      note:
        profile.cycleRegularity === 'amenorrhea'
          ? 'Amenorrhea reported — prioritize energy availability and medical evaluation by a licensed sports physician.'
          : 'Cycle phase estimation omitted for current regularity status.'
    };
  }

  if (!profile.lastPeriodStart || typeof profile.lastPeriodStart !== 'string') {
    return {
      phase: 'unknown',
      dayOfCycle: null,
      confidence: 'none',
      note: 'No last period start date recorded.'
    };
  }

  const startIso = profile.lastPeriodStart.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startIso)) {
    return {
      phase: 'unknown',
      dayOfCycle: null,
      confidence: 'none',
      note: 'Invalid last period start date format.'
    };
  }

  const todayIso = today.toISOString().split('T')[0];
  const startMidnight = new Date(`${startIso}T00:00:00Z`);
  const todayMidnight = new Date(`${todayIso}T00:00:00Z`);
  if (isNaN(startMidnight.getTime()) || isNaN(todayMidnight.getTime())) {
    return {
      phase: 'unknown',
      dayOfCycle: null,
      confidence: 'none',
      note: 'Could not parse cycle start date.'
    };
  }

  const diffDays = Math.round((todayMidnight.getTime() - startMidnight.getTime()) / 86400000);
  if (diffDays < 0) {
    return {
      phase: 'unknown',
      dayOfCycle: null,
      confidence: 'none',
      note: 'Last period start date is in the future.'
    };
  }

  const avg = isValidCycleLength(profile.averageCycleLengthDays)
    ? Math.round(profile.averageCycleLengthDays!)
    : 28;

  const dayOfCycle = (diffDays % avg) + 1;

  let phase: CyclePhase = 'unknown';
  const follicularEnd = Math.max(12, avg - 15);
  const ovulatoryEnd = Math.max(follicularEnd + 3, avg - 12);

  if (dayOfCycle >= 1 && dayOfCycle <= 5) {
    phase = 'menstrual';
  } else if (dayOfCycle <= follicularEnd) {
    phase = 'follicular';
  } else if (dayOfCycle <= ovulatoryEnd) {
    phase = 'ovulatory';
  } else {
    phase = 'luteal';
  }

  const isRecentEnough = diffDays <= avg * 2;
  const confidence: 'high' | 'low' =
    profile.cycleRegularity === 'regular' && isRecentEnough ? 'high' : 'low';

  const note =
    confidence === 'high'
      ? `Estimated day ${dayOfCycle} of ${avg}-day cycle (${phase} phase).`
      : `Low-confidence estimate (day ${dayOfCycle}, ${phase}); ${
          profile.cycleRegularity && profile.cycleRegularity !== 'regular'
            ? `regularity: ${profile.cycleRegularity}`
            : 'last period date is older than 2 cycles'
        }.`;

  return {
    phase,
    dayOfCycle,
    confidence,
    note
  };
}

/**
 * Returns evidence-based, non-clinical training adjustments for the given phase and RED-S flags.
 * Every returned string explicitly carries the non-clinical guidance disclaimer.
 */
export function getTrainingAdjustments(
  phase: CyclePhase,
  redSFlags?: FemaleHealthProfile['redSFlags']
): string[] {
  const adjustments: string[] = [];

  if (phase === 'follicular') {
    adjustments.push(
      `Follicular strength & power window: higher estrogen-to-progesterone ratio often supports maximal strength, rate of force development (RFD), and heavy resistance work ${NON_CLINICAL_SUFFIX}`,
      `Prioritize high-CNS sprint quality, explosive starts, and progressive overload while monitoring daily readiness ${NON_CLINICAL_SUFFIX}`
    );
  } else if (phase === 'ovulatory') {
    adjustments.push(
      `Ovulatory peak estrogen & ligament laxity awareness: emphasize landing mechanics, frontal-plane knee control, deceleration quality, and thorough neuromuscular warm-ups ${NON_CLINICAL_SUFFIX}`
    );
  } else if (phase === 'luteal') {
    adjustments.push(
      `Luteal thermoregulatory & recovery awareness: higher core temperature and progesterone can elevate RPE in heat or high-lactate work; reinforce hydration and intra-set recovery ${NON_CLINICAL_SUFFIX}`
    );
  } else if (phase === 'menstrual') {
    adjustments.push(
      `Menstrual symptom-guided autoregulation: modulate session density or volume according to fatigue, cramping, or heavy bleeding symptoms without forcing automatic deloads when feeling ready ${NON_CLINICAL_SUFFIX}`
    );
  } else {
    adjustments.push(
      `Autoregulate sprint and strength loading from objective readiness, bar speed, and fatigue markers rather than calendar assumptions ${NON_CLINICAL_SUFFIX}`
    );
  }

  const hasRedSFlag = Boolean(
    redSFlags &&
      (redSFlags.menstrualDysfunction ||
        redSFlags.lowEnergyAvailability ||
        redSFlags.recurrentBoneStress ||
        redSFlags.lowFerritinOrAnemia)
  );

  if (hasRedSFlag) {
    adjustments.push(
      `RED-S / bone & iron vigilance: prioritize energy availability, avoid sudden spikes in bone-impact or plyometric volume, and seek medical evaluation (sports physician / sports dietitian) ${NON_CLINICAL_SUFFIX}`
    );
  }

  return adjustments;
}

export function shouldShowPromptBlock(fh?: FemaleHealthProfile | null): boolean {
  return Boolean(fh && fh.enabled === true);
}

export function formatForPrompt(
  fh?: FemaleHealthProfile | null,
  today: Date = new Date()
): string {
  if (!shouldShowPromptBlock(fh) || !fh) {
    return '';
  }

  const est = estimateCyclePhase(fh, today);
  const adjustments = getTrainingAdjustments(est.phase, fh.redSFlags);

  const activeRedS = Object.entries(fh.redSFlags || {})
    .filter(([, active]) => Boolean(active))
    .map(([key]) => key);

  const hasAmenorrheaOrRedS =
    fh.cycleRegularity === 'amenorrhea' ||
    fh.cycleRegularity === 'oligomenorrhea' ||
    activeRedS.length > 0;

  const lines: string[] = [
    `- Cycle Regularity: ${fh.cycleRegularity || 'not specified'} | Avg Cycle Length: ${fh.averageCycleLengthDays || 28}d`,
    `- Hormonal Contraception: ${fh.hormonalContraception || 'none'}`,
    `- Estimated Current Phase: ${est.phase} | Day of Cycle: ${est.dayOfCycle ?? 'N/A'} | Confidence: ${est.confidence}`,
    `- Phase Note: ${est.note}`,
    `- RED-S / Bone / Ferritin Flags: ${activeRedS.length > 0 ? activeRedS.join(', ') : 'none reported'}`,
    `- Non-Clinical Training Considerations:\n${adjustments.map((a) => `  * ${a}`).join('\n')}`
  ];

  if (fh.notes) {
    lines.push(`- Athlete Notes: ${fh.notes}`);
  }

  lines.push(
    `- Coaching Boundary: Integrate cycle physiology respectfully without pathologizing normal performance fluctuations. Always frame suggestions as non-clinical guidance, not a medical prescription.`
  );

  if (hasAmenorrheaOrRedS) {
    lines.push(
      `- MEDICAL ADVISORY TRIGGER: Amenorrhea, oligomenorrhea, or RED-S/bone-stress flags are present. Explicitly recommend an in-person consultation with a qualified sports physician or gynecologist alongside fueling/load adjustments.`
    );
  }

  return lines.join('\n');
}

export function getConditionalRetrievalQueries(
  fh?: FemaleHealthProfile | null
): ScientificQueryConfig[] {
  if (!shouldShowPromptBlock(fh) || !fh) {
    return [];
  }

  const queries: ScientificQueryConfig[] = [
    {
      query: 'menstrual cycle sprint strength performance female athletes',
      domain: 'performance',
      refreshCycle: 'monthly-independent'
    },
    {
      query: 'relative energy deficiency sport RED-S bone mineral density female',
      domain: 'skeletal',
      refreshCycle: 'monthly-independent'
    },
    {
      query: 'estrogen laxity anterior cruciate ligament female athletes',
      domain: 'longevity',
      refreshCycle: 'monthly-independent'
    }
  ];

  if (
    fh.cycleRegularity === 'amenorrhea' ||
    fh.cycleRegularity === 'oligomenorrhea' ||
    fh.redSFlags?.menstrualDysfunction ||
    fh.redSFlags?.recurrentBoneStress ||
    fh.redSFlags?.lowEnergyAvailability
  ) {
    queries.push({
      query: 'female athlete triad amenorrhea bone stress fracture prevention',
      domain: 'skeletal',
      refreshCycle: 'monthly-independent'
    });
  }

  return queries;
}
