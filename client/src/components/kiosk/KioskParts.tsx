import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { UserAvatar } from '../shared/UserAvatar';
import { DoneRing } from '../shared/DoneRing';
import { TaskIcon } from '../icons/TaskIcons';
import { LockIcon } from '../icons/UIIcons';
import {
  fill, kioskFetch, KioskError,
  type KioskBoard, type KioskChore, type KioskDone, type KioskPerson,
} from '../../utils/kiosk';
import { WARN_MS, type Kiosk, type T, type TaskName } from './useKiosk';
import { formatIn } from './kioskHelpers';

/** The pieces every kiosk layout is made of (NEW-36) */

export type LayoutProps = { k: Kiosk; lang: string; onExit: () => void };

export const Avatar = ({ person: p, size }: { person: KioskPerson; size: number }) => (
  <UserAvatar name={p.displayName} color={p.avatarColor} size={size} avatarType={p.avatarType as 'letter' | 'preset' | 'photo'} avatarPreset={p.avatarPreset} avatarPhotoUrl={p.avatarPhotoUrl} />
);

/** The time (and the date), in the family's time zone; it keeps its own tick so the board doesn't redraw for it */
export function Clock({ lang, timeZone, date }: { lang: string; timeZone: string; date?: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <span className="kq-when">
      <time className="kiosk-clock">{formatIn(now, lang, timeZone, { hour: 'numeric', minute: '2-digit' })}</time>
      {date && <span className="kq-date">{formatIn(now, lang, timeZone, { weekday: 'long', month: 'long', day: 'numeric' })}</span>}
    </span>
  );
}

const subscribeFullScreen = (cb: () => void) => {
  document.addEventListener('fullscreenchange', cb);
  return () => document.removeEventListener('fullscreenchange', cb);
};

/** Only where the browser can do it (not on an iPhone), and gone once the board is full screen */
export function FullScreenButton({ t }: { t: T }) {
  const full = useSyncExternalStore(subscribeFullScreen, () => !!document.fullscreenElement, () => false);
  if (full || !document.fullscreenEnabled) return null;
  return (
    <button type="button" className="kiosk-icon-btn" aria-label={t('kiosk.fullScreen')} title={t('kiosk.fullScreen')}
      onClick={() => void document.documentElement.requestFullscreen?.().catch(() => {})}>
      <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4" />
      </svg>
    </button>
  );
}

export function GoalBar({ goal, t }: { goal: NonNullable<KioskBoard['familyGoal']>; t: T }) {
  const pct = Math.min(100, Math.round((goal.total / Math.max(1, goal.target)) * 100));
  return (
    <div className="kiosk-goal">
      <span className="kiosk-goal-label">🎯 {t('board.familyGoal')}{goal.prize ? ` · ${goal.prize}` : ''}</span>
      <span className="kiosk-goal-bar" aria-hidden><span style={{ width: `${pct}%` }} /></span>
      <span className="kiosk-goal-n">
        {goal.reached ? t('board.familyGoalReached') : fill(t('board.familyGoalProgress'), { total: goal.total, target: goal.target })}
      </span>
    </div>
  );
}

/**
 * The top of a layout: the time and date, the family goal, full screen and the lock (turning kiosk mode off).
 * `grownUps` adds a button for each grown-up without chores, so they can start a turn too (Next up).
 */
export function KioskHeader({ k, lang, onExit, grownUps, goal = true, children }: LayoutProps & { grownUps?: boolean; goal?: boolean; children?: ReactNode }) {
  const { board, t } = k;
  return (
    <header className="kq-top">
      <Clock lang={lang} timeZone={board.timeZone} date />
      {goal && board.familyGoal && <GoalBar goal={board.familyGoal} t={t} />}
      {children}
      {grownUps && k.grownUps.map((p) => (
        <button key={p.id} type="button" className="kiosk-grownup" onClick={() => k.begin(p)} aria-label={fill(t('kiosk.turnFor'), { name: p.displayName })}>
          <Avatar person={p} size={32} />
          {p.displayName}
        </button>
      ))}
      <span className="kq-top-end">
        <FullScreenButton t={t} />
        <button type="button" className="kiosk-icon-btn" onClick={onExit} aria-label={t('kiosk.exit')} title={t('kiosk.exit')}>
          <LockIcon />
        </button>
      </span>
    </header>
  );
}

/** A chore's picture in its room's colour */
export function ChoreTile({ chore, size = 34, icon = 20 }: { chore: { iconKey: string | null; roomColor?: string | null; roomAccent?: string | null }; size?: number; icon?: number }) {
  const room = chore.roomColor ? { backgroundColor: chore.roomColor, borderColor: chore.roomAccent ? `${chore.roomAccent}44` : chore.roomColor } : {};
  return (
    <span className="chore-tile kq-tile" aria-hidden style={{ width: size, height: size, borderRadius: Math.round(size * 0.28), ...room }}>
      <TaskIcon iconKey={chore.iconKey} size={icon} />
    </span>
  );
}

