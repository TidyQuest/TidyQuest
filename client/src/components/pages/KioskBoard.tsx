import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from '../../hooks/useTranslation';
import { UserAvatar } from '../shared/UserAvatar';
import { TaskIcon } from '../icons/TaskIcons';
import {
  choreOwners, inWindow, kioskFetch, KioskError, leaveKiosk, startTurn,
  type KioskBoard as Board, type KioskChore, type KioskPerson,
} from '../../utils/kiosk';

/**
 * The kiosk tablet's family screen (NEW-36): everyone's picture, today's chores by person, the family goal.
 * Tapping a picture asks for that person's PIN and starts their turn (the normal app, limited by the server).
 */
const REFRESH_MS = 30_000;
/** A tap during quiet hours lights the screen up for this long */
const WAKE_MS = 2 * 60_000;

type WakeLock = { release: () => Promise<void> };

export default function KioskBoard() {
  const [board, setBoard] = useState<Board | null>(null);
  const [problem, setProblem] = useState<'off' | 'offline' | null>(null);
  const [pinFor, setPinFor] = useState<KioskPerson | null>(null);
  const [exiting, setExiting] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [awakeUntil, setAwakeUntil] = useState(0);
  const { t, taskName } = useTranslation(board?.language ?? navigator.language.slice(0, 2));

  const load = useCallback(() => kioskFetch<Board>('/board').then((b) => {
    setBoard(b);
    setProblem(null);
  }).catch((e: unknown) => {
    // Removed in Settings, or kiosk mode turned off on another device: this is a normal device again
    if (e instanceof KioskError && e.status === 401) return leaveKiosk();
    setProblem(e instanceof KioskError && e.body.code === 'kiosk-off' ? 'off' : 'offline');
  }), []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => { void load(); setNow(Date.now()); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  // Stay awake (Wake Lock needs HTTPS; without it the tablet's own sleep setting applies)
  useEffect(() => {
    let lock: WakeLock | null = null;
    const ask = () => {
      const wl = (navigator as unknown as { wakeLock?: { request: (k: 'screen') => Promise<WakeLock> } }).wakeLock;
      if (document.visibilityState === 'visible' && wl) wl.request('screen').then((l) => { lock = l; }).catch(() => {});
    };
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => {
      document.removeEventListener('visibilitychange', ask);
      void lock?.release().catch(() => {});
    };
  }, []);

  const minuteNow = useMemo(() => {
    if (!board) return 0;
    const parts = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: board.timeZone }).formatToParts(new Date(now));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    return get('hour') * 60 + get('minute');
  }, [board, now]);
  const dim = !!board && inWindow(board.quietHours.start, board.quietHours.end, minuteNow) && now > awakeUntil;

  if (!board) {
    return (
      <Shell>
        <div style={{ padding: 40, textAlign: 'center', color: 'var(--warm-text-light)', fontWeight: 700 }}>
          {problem === 'offline' ? t('kiosk.offline') : problem === 'off' ? t('kiosk.isOff') : `${t('common.loading')}…`}
        </div>
        {problem === 'off' && <ExitLink t={t} onClick={() => setExiting(true)} />}
        {exiting && <ExitModal t={t} onClose={() => setExiting(false)} />}
      </Shell>
    );
  }

  const participants = board.people.filter((p) => p.isParticipant);
  const doneIds = new Set(board.done.map((d) => d.taskId));
  const open = board.chores.filter((c) => !doneIds.has(c.id));
  const forPerson = (p: KioskPerson) => open.filter((c) => choreOwners(c, board.people).includes(p.id));
  const anyone = open.filter((c) => choreOwners(c, board.people).length === 0);

  return (
    <Shell dim={dim} onWake={() => { setNow(Date.now()); setAwakeUntil(Date.now() + WAKE_MS); }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <h1 style={{ margin: 0, fontSize: 22, fontWeight: 800, color: 'var(--warm-text)', flex: 1, minWidth: 0 }}>{t('kiosk.title')}</h1>
        <button type="button" className="tq-btn tq-btn-secondary tq-btn-sm" onClick={() => void document.documentElement.requestFullscreen?.().catch(() => {})}>
          {t('kiosk.fullScreen')}
        </button>
      </div>
      <p style={{ margin: '4px 0 14px', color: 'var(--warm-text-light)', fontWeight: 600, fontSize: 14 }}>{t('kiosk.tapYou')}</p>

      {/* Everyone's picture: tap yours for your turn */}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}>
        {board.people.map((p) => (
          <button key={p.id} type="button" onClick={() => setPinFor(p)} aria-label={t('kiosk.turnFor').replace('{name}', p.displayName)}
            style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, padding: '10px 8px', width: 96, borderRadius: 16, border: '1px solid var(--warm-border)', background: 'var(--warm-card)', cursor: 'pointer', fontFamily: 'inherit' }}>
            <UserAvatar name={p.displayName} color={p.avatarColor} size={56} avatarType={p.avatarType as 'letter' | 'preset' | 'photo'} avatarPreset={p.avatarPreset} avatarPhotoUrl={p.avatarPhotoUrl} />
            <span style={{ fontWeight: 800, fontSize: 14, color: 'var(--warm-text)', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.displayName}</span>
            {board.gamification && (
              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--warm-text-light)' }}>🪙 {p.coins}{p.currentStreak > 0 ? ` · 🔥 ${p.currentStreak}` : ''}</span>
            )}
          </button>
        ))}
      </div>

      {board.familyGoal && <GoalBar goal={board.familyGoal} t={t} />}

      {/* Today's chores, by person */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 260px), 1fr))', gap: 12 }}>
        {participants.map((p) => {
          const mine = forPerson(p);
          const done = board.done.filter((d) => d.userId === p.id);
          return (
            <Card key={p.id}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <UserAvatar name={p.displayName} color={p.avatarColor} size={28} avatarType={p.avatarType as 'letter' | 'preset' | 'photo'} avatarPreset={p.avatarPreset} avatarPhotoUrl={p.avatarPhotoUrl} />
                <strong style={{ fontSize: 16, color: 'var(--warm-text)' }}>{p.displayName}</strong>
              </div>
              {mine.length === 0 && done.length === 0 && <Muted>{t('kiosk.nothingToday')}</Muted>}
              <ChoreList chores={mine} t={t} taskName={taskName} />
              {done.map((d) => (
                <div key={d.completionId} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 0', color: 'var(--warm-text-light)', textDecoration: 'line-through', fontWeight: 600, fontSize: 14 }}>
                  <span aria-hidden>✅</span>{taskName(d.name, d.translationKey)}
                </div>
              ))}
            </Card>
          );
        })}
        {anyone.length > 0 && (
          <Card>
            <strong style={{ display: 'block', fontSize: 16, color: 'var(--warm-text)', marginBottom: 8 }}>{t('kiosk.anyone')}</strong>
            <ChoreList chores={anyone} t={t} taskName={taskName} />
          </Card>
        )}
      </div>

      <ExitLink t={t} onClick={() => setExiting(true)} />
      {pinFor && <PinPad person={pinFor} t={t} onClose={() => setPinFor(null)} />}
      {exiting && <ExitModal t={t} onClose={() => setExiting(false)} />}
    </Shell>
  );
}

