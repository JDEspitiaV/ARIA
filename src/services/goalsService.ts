import {
  AthleteProfile,
  Goal,
  GoalMilestone,
  GoalProgressSource
} from '../types';

export interface GoalProgressSnapshot {
  currentMark: string | null;
  progressPct: number; // 0–100, clamped
  onTrack: 'ahead' | 'on_track' | 'behind' | 'unknown';
  expectedPctByTime: number; // linear time fraction from createdAt -> targetDate
  daysRemaining: number;
  progressSource?: GoalProgressSource;
}

function normalizeUnit(rawUnit: string): string {
  const u = (rawUnit || '').trim().toLowerCase().replace(/\s+/g, '');
  if (u === 'sec' || u === 'secs' || u === 'seg' || u === 'segs') return 's';
  if (u === 'meters' || u === 'meter' || u === 'mts') return 'm';
  if (u === 'watts' || u === 'watt') return 'w';
  return u;
}

/**
 * Parses athletic marks such as "10.45s", "7.92m", "160kg", "18 W/kg", or "1:52.40".
 * Returns null on unparseable inputs.
 * Note: For time units ('s'), lower numeric values represent better performance.
 */
export function parseMarkNumeric(mark: string): { value: number; unit: string } | null {
  if (typeof mark !== 'string') return null;
  const trimmed = mark.trim();
  if (!trimmed) return null;

  // Support mm:ss.xx format -> total seconds
  const clockMatch = trimmed.match(/^(\d{1,2}):(\d{1,2}(?:[.,]\d+)?)\s*(?:s|sec|min)?$/i);
  if (clockMatch) {
    const mins = parseInt(clockMatch[1], 10);
    const secs = parseFloat(clockMatch[2].replace(',', '.'));
    if (Number.isFinite(mins) && Number.isFinite(secs)) {
      return { value: mins * 60 + secs, unit: 's' };
    }
  }

  const match = trimmed.match(/^([+-]?\d+(?:[.,]\d+)?)\s*([a-zA-Z%]+(?:\s*\/\s*[a-zA-Z%]+)*)?$/);
  if (!match) return null;

  const value = parseFloat(match[1].replace(',', '.'));
  if (!Number.isFinite(value)) return null;

  const unit = normalizeUnit(match[2] || '');
  return { value, unit };
}

function findRecordCaseInsensitive<T>(
  record: Record<string, T> | undefined,
  event: string
): T | undefined {
  if (!record || !event) return undefined;
  if (Object.prototype.hasOwnProperty.call(record, event)) {
    return record[event];
  }
  const needle = event.trim().toLowerCase();
  for (const [k, v] of Object.entries(record)) {
    if (k.trim().toLowerCase() === needle) {
      return v;
    }
  }
  return undefined;
}