export function Ring({ open, done, t, size }: { open: number; done: number; t: T; size?: 'big' }) {
  const total = open + done;
  if (total === 0) return null;
  return <DoneRing className={`kq-ring${size === 'big' ? ' big' : ''}`} done={done} total={total} ofLabel={fill(t('today.ringOf'), { n: total })} />;
}

/**
 * A person's chores to tick: rows, or big picture tiles in kid mode. The ones still to do come first (a tap ticks
 * one), then today's ✓ (a tap takes it back, which is a parent's).
 */
export function ChoreTicks({ open, done, kid, onTick, onUntick, t, taskName, empty, noLate }: {
  open: KioskChore[]; done: KioskDone[]; kid?: boolean; onTick: (c: KioskChore) => void; onUntick?: (d: KioskDone) => void;
  t: T; taskName: TaskName; empty?: string;
  /** Under an "Overdue" heading already: no "58d late" on every row */
  noLate?: boolean;
}) {
  if (open.length + done.length === 0) return <p className="kq-empty">{empty ?? t('kiosk.nothingToday')}</p>;
  const name = (c: { name: string; translationKey: string | null }) => taskName(c.name, c.translationKey);
  const late = (c: KioskChore) => !noLate && c.overdueDays > 0 && <span className="kq-late">{fill(t('kiosk.late'), { n: c.overdueDays })}</span>;
  if (kid) {
    return (
      <div className="kq-tiles">
        {open.map((c) => (
          <button key={c.id} type="button" className="kq-tile-btn" onClick={() => onTick(c)} aria-label={fill(t('kiosk.markDone'), { chore: name(c) })}>
            <ChoreTile chore={c} size={76} icon={44} />
            <span className="kq-tile-name">{name(c)}</span>
            {late(c)}
          </button>
        ))}
        {done.map((d) => (
          <button key={`d${d.completionId}`} type="button" className={`kq-tile-btn done${d.pending ? ' waiting' : ''}`} disabled={!onUntick} onClick={() => onUntick?.(d)}
            aria-label={fill(t(d.pending ? 'kiosk.waitingLabel' : 'kiosk.doneLabel'), { chore: name(d) })}>
            <ChoreTile chore={d} size={76} icon={44} />
            <span className="kq-tile-name">{name(d)}</span>
            <span className="kq-check" aria-hidden>{d.pending ? '⏳' : '✓'}</span>
          </button>
        ))}
      </div>
    );
  }
  return (
    <ul className="kq-ticks">
      {open.map((c) => (
        <li key={c.id}>
          <button type="button" className="kq-tick-row" onClick={() => onTick(c)} aria-label={fill(t('kiosk.markDone'), { chore: name(c) })}>
            <span className="kq-box" aria-hidden />
            <ChoreTile chore={c} />
            <span className="kq-tick-name">{name(c)}</span>
            {late(c)}
          </button>
        </li>
      ))}
      {done.map((d) => (
        <li key={`d${d.completionId}`}>
          <button type="button" className={`kq-tick-row done${d.pending ? ' waiting' : ''}`} disabled={!onUntick} onClick={() => onUntick?.(d)}
            aria-label={fill(t(d.pending ? 'kiosk.waitingLabel' : 'kiosk.doneLabel'), { chore: name(d) })}>
            <span className="kq-box" aria-hidden>{d.pending ? '⏳' : '✓'}</span>
            <ChoreTile chore={d} />
            <span className="kq-tick-name">{name(d)}</span>
            {d.pending && <span className="kq-waiting">{t('kiosk.waiting')}</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * A long list made short to read: small headings (Overdue, Today and Done today for a person; rooms for up for
 * grabs), only the first few chores, and "Show N more" for the rest. Orders within a heading are kept.
 */
export function GroupedTicks({ open, done = [], by, first = 6, kid, onTick, onUntick, t, taskName }: {
  open: KioskChore[]; done?: KioskDone[]; by: 'due' | 'room'; first?: number; kid?: boolean;
  onTick: (c: KioskChore) => void; onUntick?: (d: KioskDone) => void; t: T; taskName: TaskName;
}) {
  const [all, setAll] = useState(false);
  if (open.length + done.length === 0) return <p className="kq-empty">{t('kiosk.nothingToday')}</p>;
  type Group = { key: string; title: string; open: KioskChore[]; done: KioskDone[] };
  let groups: Group[];
  if (by === 'due') {
    groups = [
      { key: 'late', title: t('today.overdue'), open: open.filter((c) => c.overdueDays > 0), done: [] },
      { key: 'today', title: t('today.today'), open: open.filter((c) => c.overdueDays <= 0), done: [] },
      { key: 'done', title: t('kiosk.doneToday'), open: [], done },
    ];
  } else {
    const rooms = new Map<string, KioskChore[]>();
    for (const c of open) rooms.set(c.roomName, [...(rooms.get(c.roomName) ?? []), c]);
    groups = [...rooms].map(([room, list]) => ({ key: `r:${room}`, title: room, open: list, done: [] }));
  }
  // The first few chores across the headings, in order
  let budget = all ? Infinity : first;
  const shown = groups.map((g) => {
    const o = g.open.slice(0, budget); budget -= o.length;
    const d = g.done.slice(0, budget); budget -= d.length;
    return { ...g, open: o, done: d };
  }).filter((g) => g.open.length + g.done.length > 0);
  const hidden = open.length + done.length - shown.reduce((n, g) => n + g.open.length + g.done.length, 0);
  return (
    <div className="kq-groups">
      {shown.map((g) => (
        <section key={g.key} className={`kq-group${g.key === 'late' ? ' late' : ''}`}>
          <h3 className="kq-group-title">{g.title}</h3>
          <ChoreTicks open={g.open} done={g.done} kid={kid} t={t} taskName={taskName} onTick={onTick} onUntick={onUntick} noLate={g.key === 'late'} />
        </section>
      ))}
      {hidden > 0 && (
        <button type="button" className="tq-btn tq-btn-secondary kq-more" onClick={() => setAll(true)}>
          {t('common.showMore').replace('{n}', String(hidden))}
        </button>
      )}
    </div>
  );
}

/** A bottom sheet: it slides up from the bottom of the screen, where a hand reaches on a counter */
export function Sheet({ label, onClose, children, className = '' }: { label: string; onClose: () => void; children: ReactNode; className?: string }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div role="dialog" aria-modal aria-label={label} className="tq-modal-overlay kq-sheet-back" onClick={onClose}>
      <div className={`kq-sheet ${className}`.trim()} onClick={(e) => e.stopPropagation()}>{children}</div>
    </div>
  );
}

/** Four digits, checked as soon as the fourth is in; a keyboard's digits work too. `rows`: two rows of keys. */
function PinPad({ person, rows, t, onToken, onCancel }: {
  person: KioskPerson; rows?: boolean; t: T; onToken: (person: KioskPerson, token: string) => void; onCancel: () => void;
}) {
  const [pin, setPin] = useState('');
  const [message, setMessage] = useState<string | null>(person.hasPin ? null : t('kiosk.noPin'));
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState(0);

  const send = (full: string) => {
    setBusy(true);
    kioskFetch<{ token: string }>('/switch', { method: 'POST', body: JSON.stringify({ userId: person.id, pin: full }) })
      .then((r) => onToken(person, r.token))
      .catch((e: unknown) => {
        const body = e instanceof KioskError ? e.body : {};
        setPin('');
        setBusy(false);
        setWrong((w) => w + 1);
        if (body.code === 'wrong-pin') setMessage(fill(t('kiosk.wrongPin'), { n: String(body.triesLeft) }));
        else if (body.code === 'pin-locked') {
          const minutes = Math.max(1, Math.ceil((new Date(String(body.until)).getTime() - Date.now()) / 60_000));
          setMessage(fill(t('kiosk.pinLocked'), { n: minutes }));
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
  const back = () => { if (!busy) setPin((p) => p.slice(0, -1)); };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!person.hasPin) return;
      // Typing in the search box is not a PIN
      if (e.target instanceof HTMLInputElement) return;
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const keys = rows ? ['1', '2', '3', '4', '5', '⌫', '6', '7', '8', '9', '0', '✕'] : ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫'];
  return (
    <div className={`kq-pin${rows ? ' rows' : ''}`}>
      <div key={wrong} className={`kiosk-dots${wrong ? ' shake' : ''}`} aria-hidden>
        {[0, 1, 2, 3].map((i) => <span key={i} className={i < pin.length ? 'on' : undefined} />)}
      </div>
      {message && <div role="alert" className="kiosk-pin-message">{message}</div>}
      {person.hasPin && (
        <div className="kq-keys">
          {keys.map((key, i) => key === '' ? <span key={i} /> : (
            <button key={i} type="button" disabled={busy && key !== '✕'} className={`tq-btn tq-btn-secondary kq-key${key === '✕' ? ' cancel' : key === '⌫' ? ' back' : key === '0' ? ' zero' : ''}`}
              aria-label={key === '⌫' ? t('kiosk.backspace') : key === '✕' ? t('common.cancel') : key}
              onClick={() => (key === '⌫' ? back() : key === '✕' ? onCancel() : press(key))}>
              {key}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Whose PIN it is and what for (a chore, beside the keys), then the keys. "A parent can do it" swaps in a
 * parent's PIN, which ticks the chore for its owner (who still gets the coins).
 */
export function PinAskView({ k, rows }: { k: Kiosk; rows?: boolean }) {
  const ask = k.ask!;
  const { t } = k;
  const [person, setPerson] = useState<KioskPerson | null>(ask.person);
  const owner = ask.owner;
  const title = !person ? t('kiosk.whichParent')
    : owner && owner.id !== person.id ? fill(t('kiosk.pinForOther'), { name: person.displayName, other: owner.displayName })
      : fill(t('kiosk.pinFor'), { name: person.displayName });
  const what = ask.chore ? k.choreName(ask.chore) : ask.what;
  const toParent = person && ask.parentOk && person.role !== 'admin' && k.parents.length > 0
    ? () => setPerson(k.parents.length === 1 ? k.parents[0] : null) : null;
  return (
    <div className={`kq-ask${rows ? ' rows' : ''}`}>
      <div className="kq-ask-what">
        {person && <Avatar person={person} size={rows ? 48 : 64} />}
        <strong className="kq-ask-title">{title}</strong>
        {what && (
          <span className="kq-ask-chore">
            {ask.chore && <ChoreTile chore={ask.chore} size={30} icon={18} />}
            {what}
          </span>
        )}
        {toParent && <button type="button" className="kq-link" onClick={toParent}>{t('kiosk.parentCanDo')}</button>}
      </div>
      {person ? (
        <PinPad key={person.id} person={person} rows={rows} t={t} onToken={k.onPin} onCancel={k.cancelPin} />
      ) : (
        <div className="kq-who">
          {k.parents.map((p) => (
            <button key={p.id} type="button" className="kq-face-btn" onClick={() => setPerson(p)}>
              <Avatar person={p} size={56} />
              <span>{p.displayName}</span>
            </button>
          ))}
        </div>
      )}
      {(!rows || !person || !person.hasPin) && (
        <button type="button" className="tq-btn tq-btn-secondary kq-cancel" onClick={k.cancelPin}>{t('common.cancel')}</button>
      )}
    </div>
  );
}

/** The PIN, in a sheet from the bottom */
export function PinSheet({ k }: { k: Kiosk }) {
  if (!k.ask) return null;
  return (
    <Sheet label={k.ask.person ? fill(k.t('kiosk.pinFor'), { name: k.ask.person.displayName }) : k.t('kiosk.whichParent')} onClose={k.cancelPin} className="kq-pin-sheet">
      <PinAskView key={k.ask.id} k={k} />
    </Sheet>
  );
}

/** Who's doing a chore anyone can do */
export function WhoSheet({ k }: { k: Kiosk }) {
  const { who, t } = k;
  if (!who) return null;
  return (
    <Sheet label={who.title} onClose={k.closeWho}>
      <strong className="kq-sheet-title">{who.title}</strong>
      <div className="kq-who">
        {who.people.map((p) => (
          <button key={p.id} type="button" className="kq-face-btn" onClick={() => { k.closeWho(); who.then(p); }}>
            <Avatar person={p} size={64} />
            <span>{p.displayName}</span>
          </button>
        ))}
      </div>
      <button type="button" className="tq-btn tq-btn-secondary kq-cancel" onClick={k.closeWho}>{t('common.cancel')}</button>
    </Sheet>
  );
}

export function Toast({ k }: { k: Kiosk }) {
  return <div role="status" className="kq-toast-spot">{k.toast && <span key={k.toast.id} className="kq-toast">{k.toast.text}</span>}</div>;
}

/** Whose turn it is, a countdown near the end, Rewards & more (their own pages in the app) and Done */
export function TurnBar({ k }: { k: Kiosk }) {
  const { live, t } = k;
  if (!live) return null;
  const name = live.person.displayName;
  return (
    <div className="kq-turn" role="region" aria-label={fill(t('kiosk.turnOf'), { name })}>
      <Avatar person={live.person} size={36} />
      <span className="kq-turn-text">{fill(t(live.parent ? 'kiosk.parentTurn' : 'kiosk.turnOf'), { name })}</span>
      {k.left <= WARN_MS && <span className="kq-turn-left" aria-live="polite">{fill(t('kiosk.endsIn'), { n: Math.max(0, Math.ceil(k.left / 1000)) })}</span>}
      <button type="button" className="tq-btn kq-turn-more" onClick={() => k.app(live.person)}>{t('kiosk.rewardsMore')}</button>
      <button type="button" className="tq-btn kq-turn-done" onClick={k.end}>{t('kiosk.done')}</button>
    </div>
  );
}
