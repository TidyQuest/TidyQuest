import { useEffect, useState } from 'react';
import { useTranslation } from '../../hooks/useTranslation';
import { endTurn, KIOSK_BLOCKED_EVENT } from '../../utils/kiosk';

/** Back to the family board after this long without a tap (NEW-36) */
const IDLE_MS = 60_000;
/** The countdown shows for the last few seconds */
const WARN_MS = 15_000;

/**
 * The pill over the app during someone's turn on the kiosk tablet: whose turn it is, Done (back to the family
 * board), and a countdown before it ends by itself. Also says so when the turn tries something the tablet can't do.
 */
export function KioskTurnBar({ name, language }: { name: string; language?: string }) {
  const { t } = useTranslation(language);
  const [lastTap, setLastTap] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  const [blocked, setBlocked] = useState(false);

  // Room under the page for the pill (index.css: html[data-kiosk-turn])
  useEffect(() => {
    document.documentElement.setAttribute('data-kiosk-turn', '');
    return () => document.documentElement.removeAttribute('data-kiosk-turn');
  }, []);

  useEffect(() => {
    const tap = () => setLastTap(Date.now());
    const events = ['pointerdown', 'keydown', 'scroll', 'touchstart'] as const;
    for (const e of events) window.addEventListener(e, tap, { passive: true, capture: true });
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      for (const e of events) window.removeEventListener(e, tap, { capture: true });
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    let hide: ReturnType<typeof setTimeout> | undefined;
    const show = () => {
      setBlocked(true);
      clearTimeout(hide);
      hide = setTimeout(() => setBlocked(false), 5000);
    };
    window.addEventListener(KIOSK_BLOCKED_EVENT, show);
    return () => {
      window.removeEventListener(KIOSK_BLOCKED_EVENT, show);
      clearTimeout(hide);
    };
  }, []);

  const left = IDLE_MS - (now - lastTap);
  useEffect(() => {
    if (left <= 0) endTurn();
  }, [left]);

  return (
    <>
      <div role="region" aria-label={t('kiosk.turnOf').replace('{name}', name)} className="kiosk-turn-bar"
        style={{ position: 'fixed', left: '50%', transform: 'translateX(-50%)', display: 'flex', alignItems: 'center', gap: 10, padding: '8px 8px 8px 16px', borderRadius: 999, maxWidth: 'calc(100vw - 32px)', boxSizing: 'border-box', background: 'var(--warm-accent)', color: '#fff', fontWeight: 800, boxShadow: '0 6px 20px rgba(0,0,0,0.25)' }}>
        <span aria-hidden>🖥️</span>
        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t('kiosk.turnOf').replace('{name}', name)}</span>
        {left <= WARN_MS && <span aria-live="polite" style={{ fontSize: 13, opacity: 0.9 }}>{t('kiosk.endsIn').replace('{n}', String(Math.max(0, Math.ceil(left / 1000))))}</span>}
        <button type="button" onClick={endTurn}
          style={{ padding: '6px 16px', borderRadius: 10, border: 'none', background: '#fff', color: 'var(--warm-accent)', fontWeight: 800, fontSize: 14, cursor: 'pointer', fontFamily: 'inherit' }}>
          {t('kiosk.done')}
        </button>
      </div>
      {blocked && (
        <div role="alert" style={{ position: 'fixed', left: 16, right: 16, bottom: 'calc(140px + env(safe-area-inset-bottom, 0px))', zIndex: 1000, maxWidth: 420, margin: '0 auto', padding: '12px 16px', borderRadius: 14, background: 'var(--warm-text)', color: 'var(--warm-bg)', fontWeight: 700, fontSize: 14, textAlign: 'center' }}>
          {t('kiosk.notHere')}
        </div>
      )}
    </>
  );
}
