import React, { useState, useMemo } from 'react';
import {
  Target,
  X,
  Plus,
  Trash2,
  Edit2,
  Pause,
  Play,
  CheckCircle2,
  AlertCircle,
  Flag,
  Save
} from 'lucide-react';
import {
  AthleteProfile,
  Goal,
  GoalMilestone,
  GoalTimeframe
} from '../types';
import {
  computeProgress,
  checkAutoAchievement,
  generateDefaultMilestones,
  resolveCurrentMarkForGoal
} from '../services/goalsService';
import { updateAthleteProfile } from '../lib/firebase';

interface GoalsModalProps {
  athlete: AthleteProfile;
  setAthlete: React.Dispatch<React.SetStateAction<AthleteProfile>>;
  isOpen: boolean;
  onClose: () => void;
}

const TIMEFRAME_TABS: { id: GoalTimeframe; label: string; subtitle: string }[] = [
  { id: 'short', label: 'Corto (<3m)', subtitle: 'Ciclo inmediato · < 3 meses' },
  { id: 'medium', label: 'Mediano (3–12m)', subtitle: 'Macrociclo anual · 3–12 meses' },
  { id: 'long', label: 'Largo (>12m)', subtitle: 'Proyección plurianual · > 12 meses' }
];

function getProgressBarColor(onTrack: 'ahead' | 'on_track' | 'behind' | 'unknown'): string {
  switch (onTrack) {
    case 'ahead':
      return 'bg-emerald-500';
    case 'on_track':
      return 'bg-cyan-500';
    case 'behind':
      return 'bg-amber-500';
    default:
      return 'bg-zinc-500';
  }
}

function getOnTrackMeta(onTrack: 'ahead' | 'on_track' | 'behind' | 'unknown') {
  switch (onTrack) {
    case 'ahead':
      return { label: 'Adelantado', textClass: 'text-emerald-400' };
    case 'on_track':
      return { label: 'En ritmo', textClass: 'text-cyan-400' };
    case 'behind':
      return { label: 'Atrasado', textClass: 'text-amber-400' };
    default:
      return { label: 'Sin referencia', textClass: 'text-zinc-400' };
  }
}

