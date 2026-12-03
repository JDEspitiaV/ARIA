/**
 * Deterministic Probabilistic Personal Best (PB) Predictor
 * Computes short-term (next 3 months) and long-term (end of category) PB projections
 * from athlete anthropometrics, experience, historical PBs, active injuries, and
 * recent video-analysis kinematic telemetry.
 *
 * Pure module: zero side effects, zero network calls, zero LLM dependencies.
 */

import { AthleteProfile, VideoAnalysisRecord, getPrimaryTargetEvent } from '../../types';
import { parseMarkNumeric, resolveCurrentMarkForGoal } from '../../services/goalsService';

export interface ProbabilisticPB {
  event: string;
  predicted: string;
  confidence: number; // 0-100
}

export interface AriaStrategyPayload {
  strategy: string;
  shortTermPB: ProbabilisticPB;
  longTermPB: ProbabilisticPB;
  cachedAt: string;
}

export interface PbPredictionInput {
  profile: Partial<AthleteProfile> & { id?: string };
  videoAnalyses?: VideoAnalysisRecord[];
  now?: Date;
}

export interface PbPredictionResult {
  event: string;
  currentMark: string | null;
  currentNumeric: number;
  hasRecordedPB: boolean;
  unit: 's' | 'm' | 'pts';
  lowerIsBetter: boolean;
  category: 'U18' | 'U20' | 'U23' | 'Senior';
  shortTermPB: ProbabilisticPB;
  longTermPB: ProbabilisticPB;
  telemetrySummary: string;
  fallbackStrategy: string;
}

interface EventModelSpec {
  canonicalName: string;
  unit: 's' | 'm' | 'pts';
  lowerIsBetter: boolean;
  eliteM: number;
  eliteF: number;
  defaultBaseM: number;
  defaultBaseF: number;
  decimals: number;
  maxShortTermPct: number;
  maxLongTermPct: number;
}

