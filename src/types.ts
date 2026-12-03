/**
 * STRIDES System Types
 * System for Tactical Race Insight & Data Extraction
 */

export type SprintHurdleDiscipline = 
  | '60m'
  | '100m'
  | '200m'
  | '300mH'
  | '400m'
  | '400mH'
  | '100mH' // female-only
  | '110mH' // male-only
  | '60mH';

export type MiddleDistanceDiscipline = 
  | '800m'
  | '1500m'
  | '3000m'
  | '3000mSC';

export type JumpsDiscipline = 
  | 'Long Jump'
  | 'Triple Jump'
  | 'High Jump'
  | 'Pole Vault';

export type ThrowsDiscipline = 
  | 'Shot Put'
  | 'Discus'
  | 'Hammer'
  | 'Javelin';

export type CombinedDiscipline = 
  | 'Heptathlon' // female-only
  | 'Decathlon';  // male-only

export type TrackDiscipline = 
  | SprintHurdleDiscipline
  | MiddleDistanceDiscipline
  | JumpsDiscipline
  | ThrowsDiscipline
  | CombinedDiscipline;

export const ALL_DISCIPLINES: {
  category: 'Sprints & Hurdles' | 'Middle Distance' | 'Jumps' | 'Throws' | 'Combined Events';
  disciplines: TrackDiscipline[];
}[] = [
  {
    category: 'Sprints & Hurdles',
    disciplines: ['60m', '100m', '200m', '400m', '60mH', '100mH', '110mH', '300mH', '400mH']
  },
  {
    category: 'Middle Distance',
    disciplines: ['800m', '1500m', '3000m', '3000mSC']
  },
  {
    category: 'Jumps',
    disciplines: ['Long Jump', 'Triple Jump', 'High Jump', 'Pole Vault']
  },
  {
    category: 'Throws',
    disciplines: ['Shot Put', 'Discus', 'Hammer', 'Javelin']
  },
  {
    category: 'Combined Events',
    disciplines: ['Decathlon', 'Heptathlon']
  }
];

export const SEX_RESTRICTED_DISCIPLINES: Record<string, 'MALE' | 'FEMALE'> = {
  '100mH': 'FEMALE',
  '110mH': 'MALE',
  'Heptathlon': 'FEMALE',
  'Decathlon': 'MALE'
};

export const THROW_IMPLEMENT_STANDARDS: Record<string, { male: string; female: string }> = {
  'Shot Put': { male: '7.26kg (16 lb)', female: '4.00kg (8.8 lb)' },
  'Discus': { male: '2.00kg', female: '1.00kg' },
  'Hammer': { male: '7.26kg (16 lb)', female: '4.00kg (8.8 lb)' },
  'Javelin': { male: '800g', female: '600g' }
};

export type MarkType = 'official' | 'training' | 'test';
export type TimingType = 'electronic' | 'manual';

export interface TargetEvent {
  event: TrackDiscipline | string;
  priority: number; // 1 = Primary, 2 = Secondary, 3 = Tertiary
}

export interface PersonalBests {
  [eventOrKey: string]: string | undefined;
}

export interface PersonalBestDetail {
  mark: string; // "10.45s", "1:52.40", "7.92m"
  date: string; // ISO YYYY-MM-DD, or "unknown"
  competition?: string; // "Campeonato Nacional U20 2024"
  location?: string; // "Bogotá, COL"
  isOfficial?: boolean; // federated vs test (legacy compatibility)
  markType?: MarkType; // 'official' | 'training' | 'test'
  timingType?: TimingType; // 'electronic' | 'manual'
  source?: 'manual' | 'aria_extraction';
}

export interface Anthropometrics {
  heightCm: number;
  weightKg: number;
  inseamCm?: number | null;
  age: number;
  sex?: 'MALE' | 'FEMALE' | string; // Immutable once set
}

