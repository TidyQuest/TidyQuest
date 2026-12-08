import { useSyncExternalStore } from 'react';
import { fill } from '../../utils/kiosk';
import type { T } from './useKiosk';

/** Small helpers the kiosk layouts share (NEW-36) */

const PORTRAIT = '(orientation: portrait)';
const subscribePortrait = (cb: () => void) => {
  const m = window.matchMedia(PORTRAIT);
  m.addEventListener('change', cb);
  return () => m.removeEventListener('change', cb);
};
/** A tablet standing up (or a phone) */
export const usePortrait = () => useSyncExternalStore(subscribePortrait, () => window.matchMedia(PORTRAIT).matches, () => false);

/** Formats in the board's time zone (the family's, not the tablet's); a zone the browser doesn't know falls back */
export function formatIn(ms: number, lang: string, timeZone: string, opts: Intl.DateTimeFormatOptions): string {
  try { return new Intl.DateTimeFormat(lang, { ...opts, timeZone }).format(ms); } catch { return new Intl.DateTimeFormat(lang, opts).format(ms); }
}

/** "3 left", "All done" or "Nothing today" */
export function leftText(t: T, open: number, done: number): string {
  if (open > 0) return fill(t('kiosk.left'), { n: open });
  return done > 0 ? t('kiosk.allDoneShort') : t('kiosk.nothingShort');
}
