import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useTranslation } from '../../hooks/useTranslation';
import { UserAvatar } from '../shared/UserAvatar';
import { DoneRing } from '../shared/DoneRing';
import { SeasonParticles, SeasonStrip } from '../shared/SeasonalDecor';
import { TaskIcon } from '../icons/TaskIcons';
import { CoinIcon, FireIcon, LockIcon, UsersIcon } from '../icons/UIIcons';
import { formatCoins } from '../../utils/format';
import type { Season } from '../../utils/seasons';
import {
  choreOwners, inWindow, kioskFetch, KioskError, kioskStyleOf, leaveKiosk, startTurn,
  type KioskBoard as Board, type KioskChore, type KioskDone, type KioskPerson, type KioskStyle,
} from '../../utils/kiosk';

/**
 * The kiosk tablet's family screen (NEW-36): a card for each person with today's chores and how many are done,
 * the family goal, the date and the time. Tapping a card asks for that person's PIN and starts their turn (the
 * normal app, limited by the server). On a tablet the board fits the screen (it's on a wall: nobody scrolls it);
 * on a phone it scrolls.
 */
const REFRESH_MS = 30_000;
/** A tap during quiet hours lights the screen up for this long */
const WAKE_MS = 2 * 60_000;
/** Screens at least this big fit the board to the screen */
const TABLET = '(min-width: 600px) and (min-height: 480px)';
/** The narrowest card, the space between cards, and the shortest card worth fitting (shorter: the board scrolls) */
const MIN_CARD_W = 230;
const GAP = 12;
const MIN_CARD_H = 170;
/** Chores shown on a card when the board scrolls */
const SHOWN = 8;
/** The "and N more" line at the bottom of a fitted card (index.css .kiosk-more) */
const MORE_H = 26;

type WakeLock = { release: () => Promise<void> };
type T = (key: string) => string;
type TaskName = (name: string, key: string | null) => string;

const subscribeTablet = (cb: () => void) => {
  const m = window.matchMedia(TABLET);
  m.addEventListener('change', cb);
  return () => m.removeEventListener('change', cb);
};
const useTablet = () => useSyncExternalStore(subscribeTablet, () => window.matchMedia(TABLET).matches, () => false);

/** Columns for n cards: as many as fit at MIN_CARD_W, then evened out over the rows (6 cards in 2 rows: 3 + 3) */
function columnsFor(n: number, width: number): number {
  if (n <= 1 || width <= 0) return 1;
  const most = Math.max(1, Math.floor((width + GAP) / (MIN_CARD_W + GAP)));
  const rows = Math.ceil(n / Math.min(n, most));
  return Math.ceil(n / rows);
}

/** Formats in the board's time zone (the family's, not the tablet's); a zone the browser doesn't know falls back */
function format(ms: number, lang: string, timeZone: string, opts: Intl.DateTimeFormatOptions): string {
  try { return new Intl.DateTimeFormat(lang, { ...opts, timeZone }).format(ms); } catch { return new Intl.DateTimeFormat(lang, opts).format(ms); }
}

