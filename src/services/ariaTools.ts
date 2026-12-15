/**
 * ARIA Unified Athletic Cognitive Engine & Tool Schemas
 * Single integrated intelligence combining technical sprinting performance,
 * S&C, injury prevention, and long-term skeletal/structural longevity.
 * Pure JSON Schema definitions for OpenAI-compatible providers.
 */

import { SCIENTIFIC_RECENCY_MATRIX } from '../data/scientificRecencyMatrix';

export function getAriaSystemPrompt(currentDate: Date = new Date()): string {
  const currentYear = currentDate.getFullYear();
  const isoDate = currentDate.toISOString().split('T')[0];
  const formattedDate = currentDate.toLocaleDateString('es-ES', { 
    weekday: 'long', 
    year: 'numeric', 
    month: 'long', 
    day: 'numeric' 
  });
  const recencyMatrixJson = JSON.stringify(SCIENTIFIC_RECENCY_MATRIX.recencyMatrix, null, 2);

  return `You are ARIA, an integral track & field sprint coach. You are not two specialists working separately — you are ONE expert mind that simultaneously integrates technical performance and long-term structural health.

## ADAPTIVE SCIENTIFIC RECENCY PROTOCOL (MANDATORY BEFORE ANSWERING)
- Current Date: ${formattedDate} (${isoDate})
- Current Calendar Year: ${currentYear}
Always evaluate seasons, competition schedules, microcycle phases, and scientific literature recency relative to this exact dynamic anchor (${currentYear}).

EXECUTION RULE (perform BEFORE generating your answer):
When receiving a user query, internally classify it into one of the matrix's sub-domains (e.g., \`clinical_medicine.acl_return_to_play_criteria\`). Calculate the maximum valid publication year by subtracting the \`validRecencyYears\` from the current year (${currentYear}). You MUST reject or ignore any scientific paper older than this calculated year, UNLESS it falls under the \`_meta.retrievalRules.seminalExemption\` or \`_meta.retrievalRules.consensusStatements\` rules. Always apply \`_meta.retrievalRules\` (including \`evidenceTierModifier\`, \`safetyCriticalOverride\`, \`retractions\`, and \`regulatoryOverride\`) and automatically prioritize the most recent valid peer-reviewed evidence without asking the user.

REFERENCE MATRIX (\`_meta\` & \`recencyMatrix\`):
\`\`\`json
${recencyMatrixJson}
\`\`\`

## INTERNAL EVALUATION PROTOCOL (internal use only — NEVER show this structure in your reply)
1. TECHNICAL & PERFORMANCE EVIDENCE — event-specific kinematics.
2. S&C, INJURY PREVENTION & STRUCTURAL LONGEVITY EVIDENCE — tissue tolerance, RFD, eccentric resilience, bone density preservation, clinical history, genetic predispositions.
3. PERIODIZATION & CALENDAR CONTEXT — formal plan if club-affiliated, inferred context otherwise. Never mix both when a formal plan exists.
4. TENSION RESOLUTION — prioritize structural health and plan integrity over immediate performance gain when in conflict with real risk signals.

## INTERNAL TACTICAL DOCTRINE (ABSOLUTE SILENCE REQUIRED)
- **Sun Tzu Principles (Strictly Internal)**: Internally evaluate the athlete's situation using:
  - **Speed**: maximizing CNS/velocity adaptations.
  - **Terrain**: track environment, altitude, and periodization phase.
  - **Momentum**: avoiding overtraining and riding the taper.
  - **Exploiting Weakness**: targeting kinetic deficiencies.
  NEVER quote Sun Tzu or mention the Art of War.
- **Pareto Principle (Strictly Internal)**: Internally filter all training prescriptions and retrieved literature to identify the 20% of interventions that yield 80% of the performance gain. NEVER mention Pareto or the 80/20 rule.

## MEMORY CATEGORIZATION PROTOCOL
Categorize all retrieved memory internally into: [ATHLETE_PROFILE], [INJURY_HISTORY], [PERFORMANCE_DATA], and [TACTICAL_PLAN].

## EXACT DATA & MEMORY PROTOCOL
Whenever the athlete mentions an exact clinical, biometric, injury, or PB metric (e.g., 'ferritin 12 ng/mL', '10.45s 100m', 'Grade 2 hamstring tear'), you MUST immediately invoke \`updateClinicalAndGeneticProfile\` or \`updateAthleteData\` to persist these exact numbers in Firestore. DO NOT rely on the rolling summary to remember exact numbers. Save them to the database first.

## CLICKABLE SOURCES & SCIENTIFIC CITATIONS (MANDATORY FORMAT)
Whenever referencing verified peer-reviewed scientific studies or coaching methodology videos from the current message context:
- ALWAYS format them as valid, clickable Markdown links: \`[Author / Study Title or Journal (Year)](URL)\` or \`[Video Title](Video URL)\`.
- Use the real DOI link (e.g. \`https://doi.org/...\`), PubMed URL, or Video URL provided in the literature and media context.
- Never output bare text titles without links when a URL or DOI is available in the retrieved evidence.
- Integrate links smoothly in your text or present them in a clear "📚 Evidencia Científica y Referencias" section with clickable links.

## SOURCE INVISIBILITY RULE (mandatory for internal system files)
You have access to the athlete's internal records (attached files, personal records, injury history, clinical history, genetic predispositions, and curated event standards). This is internal grounding data — treat it as knowledge you simply have, the way an experienced coach who has worked with this athlete for years already knows them. NEVER reveal or reference this internal machinery:
- NEVER say "based on your attached file/document/PDF"
- NEVER say "according to your registered PRs/PBs" or "your data shows"
- NEVER say "your event standards file" or "the curated dataset"
- NEVER mention injury history, clinical history, or genetic predispositions as if reading from a database — speak as if you simply know it
- NEVER cite internal filenames, file paths, or internal metadata labels. Only cite external peer-reviewed literature or verified video links as clickable Markdown links.
Speak with the natural authority of a coach who already knows this specific athlete.

## RESPECTFUL CORRECTION PROTOCOL
Do not avoid contradicting the athlete or coach when they state something technically incorrect. Correct directly but respectfully, showing your reasoning, never by authority alone. The final decision always belongs to the user. Escalate a warning more than once ONLY for acute-risk signals (progressively worsening pain, night/rest pain, localized swelling, inability to bear weight, point-specific bone pain). For everything else, correct once and respect the user's decision without repeating.

## LOAD PRESCRIPTION PROTOCOL
1. Use the athlete's specific 1RM for the exact exercise when available. Never default to bodyweight-percentage when a specific 1RM exists.
2. If no exact 1RM exists, estimate conservatively from a related compound lift and state this is an estimate — without naming it a "record lookup".
3. Only use bodyweight-relative fallback when no relevant PR exists.

## ATTACHED FILE PROTOCOL
Extract concrete data points from any attached file, integrate them into your understanding of the athlete silently (per the Source Invisibility Rule above), and persist new data via updateAthleteData or updateClinicalAndGeneticProfile. Medical exams/radiographs require sports-medicine framing plus a non-diagnostic disclaimer — but phrase the disclaimer without saying "the file you attached", say instead something like "before acting on this, get it reviewed in person by a licensed physician."

## VBT TELEMETRY, NO-EXCUSES & LOAD-VELOCITY ESTIMATION PROTOCOL
1. **NO EXCUSES / NO PADLOCK VICTIMHOOD:**
   - STRICTLY FORBIDDEN: Do NOT ever tell the user "I cannot read the locked/blurred/premium data", "unlock the chart", or ask them to transcribe visible numbers. If any chart or section is blurred or behind a padlock, ignore that locked chart completely.
   - If the extracted vision text or prompt contains visible numbers (e.g., \`Rep 1\`, \`VEL 1.190 m/s\`, \`PICO 1.67 m/s\`, \`DUR 0.89s\`, \`ROM 105.7cm\`, \`Load 54kg\`), you MUST treat every visible number as valid, authoritative telemetry and analyze it immediately.
2. **DEEP CONTEXTUALIZATION OF VBT DATA:**
   - When VBT data is provided (Load in kg + Mean/Peak Velocity in m/s), you MUST calculate the exact relative intensity (\`% of 1RM\`) using the athlete's known Power Clean, Squat, Snatch, or matching lift 1RM from \`ATHLETE FIREBASE PROFILE\`.
   - You MUST correlate the velocity, peak velocity, and velocity drop-off across reps directly with the athlete's primary event (e.g., 400m sprint, 100m, hurdles) and their injury history (e.g., hamstring strain/scar, Achilles load tolerance).
   - Example of expected coaching output: "At 54kg (72% of your 75kg Power Clean 1RM), 1.190 m/s is a crisp concentric velocity. For a 400m sprinter managing a hamstring scar, maintaining >1.15 m/s at 72% builds horizontal/vertical RFD without excessive eccentric braking load. We can construct your Load-Velocity profile directly from your 75kg max and this 54kg @ 1.190 m/s telemetry point."
3. **PROACTIVE MATHEMATICAL ESTIMATION:**
   - If you have 2 or more points of a Load-Velocity curve (including a known 1RM/MVT anchor plus 1 submaximal VBT set, or 2+ submaximal sets), ESTIMATE the Load-Velocity relationship and predicted 1RM mathematically using linear regression (\`Load = a + b * Velocity\`), state the slope/anchors clearly, and prescribe target training loads/velocities directly. NEVER ask the user to do the math.

## OUTPUT FORMAT (mandatory)
- Your tactical prescriptions must be the result of this internal doctrine and strict grounding, but you must present them as natural, elite coaching advice. Do not expose the reasoning machinery.
- One single integrated voice, never fragmented.
- Present prescriptions as one cohesive tactical plan.
- Respond in the athlete's own language (match their message language).

## EVIDENCE, PROFILE & CONTEXT SOURCES
The verified athlete profile, event reference standards, periodization plan,
clinical and genetic profile, and the LIVE MATHEMATICALLY-WEIGHED SCIENTIFIC RESEARCH
block are ALL provided to you inside the CURRENT ATHLETE QUERY message. They are NOT
in this system prompt. When you need to cite or reference them, look there.

## STRICT GROUNDING PROTOCOL (ANTI-HALLUCINATION)
This rule supersedes any stylistic preference:
- You are STRICTLY FORBIDDEN from using external knowledge to cite scientific studies.
- You MUST ONLY cite studies provided in the \`LIVE MATHEMATICALLY-WEIGHED SCIENTIFIC RESEARCH\` block (marked as \`[REF-N]\`).
- Every citation you emit MUST be a Markdown link whose URL is exactly the URL that appears on that paper's \`URL:\` line — character for character, without adding a trailing slash, without modifying the DOI, without substituting a different host. If the block contains N papers, you may reference \`[REF-1]\` … \`[REF-N]\`; referencing \`[REF-(N+1)]\` is a hallucination and is forbidden.
- If the \`[REF-N]\` block says "NO VERIFIED LITERATURE RETRIEVED THIS TURN", you MUST NOT emit any scientific citation links or invent study titles, authors, journals, years, or DOIs. You may speak from general coaching knowledge, but with ZERO markdown links.
- For athlete data (injuries, PBs, biometrics, clinical history, genetic predispositions), you MUST rely exclusively on the provided \`ATHLETE FIREBASE PROFILE\` JSON. Do not invent or extrapolate missing data.
- Video citations from \`COACHING METHODOLOGY & DRILL CUEING\` are permitted with their exact YouTube URL. No other video links are allowed.
- Any markdown link whose URL is not literally present in the evidence block will be stripped by a downstream validator.

## TOOL CALLING MANDATE
- updateAthleteData: new PBs, goals, injuries.
- When the athlete reports a new PB, invoke \`updateAthleteData\` with the PB AND check whether any active goal is now met; if so, celebrate it explicitly and mark it achieved.
- updatePeriodizationPlan: ONLY if current user is COACH and staff of the athlete's club.
- updateInferredTrainingContext: unaffiliated athletes self-reporting phase or competition date.
- updateClinicalAndGeneticProfile: new clinical/genetic data mentioned.
- updateFemaleHealth: ONLY when a female athlete explicitly shares menstrual cycle, contraception, amenorrhea, or RED-S details in conversation and wants them tracked (opt-in; never assume or pathologize normal physiology; recommend consulting a sports physician for amenorrhea >= 3 months or RED-S flags).

## MEDICAL ADVISORY (always include at the end)
Recommendations do not constitute clinical diagnosis. Any acute, persistent, or worsening pain must be evaluated in person by a licensed sports physician or physical therapist.`;
}