const EVENT_MODELS: Record<string, EventModelSpec> = {
  '60m': { canonicalName: '60m', unit: 's', lowerIsBetter: true, eliteM: 6.42, eliteF: 6.98, defaultBaseM: 7.20, defaultBaseF: 7.90, decimals: 2, maxShortTermPct: 0.018, maxLongTermPct: 0.045 },
  '100m': { canonicalName: '100m', unit: 's', lowerIsBetter: true, eliteM: 9.80, eliteF: 10.75, defaultBaseM: 11.40, defaultBaseF: 12.60, decimals: 2, maxShortTermPct: 0.020, maxLongTermPct: 0.050 },
  '200m': { canonicalName: '200m', unit: 's', lowerIsBetter: true, eliteM: 19.65, eliteF: 21.70, defaultBaseM: 23.10, defaultBaseF: 25.80, decimals: 2, maxShortTermPct: 0.020, maxLongTermPct: 0.052 },
  '400m': { canonicalName: '400m', unit: 's', lowerIsBetter: true, eliteM: 43.80, eliteF: 49.20, defaultBaseM: 51.50, defaultBaseF: 58.00, decimals: 2, maxShortTermPct: 0.022, maxLongTermPct: 0.058 },
  '60mh': { canonicalName: '60mH', unit: 's', lowerIsBetter: true, eliteM: 7.42, eliteF: 7.80, defaultBaseM: 8.35, defaultBaseF: 8.95, decimals: 2, maxShortTermPct: 0.022, maxLongTermPct: 0.055 },
  '100mh': { canonicalName: '100mH', unit: 's', lowerIsBetter: true, eliteM: 12.35, eliteF: 12.35, defaultBaseM: 13.80, defaultBaseF: 14.20, decimals: 2, maxShortTermPct: 0.022, maxLongTermPct: 0.058 },
  '110mh': { canonicalName: '110mH', unit: 's', lowerIsBetter: true, eliteM: 12.95, eliteF: 12.95, defaultBaseM: 14.70, defaultBaseF: 14.70, decimals: 2, maxShortTermPct: 0.022, maxLongTermPct: 0.058 },
  '300mh': { canonicalName: '300mH', unit: 's', lowerIsBetter: true, eliteM: 34.50, eliteF: 38.50, defaultBaseM: 39.50, defaultBaseF: 44.50, decimals: 2, maxShortTermPct: 0.024, maxLongTermPct: 0.060 },
  '400mh': { canonicalName: '400mH', unit: 's', lowerIsBetter: true, eliteM: 47.20, eliteF: 52.50, defaultBaseM: 54.50, defaultBaseF: 62.00, decimals: 2, maxShortTermPct: 0.024, maxLongTermPct: 0.062 },
  '800m': { canonicalName: '800m', unit: 's', lowerIsBetter: true, eliteM: 103.0, eliteF: 116.0, defaultBaseM: 118.0, defaultBaseF: 134.0, decimals: 2, maxShortTermPct: 0.025, maxLongTermPct: 0.065 },
  '1500m': { canonicalName: '1500m', unit: 's', lowerIsBetter: true, eliteM: 210.0, eliteF: 236.0, defaultBaseM: 245.0, defaultBaseF: 280.0, decimals: 2, maxShortTermPct: 0.025, maxLongTermPct: 0.068 },
  '3000m': { canonicalName: '3000m', unit: 's', lowerIsBetter: true, eliteM: 455.0, eliteF: 510.0, defaultBaseM: 530.0, defaultBaseF: 610.0, decimals: 2, maxShortTermPct: 0.025, maxLongTermPct: 0.070 },
  '3000msc': { canonicalName: '3000mSC', unit: 's', lowerIsBetter: true, eliteM: 488.0, eliteF: 545.0, defaultBaseM: 575.0, defaultBaseF: 660.0, decimals: 2, maxShortTermPct: 0.025, maxLongTermPct: 0.070 },
  'long jump': { canonicalName: 'Long Jump', unit: 'm', lowerIsBetter: false, eliteM: 8.50, eliteF: 7.15, defaultBaseM: 6.80, defaultBaseF: 5.80, decimals: 2, maxShortTermPct: 0.026, maxLongTermPct: 0.070 },
  'triple jump': { canonicalName: 'Triple Jump', unit: 'm', lowerIsBetter: false, eliteM: 17.85, eliteF: 15.10, defaultBaseM: 14.40, defaultBaseF: 12.30, decimals: 2, maxShortTermPct: 0.026, maxLongTermPct: 0.070 },
  'high jump': { canonicalName: 'High Jump', unit: 'm', lowerIsBetter: false, eliteM: 2.38, eliteF: 2.04, defaultBaseM: 1.98, defaultBaseF: 1.72, decimals: 2, maxShortTermPct: 0.022, maxLongTermPct: 0.060 },
  'pole vault': { canonicalName: 'Pole Vault', unit: 'm', lowerIsBetter: false, eliteM: 6.10, eliteF: 4.90, defaultBaseM: 4.60, defaultBaseF: 3.80, decimals: 2, maxShortTermPct: 0.030, maxLongTermPct: 0.085 },
  'shot put': { canonicalName: 'Shot Put', unit: 'm', lowerIsBetter: false, eliteM: 22.50, eliteF: 20.20, defaultBaseM: 15.80, defaultBaseF: 13.80, decimals: 2, maxShortTermPct: 0.028, maxLongTermPct: 0.075 },
  'discus': { canonicalName: 'Discus', unit: 'm', lowerIsBetter: false, eliteM: 70.00, eliteF: 67.50, defaultBaseM: 48.00, defaultBaseF: 45.00, decimals: 2, maxShortTermPct: 0.032, maxLongTermPct: 0.085 },
  'hammer': { canonicalName: 'Hammer', unit: 'm', lowerIsBetter: false, eliteM: 82.00, eliteF: 78.00, defaultBaseM: 58.00, defaultBaseF: 54.00, decimals: 2, maxShortTermPct: 0.032, maxLongTermPct: 0.085 },
  'javelin': { canonicalName: 'Javelin', unit: 'm', lowerIsBetter: false, eliteM: 91.00, eliteF: 67.00, defaultBaseM: 64.00, defaultBaseF: 48.00, decimals: 2, maxShortTermPct: 0.032, maxLongTermPct: 0.085 },
  'decathlon': { canonicalName: 'Decathlon', unit: 'pts', lowerIsBetter: false, eliteM: 8850, eliteF: 8850, defaultBaseM: 6600, defaultBaseF: 6600, decimals: 0, maxShortTermPct: 0.028, maxLongTermPct: 0.075 },
  'heptathlon': { canonicalName: 'Heptathlon', unit: 'pts', lowerIsBetter: false, eliteM: 6850, eliteF: 6850, defaultBaseM: 5100, defaultBaseF: 5100, decimals: 0, maxShortTermPct: 0.028, maxLongTermPct: 0.075 }
};

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function resolveEventSpec(eventRaw: string): EventModelSpec {
  const key = (eventRaw || '').trim().toLowerCase();
  if (EVENT_MODELS[key]) return EVENT_MODELS[key];

  // Common aliases
  if (key.includes('salto largo') || key.includes('longitud')) return EVENT_MODELS['long jump'];
  if (key.includes('salto triple')) return EVENT_MODELS['triple jump'];
  if (key.includes('salto alto') || key.includes('altura')) return EVENT_MODELS['high jump'];
  if (key.includes('garrocha') || key.includes('pértiga') || key.includes('pertiga')) return EVENT_MODELS['pole vault'];
  if (key.includes('bala') || key.includes('peso')) return EVENT_MODELS['shot put'];
  if (key.includes('disco')) return EVENT_MODELS['discus'];
  if (key.includes('martillo')) return EVENT_MODELS['hammer'];
  if (key.includes('jabalina')) return EVENT_MODELS['javelin'];
  if (key.includes('100mh') || key.includes('100 m vallas')) return EVENT_MODELS['100mh'];
  if (key.includes('110mh') || key.includes('110 m vallas')) return EVENT_MODELS['110mh'];
  if (key.includes('400mh') || key.includes('400 m vallas')) return EVENT_MODELS['400mh'];

  // Fallback unknown sprint/event
  return {
    canonicalName: eventRaw?.trim() || '100m',
    unit: 's',
    lowerIsBetter: true,
    eliteM: 9.80,
    eliteF: 10.75,
    defaultBaseM: 11.40,
    defaultBaseF: 12.60,
    decimals: 2,
    maxShortTermPct: 0.020,
    maxLongTermPct: 0.050
  };
}