export interface BodyMeasurements {
  // Non-bilateral (single values, cm)
  neckCm?: number;
  shoulderWidthCm?: number;
  chestCm?: number;
  waistCm?: number;
  hipsCm?: number;
  armSpanCm?: number;
  // Bilateral (left/right)
  bicepsCm?: { left?: number; right?: number };
  forearmCm?: { left?: number; right?: number };
  wristCm?: { left?: number; right?: number };
  thighCm?: { left?: number; right?: number };
  calfCm?: { left?: number; right?: number };
  ankleCm?: { left?: number; right?: number };
  ankleWidthCm?: { left?: number; right?: number };
  handLengthCm?: { left?: number; right?: number };
  footLengthCm?: { left?: number; right?: number };
  femurLengthCm?: { left?: number; right?: number };
  tibiaLengthCm?: { left?: number; right?: number };
  humerusLengthCm?: { left?: number; right?: number };
  updatedAt?: string;
}

export interface BodyComposition {
  bodyFatPercent?: number;        // manual input, no formula
  boneMassKg?: number;            // manual input (DEXA / BIA)
  muscleMassKg?: number;          // manual input (BIA)
  muscleMassPercent?: number;     // read-only auto-calculated: (muscleMassKg / weightKg) * 100
  waterKg?: number;               // total body water (kg)
  waterPercent?: number;          // total body water (%)
  measurementMethod?: 'dexa' | 'bia';
  timingType?: TimingType;
  bmrKcal?: number;               // editable override of computed value
  tdeeKcal?: number;              // editable override of computed value
  activityFactor?: number;        // default 1.55 if absent
  vo2maxMlKgMin?: number;
  lactateThresholdMmolL?: number;
  notes?: string;
  updatedAt?: string;
}

export interface PowerRecord {
  liftName: string;
  maxKg: number;
  date?: string;
  markType?: MarkType;
  timingType?: TimingType;
}

export interface DetailedInjuryReport {
  bodypart: string;
  type: string;
  severity: 'MILD' | 'MODERATE' | 'SEVERE' | string;
  date: string;
  status: 'ACTIVE' | 'RESOLVED' | 'REHABILITATING' | string;
  notes?: string;
}

export interface GoalProjection {
  event: TrackDiscipline | string;
  targetMark: string;
  targetDate: string;
}

export type GoalTimeframe = 'short' | 'medium' | 'long';

export type GoalStatus = 'active' | 'achieved' | 'missed' | 'paused';

export type GoalProgressSource =
  | 'manual'
  | 'auto_from_pb'
  | 'auto_from_training';

export interface GoalMilestone {
  date: string;
  mark: string;
  achieved: boolean;
}

export interface Goal {
  id: string;
  timeframe: GoalTimeframe;
  event: string; // "100m", "Back Squat", "Potencia (W/kg)"
  targetMark: string; // "10.20s", "160kg", "18 W/kg"
  currentMark?: string;
  baselineMark?: string;
  targetDate: string; // ISO
  createdAt: string;
  updatedAt?: string;
  status: GoalStatus;
  progressPct?: number; // 0-100 (computed)
  progressSource?: GoalProgressSource;
  milestones?: GoalMilestone[];
  notes?: string;
  createdBy: 'athlete' | 'coach' | 'aria';
}

export interface ChatThread {
  id: string;
  userId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  lastMessagePreview?: string;
  keyFactSummary?: string;
  messageCount?: number;
}

export interface AttachedFile {
  url: string;
  type: string;
  name: string;
  size?: number;
  publicId?: string;
  uploadedAt?: string;
  expired?: boolean;
  base64Data?: string;
  driveFileId?: string;
  thumbnailUrl?: string;
  iconUrl?: string;
  embedUrl?: string;
  mimeType?: string;
  isGoogleDrive?: boolean;
  description?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: string;
  fileUrl?: string; // backwards compatibility
  fileType?: string;
  fileName?: string;
  publicId?: string;
  fileExpired?: boolean;
  files?: AttachedFile[]; // multi-file support
  metadata?: {
    isInjuryOnboardingResponse?: boolean;
    isUnsubscribedOnboardingPrompt?: boolean;
    telemetrySynced?: boolean;
    sections?: {
      athleteState?: string;
      programmeAndTactics?: string;
      kinematicInterpretation?: string;
      scientificAnchors?: string;
    };
  };
}

