import { useState } from 'react';
import { useTranslation } from '../../hooks/useTranslation';
import { taskErrorText } from '../../utils/taskError';
import { assignedPeople, hasAssignees } from '../../utils/grownUpDone';

interface User {
  id: number;
  displayName: string;
  role?: string;
  avatarColor: string;
  avatarType?: string;
  avatarPreset?: string;
  avatarPhotoUrl?: string;
  coinPercentage?: number;
  isParticipant?: number | boolean;
}

interface AdminCompleteModalProps {
  task: {
    id: number;
    name: string;
    assignmentMode?: 'first' | 'shared' | 'custom' | 'rotating';
    assignedUsers?: User[];
    assignedToChildren?: boolean;
    effectiveAssignedUserIds?: number[];
    sharedCompletions?: Array<{ userId: number; displayName: string }>;
    completedTodayBy?: { userId: number; displayName: string } | null;
  };
  allUsers: User[];
  language?: string;
  onConfirm: (userIds: number[]) => Promise<void>;
  onClose: () => void;
  /** The person tapping: listed first on a chore anyone can do (FIX-37) */
  currentUserId?: number;
  /** Change after a grown-up's own Done (FIX-37): their Done doesn't count as already taken */
  changing?: boolean;
}

/** A chore a grown-up's Done can be handed on from with Change (FIX-37) */
export type ChangeTask = AdminCompleteModalProps['task'] & { translationKey?: string | null };

/**
 * What a grown-up's one-tap Done brings: Change when it counted as theirs (FIX-37), or Undo when it went to the
 * chore's only person (FIX-43)
 */
export interface DoneOpts {
  changeTask?: ChangeTask;
  giveTo?: { person: { id: number; displayName: string }; task: ChangeTask };
}

