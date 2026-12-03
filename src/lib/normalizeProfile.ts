import { 
  AthleteProfile, 
  TrackDiscipline, 
  TargetEvent,
  PowerRecord,
  PersonalBestDetail,
  FemaleHealthProfile,
  BodyComposition,
  BodyMeasurements
} from '../types';

/**
 * Computes exact calendar age in whole years from an ISO YYYY-MM-DD (or parseable) birthDate string.
 */
export function calculateAgeFromBirthDate(birthDateStr: string | undefined, now: Date = new Date()): number {
  if (!birthDateStr || typeof birthDateStr !== 'string') return 0;
  const trimmed = birthDateStr.trim();
  if (!trimmed) return 0;

  let birthYear: number;
  let birthMonth: number; // 1-12
  let birthDay: number;   // 1-31

  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    birthYear = parseInt(isoMatch[1], 10);
    birthMonth = parseInt(isoMatch[2], 10);
    birthDay = parseInt(isoMatch[3], 10);
  } else {
    const parsed = new Date(trimmed);
    if (isNaN(parsed.getTime())) return 0;
    birthYear = parsed.getUTCFullYear();
    birthMonth = parsed.getUTCMonth() + 1;
    birthDay = parsed.getUTCDate();
  }

  if (
    !Number.isFinite(birthYear) ||
    !Number.isFinite(birthMonth) ||
    !Number.isFinite(birthDay) ||
    birthYear < 1900 ||
    birthMonth < 1 ||
    birthMonth > 12 ||
    birthDay < 1 ||
    birthDay > 31
  ) {
    return 0;
  }

  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  const currentDay = now.getDate();

  let age = currentYear - birthYear;
  if (currentMonth < birthMonth || (currentMonth === birthMonth && currentDay < birthDay)) {
    age -= 1;
  }

  return Math.max(0, age);
}

/**
 * Normalizes targetEvents into up to 3 structured { event, priority } objects.
 * Legacy string arrays are normalized to { event, priority: 1 }.
 */
export function normalizeTargetEvents(rawItems: unknown): {
  events: TargetEvent[];
  migrated: boolean;
} {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return { events: [], migrated: false };
  }

  let migrated = rawItems.length > 3;
  const seen = new Set<string>();
  const normalized: TargetEvent[] = [];

  for (const item of rawItems) {
    if (normalized.length >= 3) break;

    if (typeof item === 'string') {
      const eventName = item.trim();
      if (!eventName) continue;
      const key = eventName.toLowerCase();
      if (seen.has(key)) {
        migrated = true;
        continue;
      }
      seen.add(key);
      migrated = true;
      normalized.push({ event: eventName, priority: 1 });
    } else if (item && typeof item === 'object') {
      const rawEvent = (item as any).event;
      if (typeof rawEvent !== 'string' || !rawEvent.trim()) {
        migrated = true;
        continue;
      }
      const eventName = rawEvent.trim();
      const key = eventName.toLowerCase();
      if (seen.has(key)) {
        migrated = true;
        continue;
      }
      seen.add(key);
      const rawPriority = Number((item as any).priority);
      const priority =
        Number.isFinite(rawPriority) && rawPriority >= 1 && rawPriority <= 3
          ? Math.round(rawPriority)
          : 1;
      if (rawPriority !== priority) {
        migrated = true;
      }
      normalized.push({ event: eventName, priority });
    } else {
      migrated = true;
    }
  }

  return { events: normalized, migrated };
}

/**
 * Normalizes legacy Firestore user documents into the standardized AthleteProfile schema.
 * STRICT POLICY: NEVER synthesize or fabricate physical measurements or data.
 * Inseam (trocanteric length) provides femoral lever proportions for biomechanical calculations.
 */