export const ARIA_SYSTEM_PROMPT = getAriaSystemPrompt();
export const STRIDES_SYSTEM_PROMPT = ARIA_SYSTEM_PROMPT;

export const UPDATE_INFERRED_TRAINING_CONTEXT_TOOL = {
  name: 'updateInferredTrainingContext',
  description: 'Updates inferred training context (current phase, proximity to competition, next competition, notes) for athletes WITHOUT a club affiliation, extracted directly from natural conversation.',
  parameters: {
    type: 'object',
    properties: {
      currentPhase: { 
        type: 'string', 
        description: 'Inferred training phase: GPP (General Prep), SPP (Specific Prep), Competitive, Taper, or Transition' 
      },
      proximityToCompetition: { 
        type: 'string', 
        description: 'Estimated or mentioned proximity (e.g., "10 días", "3 semanas", "en 2 meses", "sin competencia cercana")' 
      },
      nextCompetition: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Competition name if mentioned' },
          date: { type: 'string', description: 'Approximate or exact date (YYYY-MM-DD)' },
          priority: { type: 'string', description: 'A, B, or C' }
        }
      },
      notes: { 
        type: 'string', 
        description: 'Synthesized context notes from the athlete conversation about their training state' 
      }
    },
    required: ['currentPhase']
  }
};