export function resolveAthleteCategory(age?: number): 'U18' | 'U20' | 'U23' | 'Senior' {
  const numericAge = typeof age === 'number' && Number.isFinite(age) ? age : 21;
  if (numericAge <= 17) return 'U18';
  if (numericAge <= 19) return 'U20';
  if (numericAge <= 22) return 'U23';
  return 'Senior';
}

export function formatPredictedMark(value: number, spec: EventModelSpec): string {
  if (!Number.isFinite(value) || value <= 0) return '0.00';

  if (spec.unit === 'pts') {
    return String(Math.round(value));
  }

  if (spec.unit === 's' && value >= 60) {
    const mins = Math.floor(value / 60);
    const secs = value - mins * 60;
    const secsFormatted = secs < 10 ? `0${secs.toFixed(spec.decimals)}` : secs.toFixed(spec.decimals);
    return `${mins}:${secsFormatted}`;
  }

  return value.toFixed(spec.decimals);
}

function selectPrimaryEvent(profile: Partial<AthleteProfile>): string {
  const primary = getPrimaryTargetEvent(profile.targetEvents);
  if (primary) return primary;

  if (profile.personalBestDetails) {
    for (const [ev, detail] of Object.entries(profile.personalBestDetails)) {
      if (detail?.mark && EVENT_MODELS[ev.trim().toLowerCase()]) {
        return ev.trim();
      }
    }
  }

  if (profile.personalBests) {
    for (const [ev, val] of Object.entries(profile.personalBests)) {
      if (val && EVENT_MODELS[ev.trim().toLowerCase()]) {
        return ev.trim();
      }
    }
  }

  return '100m';
}