export function normalizeProfile(athleteId: string, raw: any): { profile: AthleteProfile; needsSave: boolean } {
  let needsSave = false;

  // 1. Biometrics / Anthropometrics
  // PRIMARY SOURCE: raw.anthropometrics (parallel-compatibility standard written by STRIDES & ARIA)
  // FALLBACK SOURCE: raw.biometrics (STRIDES legacy) or raw root-level fields (ARIA legacy)
  const rawAnthro = raw.anthropometrics;
  const rawBio = raw.biometrics;
  
  let heightCm = 0;
  let weightKg = 0;
  let inseamCm: number | null = null;
  let age = 0;
  let sex: 'MALE' | 'FEMALE' | string | undefined = undefined;
  let birthDate: string | undefined = undefined;

  // Primary Anthropometrics resolution
  if (rawAnthro && typeof rawAnthro === 'object') {
    heightCm = parseFloat(rawAnthro.heightCm ?? rawAnthro.height) || 0;
    weightKg = parseFloat(rawAnthro.weightKg ?? rawAnthro.weight) || 0;

    const parsedInseam = parseFloat(rawAnthro.inseamCm ?? rawAnthro.inseam);
    inseamCm = !isNaN(parsedInseam) && parsedInseam > 0 ? parsedInseam : null;

    if (rawAnthro.age && !isNaN(parseInt(rawAnthro.age, 10))) {
      age = parseInt(rawAnthro.age, 10);
    }
    if (rawAnthro.sex) {
      const rawSexStr = String(rawAnthro.sex).toLowerCase();
      if (rawSexStr === 'male' || rawSexStr === 'men' || rawSexStr === 'm') sex = 'MALE';
      else if (rawSexStr === 'female' || rawSexStr === 'women' || rawSexStr === 'f') sex = 'FEMALE';
      else sex = rawAnthro.sex;
    }
  }

  // Fallback to legacy biometrics or top-level if anthropometrics is absent or incomplete
  if (!heightCm) {
    heightCm = parseFloat(rawBio?.heightCm ?? rawBio?.height ?? raw.heightCm ?? raw.height) || 0;
  }
  if (!weightKg) {
    weightKg = parseFloat(rawBio?.weightKg ?? rawBio?.weight ?? raw.weightKg ?? raw.weight) || 0;
  }
  if (inseamCm === null) {
    const parsedInseam = parseFloat(rawBio?.inseamCm ?? rawBio?.inseam ?? raw.inseamCm ?? raw.inseam);
    inseamCm = !isNaN(parsedInseam) && parsedInseam > 0 ? parsedInseam : null;
  }

  // Birth Date resolution & dynamic age computation (takes precedence over static age)
  const rawBirthDate =
    typeof raw.birthDate === 'string' && raw.birthDate.trim()
      ? raw.birthDate.trim()
      : typeof raw.birthdate === 'string' && raw.birthdate.trim()
        ? raw.birthdate.trim()
        : undefined;

  if (rawBirthDate) {
    if (!raw.birthDate && raw.birthdate) {
      needsSave = true;
    }
    const isoPrefix = rawBirthDate.match(/^(\d{4}-\d{2}-\d{2})/);
    if (isoPrefix) {
      birthDate = isoPrefix[1];
    } else {
      const parsed = new Date(rawBirthDate);
      if (!isNaN(parsed.getTime())) {
        birthDate = parsed.toISOString().slice(0, 10);
      }
    }
    if (birthDate) {
      const computedAge = calculateAgeFromBirthDate(birthDate);
      if (computedAge > 0) {
        if (age !== computedAge) {
          age = computedAge;
          needsSave = true;
        } else {
          age = computedAge;
        }
      }
    }
  }

  // Fallback age from birthYear / rawBio if birthDate is not set
  if (!age) {
    if (raw.birthYear && !isNaN(parseInt(raw.birthYear, 10))) {
      age = new Date().getFullYear() - parseInt(raw.birthYear, 10);
    } else if (rawBio?.age && !isNaN(parseInt(rawBio.age, 10))) {
      age = parseInt(rawBio.age, 10);
    }
  }

  // Resolve sex from root fields if not already resolved from anthropometrics
  if (!sex) {
    const rawSexStr = String(raw.sex || raw.gender || rawBio?.sex || '').toLowerCase();
    if (rawSexStr === 'male' || rawSexStr === 'men' || rawSexStr === 'm') {
      sex = 'MALE';
    } else if (rawSexStr === 'female' || rawSexStr === 'women' || rawSexStr === 'f') {
      sex = 'FEMALE';
    } else if (raw.sex || raw.gender || rawBio?.sex) {
      sex = raw.sex || raw.gender || rawBio?.sex;
    }
  }

  // 2. Events / Target Events (Up to 3 structured objects: { event, priority })
  let targetEvents: TargetEvent[] = [];
  if (Array.isArray(raw.targetEvents) && raw.targetEvents.length > 0) {
    const { events, migrated } = normalizeTargetEvents(raw.targetEvents);
    targetEvents = events;
    if (migrated) needsSave = true;
  } else if (Array.isArray(raw.events) && raw.events.length > 0) {
    needsSave = true;
    targetEvents = normalizeTargetEvents(raw.events).events;
  } else if (raw.activeDiscipline) {
    needsSave = true;
    targetEvents = normalizeTargetEvents([raw.activeDiscipline]).events;
  } else {
    // Check old ad-hoc keys if explicitly present on document
    const legacyKeyMap: Record<string, TrackDiscipline> = {
      event100m: '100m',
      event200m: '200m',
      event400m: '400m',
      event110mHurdles: '110mH',
      event100mHurdles: '100mH',
      event400mHurdles: '400mH',
      event800m: '800m',
      event1500m: '1500m',
      longJump: 'Long Jump',
      tripleJump: 'Triple Jump',
      highJump: 'High Jump',
      shotPut: 'Shot Put',
      discus: 'Discus'
    };
    const collectedLegacy: string[] = [];
    for (const [key, disc] of Object.entries(legacyKeyMap)) {
      if (raw[key]) {
        collectedLegacy.push(disc);
        needsSave = true;
      }
    }
    if (collectedLegacy.length > 0) {
      targetEvents = normalizeTargetEvents(collectedLegacy).events;
    }
  }

  // 3. PBs / Personal Bests
  // PRIMARY SOURCE: raw.personalBests (Record<string, string> written by STRIDES & ARIA)
  // FALLBACK SOURCE: raw.pbs (array format from STRIDES: [{ distance: 100, time: 10.45 }])
  let personalBests: Record<string, string> = {};
  const hasExistingPersonalBests =
    raw.personalBests &&
    typeof raw.personalBests === 'object' &&
    !Array.isArray(raw.personalBests) &&
    Object.keys(raw.personalBests).length > 0;

  if (hasExistingPersonalBests) {
    for (const [k, v] of Object.entries(raw.personalBests)) {
      if (typeof v === 'string' && v.trim().length > 0) {
        personalBests[k] = v.trim();
      } else if (typeof v === 'number' && Number.isFinite(v)) {
        personalBests[k] = String(v);
      }
    }
  }

  if (Object.keys(personalBests).length === 0 && Array.isArray(raw.pbs) && raw.pbs.length > 0) {
    needsSave = true;
    raw.pbs.forEach((pb: any) => {
      if (pb && (pb.distance || pb.event) && pb.time) {
        const key = pb.event || (pb.hurdles ? `${pb.distance}mH` : `${pb.distance}m`);
        personalBests[key] = typeof pb.time === 'string' && pb.time.endsWith('s') ? pb.time : `${pb.time}s`;
      }
    });
  }

  // Filter out null/empty values (supports Firestore key deletions)
  const cleanPersonalBests: Record<string, string> = {};
  for (const [k, v] of Object.entries(personalBests)) {
    if (typeof v === 'string' && v.trim().length > 0) {
      cleanPersonalBests[k] = v;
    }
  }
  personalBests = cleanPersonalBests;

  // 3b. Structured PB Details migration & Sports Career passthrough
  let personalBestDetails: Record<string, PersonalBestDetail> | undefined = undefined;
  if (
    raw.personalBestDetails &&
    typeof raw.personalBestDetails === 'object' &&
    !Array.isArray(raw.personalBestDetails)
  ) {
    const cleanedDetails: Record<string, PersonalBestDetail> = {};
    for (const [k, val] of Object.entries(raw.personalBestDetails)) {
      if (val && typeof val === 'object' && typeof (val as any).mark === 'string' && (val as any).mark.trim().length > 0) {
        const typedVal = val as PersonalBestDetail;
        const resolvedMarkType =
          typedVal.markType || (typedVal.isOfficial === true ? 'official' : undefined);
        cleanedDetails[k] = {
          ...typedVal,
          ...(resolvedMarkType ? { markType: resolvedMarkType } : {}),
          ...(typedVal.timingType ? { timingType: typedVal.timingType } : {})
        };
      }
    }
    if (Object.keys(cleanedDetails).length > 0) {
      personalBestDetails = cleanedDetails;
    }
  }
  // CRITICAL SYNC FIX: personalBests is the source of truth for the
  // current mark (STRIDES writes to pbs → personalBests via
  // enrichCompatibilityFields). personalBestDetails holds ARIA-only
  // metadata (date, competition, location, isOfficial, markType, timingType, source).
  // We must ALWAYS merge the current mark from personalBests into
  // personalBestDetails so that PB updates made in STRIDES reflect in
  // ARIA on the next read. Metadata for existing events is preserved.

  const ensureDetailsObject = () => {
    if (!personalBestDetails) personalBestDetails = {};
  };

  for (const [event, mark] of Object.entries(personalBests)) {
    if (typeof mark === 'string' && mark.trim().length > 0) {
      ensureDetailsObject();
      const existing = personalBestDetails![event];
      if (existing) {
        // Preserve metadata; update mark if it drifted from STRIDES
        if (existing.mark !== mark) {
          personalBestDetails![event] = { ...existing, mark };
          needsSave = true;
        }
      } else {
        // New event added by STRIDES — synthesize metadata
        personalBestDetails![event] = { mark, date: 'unknown', source: 'manual' };
        needsSave = true;
      }
    }
  }

  // Remove entries no longer present in personalBests (STRIDES deleted a PB)
  if (personalBestDetails) {
    for (const event of Object.keys(personalBestDetails)) {
      if (!(event in personalBests)) {
        delete personalBestDetails[event];
        needsSave = true;
      }
    }
  }

  // 3b. Years of athletic experience (optional, integer >= 0) + Jan 31st auto-increment
  let yearsOfExperience: number | undefined;
  if (
    typeof raw.yearsOfExperience === 'number' &&
    Number.isFinite(raw.yearsOfExperience) &&
    raw.yearsOfExperience >= 0
  ) {
    yearsOfExperience = Math.round(raw.yearsOfExperience);
  } else if (typeof raw.yearsOfExperience === 'string') {
    const parsed = parseInt(raw.yearsOfExperience, 10);
    if (!isNaN(parsed) && parsed >= 0) yearsOfExperience = parsed;
  }

  const manualExperienceEdits: number =
    typeof raw.manualExperienceEdits === 'number' &&
    Number.isFinite(raw.manualExperienceEdits) &&
    raw.manualExperienceEdits >= 0
      ? Math.round(raw.manualExperienceEdits)
      : 0;

  let lastExperienceUpdate: string | undefined =
    typeof raw.lastExperienceUpdate === 'string' && raw.lastExperienceUpdate.trim().length > 0
      ? raw.lastExperienceUpdate.trim()
      : undefined;

  if (yearsOfExperience !== undefined && lastExperienceUpdate) {
    const now = new Date();
    const currentYear = now.getFullYear();
    const isPastJan31 = now.getMonth() > 0 || (now.getMonth() === 0 && now.getDate() > 31);
    const lastUpdateDate = new Date(lastExperienceUpdate);
    if (!isNaN(lastUpdateDate.getTime()) && isPastJan31 && lastUpdateDate.getFullYear() < currentYear) {
      yearsOfExperience = Math.min(60, yearsOfExperience + 1);
      lastExperienceUpdate = now.toISOString();
    }
  }

  // 3c. Goals (defensive read: preserve array or leave undefined)
  const goals = Array.isArray(raw.goals) ? raw.goals : undefined;

  // 3e. Female Health (OPT-IN: preserve only if explicitly present on document)
  let femaleHealth: FemaleHealthProfile | undefined = undefined;
  if (raw.femaleHealth && typeof raw.femaleHealth === 'object' && !Array.isArray(raw.femaleHealth)) {
    femaleHealth = {
      ...(raw.femaleHealth as FemaleHealthProfile),
      enabled: Boolean(raw.femaleHealth.enabled),
      privacyMode: raw.femaleHealth.privacyMode || 'private',
      consentToCoachView: raw.femaleHealth.consentToCoachView ?? false,
      updatedAt: typeof raw.femaleHealth.updatedAt === 'string' ? raw.femaleHealth.updatedAt : new Date().toISOString()
    };
  }

  // 3f. Body Composition & Body Measurements (optional encrypted objects)
  let bodyComposition: BodyComposition | undefined =
    raw.bodyComposition && typeof raw.bodyComposition === 'object' && !Array.isArray(raw.bodyComposition)
      ? { ...(raw.bodyComposition as BodyComposition) }
      : undefined;

  if (
    bodyComposition &&
    typeof bodyComposition.muscleMassKg === 'number' &&
    Number.isFinite(bodyComposition.muscleMassKg) &&
    bodyComposition.muscleMassKg > 0 &&
    weightKg > 0
  ) {
    bodyComposition.muscleMassPercent = Math.round((bodyComposition.muscleMassKg / weightKg) * 1000) / 10;
  }

  const bodyMeasurements: BodyMeasurements | undefined =
    raw.bodyMeasurements && typeof raw.bodyMeasurements === 'object' && !Array.isArray(raw.bodyMeasurements)
      ? (raw.bodyMeasurements as BodyMeasurements)
      : undefined;

  // 4. Power Records / PRs (Preserve existing Firestore records without overwriting with empty defaults)
  let powerRecords: PowerRecord[] = [];
  if (Array.isArray(raw.powerRecords) && raw.powerRecords.length > 0) {
    powerRecords = raw.powerRecords
      .filter((pr: any) => pr && typeof pr === 'object' && (pr.liftName || pr.exercise))
      .map((pr: any) => ({
        liftName: String(pr.liftName || pr.exercise),
        maxKg: typeof pr.maxKg === 'number' ? pr.maxKg : parseFloat(String(pr.maxKg ?? pr.weightKg ?? 0)) || 0,
        ...(pr.date ? { date: String(pr.date) } : {}),
        ...(pr.markType ? { markType: pr.markType } : {}),
        ...(pr.timingType ? { timingType: pr.timingType } : {})
      }));
  } else if (Array.isArray(raw.prs) && raw.prs.length > 0) {
    needsSave = true;
    powerRecords = raw.prs
      .filter((pr: any) => pr && (pr.exercise || pr.liftName) && pr.weightKg !== undefined)
      .map((pr: any) => {
        let liftName = pr.exercise || pr.liftName || 'Lift';
        if (liftName.toLowerCase().includes('clean')) liftName = 'Power Clean';
        else if (liftName.toLowerCase().includes('squat')) liftName = 'Back Squat';
        else if (liftName.toLowerCase().includes('bench')) liftName = 'Bench Press';
        return {
          liftName,
          maxKg: parseFloat(pr.weightKg) || 0,
          date: pr.date || 'Legacy Record',
          ...(pr.markType ? { markType: pr.markType } : {}),
          ...(pr.timingType ? { timingType: pr.timingType } : {})
        };
      });
  } else if (Array.isArray(raw.powerRecords)) {
    powerRecords = raw.powerRecords;
  }

  // 5. Subscription Status Evaluation
  const isSubscribed = Boolean(
    raw.isSubscribed === true ||
    raw.subscribed === true ||
    raw.subscriptionStatus === 'active' ||
    raw.subscriptionStatus === 'trialing' ||
    raw.subscription?.status === 'active' ||
    raw.subscription?.status === 'trialing' ||
    raw.stripe?.status === 'active' ||
    (typeof raw.subscription === 'boolean' && raw.subscription) ||
    raw.stripeSubscriptionId ||
    raw.tier === 'pro' ||
    raw.tier === 'premium' ||
    raw.role?.toUpperCase() === 'COACH'
  );

  const normalizedProfile: AthleteProfile = {
    id: raw.id || raw.uid || athleteId,
    email: raw.email || '',
    name: raw.name || raw.displayName || `${raw.firstName || ''} ${raw.lastName || ''}`.trim() || 'Athlete',
    isSubscribed,
    role: (raw.role?.toUpperCase() === 'COACH' ? 'COACH' : 'ATHLETE') as 'ATHLETE' | 'COACH',
    clubId: raw.clubId !== undefined ? raw.clubId : null,
    anthropometrics: {
      heightCm,
      weightKg,
      inseamCm,
      age,
      sex
    },
    ...(birthDate ? { birthDate } : {}),
    ...(raw.birthDateLocked !== undefined ? { birthDateLocked: Boolean(raw.birthDateLocked) } : {}),
    targetEvents,
    personalBests,
    ...(personalBestDetails ? { personalBestDetails } : {}),
    ...(yearsOfExperience !== undefined ? { yearsOfExperience } : {}),
    manualExperienceEdits,
    ...(lastExperienceUpdate ? { lastExperienceUpdate } : {}),
    ...(goals !== undefined ? { goals } : {}),
    ...(femaleHealth ? { femaleHealth } : {}),
    ...(bodyComposition ? { bodyComposition } : {}),
    ...(bodyMeasurements ? { bodyMeasurements } : {}),
    powerRecords,
    activeInjuries: Array.isArray(raw.activeInjuries) ? raw.activeInjuries : [],
    injuryHistory: Array.isArray(raw.injuryHistory) ? raw.injuryHistory : [],
    injuryHistoryReviewed: Boolean(raw.injuryHistoryReviewed || (raw.injuryHistory && raw.injuryHistory.length > 0)),
    kineticDeficiencies: Array.isArray(raw.kineticDeficiencies) ? raw.kineticDeficiencies : [],
    clinicalHistory: Array.isArray(raw.clinicalHistory) ? raw.clinicalHistory : [],
    geneticPredispositions: Array.isArray(raw.geneticPredispositions) ? raw.geneticPredispositions : [],
    videoAnalyses: Array.isArray(raw.videoAnalyses) ? raw.videoAnalyses : [],
    ...(raw.coachMethodologyDoc ? { coachMethodologyDoc: raw.coachMethodologyDoc } : {}),
    onboardingComplete: raw.onboardingComplete === true ? true : Boolean(raw.onboardingComplete || raw.isOnboarded || raw.onboarded),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString()
  };

  return { profile: normalizedProfile, needsSave };
}
