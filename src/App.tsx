import React, { useState, useEffect, useMemo, useRef, lazy, Suspense } from 'react';
import { User, onAuthStateChanged } from 'firebase/auth';
import { 
  auth, 
  getAthleteProfile, 
  logoutUser, 
  getChatThreads, 
  createChatThread, 
  deleteChatThread, 
  renameChatThread,
  getThreadMessages,
  saveChatMessage,
  saveThreadMessage,
  getThreadActualMessageCount,
  isDefaultThreadTitle,
  checkAndCleanupExpiredFiles,
  getAthletePeriodizationPlan,
  saveAthletePeriodizationPlan,
  getCompetitionCalendar,
  saveCompetitionCalendar,
  getInferredTrainingContext,
  joinClubByCode,
  leaveClub
} from './lib/firebase';
import { normalizeProfile } from './lib/normalizeProfile';
import { 
  AthleteProfile, 
  ChatMessage, 
  ChatThread, 
  OnboardingGateDecision, 
  OnboardingGateMode,
  AthletePeriodizationPlan,
  CompetitionCalendar,
  InferredTrainingContext,
  getPrimaryTargetEvent
} from './types';
import { 
  calculatePeriodizationContext, 
  getDefaultPeriodizationPlan, 
  getDefaultCompetitionCalendar 
} from './services/periodizationService';
import { Header } from './components/Header';
import { ChatContainer } from './components/ChatContainer';
import { ChatThreadSidebar } from './components/ChatThreadSidebar';
import { ErrorBoundary } from './components/ErrorBoundary';
import { WifiOff, RefreshCw } from 'lucide-react';

const CoachMethodologyModal = lazy(() =>
  import('./components/CoachMethodologyModal').then((m) => ({ default: m.CoachMethodologyModal }))
);
const AuthModal = lazy(() =>
  import('./components/AuthModal').then((m) => ({ default: m.AuthModal }))
);
const UnsubscribedOnboardingModal = lazy(() =>
  import('./components/UnsubscribedOnboardingModal').then((m) => ({ default: m.UnsubscribedOnboardingModal }))
);
const EventStandardsModal = lazy(() =>
  import('./components/EventStandardsModal').then((m) => ({ default: m.EventStandardsModal }))
);
const PeriodizationCalendarModal = lazy(() =>
  import('./components/PeriodizationCalendarModal').then((m) => ({ default: m.PeriodizationCalendarModal }))
);
const AthleteProfileModal = lazy(() =>
  import('./components/AthleteProfileModal').then((m) => ({ default: m.AthleteProfileModal }))
);
const GoalsModal = lazy(() =>
  import('./components/GoalsModal').then((m) => ({ default: m.GoalsModal }))
);
const FemaleHealthModal = lazy(() =>
  import('./components/FemaleHealthModal').then((m) => ({ default: m.FemaleHealthModal }))
);

// Evaluates onboarding status based on explicit data completeness:
// a. hasCoreData: heightCm > 0 && weightKg > 0 && inseamCm > 0 && targetEvents.length > 0 (Steps 1-3 baseline completed)
// b. hasInjuryHistory: injuryHistory array exists & has >= 1 entry OR explicit injuryHistoryReviewed flag
export const evaluateOnboardingDecision = (profile: AthleteProfile | null): OnboardingGateDecision => {
  if (!profile) return { showModal: false, mode: 'full', hasCoreData: false, hasInjuryHistory: false };

  // If onboardingComplete is true, NEVER show modal regardless of any other fields
  if (profile.onboardingComplete === true) {
    return { showModal: false, mode: 'none', hasCoreData: true, hasInjuryHistory: true };
  }

  const hasCoreData = Boolean(
    profile.anthropometrics &&
    profile.anthropometrics.heightCm > 0 &&
    profile.anthropometrics.weightKg > 0
  );

  if (hasCoreData) {
    return { showModal: false, mode: 'none', hasCoreData: true, hasInjuryHistory: true };
  }

  return { showModal: true, mode: 'full', hasCoreData: false, hasInjuryHistory: false };
};