export interface TelemetryCitation {
  id: string;
  title: string;
  authors: string;
  journalOrChannel: string;
  yearOrViews: string;
  doiOrUrl: string;
  type: 'scientific_paper' | 'kinematic_video' | 'strides_coach_data';
  relevanceKey: string;
  belowThreshold?: boolean;
  score?: number;
}

export interface KinematicMetric {
  parameter: string;
  measuredValue: string;
  optimalRange: string;
  status: 'OPTIMAL' | 'DEFICIENT' | 'CRITICAL';
}

export interface VideoAnalysisRecord {
  id: string;
  sessionTitle: string;
  date: string;
  discipline: string;
  kinematicMetrics: KinematicMetric[];
  notes?: string;
  maxVelocityMps?: number;
  groundContactTimeMs?: number;
  stepFrequencyHz?: number;
  strideLengthMeters?: number;
  pelvicTiltDegrees?: number;
  kneeFlexionAtTouchdownDegrees?: number;
}

export interface CoachMethodologyDoc {
  id: string;
  title: string;
  content: string;
  uploadedAt: string;
  validationStatus: 'VALIDATED' | 'PARTIALLY_VALIDATED' | 'UNVERIFIED';
  verifiedClaims: string[];
  unverifiedClaims: string[];
}

export type OnboardingGateMode = 'full' | 'partial' | 'none';

export interface OnboardingGateDecision {
  showModal: boolean;
  mode: OnboardingGateMode;
  hasCoreData: boolean;
  hasInjuryHistory: boolean;
}

export interface TelemetrySynthesis {
  timestamp: string;
  mediaPipeKinematics: KinematicMetric[];
  literatureCitations: TelemetryCitation[];
  coachTelemetryCount: number;
}

export interface Club {
  id: string;
  name?: string;
  ownerCoachId: string;
  joinCode: string;
  staffIds: string[];
  memberAthleteIds: string[];
  createdAt?: string;
  updatedAt?: string;
}

export interface InferredTrainingContext {
  athleteId: string;
  currentPhase?: MesocyclePhase | string;
  proximityToCompetition?: string;
  nextCompetition?: {
    name?: string;
    date?: string;
    priority?: CompetitionPriority;
  };
  notes?: string;
  lastUpdated: string;
  extractedFromMessage?: string;
}

export interface ClinicalHistoryEntry {
  condition: string;
  diagnosedDate?: string;
  status: 'ACTIVE' | 'MANAGED' | 'RESOLVED';
  notes?: string;
  reportedVia?: 'conversation' | 'attached_document' | 'coach_input';
}

export interface GeneticPredisposition {
  trait: string;
  source?: 'self_reported' | 'genetic_test_document';
  notes?: string;
}

export type CyclePhase = 'menstrual' | 'follicular' | 'ovulatory' | 'luteal' | 'unknown';
export type PrivacyMode = 'private' | 'club_shared' | 'anonymized_for_research';

export interface FemaleHealthProfile {
  enabled: boolean; // opt-in explicit flag; undefined or false = zero prompt injection
  consentToCoachView: boolean; // default false; share with club staff only with explicit consent
  privacyMode: PrivacyMode; // default 'private'

  // Minimal cycle tracking (v1)
  ageAtMenarche?: number;
  cycleRegularity?:
    | 'regular'
    | 'irregular'
    | 'amenorrhea'
    | 'oligomenorrhea'
    | 'perimenopause'
    | 'prefer_not_to_say';
  averageCycleLengthDays?: number; // default 28, validated [15, 60]
  lastPeriodStart?: string; // ISO YYYY-MM-DD
  hormonalContraception?:
    | 'none'
    | 'combined_pill'
    | 'progestin_only'
    | 'iud_hormonal'
    | 'iud_copper'
    | 'other'
    | 'prefer_not_to_say';