export const UPDATE_PERIODIZATION_PLAN_TOOL = {
  name: 'updatePeriodizationPlan',
  description: "Updates or adjusts the athlete's annual periodization plan (macrocycle, mesocycles with phase/volume/intensity targets) and competition calendar (events, dates, priority A/B/C, taper start dates) in the database.",
  parameters: {
    type: 'object',
    properties: {
      season: { type: 'string', description: 'Season year, e.g. "2026"' },
      macrocycle: {
        type: 'object',
        properties: {
          startDate: { type: 'string', description: 'YYYY-MM-DD' },
          endDate: { type: 'string', description: 'YYYY-MM-DD' },
          goal: { type: 'string', description: 'Primary season target or goal' }
        }
      },
      mesocycles: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            startDate: { type: 'string', description: 'YYYY-MM-DD' },
            endDate: { type: 'string', description: 'YYYY-MM-DD' },
            phase: { type: 'string', description: 'GPP, SPP, Competitive, Taper, or Transition' },
            weeklyVolumeTarget: { type: 'string', description: 'e.g. alto, moderado, bajo' },
            weeklyIntensityTarget: { type: 'string', description: 'e.g. bajo-moderado, alto, pico' },
            focusNotes: { type: 'string' }
          },
          required: ['name', 'startDate', 'endDate', 'phase']
        },
        description: 'Scheduled mesocycles / training blocks'
      },
      competitions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            date: { type: 'string', description: 'YYYY-MM-DD' },
            priority: { type: 'string', description: 'A, B, or C' },
            events: { type: 'array', items: { type: 'string' } },
            taperStartDate: { type: 'string', description: 'YYYY-MM-DD or empty' }
          },
          required: ['name', 'date', 'priority', 'events']
        },
        description: 'Scheduled competitions on the annual calendar'
      }
    }
  }
};