export const GoalsModal: React.FC<GoalsModalProps> = ({
  athlete,
  setAthlete,
  isOpen,
  onClose
}) => {
  const [activeTab, setActiveTab] = useState<GoalTimeframe>('short');
  const [showAddForm, setShowAddForm] = useState(false);
  const [editingGoalId, setEditingGoalId] = useState<string | null>(null);
  const [milestoneGoalId, setMilestoneGoalId] = useState<string | null>(null);

  // Add / Edit form fields
  const [eventInput, setEventInput] = useState('');
  const [targetMarkInput, setTargetMarkInput] = useState('');
  const [baselineMarkInput, setBaselineMarkInput] = useState('');
  const [targetDateInput, setTargetDateInput] = useState('');
  const [notesInput, setNotesInput] = useState('');
  const [autoMilestones, setAutoMilestones] = useState(true);

  // Inline milestone add state
  const [newMilestoneDate, setNewMilestoneDate] = useState('');
  const [newMilestoneMark, setNewMilestoneMark] = useState('');

  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const goals = athlete.goals || [];
  const autoChecked = useMemo(() => checkAutoAchievement(athlete), [athlete]);
  const displayGoals = autoChecked.achievedIds.length > 0 ? autoChecked.updatedGoals : goals;

  const tabGoals = useMemo(
    () => displayGoals.filter((g) => g.timeframe === activeTab),
    [displayGoals, activeTab]
  );

  const achievedGoals = useMemo(
    () => displayGoals.filter((g) => g.status === 'achieved'),
    [displayGoals]
  );

  if (!isOpen) return null;

  const persistGoals = async (nextGoals: Goal[]) => {
    setErrorMsg(null);
    setIsSaving(true);
    try {
      await updateAthleteProfile(athlete.id, { goals: nextGoals });
      setAthlete((prev) => ({ ...prev, goals: nextGoals }));
    } catch (err: any) {
      setErrorMsg(err?.message || 'No se pudieron guardar las metas en Firestore.');
    } finally {
      setIsSaving(false);
    }
  };

  const resetForm = () => {
    setEventInput('');
    setTargetMarkInput('');
    setBaselineMarkInput('');
    setTargetDateInput('');
    setNotesInput('');
    setEditingGoalId(null);
    setShowAddForm(false);
  };

  const openAddForTab = () => {
    setEditingGoalId(null);
    setEventInput('');
    setTargetMarkInput('');
    setBaselineMarkInput('');
    setTargetDateInput('');
    setNotesInput('');
    setShowAddForm(true);
    setErrorMsg(null);
  };

  const handleEventBlur = () => {
    if (!baselineMarkInput.trim() && eventInput.trim()) {
      const resolved = resolveCurrentMarkForGoal(
        eventInput.trim(),
        athlete,
        undefined,
        targetMarkInput.trim()
      );
      if (resolved.mark) {
        setBaselineMarkInput(resolved.mark);
      }
    }
  };

  const handleSaveGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const cleanEvent = eventInput.trim();
    const cleanTarget = targetMarkInput.trim();
    const cleanDate = targetDateInput.trim();
    if (!cleanEvent || !cleanTarget || !cleanDate) {
      setErrorMsg('Evento, marca objetivo y fecha objetivo son obligatorios.');
      return;
    }

    const resolvedCurrent = resolveCurrentMarkForGoal(cleanEvent, athlete, undefined, cleanTarget);
    const effectiveBaseline = baselineMarkInput.trim() || resolvedCurrent.mark || undefined;
    const nowIso = new Date().toISOString();

    let nextGoals: Goal[];
    if (editingGoalId) {
      nextGoals = displayGoals.map((g) =>
        g.id === editingGoalId
          ? {
              ...g,
              event: cleanEvent,
              targetMark: cleanTarget,
              ...(effectiveBaseline ? { baselineMark: effectiveBaseline } : {}),
              targetDate: cleanDate,
              updatedAt: nowIso,
              ...(notesInput.trim() ? { notes: notesInput.trim() } : {})
            }
          : g
      );
    } else {
      const milestones: GoalMilestone[] =
        autoMilestones && effectiveBaseline
          ? generateDefaultMilestones(effectiveBaseline, cleanTarget, cleanDate)
          : [];
      const newGoal: Goal = {
        id: `goal_${Date.now()}`,
        timeframe: activeTab,
        event: cleanEvent,
        targetMark: cleanTarget,
        ...(effectiveBaseline ? { baselineMark: effectiveBaseline } : {}),
        ...(resolvedCurrent.mark ? { currentMark: resolvedCurrent.mark, progressSource: resolvedCurrent.source } : {}),
        targetDate: cleanDate,
        createdAt: nowIso,
        status: 'active',
        ...(milestones.length > 0 ? { milestones } : {}),
        ...(notesInput.trim() ? { notes: notesInput.trim() } : {}),
        createdBy: athlete.role === 'COACH' ? 'coach' : 'athlete'
      };
      nextGoals = [newGoal, ...displayGoals];
    }

    const { updatedGoals } = checkAutoAchievement({ ...athlete, goals: nextGoals });
    await persistGoals(updatedGoals);
    resetForm();
  };

  const handleStartEdit = (goal: Goal) => {
    setShowAddForm(false);
    setEditingGoalId(goal.id);
    setEventInput(goal.event);
    setTargetMarkInput(goal.targetMark);
    setBaselineMarkInput(goal.baselineMark || '');
    setTargetDateInput(goal.targetDate.split('T')[0]);
    setNotesInput(goal.notes || '');
  };

  const handleDeleteGoal = async (id: string) => {
    const nextGoals = displayGoals.filter((g) => g.id !== id);
    await persistGoals(nextGoals);
  };

  const handleTogglePause = async (goal: Goal) => {
    const nextStatus: Goal['status'] = goal.status === 'paused' ? 'active' : 'paused';
    const nextGoals = displayGoals.map((g) =>
      g.id === goal.id ? { ...g, status: nextStatus, updatedAt: new Date().toISOString() } : g
    );
    await persistGoals(nextGoals);
  };

  const handleAddMilestone = async (goalId: string) => {
    if (!newMilestoneDate.trim() || !newMilestoneMark.trim()) {
      setErrorMsg('Fecha y marca del hito son requeridas.');
      return;
    }
    const nextGoals = displayGoals.map((g) => {
      if (g.id !== goalId) return g;
      const existing = Array.isArray(g.milestones) ? g.milestones : [];
      return {
        ...g,
        updatedAt: new Date().toISOString(),
        milestones: [
          ...existing,
          { date: newMilestoneDate.trim(), mark: newMilestoneMark.trim(), achieved: false }
        ]
      };
    });
    setNewMilestoneDate('');
    setNewMilestoneMark('');
    setMilestoneGoalId(null);
    await persistGoals(nextGoals);
  };

  const handleToggleMilestone = async (goalId: string, idx: number) => {
    const nextGoals = displayGoals.map((g) => {
      if (g.id !== goalId || !g.milestones) return g;
      const updated = g.milestones.map((m, i) =>
        i === idx ? { ...m, achieved: !m.achieved } : m
      );
      return { ...g, milestones: updated, updatedAt: new Date().toISOString() };
    });
    await persistGoals(nextGoals);
  };

  const currentTabMeta = TIMEFRAME_TABS.find((t) => t.id === activeTab)!;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-4xl max-h-[90vh] bg-zinc-950 border border-zinc-800 rounded-xl flex flex-col overflow-hidden text-zinc-100">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-800 bg-zinc-900/70">
          <div className="flex items-center gap-3">
            <Target className="w-5 h-5 text-cyan-400 shrink-0" />
            <div>
              <h2 className="text-base font-semibold text-zinc-100">
                Metas Deportivas &amp; Seguimiento Dinámico
              </h2>
              <p className="text-xs font-mono text-zinc-400">
                {athlete.name} · Progreso automático contra PBs y registros de fuerza
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="Cerrar modal de metas"
            className="p-2 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Timeframe Tabs */}
        <div className="flex items-center gap-1 px-5 pt-3 border-b border-zinc-800 bg-zinc-900/40">
          {TIMEFRAME_TABS.map((tab) => {
            const count = displayGoals.filter((g) => g.timeframe === tab.id).length;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setActiveTab(tab.id);
                  resetForm();
                }}
                className={`px-4 py-2 text-xs font-mono rounded-t-lg border-t border-x transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isActive
                    ? 'bg-zinc-950 border-zinc-800 text-cyan-300 font-semibold -mb-px pb-2.5'
                    : 'border-transparent text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {tab.label} ({count})
              </button>
            );
          })}
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {errorMsg && (
            <div className="flex items-center gap-2 px-3 py-2 rounded-lg border border-rose-800/70 bg-rose-950/40 text-rose-300 text-xs font-mono">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Top Bar inside Tab */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-mono text-zinc-400">{currentTabMeta.subtitle}</span>
            <button
              type="button"
              onClick={openAddForTab}
              className="px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-zinc-950 text-xs font-mono font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Add goal
            </button>
          </div>

          {/* Inline Add / Edit Form */}
          {(showAddForm || editingGoalId) && (
            <form
              onSubmit={handleSaveGoal}
              className="bg-zinc-900/60 border border-zinc-800 rounded-lg p-4 space-y-3"
            >
              <div className="text-xs font-mono font-semibold text-cyan-300">
                {editingGoalId ? 'Editar Meta' : `Nueva Meta (${currentTabMeta.label})`}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label className="block text-[11px] font-mono text-zinc-400 mb-1">
                    Evento / Métrica
                  </label>
                  <input
                    type="text"
                    value={eventInput}
                    onChange={(e) => setEventInput(e.target.value)}
                    onBlur={handleEventBlur}
                    placeholder="100m, Back Squat, Potencia (W/kg)"
                    required
                    className="w-full px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs font-mono text-zinc-100 focus:outline-none focus:border-cyan-600"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-mono text-zinc-400 mb-1">
                    Marca Objetivo
                  </label>
                  <input
                    type="text"
                    value={targetMarkInput}
                    onChange={(e) => setTargetMarkInput(e.target.value)}
                    placeholder="10.20s, 160kg, 18 W/kg"
                    required
                    className="w-full px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs font-mono tabular-nums text-zinc-100 focus:outline-none focus:border-cyan-600"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-mono text-zinc-400 mb-1">
                    Marca Base (Baseline)
                  </label>
                  <input
                    type="text"
                    value={baselineMarkInput}
                    onChange={(e) => setBaselineMarkInput(e.target.value)}
                    placeholder="Auto de PB actual (ej. 10.60s)"
                    className="w-full px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs font-mono tabular-nums text-zinc-100 focus:outline-none focus:border-cyan-600"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-mono text-zinc-400 mb-1">
                    Fecha Objetivo
                  </label>
                  <input
                    type="date"
                    value={targetDateInput}
                    onChange={(e) => setTargetDateInput(e.target.value)}
                    required
                    className="w-full px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs font-mono tabular-nums text-zinc-100 focus:outline-none focus:border-cyan-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                <input
                  type="text"
                  value={notesInput}
                  onChange={(e) => setNotesInput(e.target.value)}
                  placeholder="Notas tácticas o competencias clave (opcional)"
                  className="w-full px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs font-mono text-zinc-100 focus:outline-none focus:border-cyan-600"
                />
                {!editingGoalId && (
                  <label className="flex items-center gap-2 text-xs font-mono text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoMilestones}
                      onChange={(e) => setAutoMilestones(e.target.checked)}
                      className="rounded border-zinc-700 bg-zinc-950 text-cyan-500"
                    />
                    Generar 3 hitos intermedios (33% / 66% / 100%)
                  </label>
                )}
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={resetForm}
                  className="px-3 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs font-mono text-zinc-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSaving}
                  className="px-4 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-zinc-950 text-xs font-mono font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  {isSaving ? 'Guardando...' : 'Save'}
                </button>
              </div>
            </form>
          )}

          {/* Goal Cards for Active Tab */}
          {tabGoals.length === 0 ? (
            <div className="border border-zinc-800 rounded-lg bg-zinc-900/30 p-6 text-center">
              <p className="text-sm text-zinc-300">
                No hay metas en la ventana {currentTabMeta.label}.
              </p>
              <p className="text-xs font-mono text-zinc-500 mt-1">
                Usa &quot;Add goal&quot; o menciona tu objetivo a ARIA en el chat.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {tabGoals.map((goal) => {
                const snap = computeProgress(goal, athlete);
                const effectivePct = goal.status === 'achieved' ? 100 : snap.progressPct;
                const barColor =
                  goal.status === 'achieved' ? 'bg-emerald-500' : getProgressBarColor(snap.onTrack);
                const onTrackMeta =
                  goal.status === 'achieved'
                    ? { label: 'Lograda', textClass: 'text-emerald-400' }
                    : getOnTrackMeta(snap.onTrack);

                return (
                  <div
                    key={goal.id}
                    className="border border-zinc-800 rounded-lg bg-zinc-900/50 p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
                          <span>{goal.event}</span>
                          <span className="text-zinc-500">→</span>
                          <span className="font-mono tabular-nums text-cyan-300">
                            {goal.targetMark}
                          </span>
                          {goal.status === 'achieved' && (
                            <span className="flex items-center gap-1 text-xs font-mono text-emerald-400">
                              <CheckCircle2 className="w-3.5 h-3.5" /> Achieved
                            </span>
                          )}
                          {goal.status === 'paused' && (
                            <span className="text-xs font-mono text-zinc-400">· Pausada</span>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs font-mono text-zinc-400">
                          <span>Target: {goal.targetDate.split('T')[0]}</span>
                          <span>·</span>
                          <span className="tabular-nums">
                            {snap.daysRemaining >= 0
                              ? `${snap.daysRemaining}d remaining`
                              : `${Math.abs(snap.daysRemaining)}d overdue`}
                          </span>
                          {goal.baselineMark && (
                            <>
                              <span>·</span>
                              <span className="tabular-nums">Base: {goal.baselineMark}</span>
                            </>
                          )}
                          <span>·</span>
                          <span className="tabular-nums text-zinc-200">
                            Actual: {snap.currentMark || 'Sin registro'}
                          </span>
                        </div>
                      </div>

                      {/* Card Controls */}
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleStartEdit(goal)}
                          title="Editar meta"
                          className="p-1.5 rounded border border-zinc-800 bg-zinc-950 hover:bg-zinc-800 text-zinc-300 cursor-pointer"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        {goal.status !== 'achieved' && (
                          <button
                            type="button"
                            onClick={() => handleTogglePause(goal)}
                            title={goal.status === 'paused' ? 'Reanudar meta' : 'Pausar meta'}
                            className="p-1.5 rounded border border-zinc-800 bg-zinc-950 hover:bg-zinc-800 text-zinc-300 cursor-pointer"
                          >
                            {goal.status === 'paused' ? (
                              <Play className="w-3.5 h-3.5 text-emerald-400" />
                            ) : (
                              <Pause className="w-3.5 h-3.5 text-amber-400" />
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setMilestoneGoalId((cur) => (cur === goal.id ? null : goal.id));
                            setNewMilestoneDate('');
                            setNewMilestoneMark('');
                          }}
                          className="px-2 py-1 rounded border border-zinc-800 bg-zinc-950 hover:bg-zinc-800 text-[11px] font-mono text-zinc-300 flex items-center gap-1 whitespace-nowrap cursor-pointer"
                        >
                          <Flag className="w-3 h-3 text-cyan-400" />
                          Add milestone
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteGoal(goal.id)}
                          title="Eliminar meta"
                          className="p-1.5 rounded border border-zinc-800 bg-zinc-950 hover:bg-zinc-800 text-zinc-400 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Progress Bar */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs font-mono">
                        <span className={onTrackMeta.textClass}>{onTrackMeta.label}</span>
                        <span className="tabular-nums text-zinc-200 font-semibold">
                          {effectivePct}%
                          <span className="text-zinc-500 font-normal ml-2">
                            (esperado por tiempo: {snap.expectedPctByTime}%)
                          </span>
                        </span>
                      </div>
                      <div className="w-full h-2 rounded-full bg-zinc-950 border border-zinc-800 overflow-hidden">
                        <div
                          className={`h-full transition-all duration-300 ${barColor}`}
                          style={{ width: `${Math.max(0, Math.min(100, effectivePct))}%` }}
                        />
                      </div>
                    </div>

                    {goal.notes && (
                      <p className="text-xs font-mono text-zinc-400">{goal.notes}</p>
                    )}

                    {/* Milestones */}
                    {goal.milestones && goal.milestones.length > 0 && (
                      <div className="pt-2 border-t border-zinc-800/80 space-y-1">
                        <div className="text-[11px] font-mono text-zinc-400">Hitos</div>
                        <div className="flex flex-wrap gap-3 text-xs font-mono">
                          {goal.milestones.map((ms, idx) => (
                            <button
                              key={`${ms.date}-${idx}`}
                              type="button"
                              onClick={() => handleToggleMilestone(goal.id, idx)}
                              className={`flex items-center gap-1.5 px-2 py-1 rounded border text-left transition-colors cursor-pointer ${
                                ms.achieved
                                  ? 'border-emerald-800/70 bg-emerald-950/30 text-emerald-300'
                                  : 'border-zinc-800 bg-zinc-950 text-zinc-300 hover:border-zinc-700'
                              }`}
                            >
                              <CheckCircle2
                                className={`w-3 h-3 ${ms.achieved ? 'text-emerald-400' : 'text-zinc-600'}`}
                              />
                              <span className="tabular-nums">{ms.mark}</span>
                              <span className="text-zinc-500">· {ms.date}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Inline Add Milestone Form */}
                    {milestoneGoalId === goal.id && (
                      <div className="pt-2 border-t border-zinc-800/80 flex flex-wrap items-center gap-2">
                        <input
                          type="date"
                          value={newMilestoneDate}
                          onChange={(e) => setNewMilestoneDate(e.target.value)}
                          className="px-2.5 py-1 rounded bg-zinc-950 border border-zinc-800 text-xs font-mono text-zinc-100"
                        />
                        <input
                          type="text"
                          value={newMilestoneMark}
                          onChange={(e) => setNewMilestoneMark(e.target.value)}
                          placeholder="Marca hito (ej. 10.40s)"
                          className="px-2.5 py-1 rounded bg-zinc-950 border border-zinc-800 text-xs font-mono tabular-nums text-zinc-100"
                        />
                        <button
                          type="button"
                          onClick={() => handleAddMilestone(goal.id)}
                          className="px-3 py-1 rounded bg-cyan-600 hover:bg-cyan-500 text-zinc-950 text-xs font-mono font-semibold cursor-pointer"
                        >
                          Guardar hito
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Recent Achievements Summary */}
          {achievedGoals.length > 0 && (
            <div className="border border-emerald-900/60 rounded-lg bg-emerald-950/20 p-3 space-y-1.5">
              <div className="text-xs font-mono font-semibold text-emerald-400 flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Recent achievements
              </div>
              <div className="text-xs font-mono text-zinc-300 space-y-1">
                {achievedGoals.map((g) => (
                  <div key={g.id} className="flex items-center gap-2">
                    <span className="text-emerald-300">{g.event}</span>
                    <span>·</span>
                    <span className="tabular-nums">{g.targetMark}</span>
                    <span>·</span>
                    <span className="text-zinc-400">
                      {(g.updatedAt || g.targetDate).split('T')[0]}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