  // RED-S / Bone health / Iron flags
  redSFlags?: {
    menstrualDysfunction?: boolean;
    lowEnergyAvailability?: boolean;
    recurrentBoneStress?: boolean;
    lowFerritinOrAnemia?: boolean;
  };
  lastMedicalCheckDate?: string;
  notes?: string;
  updatedAt: string;
}

export interface AthleteProfile {
  id: string; // Firebase Auth UID
  email: string;
  name: string;
  isSubscribed: boolean;
  role?: 'ATHLETE' | 'COACH' | string;
  clubId?: string | null; // null = sin afiliación, usa inferredTrainingContext
  inferredTrainingContext?: InferredTrainingContext | null;
  anthropometrics: Anthropometrics;
  birthDate?: string; // ISO YYYY-MM-DD (used to dynamically compute anthropometrics.age)
  birthDateLocked?: boolean;
  targetEvents: TargetEvent[];
  personalBests: PersonalBests;
  personalBestDetails?: Record<string, PersonalBestDetail>;
  yearsOfExperience?: number; // optional, integer (e.g. 6 = 6 years)
  manualExperienceEdits?: number; // max 2 manual edits before auto-increment only
  lastExperienceUpdate?: string; // ISO date of last experience increment/update
  goals?: Goal[];
  femaleHealth?: FemaleHealthProfile;
  bodyComposition?: BodyComposition;
  bodyMeasurements?: BodyMeasurements;
  powerRecords: PowerRecord[];
  activeInjuries: string[];
  injuryHistory?: DetailedInjuryReport[];
  injuryHistoryReviewed?: boolean;
  kineticDeficiencies: string[];
  clinicalHistory?: ClinicalHistoryEntry[];
  geneticPredispositions?: GeneticPredisposition[];
  videoAnalyses?: VideoAnalysisRecord[];
  coachMethodologyDoc?: CoachMethodologyDoc;
  onboardingComplete: boolean;
  updatedAt: string;
}

export function getTargetEventNames(
  targetEvents?: Array<TargetEvent | string>
): string[] {
  if (!Array.isArray(targetEvents)) return [];
  return [...targetEvents]
    .sort((a, b) => {
      const pa = typeof a === 'object' && a !== null ? (a.priority ?? 99) : 99;
      const pb = typeof b === 'object' && b !== null ? (b.priority ?? 99) : 99;
      return pa - pb;
    })
    .map((item) => (typeof item === 'string' ? item.trim() : String(item?.event || '').trim()))
    .filter((ev) => ev.length > 0);
}

export function getPrimaryTargetEvent(
  targetEvents?: Array<TargetEvent | string>
): string | undefined {
  return getTargetEventNames(targetEvents)[0];
}

export type MesocyclePhase = 'GPP' | 'SPP' | 'Competitive' | 'Taper' | 'Transition';
export type CompetitionPriority = 'A' | 'B' | 'C';

export interface Mesocycle {
  name: string;
  startDate: string; // YYYY-MM-DD
  endDate: string;   // YYYY-MM-DD
  phase: MesocyclePhase;
  weeklyVolumeTarget: string;
  weeklyIntensityTarget: string;
  focusNotes: string;
}

export interface Macrocycle {
  startDate: string;
  endDate: string;
  goal: string;
}

export interface AthletePeriodizationPlan {
  athleteId: string;
  season: string;
  createdBy: 'athlete' | 'coach' | 'staff';
  lastUpdated: string;
  macrocycle: Macrocycle;
  mesocycles: Mesocycle[];
}

export interface Competition {
  name: string;
  date: string; // YYYY-MM-DD
  priority: CompetitionPriority;
  events: string[];
  taperStartDate?: string | null;
}

export interface CompetitionCalendar {
  athleteId: string;
  competitions: Competition[];
}

export interface PeriodizationContext {
  currentMesocycle: Mesocycle | null;
  nextCompetition: Competition | null;
  daysToNextComp: number | null;
  inTaper: boolean;
  currentWeekOfMesocycle?: number | null;
}