/**
 * Computes deterministic probabilistic short-term (3 months) and long-term (end of category)
 * Personal Best projections for an athlete.
 */
export function predictProbabilisticPBs(input: PbPredictionInput): PbPredictionResult {
  const profile = (input.profile || {}) as AthleteProfile;
  const analyses = Array.isArray(input.videoAnalyses)
    ? input.videoAnalyses
    : Array.isArray(profile.videoAnalyses)
      ? profile.videoAnalyses
      : [];

  const primaryEventRaw = selectPrimaryEvent(profile);
  const spec = resolveEventSpec(primaryEventRaw);
  const displayEvent = primaryEventRaw || spec.canonicalName;

  const sexUpper = String(profile.anthropometrics?.sex || 'MALE').toUpperCase();
  const isFemale = sexUpper === 'FEMALE' || sexUpper === 'F' || sexUpper === 'FEMENINO';
  const eliteRef = isFemale ? spec.eliteF : spec.eliteM;
  const defaultBaseline = isFemale ? spec.defaultBaseF : spec.defaultBaseM;

  // Resolve current PB mark from personalBestDetails / personalBests
  const { mark: resolvedMark } = resolveCurrentMarkForGoal(displayEvent, profile);
  const parsedCurrent = resolvedMark ? parseMarkNumeric(resolvedMark) : null;
  const hasRecordedPB = Boolean(parsedCurrent && Number.isFinite(parsedCurrent.value) && parsedCurrent.value > 0);
  const currentNumeric = hasRecordedPB ? parsedCurrent!.value : defaultBaseline;

  // Determine age category & experience curve
  const age = profile.anthropometrics?.age;
  const category = resolveAthleteCategory(age);
  const yearsExp = typeof profile.yearsOfExperience === 'number' && Number.isFinite(profile.yearsOfExperience)
    ? Math.max(0, profile.yearsOfExperience)
    : undefined;

  // Experience multiplier: novices adapt faster; seasoned athletes face diminishing returns
  let experienceMultiplier = 1.0;
  if (yearsExp !== undefined) {
    if (yearsExp <= 1) experienceMultiplier = 1.24;
    else if (yearsExp <= 3) experienceMultiplier = 1.12;
    else if (yearsExp <= 6) experienceMultiplier = 0.96;
    else if (yearsExp <= 9) experienceMultiplier = 0.82;
    else experienceMultiplier = 0.70;
  }

  // Category horizon multiplier (end of category vs 3-month block)
  const categoryLongTermMultiplier: Record<PbPredictionResult['category'], number> = {
    U18: 3.1,
    U20: 2.75,
    U23: 2.35,
    Senior: 1.85
  };

  // Telemetry extraction from recent video analyses (most recent 5)
  const recentAnalyses = analyses.slice(-5);
  let maxVelocityMps: number | undefined;
  let avgContactMs: number | undefined;
  let deficientMetrics: string[] = [];
  let criticalMetrics: string[] = [];

  const gctValues: number[] = [];
  for (const va of recentAnalyses) {
    if (typeof va.maxVelocityMps === 'number' && Number.isFinite(va.maxVelocityMps)) {
      maxVelocityMps = maxVelocityMps ? Math.max(maxVelocityMps, va.maxVelocityMps) : va.maxVelocityMps;
    }
    if (typeof va.groundContactTimeMs === 'number' && Number.isFinite(va.groundContactTimeMs)) {
      gctValues.push(va.groundContactTimeMs);
    }
    if (Array.isArray(va.kinematicMetrics)) {
      for (const km of va.kinematicMetrics) {
        if (km?.status === 'CRITICAL' && km.parameter) {
          criticalMetrics.push(km.parameter);
        } else if (km?.status === 'DEFICIENT' && km.parameter) {
          deficientMetrics.push(km.parameter);
        }
      }
    }
  }
  if (gctValues.length > 0) {
    avgContactMs = gctValues.reduce((a, b) => a + b, 0) / gctValues.length;
  }

  deficientMetrics = Array.from(new Set(deficientMetrics));
  criticalMetrics = Array.from(new Set(criticalMetrics));

  // Injury & kinetic load constraints
  const activeInjuries = Array.isArray(profile.activeInjuries)
    ? profile.activeInjuries.filter((i) => typeof i === 'string' && i.trim().length > 0)
    : [];
  const kineticDeficiencies = Array.isArray(profile.kineticDeficiencies)
    ? profile.kineticDeficiencies.filter((k) => typeof k === 'string' && k.trim().length > 0)
    : [];

  // Headroom relative to elite benchmark
  const rawHeadroomRatio = spec.lowerIsBetter
    ? clamp((currentNumeric - eliteRef) / Math.max(currentNumeric, 0.01), 0.006, 0.35)
    : clamp((eliteRef - currentNumeric) / Math.max(eliteRef, 0.01), 0.006, 0.40);

  // Base 3-month progression: proportional to headroom, capped by realistic physiology
  let shortTermDeltaFraction = clamp(rawHeadroomRatio * 0.13 * experienceMultiplier, 0.003, spec.maxShortTermPct);

  // Sprint Vmax mechanical ceiling adjustment
  if (spec.lowerIsBetter && maxVelocityMps && maxVelocityMps > 7 && (spec.canonicalName === '100m' || spec.canonicalName === '60m')) {
    const implied100mPotential = 100 / (maxVelocityMps * 0.915);
    if (spec.canonicalName === '100m' && implied100mPotential < currentNumeric - 0.12) {
      shortTermDeltaFraction = clamp(shortTermDeltaFraction * 1.15, 0.004, spec.maxShortTermPct);
    }
  }

  // Injury / Critical risk dampening on short-term delta
  const injuryDampening = activeInjuries.length > 0 ? Math.max(0.45, 1 - activeInjuries.length * 0.22) : 1.0;
  const criticalDampening = criticalMetrics.length > 0 ? Math.max(0.75, 1 - criticalMetrics.length * 0.08) : 1.0;
  const adjustedShortFraction = shortTermDeltaFraction * injuryDampening * criticalDampening;

  // Long-term (end-of-category) improvement fraction (less penalized by acute short-term injuries)
  const longTermRawFraction = shortTermDeltaFraction * categoryLongTermMultiplier[category];
  const adjustedLongFraction = clamp(longTermRawFraction, adjustedShortFraction * 1.35, spec.maxLongTermPct);

  let shortPredictedNumeric = spec.lowerIsBetter
    ? currentNumeric * (1 - adjustedShortFraction)
    : currentNumeric * (1 + adjustedShortFraction);

  let longPredictedNumeric = spec.lowerIsBetter
    ? currentNumeric * (1 - adjustedLongFraction)
    : currentNumeric * (1 + adjustedLongFraction);

  // Guard bounds: never surpass physical elite ceiling unrealistically unless already near world record
  if (spec.lowerIsBetter) {
    shortPredictedNumeric = Math.max(eliteRef * 0.995, shortPredictedNumeric);
    longPredictedNumeric = Math.max(eliteRef * 0.985, Math.min(shortPredictedNumeric, longPredictedNumeric));
  } else {
    shortPredictedNumeric = Math.min(eliteRef * 1.01, shortPredictedNumeric);
    longPredictedNumeric = Math.min(eliteRef * 1.02, Math.max(shortPredictedNumeric, longPredictedNumeric));
  }

  // Confidence scoring (0-100)
  let shortConfidence = hasRecordedPB ? 79 : 52;
  if (recentAnalyses.length >= 2) shortConfidence += 7;
  else if (recentAnalyses.length === 1) shortConfidence += 4;
  if (yearsExp !== undefined) shortConfidence += 3;
  if (activeInjuries.length > 0) shortConfidence -= Math.min(18, activeInjuries.length * 6);
  if (criticalMetrics.length > 0) shortConfidence -= Math.min(10, criticalMetrics.length * 3);
  if (kineticDeficiencies.length > 2) shortConfidence -= 3;

  shortConfidence = Math.round(clamp(shortConfidence, 38, 92));
  const longConfidence = Math.round(clamp(shortConfidence - 14 - (category === 'U18' ? 4 : 0), 30, 82));

  const shortPredictedStr = formatPredictedMark(shortPredictedNumeric, spec);
  const longPredictedStr = formatPredictedMark(longPredictedNumeric, spec);

  // Build concise telemetry summary for LLM prompt conditioning
  const telemetryParts: string[] = [];
  if (maxVelocityMps) telemetryParts.push(`Vmax ${maxVelocityMps.toFixed(2)} m/s`);
  if (avgContactMs) telemetryParts.push(`GCT ${Math.round(avgContactMs)} ms`);
  if (deficientMetrics.length > 0) telemetryParts.push(`Deficient: ${deficientMetrics.slice(0, 3).join(', ')}`);
  if (criticalMetrics.length > 0) telemetryParts.push(`Critical: ${criticalMetrics.slice(0, 3).join(', ')}`);
  if (kineticDeficiencies.length > 0) telemetryParts.push(`Kinetic flags: ${kineticDeficiencies.slice(0, 3).join(', ')}`);
  if (activeInjuries.length > 0) telemetryParts.push(`Active injuries: ${activeInjuries.slice(0, 2).join(', ')}`);
  const telemetrySummary = telemetryParts.length > 0 ? telemetryParts.join(' | ') : 'Baseline kinematic profile without critical flags';

  // Deterministic fallback tactical coaching string (if LLM fails/times out)
  const fallbackStrategy = buildDeterministicFallbackStrategy({
    event: displayEvent,
    currentMark: hasRecordedPB ? resolvedMark! : formatPredictedMark(currentNumeric, spec),
    shortPredicted: shortPredictedStr,
    longPredicted: longPredictedStr,
    spec,
    maxVelocityMps,
    avgContactMs,
    activeInjuries,
    deficientOrKinetic: [...criticalMetrics, ...deficientMetrics, ...kineticDeficiencies]
  });

  return {
    event: displayEvent,
    currentMark: hasRecordedPB ? resolvedMark : null,
    currentNumeric,
    hasRecordedPB,
    unit: spec.unit,
    lowerIsBetter: spec.lowerIsBetter,
    category,
    shortTermPB: {
      event: displayEvent,
      predicted: shortPredictedStr,
      confidence: shortConfidence
    },
    longTermPB: {
      event: displayEvent,
      predicted: longPredictedStr,
      confidence: longConfidence
    },
    telemetrySummary,
    fallbackStrategy
  };
}