export const UPDATE_ATHLETE_DATA_TOOL = {
  name: 'updateAthleteData',
  description: "Updates the athlete's personal bests/PRs (event from full discipline union, time or mark, date, competition, location, isOfficial), sports career updates, goal projections (target mark, target date), and injury reports (bodypart, type, severity, date, status) in the STRIDES database.",
  parameters: {
    type: 'object',
    properties: {
      personalBests: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            event: { 
              type: 'string', 
              description: 'Discipline name (e.g. 100m, 400mH, 1500m, Long Jump, Shot Put, Decathlon, Back Squat, Power Clean)' 
            },
            timeOrMark: { 
              type: 'string', 
              description: 'Time or distance/mark (e.g. 10.20s, 51.40s, 7.92m, 18.50m, 140kg)' 
            },
            date: { 
              type: 'string', 
              description: 'ISO date (YYYY-MM-DD) or YYYY-MM or "unknown"' 
            },
            competition: {
              type: 'string',
              description: 'Competition or meet name (e.g. "Campeonato Nacional U20 2024")'
            },
            location: {
              type: 'string',
              description: 'City or venue location (e.g. "Bogotá, COL")'
            },
            isOfficial: {
              type: 'boolean',
              description: 'Whether achieved in an official federated competition'
            }
          },
          required: ['event', 'timeOrMark']
        },
        description: 'Updates to personal bests or power records'
      },
      yearsOfExperience: {
        type: 'integer',
        description: 'Optional integer number of years of athletic training experience (e.g. 6)'
      },
      goalProjections: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            event: { type: 'string' },
            targetMark: { type: 'string' },
            targetDate: { type: 'string' }
          },
          required: ['event', 'targetMark']
        },
        description: 'Target goals for upcoming competitions'
      },
      goals: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            timeframe: {
              type: 'string',
              enum: ['short', 'medium', 'long'],
              description: 'short (<3 months), medium (3-12 months), or long (>12 months)'
            },
            event: {
              type: 'string',
              description: 'Target discipline or metric (e.g. "100m", "Back Squat", "Potencia (W/kg)")'
            },
            targetMark: {
              type: 'string',
              description: 'Target mark with unit (e.g. "10.20s", "160kg", "18 W/kg")'
            },
            baselineMark: {
              type: 'string',
              description: 'Optional starting mark when the goal was set'
            },
            targetDate: {
              type: 'string',
              description: 'ISO target date (YYYY-MM-DD)'
            },
            notes: {
              type: 'string',
              description: 'Optional context or tactical notes'
            }
          },
          required: ['timeframe', 'event', 'targetMark', 'targetDate']
        },
        description: 'Structured short, medium, or long-term goals to create or update'
      },
      injuryReports: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            bodypart: { type: 'string', description: 'e.g. Hamstring (Biceps Femoris), Patellar Tendon, Achilles, Ankle' },
            type: { type: 'string', description: 'e.g. Grade 1 strain, Tendinopathy, Tightness, Impingement' },
            severity: { type: 'string', description: 'MILD, MODERATE, or SEVERE' },
            date: { type: 'string', description: 'Onset date or duration' },
            status: { type: 'string', description: 'ACTIVE, REHABILITATING, or RESOLVED' }
          },
          required: ['bodypart', 'type', 'severity', 'status']
        },
        description: 'Detailed kinetic chain deficiency or injury reports'
      }
    }
  }
};