export function AdminCompleteModal({ task, allUsers, language, onConfirm, onClose, currentUserId, changing }: AdminCompleteModalProps) {
  const { t } = useTranslation(language);
  const [selected, setSelected] = useState<number[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // Determine candidate users: an assigned chore's people (the same list a Done tap checks, FIX-43)
  let candidates: User[];
  if (hasAssignees(task)) {
    candidates = assignedPeople(task, allUsers);
  } else {
    // Anyone can do it: everyone who can get credit, the person tapping first (FIX-37)
    candidates = allUsers.filter((u) => (u.isParticipant !== 0 && u.isParticipant !== false) || u.id === currentUserId);
    candidates.sort((a, b) => Number(b.id === currentUserId) - Number(a.id === currentUserId));
  }

  const isSharedOrCustom = task.assignmentMode === 'shared' || task.assignmentMode === 'custom';
  const completedUserIds = (task.sharedCompletions || []).map(c => c.userId).filter((id) => !(changing && id === currentUserId));
  // For first mode: if task already completed, no one can be selected (unless it's the Done being changed)
  const firstModeCompleted = !isSharedOrCustom && !!task.completedTodayBy && !changing;
  // Build a map of userId → coinPercentage from assignedUsers
  const percentageByUser = new Map<number, number>();
  for (const u of task.assignedUsers || []) {
    if (u.coinPercentage !== undefined) percentageByUser.set(u.id, u.coinPercentage);
  }

  const toggleUser = (userId: number) => {
    if (completedUserIds.includes(userId)) return;
    if (isSharedOrCustom) {
      setSelected(prev =>
        prev.includes(userId) ? prev.filter(id => id !== userId) : [...prev, userId]
      );
    } else {
      setSelected(prev => prev.includes(userId) ? [] : [userId]);
    }
  };

  const handleConfirm = async () => {
    if (selected.length === 0) return;
    setLoading(true);
    setError('');
    try {
      await onConfirm(selected);
    } catch (err) {
      // Stay open and say why (BUG-38): it used to close and flash green as if it had worked
      setError(taskErrorText(err, t, true));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.4)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        zIndex: 1000,
      }}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{
          backgroundColor: 'var(--warm-card)',
          borderRadius: 'var(--shape-radius-card)',
          padding: 28,
          width: 380,
          maxWidth: '92vw',
          boxShadow: '0 20px 60px rgba(0,0,0,0.2)',
          border: 'var(--shape-border-w) solid var(--warm-border)',
        }}
      >
        <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--warm-text)', marginBottom: 6 }}>
          {t('admin.whoDidThisTask')}
        </div>
        <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--warm-text-muted)', marginBottom: 18 }}>
          {task.name}
        </div>

        {firstModeCompleted ? (
          <div style={{
            padding: '12px 16px', borderRadius: 12,
            backgroundColor: 'var(--warm-bg-subtle)', border: 'var(--shape-border-w) solid var(--warm-border)',
            fontSize: 13, color: 'var(--warm-text-muted)', fontWeight: 600,
          }}>
            {t('admin.alreadyCompletedBy').replace('{name}', task.completedTodayBy!.displayName)}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {candidates.map(user => {
              const alreadyDone = completedUserIds.includes(user.id);
              const isSelected = selected.includes(user.id);
              return (
                // The whole card picks the person; the circle or tick box only shows the state.
                <div
                  key={user.id}
                  role={isSharedOrCustom ? 'checkbox' : 'radio'}
                  aria-checked={isSelected || alreadyDone}
                  aria-disabled={alreadyDone || undefined}
                  tabIndex={alreadyDone ? -1 : 0}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 12,
                    padding: '10px 14px', borderRadius: 14,
                    border: `1.5px solid ${isSelected ? 'var(--warm-accent)' : alreadyDone ? 'var(--warm-border-subtle)' : 'var(--warm-border)'}`,
                    backgroundColor: isSelected ? 'var(--warm-accent-light)' : alreadyDone ? 'var(--warm-bg-subtle)' : 'var(--warm-bg-input)',
                    cursor: alreadyDone ? 'default' : 'pointer',
                    opacity: alreadyDone ? 0.6 : 1,
                    transition: 'all 0.15s ease',
                  }}
                  onClick={() => !alreadyDone && toggleUser(user.id)}
                  onKeyDown={e => {
                    if (alreadyDone || (e.key !== 'Enter' && e.key !== ' ')) return;
                    e.preventDefault();
                    toggleUser(user.id);
                  }}
                >
                  {isSharedOrCustom ? (
                    <input
                      type="checkbox"
                      checked={isSelected || alreadyDone}
                      readOnly
                      disabled={alreadyDone}
                      tabIndex={-1}
                      aria-hidden
                      style={{ accentColor: 'var(--warm-accent)', width: 16, height: 16, pointerEvents: 'none' }}
                    />
                  ) : (
                    <input
                      type="radio"
                      checked={isSelected}
                      readOnly
                      tabIndex={-1}
                      aria-hidden
                      style={{ accentColor: 'var(--warm-accent)', width: 16, height: 16, pointerEvents: 'none' }}
                    />
                  )}
                  <div
                    style={{
                      width: 28, height: 28, borderRadius: '50%',
                      backgroundColor: user.avatarColor || '#F59E0B',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontSize: 12, fontWeight: 800, color: '#fff', flexShrink: 0,
                    }}
                  >
                    {user.displayName.charAt(0).toUpperCase()}
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--warm-text)', display: 'flex', alignItems: 'center', gap: 6 }}>
                      {user.displayName}
                      {task.assignmentMode === 'custom' && percentageByUser.has(user.id) && (
                        <span style={{
                          fontSize: 12, fontWeight: 700, color: 'var(--warm-accent)',
                          backgroundColor: 'var(--warm-accent-light)', borderRadius: 8,
                          padding: '1px 6px',
                        }}>
                          {percentageByUser.get(user.id)}%
                        </span>
                      )}
                    </div>
                    {alreadyDone && (
                      <div style={{ fontSize: 12, color: 'var(--warm-text-muted)', fontWeight: 600 }}>
                        ✓ {t('admin.alreadyDone')}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {error && <div role="alert" style={{ fontSize: 12, fontWeight: 700, color: 'var(--warm-danger)', marginTop: 14 }}>{error}</div>}
        <div style={{ display: 'flex', gap: 10, marginTop: error ? 10 : 20, justifyContent: 'flex-end' }}>
          <button
            onClick={onClose}
            className="tq-btn tq-btn-secondary"
            style={{ padding: '8px 18px', fontSize: 13 }}
          >
            {t('common.cancel')}
          </button>
          {!firstModeCompleted && (
            <button
              onClick={handleConfirm}
              disabled={selected.length === 0 || loading}
              className="tq-btn tq-btn-primary"
              style={{
                padding: '8px 20px', fontSize: 13,
                opacity: selected.length === 0 ? 0.5 : 1,
              }}
            >
              {t('admin.confirmCompletion')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