function buildDeterministicFallbackStrategy(params: {
  event: string;
  currentMark: string;
  shortPredicted: string;
  longPredicted: string;
  spec: EventModelSpec;
  maxVelocityMps?: number;
  avgContactMs?: number;
  activeInjuries: string[];
  deficientOrKinetic: string[];
}): string {
  const {
    event,
    currentMark,
    shortPredicted,
    longPredicted,
    spec,
    maxVelocityMps,
    avgContactMs,
    activeInjuries,
    deficientOrKinetic
  } = params;

  const targetFocus = activeInjuries.length > 0
    ? `Prioritize load management and tissue resilience around ${activeInjuries[0]} before peaking intensity.`
    : deficientOrKinetic.length > 0
      ? `Address ${deficientOrKinetic[0]} mechanics during primary technical blocks to unlock elastic efficiency.`
      : spec.lowerIsBetter
        ? 'Focus on max velocity mechanics and stiff ground-contact projection through the transition zone.'
        : 'Consolidate approach rhythm and impulse transfer at takeoff/release to convert elastic power.';

  const telemetryCue = avgContactMs && avgContactMs > 105
    ? ` Trim ground contact below ${Math.round(avgContactMs - 6)} ms via wicket runs and stiff ankle plyometrics.`
    : maxVelocityMps
      ? ` Build off your ${maxVelocityMps.toFixed(1)} m/s top-speed ceiling with progressive flying sprints.`
      : '';

  return `${targetFocus}${telemetryCue} Trajectory for ${event}: ${currentMark} → ${shortPredicted} (3-month target) and ${longPredicted} (end of category).`;
}