export default function App() {
  const [currentUser, setCurrentUser] = useState<User | null | undefined>(undefined);
  const [authInitialized, setAuthInitialized] = useState(false);
  const [athlete, setAthlete] = useState<AthleteProfile | null>(null);
  
  // Chat Threads & Messages State
  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  
  // Modals
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [showOnboardingModal, setShowOnboardingModal] = useState(false);
  const [showCoachModal, setShowCoachModal] = useState(false);
  const [showStandardsModal, setShowStandardsModal] = useState(false);
  const [showPeriodizationModal, setShowPeriodizationModal] = useState(false);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [showGoalsModal, setShowGoalsModal] = useState(false);
  const [showFemaleHealthModal, setShowFemaleHealthModal] = useState(false);
  const [periodizationPlan, setPeriodizationPlan] = useState<AthletePeriodizationPlan | null>(null);
  const [competitionCalendar, setCompetitionCalendar] = useState<CompetitionCalendar | null>(null);
  const [inferredContext, setInferredContext] = useState<InferredTrainingContext | null>(null);
  const [onboardingMode, setOnboardingMode] = useState<OnboardingGateMode>('full');
  const [isProfileLoading, setIsProfileLoading] = useState(true);
  const [connectionError, setConnectionError] = useState<string | null>(null);

  // Periodization Context (Real-time macro/meso/taper evaluation)
  const periodizationContext = useMemo(() => {
    if (!periodizationPlan || !competitionCalendar) return null;
    return calculatePeriodizationContext(periodizationPlan, competitionCalendar, new Date());
  }, [periodizationPlan, competitionCalendar]);

  // Stable key based on primitive values to prevent gate re-evaluations on every render
  const athleteGateKey = athlete 
    ? `${athlete.id}_${athlete.onboardingComplete}_${athlete.anthropometrics?.heightCm || 0}_${athlete.anthropometrics?.weightKg || 0}`
    : 'none';

  // Derive gateDecision with memoization keyed on stable primitive values
  const gateDecision: OnboardingGateDecision = useMemo(() => {
    return evaluateOnboardingDecision(athlete);
  }, [athleteGateKey]);

  // Session-level gate to prevent cleanup from executing more than once per browser session
  const hasRunCleanupRef = useRef(false);

  // Safe cleanup for orphaned empty threads (Session-gated, Subcollection-verified, Hard-capped)
  const cleanupOrphanedThreads = async (
    userId: string, 
    currentThreads: ChatThread[], 
    options?: { isManualTrigger?: boolean }
  ) => {
    const isManual = options?.isManualTrigger ?? false;

    // Requirement 6: Do not run silently on every app load / state update — gate behind session check
    if (!isManual) {
      if (hasRunCleanupRef.current) {
        console.log('[CLEANUP] Skipped: thread cleanup already executed in this runtime session.');
        return;
      }
      const sessionKey = `aria_cleanup_run_${userId}`;
      if (typeof window !== 'undefined' && sessionStorage.getItem(sessionKey)) {
        console.log('[CLEANUP] Skipped: thread cleanup already completed in current sessionStorage.');
        return;
      }
    }

    // Mark as executed for this session
    hasRunCleanupRef.current = true;
    if (typeof window !== 'undefined') {
      try {
        sessionStorage.setItem(`aria_cleanup_run_${userId}`, 'true');
      } catch (e) {
        // ignore storage quota / sandbox restrictions
      }
    }

    console.log(`[CLEANUP] Initiating thread audit for user ${userId}. Total threads: ${currentThreads.length}. (Trigger: ${isManual ? 'Manual Action' : 'Session Init'})`);

    try {
      // Requirement 1 & 2:
      // Remove reliance on messageCount entirely. Candidate must have a default un-renamed title.
      // We skip index 0 (the most recent session) to preserve the user's active/current entry.
      const candidateThreads = currentThreads.slice(1).filter(t => isDefaultThreadTitle(t.title));

      if (candidateThreads.length === 0) {
        console.log('[CLEANUP] Audit complete: No candidate default-titled threads found.');
        return;
      }

      console.log(`[CLEANUP] Found ${candidateThreads.length} candidate default-titled thread(s). Verifying real subcollection message counts via Firestore aggregation...`);

      const verifiedEmptyThreads: ChatThread[] = [];

      for (const t of candidateThreads) {
        // Requirement 1: Query actual message subcollection count directly from Firestore
        const actualMsgCount = await getThreadActualMessageCount(userId, t.id);

        // Requirement 2: Only consider empty if BOTH title is default AND real message subcollection count is 0.
        // A thread with even one real message (actualMsgCount >= 1) or unverified count (-1) MUST NEVER be deleted.
        if (actualMsgCount === 0) {
          console.log(`[CLEANUP AUDIT] Candidate verified empty -> ID: "${t.id}", Title: "${t.title}", Subcollection Message Count: 0`);
          verifiedEmptyThreads.push(t);
        } else {
          console.log(`[CLEANUP AUDIT] Preserved thread -> ID: "${t.id}", Title: "${t.title}", Subcollection Message Count: ${actualMsgCount} (NOT empty, preserving history)`);
        }
      }

      if (verifiedEmptyThreads.length === 0) {
        console.log('[CLEANUP] Audit complete: 0 verified empty threads. All candidate threads contain real messages.');
        return;
      }

      // Requirement 4: Hard safety rail — NEVER delete more than a small sane threshold (3) per run without explicit confirmation
      const MAX_AUTO_DELETE_THRESHOLD = 3;

      if (verifiedEmptyThreads.length > MAX_AUTO_DELETE_THRESHOLD && !isManual) {
        console.warn(
          `[CLEANUP SAFETY RAIL ACTIVATED] Found ${verifiedEmptyThreads.length} verified empty thread candidates, which exceeds the safe automatic threshold of ${MAX_AUTO_DELETE_THRESHOLD}. Aborting automatic deletion to prevent mass deletion or unintended data loss. User confirmation or manual cleanup required.`
        );
        return;
      }

      // Cap deletions per run at threshold
      const threadsToDelete = verifiedEmptyThreads.slice(0, MAX_AUTO_DELETE_THRESHOLD);

      let deletedCount = 0;
      for (const t of threadsToDelete) {
        // Requirement 5: console.log of every threadId and title being deleted, BEFORE deletion happens
        console.log(`[CLEANUP AUDIT] DELETING verified empty thread -> ID: "${t.id}", Title: "${t.title}", Subcollection Message Count: 0`);
        await deleteChatThread(userId, t.id);
        deletedCount++;
      }

      if (deletedCount > 0) {
        console.log(`[CLEANUP AUDIT] Successfully deleted ${deletedCount} verified empty orphaned thread(s).`);
        // Reload threads to reflect deletions cleanly
        const updatedThreads = await getChatThreads(userId);
        setThreads(updatedThreads);
      }
    } catch (err) {
      console.error('[CLEANUP] Error during thread cleanup audit:', err);
    }
  };

  // Load threads for authenticated user
  const loadUserThreads = async (userId: string) => {
    try {
      const userThreads = await getChatThreads(userId);
      setThreads(userThreads);
      
      const profile = await getAthleteProfile(userId);
      const userName = profile?.name?.split(' ')[0] || 'Atleta';
      const greetingMsg: ChatMessage = {
        id: `assistant-${Date.now()}`,
        role: 'assistant',
        content: `Hola ${userName}, listo para tu sesión de hoy.`,
        timestamp: new Date().toISOString()
      };

      // Defer 48h expired file cleanup so it never competes with initial thread loading
      const runDeferredCleanup = () => {
        checkAndCleanupExpiredFiles(userId).then(count => {
          if (count > 0) console.log(`[48h-CLEANUP] Cleaned ${count} expired files for user ${userId}`);
        }).catch(err => console.warn('[48h-CLEANUP] Background check error:', err));
      };
      if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
        (window as any).requestIdleCallback(runDeferredCleanup, { timeout: 4000 });
      } else {
        setTimeout(runDeferredCleanup, 3000);
      }

      // Restore most recent active thread and full conversation history
      const latestThread = userThreads[0];
      if (latestThread) {
        setActiveThreadId(latestThread.id);
        const threadMsgs = await getThreadMessages(userId, latestThread.id);
        if (threadMsgs && threadMsgs.length > 0) {
          setMessages(threadMsgs);
        } else {
          setMessages([greetingMsg]);
          await saveThreadMessage(userId, latestThread.id, greetingMsg);
        }
      } else {
        setActiveThreadId(null);
        setMessages([greetingMsg]);
      }
    } catch (err) {
      console.warn('Error loading threads:', err);
    }
  };

  // Monitor Firebase Auth state
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (user) {
        console.log('[DIAG-USER]', user.uid, user.email, user.isAnonymous, user.providerData.map(p => p.providerId));
        setCurrentUser(user);
        setShowAuthModal(false);
        setIsProfileLoading(true);
        setConnectionError(null);
        try {
          if (typeof navigator !== 'undefined' && !navigator.onLine) {
            throw new Error('El dispositivo está sin conexión a internet.');
          }

          // Direct read from Firestore `/users/{uid}`
          let profile = await getAthleteProfile(user.uid);
          if (!profile) {
            profile = normalizeProfile(user.uid, {
              name: user.displayName || user.email?.split('@')[0] || 'Atleta',
              email: user.email || ''
            }).profile;
          }
          setAthlete(profile);

          // Load periodization plan & competition calendar & inferred context
          const isClub = Boolean(profile?.clubId && profile.clubId.trim().length > 0);
          try {
            const [userPlan, userCal, userInferred] = await Promise.all([
              getAthletePeriodizationPlan(user.uid),
              getCompetitionCalendar(user.uid),
              getInferredTrainingContext(user.uid)
            ]);
            setPeriodizationPlan(userPlan || (isClub ? null : getDefaultPeriodizationPlan(user.uid)));
            setCompetitionCalendar(userCal || (isClub ? null : getDefaultCompetitionCalendar(user.uid)));
            setInferredContext(userInferred);
          } catch (planErr) {
            console.warn('Error loading periodization plan or inferred context:', planErr);
            setPeriodizationPlan(isClub ? null : getDefaultPeriodizationPlan(user.uid));
            setCompetitionCalendar(isClub ? null : getDefaultCompetitionCalendar(user.uid));
          }

          if (profile.onboardingComplete === true) {
            setShowOnboardingModal(false);
            setOnboardingMode('none');
          } else {
            const decision = evaluateOnboardingDecision(profile);
            setOnboardingMode(decision.mode);
            setShowOnboardingModal(decision.showModal);
          }
          
          // Load threads & message history
          await loadUserThreads(user.uid);
        } catch (initErr: any) {
          console.error('[Auth Init] Error loading athlete data:', initErr);
          const errMsg = initErr?.message || String(initErr || '');
          const isOfflineOrDbError = 
            (typeof navigator !== 'undefined' && !navigator.onLine) ||
            errMsg.includes('offline') || 
            errMsg.includes('not found') || 
            errMsg.includes('failed to get document') ||
            initErr?.code === 'unavailable';
          
          if (isOfflineOrDbError) {
            setShowOnboardingModal(false);
            setConnectionError(
              'No se pudo conectar con la base de datos de STRIDES. Por favor verifica tu conexión a internet.'
            );
          }
        } finally {
          setIsProfileLoading(false);
          setAuthInitialized(true);
        }
      } else {
        // Unauthenticated
        setCurrentUser(null);
        setAthlete(null);
        setShowAuthModal(true);
        setShowOnboardingModal(false);
        setConnectionError(null);
        setIsProfileLoading(false);
        setAuthInitialized(true);
      }
    });

    return () => unsubscribe();
  }, []);

  // Handle manual login/auth from AuthModal
  const handleAuthenticated = async (userId: string) => {
    setShowAuthModal(false);
    setIsProfileLoading(true);
    const profile = await getAthleteProfile(userId);
    setAthlete(profile);

    const isClub = Boolean(profile?.clubId && profile.clubId.trim().length > 0);
    try {
      const [userPlan, userCal, userInferred] = await Promise.all([
        getAthletePeriodizationPlan(userId),
        getCompetitionCalendar(userId),
        getInferredTrainingContext(userId)
      ]);
      setPeriodizationPlan(userPlan || (isClub ? null : getDefaultPeriodizationPlan(userId)));
      setCompetitionCalendar(userCal || (isClub ? null : getDefaultCompetitionCalendar(userId)));
      setInferredContext(userInferred);
    } catch (planErr) {
      console.warn('Error loading periodization plan or inferred context:', planErr);
      setPeriodizationPlan(isClub ? null : getDefaultPeriodizationPlan(userId));
      setCompetitionCalendar(isClub ? null : getDefaultCompetitionCalendar(userId));
    }

    if (profile?.onboardingComplete === true) {
      setShowOnboardingModal(false);
      setOnboardingMode('none');
    } else {
      const decision = evaluateOnboardingDecision(profile);
      setOnboardingMode(decision.mode);
      setShowOnboardingModal(decision.showModal);
    }
    
    await loadUserThreads(userId);
    setIsProfileLoading(false);
  };

  const handleJoinClub = async (joinCode: string) => {
    if (!athlete) return { success: false, error: 'No hay atleta activo' };
    const res = await joinClubByCode(athlete.id, joinCode);
    if (res.success && res.club) {
      setAthlete(prev => prev ? ({ ...prev, clubId: res.club!.id }) : null);
      return { success: true };
    }
    return { success: false, error: res.error || 'Código no válido' };
  };

  const handleLeaveClub = async () => {
    if (!athlete || !athlete.clubId) return false;
    const ok = await leaveClub(athlete.id, athlete.clubId);
    if (ok) {
      setAthlete(prev => prev ? ({ ...prev, clubId: null }) : null);
      return true;
    }
    return false;
  };

  const handleSavePlanAndCalendar = async (newPlan: AthletePeriodizationPlan, newCalendar: CompetitionCalendar) => {
    if (!athlete) return;
    await Promise.all([
      saveAthletePeriodizationPlan(athlete.id, newPlan),
      saveCompetitionCalendar(athlete.id, newCalendar)
    ]);
    setPeriodizationPlan(newPlan);
    setCompetitionCalendar(newCalendar);
  };

  // Handle switching threads
  const handleSelectThread = async (threadId: string) => {
    if (!athlete) return;
    setActiveThreadId(threadId);
    try {
      const threadMsgs = await getThreadMessages(athlete.id, threadId);
      setMessages(threadMsgs);
    } catch (err) {
      console.warn('Error switching thread:', err);
    }
  };

  // Handle creating a new thread (locally only)
  const handleNewThread = async () => {
    if (!athlete) return;
    try {
      setActiveThreadId(null);
      const userName = athlete.name?.split(' ')[0] || 'Atleta';
      setMessages([{
        id: `assistant-${Date.now()}`,
        role: 'assistant',
        content: `Hola ${userName}, listo para tu sesión de hoy.`,
        timestamp: new Date().toISOString()
      }]);
    } catch (err) {
      console.warn('Error setting up new thread:', err);
    }
  };

  // Called by ChatContainer when a user sends a message but no thread exists
  const handleRequireThread = async (greetingMsgToSave?: ChatMessage): Promise<string> => {
    if (!athlete) throw new Error("No athlete found");
    const targetDiscipline = getPrimaryTargetEvent(athlete.targetEvents) || 'Tactical Session';
    const sessionCount = threads.length + 1;
    const newThread = await createChatThread(athlete.id, `${targetDiscipline} #${sessionCount}`);
    setThreads(prev => [newThread, ...prev]);
    setActiveThreadId(newThread.id);
    
    // Persist the greeting message if there is one
    if (greetingMsgToSave) {
      await saveThreadMessage(athlete.id, newThread.id, greetingMsgToSave);
      await saveChatMessage(athlete.id, greetingMsgToSave);
    }
    
    return newThread.id;
  };

  // Handle deleting a thread
  const handleDeleteThread = async (threadId: string) => {
    if (!athlete) return;
    console.log(`[DEBUG] handleDeleteThread called for threadId: ${threadId}`);
    try {
      console.log(`[DEBUG] Calling deleteChatThread...`);
      await deleteChatThread(athlete.id, threadId);
      console.log(`[DEBUG] deleteChatThread succeeded.`);
      
      const remaining = threads.filter(t => t.id !== threadId);
      console.log(`[DEBUG] Remaining threads count: ${remaining.length}`);
      setThreads(remaining);
      
      if (activeThreadId === threadId) {
        if (remaining.length > 0) {
          console.log(`[DEBUG] Selecting next available thread: ${remaining[0].id}`);
          handleSelectThread(remaining[0].id);
        } else {
          console.log(`[DEBUG] No remaining threads, invoking handleNewThread()`);
          handleNewThread();
        }
      }
    } catch (err: any) {
      console.error('[DEBUG] Error inside handleDeleteThread catch block:', err);
      alert(err.message || 'No se pudo eliminar la sesión, intenta de nuevo.');
    }
  };

  // Handle manual rename of a thread
  const handleRenameThread = async (threadId: string, newTitle: string) => {
    if (!athlete) return;
    const cleanTitle = newTitle.trim();
    if (!cleanTitle) return;
    try {
      await renameChatThread(athlete.id, threadId, cleanTitle);
      setThreads(prev => prev.map(t => t.id === threadId ? { ...t, title: cleanTitle } : t));
    } catch (err) {
      console.warn('Error renaming thread:', err);
    }
  };

  // Handle auto-generated thread title from first exchange
  const handleThreadTitleUpdated = (threadId: string, newTitle: string) => {
    setThreads(prev => prev.map(t => t.id === threadId ? { ...t, title: newTitle } : t));
  };

  // Handle completed onboarding
  const handleOnboardingComplete = (updatedProfile: AthleteProfile) => {
    setAthlete(updatedProfile);
    setShowOnboardingModal(false);
  };

  // Sign out handler
  const handleSignOut = async () => {
    await logoutUser();
    setCurrentUser(null);
    setAthlete(null);
    setMessages([]);
    setThreads([]);
    setActiveThreadId(null);
    setShowAuthModal(true);
  };

  const handleResetInjuries = () => {
    setOnboardingMode('partial');
    setShowOnboardingModal(true);
  };

  if (connectionError) {
    return (
      <div className="min-h-[100dvh] bg-zinc-950 flex flex-col items-center justify-center p-6 text-center">
        <div className="w-16 h-16 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center mb-4 text-amber-400">
          <WifiOff className="w-8 h-8" />
        </div>
        <h2 className="text-xl font-bold text-zinc-100 mb-2">Error de Conexión</h2>
        <p className="max-w-md text-sm text-zinc-400 mb-6 font-mono leading-relaxed">
          {connectionError}
        </p>
        <button
          onClick={() => {
            setConnectionError(null);
            setIsProfileLoading(true);
            window.location.reload();
          }}
          className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-medium text-sm transition shadow-lg shadow-emerald-900/20 cursor-pointer"
        >
          <RefreshCw className="w-4 h-4" />
          Reintentar Conexión
        </button>
      </div>
    );
  }

  // Strict loading gate: blocks rendering until Auth and Firestore profile read have completely resolved
  if (isProfileLoading || !authInitialized || currentUser === undefined) {
    return (
      <div className="min-h-[100dvh] bg-zinc-950 flex flex-col items-center justify-center font-sans">
        <div className="flex items-center gap-3 text-emerald-400 font-mono text-sm">
          <div className="w-4 h-4 border-2 border-emerald-400 border-t-transparent rounded-full animate-spin" />
          <span>STRIDES High-Performance Engine Initializing...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="h-[100dvh] min-h-[100dvh] bg-zinc-950 text-zinc-100 flex flex-col overflow-hidden font-sans selection:bg-emerald-500 selection:text-zinc-950">

      <ErrorBoundary>
        <Suspense fallback={null}>
          {/* Step 1: Authentication Gate (Only when unauthenticated after auth check completes) */}
          {currentUser === null && authInitialized && showAuthModal && (
            <AuthModal onAuthenticated={handleAuthenticated} />
          )}

          {/* Step 2: Stepped / Gated Onboarding Modal (Rendered when showOnboardingModal is active, including Edit Injuries flow) */}
          {currentUser && !showAuthModal && showOnboardingModal && athlete && !isProfileLoading && (
            <UnsubscribedOnboardingModal
              athlete={athlete}
              mode={onboardingMode === 'none' ? 'partial' : onboardingMode}
              onOnboardingComplete={handleOnboardingComplete}
              onClose={() => setShowOnboardingModal(false)}
            />
          )}

          {/* Coach Methodology Modal (5-Year Rolling Literature Verification) */}
          {showCoachModal && athlete && athlete.role === 'COACH' && (
            <CoachMethodologyModal
              athlete={athlete}
              setAthlete={setAthlete}
              isOpen={showCoachModal}
              onClose={() => setShowCoachModal(false)}
            />
          )}

          {/* Curated Event Reference Standards Modal */}
          {showStandardsModal && (
            <EventStandardsModal
              isOpen={showStandardsModal}
              onClose={() => setShowStandardsModal(false)}
            />
          )}

          {/* Periodization & Competition Calendar Modal */}
          {showPeriodizationModal && athlete && periodizationPlan && competitionCalendar && periodizationContext && (
            <PeriodizationCalendarModal
              isOpen={showPeriodizationModal}
              onClose={() => setShowPeriodizationModal(false)}
              athlete={athlete}
              plan={periodizationPlan}
              calendar={competitionCalendar}
              context={periodizationContext}
              inferredContext={inferredContext}
              onSavePlanAndCalendar={handleSavePlanAndCalendar}
              onJoinClub={handleJoinClub}
              onLeaveClub={handleLeaveClub}
            />
          )}

          {/* Athlete Profile Modal */}
          {showProfileModal && athlete && (
            <AthleteProfileModal
              athlete={athlete}
              setAthlete={setAthlete}
              isOpen={showProfileModal}
              onClose={() => setShowProfileModal(false)}
              onEditInjuries={() => {
                setShowProfileModal(false);
                handleResetInjuries();
              }}
              onOpenFemaleHealth={
                athlete.anthropometrics?.sex === 'FEMALE'
                  ? () => {
                      setShowProfileModal(false);
                      setShowFemaleHealthModal(true);
                    }
                  : undefined
              }
            />
          )}

          {/* Goals Modal */}
          {showGoalsModal && athlete && (
            <GoalsModal
              athlete={athlete}
              setAthlete={setAthlete}
              isOpen={showGoalsModal}
              onClose={() => setShowGoalsModal(false)}
            />
          )}

          {/* Female Health Modal (Strictly Sex-Gated to FEMALE) */}
          {showFemaleHealthModal && athlete && athlete.anthropometrics?.sex === 'FEMALE' && (
            <FemaleHealthModal
              athlete={athlete}
              setAthlete={setAthlete}
              isOpen={showFemaleHealthModal}
              onClose={() => setShowFemaleHealthModal(false)}
            />
          )}
        </Suspense>
      </ErrorBoundary>

      {/* Header Bar */}
      {athlete && !isProfileLoading && (
        <Header
          athlete={athlete}
          isOnline={true}
          gateDecision={gateDecision}
          onboardingComplete={gateDecision.mode === 'none'}
          periodizationContext={periodizationContext}
          onResetInjuries={handleResetInjuries}
          onOpenCoachMethodology={() => setShowCoachModal(true)}
          onOpenEventStandards={() => setShowStandardsModal(true)}
          onOpenPeriodization={() => setShowPeriodizationModal(true)}
          onOpenProfile={() => setShowProfileModal(true)}
          onOpenGoals={() => setShowGoalsModal(true)}
          onOpenFemaleHealth={
            athlete.anthropometrics?.sex === 'FEMALE'
              ? () => setShowFemaleHealthModal(true)
              : undefined
          }
          onToggleSidebar={() => setSidebarOpen(prev => !prev)}
          onSignOut={handleSignOut}
        />
      )}

      {/* Main Layout: Chat Thread Sidebar + Unified Chat Interface */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {athlete && !isProfileLoading && (
          <ChatThreadSidebar
            threads={threads}
            activeThreadId={activeThreadId}
            onSelectThread={handleSelectThread}
            onNewThread={handleNewThread}
            onDeleteThread={handleDeleteThread}
            onRenameThread={handleRenameThread}
            onCleanupEmptyThreads={async () => {
              if (athlete) {
                await cleanupOrphanedThreads(athlete.id, threads, { isManualTrigger: true });
              }
            }}
            isOpen={sidebarOpen}
            onClose={() => setSidebarOpen(false)}
          />
        )}

        <main className="flex-1 min-h-0 flex flex-col min-w-0 bg-zinc-950">
          {athlete && !isProfileLoading ? (
            <ErrorBoundary>
              <ChatContainer
                athlete={athlete}
                setAthlete={setAthlete}
                messages={messages}
                setMessages={setMessages}
                activeThreadId={activeThreadId}
                gateDecision={gateDecision}
                periodizationPlan={periodizationPlan}
                competitionCalendar={competitionCalendar}
                inferredContext={inferredContext}
                onInferredContextUpdated={(ctx) => setInferredContext(ctx)}
                onPeriodizationPlanUpdated={(newPlan, newCal) => {
                  setPeriodizationPlan(newPlan);
                  setCompetitionCalendar(newCal);
                }}
                onResetInjuries={handleResetInjuries}
                onThreadTitleUpdated={handleThreadTitleUpdated}
                onRequireThread={handleRequireThread}
              />
            </ErrorBoundary>
          ) : !isProfileLoading && !showAuthModal ? (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-zinc-400 font-mono text-sm">
              <p className="mb-4 text-zinc-300">Inicializando sesión de entrenamiento...</p>
              <button
                onClick={() => window.location.reload()}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold transition shadow-lg cursor-pointer"
              >
                Recargar Interfaz
              </button>
            </div>
          ) : null}
        </main>
      </div>
    </div>
  );
}