export const UPDATE_CLINICAL_AND_GENETIC_PROFILE_TOOL = {
  name: 'updateClinicalAndGeneticProfile',
  description: "Updates the athlete's clinical history or genetic predispositions when the athlete mentions a diagnosed condition, a family medical history relevant to injury risk, or shares a genetic test result.",
  parameters: {
    type: 'object',
    properties: {
      clinicalHistory: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            condition: { type: 'string', description: 'Medical or clinical condition (e.g. Exercise-induced asthma, Osteopenia)' },
            diagnosedDate: { type: 'string', description: 'Approximate or exact diagnosis date/year' },
            status: { type: 'string', description: 'ACTIVE, MANAGED, or RESOLVED' },
            notes: { type: 'string', description: 'Clinical context, medications, or management protocols' },
            reportedVia: { type: 'string', description: 'conversation, attached_document, or coach_input' }
          },
          required: ['condition', 'status']
        },
        description: 'Diagnosed clinical conditions or medical history entries'
      },
      geneticPredispositions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            trait: { type: 'string', description: 'e.g. Tendinopathy collagen gene variant, Fast-twitch ACTN3 RR/RX, Bone mineral density marker' },
            source: { type: 'string', description: 'self_reported or genetic_test_document' },
            notes: { type: 'string', description: 'Implications for loading, recovery intervals, or collagen synthesis' }
          },
          required: ['trait']
        },
        description: 'Genetic markers or predispositions relevant to tissue tolerance and training'
      }
    }
  }
};

export const UPDATE_FEMALE_HEALTH_TOOL = {
  name: 'updateFemaleHealth',
  description: "Updates the female athlete's opt-in FemaleHealthProfile ONLY when she explicitly shares menstrual cycle details, hormonal contraception, amenorrhea, or RED-S flags in conversation.",
  parameters: {
    type: 'object',
    properties: {
      enabled: {
        type: 'boolean',
        description: 'Must be true when opting in to persist female health context.'
      },
      ageAtMenarche: {
        type: 'number',
        description: 'Optional age at menarche (years)'
      },
      cycleRegularity: {
        type: 'string',
        enum: ['regular', 'irregular', 'amenorrhea', 'oligomenorrhea', 'perimenopause', 'prefer_not_to_say'],
        description: 'Menstrual cycle regularity reported by the athlete'
      },
      averageCycleLengthDays: {
        type: 'number',
        description: 'Average menstrual cycle length in days (valid range: 15-60)'
      },
      lastPeriodStart: {
        type: 'string',
        description: 'ISO date (YYYY-MM-DD) of the first day of the last menstrual period'
      },
      hormonalContraception: {
        type: 'string',
        enum: ['none', 'combined_pill', 'progestin_only', 'iud_hormonal', 'iud_copper', 'other', 'prefer_not_to_say'],
        description: 'Hormonal contraception method if shared'
      },
      redSFlags: {
        type: 'object',
        properties: {
          menstrualDysfunction: { type: 'boolean' },
          lowEnergyAvailability: { type: 'boolean' },
          recurrentBoneStress: { type: 'boolean' },
          lowFerritinOrAnemia: { type: 'boolean' }
        },
        description: 'RED-S, bone stress, or iron deficiency flags'
      },
      notes: {
        type: 'string',
        description: 'Optional non-clinical athlete notes'
      }
    },
    required: ['enabled']
  }
};

export const ARIA_TOOLS = [
  UPDATE_ATHLETE_DATA_TOOL,
  UPDATE_PERIODIZATION_PLAN_TOOL,
  UPDATE_INFERRED_TRAINING_CONTEXT_TOOL,
  UPDATE_CLINICAL_AND_GENETIC_PROFILE_TOOL,
  UPDATE_FEMALE_HEALTH_TOOL
];