type T = (key: string) => string;

function Shell({ children, dim, onWake }: { children: React.ReactNode; dim?: boolean; onWake?: () => void }) {
  return (
    <div style={{ minHeight: '100vh', background: 'var(--warm-bg)', padding: 16, boxSizing: 'border-box', position: 'relative' }}>
      <div style={{ maxWidth: 1100, margin: '0 auto' }}>{children}</div>
      {/* Quiet hours: the screen dims; a tap lights it up for a while */}
      {dim && <div onClick={onWake} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', zIndex: 50 }} aria-hidden />}
    </div>
  );
}

const Card = ({ children }: { children: React.ReactNode }) => (
  <div style={{ background: 'var(--warm-card)', border: '1px solid var(--warm-border)', borderRadius: 16, padding: 14 }}>{children}</div>
);
const Muted = ({ children }: { children: React.ReactNode }) => (
  <div style={{ color: 'var(--warm-text-light)', fontWeight: 600, fontSize: 14 }}>{children}</div>
);

/** The most pressing few (the longest overdue first), then "and N more": it's a wall screen, not a list to scroll */
const SHOWN = 8;
function ChoreList({ chores, t, taskName }: { chores: KioskChore[]; t: T; taskName: (name: string, key: string | null) => string }) {
  const sorted = [...chores].sort((a, b) => b.overdueDays - a.overdueDays);
  const rest = sorted.length - SHOWN;
  return (
    <>
      {sorted.slice(0, SHOWN).map((c) => <ChoreLine key={c.id} chore={c} name={taskName(c.name, c.translationKey)} t={t} />)}
      {rest > 0 && <Muted>{t('kiosk.andMore').replace('{n}', String(rest))}</Muted>}
    </>
  );
}

function ChoreLine({ chore, name, t }: { chore: KioskChore; name: string; t: T }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 0', fontWeight: 700, fontSize: 15, color: 'var(--warm-text)' }}>
      <TaskIcon iconKey={chore.iconKey} size={22} />
      <span style={{ flex: 1, minWidth: 0 }}>{name}</span>
      {chore.overdueDays > 0 && (
        <span style={{ fontSize: 12, fontWeight: 800, color: 'var(--warm-danger, #C0392B)', whiteSpace: 'nowrap' }}>{t('kiosk.late').replace('{n}', String(chore.overdueDays))}</span>
      )}
    </div>
  );
}