export default function KioskBoard({ onStyle, season }: { onStyle: (style: KioskStyle) => void; season: Season | null }) {
  const [board, setBoard] = useState<Board | null>(null);
  const [problem, setProblem] = useState<'off' | 'offline' | null>(null);
  const [pinFor, setPinFor] = useState<KioskPerson | null>(null);
  const [exiting, setExiting] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [awakeUntil, setAwakeUntil] = useState(0);
  const [space, setSpace] = useState({ w: 0, h: 0 });
  const tablet = useTablet();
  const lang = board?.language ?? navigator.language.slice(0, 2);
  const { t, taskName } = useTranslation(lang);

  const load = useCallback(() => kioskFetch<Board>('/board').then((b) => {
    setBoard(b);
    setProblem(null);
    onStyle(kioskStyleOf(b));
  }).catch((e: unknown) => {
    // Removed in Settings, or kiosk mode turned off on another device: this is a normal device again
    if (e instanceof KioskError && e.status === 401) return leaveKiosk();
    setProblem(e instanceof KioskError && e.body.code === 'kiosk-off' ? 'off' : 'offline');
  }), [onStyle]);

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

  // The grid's width and the height left for it below the top of the board (React 19: a ref can clean up)
  const gridRef = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const measure = () => {
      const next = { w: el.clientWidth, h: window.innerHeight - el.offsetTop - 16 };
      setSpace((s) => (s.w === next.w && s.h === next.h ? s : next));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener('resize', measure);
    return () => { ro.disconnect(); window.removeEventListener('resize', measure); };
  }, []);

  const minuteNow = useMemo(() => {
    if (!board) return 0;
    const [h, m] = format(now, 'en-GB', board.timeZone, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
  }, [board, now]);
  const dim = !!board && inWindow(board.quietHours.start, board.quietHours.end, minuteNow) && now > awakeUntil;

  if (!board) {
    return (
      <div className="kiosk">
        <div className="kiosk-wait">
          {problem === 'offline' ? t('kiosk.offline') : problem === 'off' ? t('kiosk.isOff') : `${t('common.loading')}…`}
        </div>
        {problem === 'off' && (
          <button type="button" className="tq-btn tq-btn-secondary" style={{ alignSelf: 'center' }} onClick={() => setExiting(true)}>{t('kiosk.exit')}</button>
        )}
        {exiting && <ExitModal t={t} onClose={() => setExiting(false)} />}
      </div>
    );
  }

  const doneIds = new Set(board.done.map((d) => d.taskId));
  const open = board.chores.filter((c) => !doneIds.has(c.id));
  const participants = board.people.filter((p) => p.isParticipant);
  // Grown-ups who don't do chores still need a way to their turn
  const grownUps = board.people.filter((p) => !p.isParticipant);
  const anyone = open.filter((c) => choreOwners(c, board.people).length === 0);
  const cards = participants.length + (anyone.length > 0 ? 1 : 0);
  const cols = columnsFor(cards, space.w);
  const rows = Math.ceil(cards / cols);
  const fit = tablet && space.w > 0 && (space.h - (rows - 1) * GAP) / rows >= MIN_CARD_H;
  const date = format(now, lang, board.timeZone, { weekday: 'long', month: 'long', day: 'numeric' });

  return (
    <div className={`kiosk${fit ? ' fit' : ''}`}>
      <header className="kiosk-top">
        <h1 className="kiosk-title">{t('kiosk.title')}</h1>
        <Clock lang={lang} timeZone={board.timeZone} />
        <FullScreenButton t={t} />
        <button type="button" className="kiosk-icon-btn" onClick={() => setExiting(true)} aria-label={t('kiosk.exit')} title={t('kiosk.exit')}>
          <LockIcon />
        </button>
      </header>
      <p className="kiosk-sub">{date} · {t('kiosk.tapYou')}</p>
      {season && <SeasonStrip season={season} previewing={false} language={lang} />}

      {(board.familyGoal || grownUps.length > 0) && (
        <div className="kiosk-strip">
          {board.familyGoal && <GoalBar goal={board.familyGoal} t={t} />}
          {grownUps.length > 0 && (
            <div className="kiosk-grownups">
              <span className="kiosk-grownups-label">{t('setup.grownUps')}</span>
              {grownUps.map((p) => (
                <button key={p.id} type="button" className="kiosk-grownup" onClick={() => setPinFor(p)} aria-label={t('kiosk.turnFor').replace('{name}', p.displayName)}>
                  <Avatar person={p} size={34} />
                  {p.displayName}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div ref={gridRef} className="kiosk-grid" style={fit ? { gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` } : undefined}>
        {participants.map((p) => (
          <PersonCard key={p.id} person={p} fit={fit} gamification={board.gamification} t={t} taskName={taskName} onTurn={() => setPinFor(p)}
            open={open.filter((c) => choreOwners(c, board.people).includes(p.id))}
            done={board.done.filter((d) => d.userId === p.id)} />
        ))}
        {anyone.length > 0 && (
          <div className="tq-card kiosk-card kiosk-card-anyone">
            <div className="kiosk-card-head">
              <span className="kiosk-anyone-icon" aria-hidden><UsersIcon /></span>
              <span className="kiosk-card-who"><span className="kiosk-card-name">{t('kiosk.anyone')}</span></span>
            </div>
            <ChoreList open={anyone} done={[]} fit={fit} t={t} taskName={taskName} />
          </div>
        )}
      </div>

      {season && !dim && <SeasonParticles season={season} />}
      {/* Quiet hours: the screen dims to a faint clock; a tap lights it up for a while */}
      {dim && (
        <div className="kiosk-dim" onClick={() => { setNow(Date.now()); setAwakeUntil(Date.now() + WAKE_MS); }} aria-hidden>
          <Clock lang={lang} timeZone={board.timeZone} />
        </div>
      )}
      {pinFor && <PinPad person={pinFor} t={t} onClose={() => setPinFor(null)} />}
      {exiting && <ExitModal t={t} onClose={() => setExiting(false)} />}
    </div>
  );
}

const Avatar = ({ person: p, size }: { person: KioskPerson; size: number }) => (
  <UserAvatar name={p.displayName} color={p.avatarColor} size={size} avatarType={p.avatarType as 'letter' | 'preset' | 'photo'} avatarPreset={p.avatarPreset} avatarPhotoUrl={p.avatarPhotoUrl} />
);

/** The time, in the family's time zone; it keeps its own tick so the board doesn't redraw for it */
function Clock({ lang, timeZone }: { lang: string; timeZone: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, []);
  return <time className="kiosk-clock">{format(now, lang, timeZone, { hour: 'numeric', minute: '2-digit' })}</time>;
}

const subscribeFullScreen = (cb: () => void) => {
  document.addEventListener('fullscreenchange', cb);
  return () => document.removeEventListener('fullscreenchange', cb);
};

/** Only where the browser can do it (not on an iPhone), and gone once the board is full screen */
function FullScreenButton({ t }: { t: T }) {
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

function GoalBar({ goal, t }: { goal: NonNullable<Board['familyGoal']>; t: T }) {
  const pct = Math.min(100, Math.round((goal.total / Math.max(1, goal.target)) * 100));
  return (
    <div className="kiosk-goal">
      <span className="kiosk-goal-label">🎯 {t('board.familyGoal')}{goal.prize ? ` · ${goal.prize}` : ''}</span>
      <span className="kiosk-goal-bar" aria-hidden><span style={{ width: `${pct}%` }} /></span>
      <span className="kiosk-goal-n">
        {goal.reached ? t('board.familyGoalReached') : t('board.familyGoalProgress').replace('{total}', String(goal.total)).replace('{target}', String(goal.target))}
      </span>
    </div>
  );
}

/** A person's card: all of it starts their turn (the header is the button, for keyboards and screen readers) */
function PersonCard({ person, open, done, fit, gamification, t, taskName, onTurn }: {
  person: KioskPerson; open: KioskChore[]; done: KioskDone[]; fit: boolean; gamification: boolean; t: T; taskName: TaskName; onTurn: () => void;
}) {
  const total = open.length + done.length;
  return (
    <div className="tq-card kiosk-card" onClick={onTurn}>
      <button type="button" className="kiosk-card-head" aria-label={t('kiosk.turnFor').replace('{name}', person.displayName)}>
        <Avatar person={person} size={48} />
        <span className="kiosk-card-who">
          <span className="kiosk-card-name">{person.displayName}</span>
          {gamification && (
            <span className="kiosk-card-stats">
              <span><CoinIcon /> {formatCoins(person.coins)}</span>
              {person.currentStreak > 0 && <span><FireIcon /> {t('common.daysShort').replace('{n}', String(person.currentStreak))}</span>}
            </span>
          )}
        </span>
        {total > 0 && <DoneRing className="kiosk-ring" done={done.length} total={total} ofLabel={t('today.ringOf').replace('{n}', String(total))} />}
      </button>
      {total === 0 && <p className="kiosk-note">{t('kiosk.nothingToday')}</p>}
      {total > 0 && open.length === 0 && <p className="kiosk-note all-done">{t('today.allDone')}</p>}
      {total > 0 && <ChoreList open={open} done={done} fit={fit} t={t} taskName={taskName} />}
    </div>
  );
}

/**
 * The chores still to do (the longest overdue first), then the ones done today. Fitted, it shows the rows its
 * space holds and "and N more"; scrolling, the first few.
 */
function ChoreList({ open, done, fit, t, taskName }: { open: KioskChore[]; done: KioskDone[]; fit: boolean; t: T; taskName: TaskName }) {
  const sorted = [...open].sort((a, b) => b.overdueDays - a.overdueDays);
  const openCount = sorted.length;
  // A new list is a new box (key below), so it's measured again
  const rowsKey = `${sorted.map((c) => c.id).join(',')}|${done.map((d) => d.completionId).join(',')}`;
  const [shown, setShown] = useState(Number.POSITIVE_INFINITY);
  // Count the rows that fit. They're all drawn and the rest only made invisible, so the count never moves them.
  const listRef = useCallback((box: HTMLDivElement | null) => {
    if (!box || !fit) return;
    const measure = () => {
      const rows = Array.from(box.querySelectorAll<HTMLElement>('[data-kiosk-row]'));
      // Exact (fractional) positions: rounded ones can let a row poke a pixel under "and N more"
      const { top, height } = box.getBoundingClientRect();
      const fitting = (limit: number) => {
        let n = 0;
        for (const r of rows) { if (r.getBoundingClientRect().bottom - top > limit) break; n++; }
        return n;
      };
      let n = fitting(height);
      if (n < openCount) n = fitting(height - MORE_H);
      setShown(n);
    };
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    if (box.firstElementChild) ro.observe(box.firstElementChild);
    return () => ro.disconnect();
  }, [fit, openCount]);

  const limit = fit ? shown : SHOWN;
  const more = Math.max(0, openCount - limit);
  const moreLine = more > 0 && <div className="kiosk-more">{t('kiosk.andMore').replace('{n}', String(more))}</div>;
  const doneRows = done.map((d, i) => (
    <div key={`d${d.completionId}`} className={`kiosk-row done${fit && openCount + i >= limit ? ' cut' : ''}`} data-kiosk-row>
      <span className="chore-tile kiosk-tile" aria-hidden><TaskIcon iconKey={d.iconKey} size={20} /></span>
      <span className="kiosk-row-name">{taskName(d.name, d.translationKey)}</span>
      <span className="kiosk-tick" aria-hidden>✓</span>
    </div>
  ));
  const openRows = (fit ? sorted : sorted.slice(0, SHOWN)).map((c, i) => (
    <div key={`o${c.id}`} className={`kiosk-row${fit && i >= limit ? ' cut' : ''}`} data-kiosk-row>
      <span className="chore-tile kiosk-tile" aria-hidden style={c.roomColor ? { backgroundColor: c.roomColor, borderColor: c.roomAccent ? `${c.roomAccent}44` : c.roomColor } : undefined}>
        <TaskIcon iconKey={c.iconKey} size={20} />
      </span>
      <span className="kiosk-row-name">{taskName(c.name, c.translationKey)}</span>
      {c.overdueDays > 0 && <span className="kiosk-late">{t('kiosk.late').replace('{n}', String(c.overdueDays))}</span>}
    </div>
  ));

  if (!fit) return <div className="kiosk-list">{openRows}{moreLine}{doneRows}</div>;
  return (
    <div key={rowsKey} ref={listRef} className="kiosk-list fit">
      <div>{openRows}{doneRows}</div>
      {moreLine}
    </div>
  );
}

function Modal({ children, onClose, label }: { children: React.ReactNode; onClose: () => void; label: string }) {
  return (
    <div role="dialog" aria-modal aria-label={label} onClick={onClose} className="tq-modal-overlay kiosk-overlay">
      <div onClick={(e) => e.stopPropagation()} className="tq-card kiosk-modal">{children}</div>
    </div>
  );
}

/** Four digits; the turn starts as soon as the fourth is right. A keyboard's digits work too. */
function PinPad({ person, t, onClose }: { person: KioskPerson; t: T; onClose: () => void }) {
  const [pin, setPin] = useState('');
  const [message, setMessage] = useState<string | null>(person.hasPin ? null : t('kiosk.noPin'));
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState(0);

  const send = (full: string) => {
    setBusy(true);
    kioskFetch<{ token: string }>('/switch', { method: 'POST', body: JSON.stringify({ userId: person.id, pin: full }) })
      .then((r) => startTurn(r.token))
      .catch((e: unknown) => {
        const body = e instanceof KioskError ? e.body : {};
        setPin('');
        setBusy(false);
        setWrong((w) => w + 1);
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
  const back = () => { if (!busy) setPin((p) => p.slice(0, -1)); };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (!person.hasPin) return;
      else if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <Modal onClose={onClose} label={t('kiosk.pinFor').replace('{name}', person.displayName)}>
      <div className="kiosk-pin">
        <Avatar person={person} size={64} />
        <strong className="kiosk-modal-title">{t('kiosk.pinFor').replace('{name}', person.displayName)}</strong>
        <div key={wrong} className={`kiosk-dots${wrong ? ' shake' : ''}`} aria-hidden>
          {[0, 1, 2, 3].map((i) => <span key={i} className={i < pin.length ? 'on' : undefined} />)}
        </div>
        {message && <div role="alert" className="kiosk-pin-message">{message}</div>}
        {person.hasPin && (
          <div className="kiosk-keys">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫'].map((k, i) => k === '' ? <span key={i} /> : (
              <button key={i} type="button" disabled={busy} className="tq-btn tq-btn-secondary kiosk-key"
                aria-label={k === '⌫' ? t('kiosk.backspace') : k} onClick={() => (k === '⌫' ? back() : press(k))}>
                {k}
              </button>
            ))}
          </div>
        )}
        <button type="button" className="tq-btn tq-btn-secondary" onClick={onClose}>{t('common.cancel')}</button>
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
      <form onSubmit={submit} className="kiosk-exit">
        <strong className="kiosk-modal-title">{t('kiosk.exit')}</strong>
        <p>{t('kiosk.exitText')}</p>
        <input type="password" className="tq-input" autoComplete="current-password" value={password} autoFocus
          onChange={(e) => { setPassword(e.target.value); setError(false); }}
          placeholder={t('kiosk.parentPassword')} aria-label={t('kiosk.parentPassword')} />
        {error && <div role="alert" className="kiosk-exit-error">{t('kiosk.exitFailed')}</div>}
        <div className="kiosk-exit-buttons">
          <button type="button" className="tq-btn tq-btn-secondary" onClick={onClose}>{t('common.cancel')}</button>
          <button type="submit" className="tq-btn tq-btn-primary" disabled={!password}>{t('kiosk.exitButton')}</button>
        </div>
      </form>
    </Modal>
  );
}
