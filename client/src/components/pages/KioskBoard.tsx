import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from '../../hooks/useTranslation';
import { SeasonParticles, SeasonStrip } from '../shared/SeasonalDecor';
import type { Season } from '../../utils/seasons';
import {
  inWindow, kioskFetch, KioskError, kioskStyleOf, leaveKiosk,
  type KioskBoard as Board, type KioskLayout, type KioskStyle,
} from '../../utils/kiosk';
import { useKiosk, type T, type TaskName } from '../kiosk/useKiosk';
import { Clock, Toast, WhoSheet, type LayoutProps } from '../kiosk/KioskParts';
import { formatIn } from '../kiosk/kioskHelpers';
import { KioskNext } from '../kiosk/KioskNext';
import { KioskGlance } from '../kiosk/KioskGlance';
import { KioskFaces } from '../kiosk/KioskFaces';
import { KioskFamily } from '../kiosk/KioskFamily';

/**
 * The kiosk tablet's family screen (NEW-36). It shows the family's day in the layout a parent picked for this
 * tablet (Settings → Kiosk mode; components/kiosk), refreshes every half minute, keeps the screen on, and dims
 * to a faint clock in the family's quiet hours. A PIN gives a short turn on the board itself; Rewards & more opens
 * that person's own pages (the normal app, limited by the server). On a tablet it fits the screen; on a phone it
 * scrolls.
 */
const REFRESH_MS = 30_000;
/** A tap during quiet hours lights the screen up for this long */
const WAKE_MS = 2 * 60_000;

const LAYOUTS: Record<KioskLayout, (props: LayoutProps) => React.ReactElement> = {
  next: KioskNext, glance: KioskGlance, faces: KioskFaces, family: KioskFamily,
};

type WakeLock = { release: () => Promise<void> };

export default function KioskBoard({ onStyle, season }: { onStyle: (style: KioskStyle) => void; season: Season | null }) {
  const [board, setBoard] = useState<Board | null>(null);
  const [problem, setProblem] = useState<'off' | 'offline' | null>(null);
  const [exiting, setExiting] = useState(false);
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
    const timer = setInterval(() => { void load(); }, REFRESH_MS);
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
  return <KioskScreen board={board} reload={load} lang={lang} t={t} taskName={taskName} season={season} />;
}

function KioskScreen({ board, reload, lang, t, taskName, season }: {
  board: Board; reload: () => void; lang: string; t: T; taskName: TaskName; season: Season | null;
}) {
  const k = useKiosk(board, reload, t, taskName);
  const [exiting, setExiting] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [awakeUntil, setAwakeUntil] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), REFRESH_MS);
    return () => clearInterval(timer);
  }, []);
  const minuteNow = useMemo(() => {
    const [h, m] = formatIn(now, 'en-GB', board.timeZone, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
  }, [board.timeZone, now]);
  const dim = inWindow(board.quietHours.start, board.quietHours.end, minuteNow) && now > awakeUntil && !k.live && !k.ask;
  const Layout = LAYOUTS[board.layout] ?? KioskFamily;

  return (
    <div className={`kiosk kq kq-is-${board.layout}`} onPointerDownCapture={k.touch} onKeyDownCapture={k.touch}>
      {season && <SeasonStrip season={season} previewing={false} language={lang} />}
      <Layout k={k} lang={lang} onExit={() => setExiting(true)} />
      <WhoSheet k={k} />
      <Toast k={k} />
      {season && !dim && <SeasonParticles season={season} />}
      {/* Quiet hours: the screen dims to a faint clock; a tap lights it up for a while */}
      {dim && (
        <div className="kiosk-dim" onClick={() => { setNow(Date.now()); setAwakeUntil(Date.now() + WAKE_MS); }} aria-hidden>
          <Clock lang={lang} timeZone={board.timeZone} />
        </div>
      )}
      {exiting && <ExitModal t={t} onClose={() => setExiting(false)} />}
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