function GoalBar({ goal, t }: { goal: NonNullable<Board['familyGoal']>; t: T }) {
  const pct = Math.min(100, Math.round((goal.total / Math.max(1, goal.target)) * 100));
  return (
    <div style={{ marginBottom: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontWeight: 700, fontSize: 14, color: 'var(--warm-text)', marginBottom: 6, flexWrap: 'wrap' }}>
        <span>{t('board.familyGoal')}{goal.prize ? ` · ${goal.prize}` : ''}</span>
        <span>{goal.reached ? t('board.familyGoalReached') : t('board.familyGoalProgress').replace('{total}', String(goal.total)).replace('{target}', String(goal.target))}</span>
      </div>
      <div style={{ height: 12, borderRadius: 6, background: 'var(--warm-border)', overflow: 'hidden' }}>
        <div style={{ width: `${pct}%`, height: '100%', background: 'var(--warm-accent)' }} />
      </div>
    </div>
  );
}

function ExitLink({ t, onClick }: { t: T; onClick: () => void }) {
  return (
    <div style={{ textAlign: 'center', marginTop: 24 }}>
      <button type="button" onClick={onClick} style={{ background: 'none', border: 'none', color: 'var(--warm-text-light)', fontWeight: 600, fontSize: 13, textDecoration: 'underline', cursor: 'pointer', fontFamily: 'inherit' }}>
        {t('kiosk.exit')}
      </button>
    </div>
  );
}

function Modal({ children, onClose, label }: { children: React.ReactNode; onClose: () => void; label: string }) {
  return (
    <div role="dialog" aria-modal aria-label={label} onClick={onClose}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: 'var(--warm-card)', borderRadius: 20, padding: 20, width: '100%', maxWidth: 340, boxSizing: 'border-box' }}>
        {children}
      </div>
    </div>
  );
}

