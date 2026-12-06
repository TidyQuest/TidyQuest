import bcrypt from 'bcryptjs';
import db from '../database';
import { localDateStr } from './dateHelpers';
import { notifyPeople } from './notify';
import { tr } from './i18n';

/**
 * Kiosk PINs (NEW-36). A PIN is only ever checked on a kiosk tablet, together with that tablet's own token
 * (routes/kiosk.ts), so it can't sign anyone in anywhere else. Wrong tries count per person per tablet.
 */

export const PIN_PATTERN = /^\d{4}$/;
export const PIN_TRIES = 5;
export const PIN_LOCK_MINUTES = 15;
/** The lock that turns a person's PIN off on that tablet, in one day, until a parent sets it again */
export const PIN_LOCKS_PER_DAY = 3;

export function setPin(userId: number, pin: string | null): void {
  db.prepare('UPDATE users SET pinHash = ? WHERE id = ?').run(pin === null ? null : bcrypt.hashSync(pin, 10), userId);
  // A new PIN (or none) starts clean on every tablet
  db.prepare('DELETE FROM kiosk_pin_locks WHERE userId = ?').run(userId);
}

export type PinCheck =
  | { ok: true }
  | { ok: false; code: 'no-pin' | 'pin-off' }
  | { ok: false; code: 'pin-locked'; until: string }
  | { ok: false; code: 'wrong-pin'; triesLeft: number };

type LockRow = { failures: number; lockedUntil: string | null; lockDay: string | null; locksToday: number; blocked: number };

/** Checks a PIN typed on a kiosk tablet, counting wrong tries and telling the parents about a lock. */
export function checkPin(deviceId: number, user: { id: number; displayName: string; pinHash: string | null }, pin: unknown, now: Date = new Date()): PinCheck {
  const row = db.prepare('SELECT failures, lockedUntil, lockDay, locksToday, blocked FROM kiosk_pin_locks WHERE deviceId = ? AND userId = ?')
    .get(deviceId, user.id) as LockRow | undefined;
  if (row?.blocked) return { ok: false, code: 'pin-off' };
  if (row?.lockedUntil && new Date(row.lockedUntil) > now) return { ok: false, code: 'pin-locked', until: row.lockedUntil };
  if (!user.pinHash) return { ok: false, code: 'no-pin' };
  if (typeof pin === 'string' && PIN_PATTERN.test(pin) && bcrypt.compareSync(pin, user.pinHash)) {
    if (row) db.prepare('UPDATE kiosk_pin_locks SET failures = 0 WHERE deviceId = ? AND userId = ?').run(deviceId, user.id);
    return { ok: true };
  }
  const failures = (row?.failures ?? 0) + 1;
  if (failures < PIN_TRIES) {
    db.prepare(`INSERT INTO kiosk_pin_locks (deviceId, userId, failures) VALUES (?, ?, ?)
      ON CONFLICT(deviceId, userId) DO UPDATE SET failures = excluded.failures`).run(deviceId, user.id, failures);
    return { ok: false, code: 'wrong-pin', triesLeft: PIN_TRIES - failures };
  }
  // Too many: lock this person on this tablet, and the third lock in a day turns their PIN off here
  const today = localDateStr(now);
  const locksToday = row?.lockDay === today ? row.locksToday + 1 : 1;
  const blocked = locksToday >= PIN_LOCKS_PER_DAY ? 1 : 0;
  const until = new Date(now.getTime() + PIN_LOCK_MINUTES * 60 * 1000).toISOString();
  db.prepare(`INSERT INTO kiosk_pin_locks (deviceId, userId, failures, lockedUntil, lockDay, locksToday, blocked) VALUES (?, ?, 0, ?, ?, ?, ?)
    ON CONFLICT(deviceId, userId) DO UPDATE SET failures = 0, lockedUntil = excluded.lockedUntil, lockDay = excluded.lockDay,
      locksToday = excluded.locksToday, blocked = excluded.blocked`).run(deviceId, user.id, until, today, locksToday, blocked);
  const device = (db.prepare('SELECT name FROM kiosk_devices WHERE id = ?').get(deviceId) as { name: string } | undefined)?.name ?? '';
  const key = blocked ? 'notify.kioskPinOff' : 'notify.kioskPinLocked';
  void notifyPeople('parents', 'kiosk', (lang) => tr(lang, key, { name: user.displayName, device, minutes: PIN_LOCK_MINUTES }),
    { now, dedupeKey: `kiosk-lock:${deviceId}:${user.id}:${until}` });
  return blocked ? { ok: false, code: 'pin-off' } : { ok: false, code: 'pin-locked', until };
}