export function resolveCurrentMarkForGoal(
  event: string,
  athlete: AthleteProfile,
  fallbackCurrent?: string,
  targetMarkHint?: string
): { mark: string | null; source: GoalProgressSource } {
  // 1. personalBestDetails[event].mark
  const pbDetail = findRecordCaseInsensitive(athlete.personalBestDetails, event);
  if (pbDetail && typeof pbDetail.mark === 'string' && pbDetail.mark.trim().length > 0) {
    return { mark: pbDetail.mark, source: 'auto_from_pb' };
  }

  // 2. personalBests[event]
  const pbRaw = findRecordCaseInsensitive(athlete.personalBests, event);
  if (typeof pbRaw === 'string' && pbRaw.trim().length > 0) {
    return { mark: pbRaw, source: 'auto_from_pb' };
  }

  // 3. powerRecords lift match
  const eventLower = (event || '').trim().toLowerCase();
  if (Array.isArray(athlete.powerRecords)) {
    const lift = athlete.powerRecords.find(
      (pr) => pr && pr.liftName && pr.liftName.trim().toLowerCase() === eventLower
    );
    if (lift && Number.isFinite(lift.maxKg)) {
      return { mark: `${lift.maxKg}kg`, source: 'auto_from_pb' };
    }
  }

  // 4. Fall back to stored currentMark
  if (typeof fallbackCurrent === 'string' && fallbackCurrent.trim().length > 0) {
    return { mark: fallbackCurrent, source: 'manual' };
  }

  return { mark: null, source: 'manual' };
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function isLowerBetter(unit: string): boolean {
  return unit === 's';
}

export function computeProgress(
  goal: Goal,
  athlete: AthleteProfile,
  today: Date = new Date()
): GoalProgressSnapshot {
  const { mark: currentMark, source: progressSource } = resolveCurrentMarkForGoal(
    goal.event,
    athlete,
    goal.currentMark,
    goal.targetMark
  );

  const todayMs = today.getTime();
  const createdMs = new Date(goal.createdAt || today.toISOString()).getTime();
  const targetMs = new Date(goal.targetDate).getTime();

  const daysRemaining = Number.isFinite(targetMs)
    ? Math.ceil((targetMs - todayMs) / (1000 * 60 * 60 * 24))
    : 0;

  let expectedPctByTime = 0;
  if (Number.isFinite(createdMs) && Number.isFinite(targetMs) && targetMs > createdMs) {
    expectedPctByTime = clamp(((todayMs - createdMs) / (targetMs - createdMs)) * 100, 0, 100);
    expectedPctByTime = Math.round(expectedPctByTime);
  } else if (Number.isFinite(targetMs) && todayMs >= targetMs) {
    expectedPctByTime = 100;
  }

  const parsedTarget = parseMarkNumeric(goal.targetMark);
  const parsedBaseline = goal.baselineMark ? parseMarkNumeric(goal.baselineMark) : null;
  const parsedCurrent = currentMark ? parseMarkNumeric(currentMark) : null;

  if (!parsedTarget || !parsedBaseline || !parsedCurrent) {
    return {
      currentMark,
      progressPct: 0,
      onTrack: 'unknown',
      expectedPctByTime,
      daysRemaining,
      progressSource
    };
  }

  const unit = parsedTarget.unit || parsedBaseline.unit || parsedCurrent.unit;
  const lowerBetter = isLowerBetter(unit);

  const denominator = lowerBetter
    ? parsedBaseline.value - parsedTarget.value
    : parsedTarget.value - parsedBaseline.value;

  let rawRatio: number;
  if (Math.abs(denominator) < 1e-9) {
    const met = lowerBetter
      ? parsedCurrent.value <= parsedTarget.value
      : parsedCurrent.value >= parsedTarget.value;
    rawRatio = met ? 1 : 0;
  } else {
    const numerator = lowerBetter
      ? parsedBaseline.value - parsedCurrent.value
      : parsedCurrent.value - parsedBaseline.value;
    rawRatio = numerator / denominator;
  }

  if (rawRatio < 0) {
    return {
      currentMark,
      progressPct: 0,
      onTrack: 'behind',
      expectedPctByTime,
      daysRemaining,
      progressSource
    };
  }

  const progressPct = clamp(Math.round(rawRatio * 100), 0, 100);

  let onTrack: GoalProgressSnapshot['onTrack'];
  if (progressPct >= expectedPctByTime + 10) {
    onTrack = 'ahead';
  } else if (progressPct >= expectedPctByTime - 10) {
    onTrack = 'on_track';
  } else {
    onTrack = 'behind';
  }

  return {
    currentMark,
    progressPct,
    onTrack,
    expectedPctByTime,
    daysRemaining,
    progressSource
  };
}

/**
 * Checks all active goals against the athlete's current marks.
 * Returns { achievedIds, updatedGoals } without mutating or persisting.
 */
export function checkAutoAchievement(
  athlete: AthleteProfile,
  nowIso: string = new Date().toISOString()
): { achievedIds: string[]; updatedGoals: Goal[] } {
  const existingGoals = Array.isArray(athlete.goals) ? athlete.goals : [];
  const achievedIds: string[] = [];

  const updatedGoals = existingGoals.map((goal) => {
    if (goal.status !== 'active') return goal;

    const { mark: currentMark, source } = resolveCurrentMarkForGoal(
      goal.event,
      athlete,
      goal.currentMark,
      goal.targetMark
    );
    if (!currentMark) return goal;

    const parsedCurrent = parseMarkNumeric(currentMark);
    const parsedTarget = parseMarkNumeric(goal.targetMark);
    if (!parsedCurrent || !parsedTarget) {
      return goal;
    }

    const unit = parsedTarget.unit || parsedCurrent.unit;
    if (
      parsedCurrent.unit &&
      parsedTarget.unit &&
      parsedCurrent.unit !== parsedTarget.unit
    ) {
      return goal;
    }

    const lowerBetter = isLowerBetter(unit);
    const met = lowerBetter
      ? parsedCurrent.value <= parsedTarget.value
      : parsedCurrent.value >= parsedTarget.value;

    if (!met) return goal;

    achievedIds.push(goal.id);
    const dateOnly = nowIso.split('T')[0];
    const existingMilestones = Array.isArray(goal.milestones) ? [...goal.milestones] : [];
    const alreadyLogged = existingMilestones.some(
      (m) => m.achieved && m.mark === currentMark
    );
    if (!alreadyLogged) {
      existingMilestones.push({
        date: dateOnly,
        mark: currentMark,
        achieved: true
      });
    }

    return {
      ...goal,
      status: 'achieved' as const,
      currentMark,
      progressPct: 100,
      progressSource: source,
      updatedAt: nowIso,
      milestones: existingMilestones
    };
  });

  return { achievedIds, updatedGoals };
}

/**
 * Splits improvement from baseline -> target into 3 equidistant checkpoints (33%, 66%, 100%).
 */
export function generateDefaultMilestones(
  baseline: string,
  target: string,
  targetDate: string,
  startDate: Date = new Date()
): GoalMilestone[] {
  const parsedBase = parseMarkNumeric(baseline);
  const parsedTarget = parseMarkNumeric(target);
  const targetMs = new Date(targetDate).getTime();

  if (!parsedBase || !parsedTarget || !Number.isFinite(targetMs)) {
    return [];
  }

  const startMs = startDate.getTime();
  const spanMs = Math.max(targetMs - startMs, 3 * 24 * 60 * 60 * 1000);
  const unit = parsedTarget.unit || parsedBase.unit;

  const decimalMatch = target.match(/[.,](\d+)/);
  const decimals = decimalMatch ? decimalMatch[1].length : (unit === 'kg' ? 1 : 2);

  const fractions = [1 / 3, 2 / 3, 1];
  return fractions.map((frac) => {
    const val = parsedBase.value + frac * (parsedTarget.value - parsedBase.value);
    const dt = new Date(startMs + frac * spanMs).toISOString().split('T')[0];
    const formattedUnit =
      unit === 'w/kg' ? ' W/kg' : unit === 'n/kg' ? ' N/kg' : unit === 'm/s' ? ' m/s' : unit;
    return {
      date: dt,
      mark: `${val.toFixed(decimals)}${formattedUnit}`,
      achieved: false
    };
  });
}