/** Four digits; the turn starts as soon as the fourth is right. */
function PinPad({ person, t, onClose }: { person: KioskPerson; t: T; onClose: () => void }) {
  const [pin, setPin] = useState('');
  const [message, setMessage] = useState<string | null>(person.hasPin ? null : t('kiosk.noPin'));
  const [busy, setBusy] = useState(false);

  const send = (full: string) => {
    setBusy(true);
    kioskFetch<{ token: string }>('/switch', { method: 'POST', body: JSON.stringify({ userId: person.id, pin: full }) })
      .then((r) => startTurn(r.token))
      .catch((e: unknown) => {
        const body = e instanceof KioskError ? e.body : {};
        setPin('');
        setBusy(false);
        if (body.code === 'wrong-pin') setMessage(t('kiosk.wrongPin').replace('{n}', String(body.triesLeft)));
        else if (body.code === 'pin-locked') {
          const minutes = Math.max(1, Math.ceil((new Date(String(body.until)).getTime() - Date.now()) / 60_000));
          setMessage(t('kiosk.pinLocked').replace('{n}', String(minutes)));
        } else if (body.code === 'pin-off') setMessage(t('kiosk.pinOff'));
        else if (body.code === 'no-pin') setMessage(t('kiosk.noPin'));
        else setMessage(t('common.error'));
      });
  };
  const press = (d: string) => {
    if (busy || pin.length >= 4) return;
    const next = pin + d;
    setPin(next);
    if (next.length === 4) send(next);
  };

  return (
    <Modal onClose={onClose} label={t('kiosk.pinFor').replace('{name}', person.displayName)}>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
        <UserAvatar name={person.displayName} color={person.avatarColor} size={56} avatarType={person.avatarType as 'letter' | 'preset' | 'photo'} avatarPreset={person.avatarPreset} avatarPhotoUrl={person.avatarPhotoUrl} />
        <strong style={{ fontSize: 18, color: 'var(--warm-text)' }}>{t('kiosk.pinFor').replace('{name}', person.displayName)}</strong>
        <div aria-live="polite" style={{ display: 'flex', gap: 12, margin: '4px 0' }}>
          {[0, 1, 2, 3].map((i) => (
            <span key={i} style={{ width: 16, height: 16, borderRadius: 8, border: '2px solid var(--warm-accent)', background: i < pin.length ? 'var(--warm-accent)' : 'transparent' }} />
          ))}
        </div>
        {message && <div role="alert" style={{ color: 'var(--warm-text)', fontWeight: 700, fontSize: 14, textAlign: 'center' }}>{message}</div>}
        {person.hasPin && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 72px)', gap: 10, marginTop: 6 }}>
            {['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫'].map((k, i) => k === '' ? <span key={i} /> : (
              <button key={i} type="button" disabled={busy}
                aria-label={k === '⌫' ? t('kiosk.backspace') : k}
                onClick={() => (k === '⌫' ? setPin((p) => p.slice(0, -1)) : press(k))}
                style={{ height: 64, borderRadius: 16, border: '1px solid var(--warm-border)', background: 'var(--warm-bg)', fontSize: 24, fontWeight: 800, color: 'var(--warm-text)', cursor: 'pointer', fontFamily: 'inherit' }}>
                {k}
              </button>
            ))}
          </div>
        )}
        <button type="button" className="tq-btn tq-btn-secondary" onClick={onClose} style={{ marginTop: 6 }}>{t('common.cancel')}</button>
      </div>
    </Modal>
  );
}

/** Turning kiosk mode off (also the way to Settings): any parent's password, and that parent is signed in. */
function ExitModal({ t, onClose }: { t: T; onClose: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState(false);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    kioskFetch<{ token: string }>('/exit', { method: 'POST', body: JSON.stringify({ password }) })
      .then((r) => leaveKiosk(r.token))
      .catch(() => { setError(true); setPassword(''); });
  };
  return (
    <Modal onClose={onClose} label={t('kiosk.exit')}>
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <strong style={{ fontSize: 18, color: 'var(--warm-text)' }}>{t('kiosk.exit')}</strong>
        <Muted>{t('kiosk.exitText')}</Muted>
        <input type="password" autoComplete="current-password" value={password} onChange={(e) => { setPassword(e.target.value); setError(false); }}
          placeholder={t('kiosk.parentPassword')} aria-label={t('kiosk.parentPassword')}
          style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid var(--warm-border)', fontSize: 16, fontFamily: 'inherit' }} />
        {error && <div role="alert" style={{ color: 'var(--warm-danger, #C0392B)', fontWeight: 700, fontSize: 14 }}>{t('kiosk.exitFailed')}</div>}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" className="tq-btn tq-btn-secondary" onClick={onClose}>{t('common.cancel')}</button>
          <button type="submit" className="tq-btn" disabled={!password}>{t('kiosk.exitButton')}</button>
        </div>
      </form>
    </Modal>
  );
}
