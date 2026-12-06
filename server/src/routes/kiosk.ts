import { Router, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import db from '../database';
import {
  AuthRequest, authMiddleware, kioskTurnToken, KIOSK_TURN_MINUTES, setKioskFilesCookie, shutOutCode, signKioskToken, verifyKioskToken,
} from '../middleware/auth';
import { isHosted, runInFamily } from '../hosted/context';
import { openFamily } from '../hosted/families';
import { familyConsented } from '../hosted/legal';
import { isFeatureOn } from '../utils/features';
import { isHidePrivateRoomsEnabled } from '../utils/adminHelpers';
import { familyGoal } from '../utils/board';
import { dashboardFor } from './dashboard';
import { checkPin, PIN_PATTERN, setPin } from '../utils/kiosk';
import { addFailure, clearFailures, failuresOf } from '../utils/throttle';
import { clientIp, sendLogin } from './auth';

/**
 * Kiosk mode (NEW-36): one tablet the whole family shares. A parent turns it on for the tablet they're signed in on;
 * the tablet then keeps a kiosk token instead of the parent's login. With it the tablet shows the family board and
 * lets someone tap their picture and type their PIN for a short turn (middleware/auth.ts limits what a turn can do).
 */
const router = Router();

interface KioskRequest extends AuthRequest {
  kiosk?: { id: number; name: string; createdBy: number | null };
}

const isAdmin = (userId: number | undefined) =>
  (db.prepare('SELECT role FROM users WHERE id = ?').get(userId) as { role: string } | undefined)?.role === 'admin';

const kioskOff = (res: Response) => res.status(403).json({ error: 'Kiosk mode is turned off', code: 'kiosk-off' });

/** The tablet's own token (not a person's): finds the family and the kiosk, or answers "signed out". */
function kioskMiddleware(req: KioskRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  const payload = header?.startsWith('Bearer ') ? verifyKioskToken(header.slice(7)) : null;
  if (!payload) return res.status(401).json({ error: 'Not a kiosk', code: 'not-kiosk' });
  const go = () => {
    const kiosk = db.prepare('SELECT id, name, createdBy FROM kiosk_devices WHERE id = ?').get(payload.kd) as KioskRequest['kiosk'];
    if (!kiosk) return res.status(401).json({ error: 'Not a kiosk', code: 'not-kiosk' });
    req.kiosk = kiosk;
    next();
  };
  if (!isHosted()) return go();
  const family = openFamily(payload.fid);
  if (!family) return res.status(401).json({ error: 'Not a kiosk', code: 'not-kiosk' });
  req.familyId = family.familyId;
  runInFamily(family, () => {
    if (shutOutCode(family.familyId)) return res.status(403).json({ error: 'This family is paused', code: shutOutCode(family.familyId) });
    go();
  });
}

// ---- Set up and manage tablets (a parent, signed in on their own device or the tablet) ----

router.get('/devices', authMiddleware, (req: AuthRequest, res: Response) => {
  if (!isAdmin(req.userId)) return res.status(403).json({ error: 'Admin only' });
  res.json(db.prepare('SELECT id, name, createdAt, lastUsedAt FROM kiosk_devices ORDER BY createdAt').all());
});

/** Turns this device into a kiosk: the app swaps the parent's login for the kiosk token it gets back. */
router.post('/devices', authMiddleware, (req: AuthRequest, res: Response) => {
  if (!isAdmin(req.userId)) return res.status(403).json({ error: 'Admin only' });
  if (!isFeatureOn('kiosk')) return kioskOff(res);
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 40) : '';
  if (!name) return res.status(400).json({ error: 'name is required' });
  const id = Number(db.prepare('INSERT INTO kiosk_devices (name, createdBy) VALUES (?, ?)').run(name, req.userId).lastInsertRowid);
  setKioskFilesCookie(res, id);
  res.status(201).json({ token: signKioskToken(id), device: { id, name } });
});

/** Removing a tablet ends it as a kiosk, and every turn on it, straight away. */
router.delete('/devices/:id', authMiddleware, (req: AuthRequest, res: Response) => {
  if (!isAdmin(req.userId)) return res.status(403).json({ error: 'Admin only' });
  const out = db.prepare('DELETE FROM kiosk_devices WHERE id = ?').run(Number(req.params.id));
  if (out.changes === 0) return res.status(404).json({ error: 'Not found' });
  res.json({ success: true });
});

// ---- PINs: a parent sets anyone's, anyone who can sign in sets their own ----

function pinTarget(req: AuthRequest, res: Response): number | null {
  const target = Number(req.params.userId);
  if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(target)) {
    res.status(404).json({ error: 'User not found' });
    return null;
  }
  if (target !== req.userId && !isAdmin(req.userId)) {
    res.status(403).json({ error: 'Admin only' });
    return null;
  }
  return target;
}

router.put('/pin/:userId', authMiddleware, (req: AuthRequest, res: Response) => {
  const target = pinTarget(req, res);
  if (target === null) return;
  const pin = req.body?.pin;
  if (typeof pin !== 'string' || !PIN_PATTERN.test(pin)) return res.status(400).json({ error: 'A PIN is 4 digits', code: 'bad-pin' });
  setPin(target, pin);
  res.json({ success: true });
});

router.delete('/pin/:userId', authMiddleware, (req: AuthRequest, res: Response) => {
  const target = pinTarget(req, res);
  if (target === null) return;
  setPin(target, null);
  res.json({ success: true });
});

// ---- The tablet itself ----

type BoardTask = {
  id: number; name: string; translationKey: string | null; iconKey: string | null; roomId: number; roomName: string; roomColor: string | null;
  roomAccent?: string | null; overdueDays?: number; effectiveAssignedUserIds: number[]; assignedToChildren: boolean; timerMinutes?: number | null; oneTime?: number;
};

/** The family board: everyone's picture, today's chores (with whose they are), what's done today, the family goal. */
router.get('/board', kioskMiddleware, (req: KioskRequest, res: Response) => {
  if (!isFeatureOn('kiosk')) return kioskOff(res);
  // Seen as a parent sees it (every room), so it's the same list for everyone
  const viewer = (db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id = ? DESC, id LIMIT 1").get(req.kiosk!.createdBy) as { id: number } | undefined)?.id;
  if (!viewer) return res.status(409).json({ error: 'No parent in this family' });
  const d = dashboardFor(viewer) as any;
  // A child's own room stays off the wall when parents hide private rooms (Settings → Family)
  const privateRooms = new Set(isHidePrivateRoomsEnabled()
    ? (db.prepare('SELECT id FROM rooms WHERE assignedUserId IS NOT NULL').all() as { id: number }[]).map((r) => r.id) : []);
  const slim = (t: BoardTask) => ({
    id: t.id, name: t.name, translationKey: t.translationKey, iconKey: t.iconKey, roomName: t.roomName, roomColor: t.roomColor,
    roomAccent: t.roomAccent ?? null, overdueDays: t.overdueDays ?? 0, assignedUserIds: t.effectiveAssignedUserIds ?? [], assignedToChildren: !!t.assignedToChildren,
    timerMinutes: t.timerMinutes ?? null,
  });
  const chores = [...d.today.overdue, ...d.today.today].filter((t: BoardTask) => !privateRooms.has(t.roomId)).map(slim);
  const people = db.prepare(`SELECT id, displayName, role, avatarColor, avatarType, avatarPreset, avatarPhotoUrl, coins, currentStreak,
      isParticipant, (pinHash IS NOT NULL) AS hasPin FROM users ORDER BY role = 'admin', displayName`).all() as any[];
  const done = (d.completedToday as any[]).filter((c) => !privateRooms.has(c.roomId)).map((c) => ({
    completionId: c.completionId, taskId: c.taskId, userId: c.userId, name: c.name, translationKey: c.translationKey, iconKey: c.iconKey, completedAt: c.completedAt,
  }));
  const goal = familyGoal();
  // The board's own language and colours: the parent who set it up (nobody is signed in on it)
  const own = db.prepare('SELECT language, theme, holidayColors FROM users WHERE id = ?').get(viewer) as
    { language: string | null; theme: string | null; holidayColors: number | null } | undefined;
  const setting = (key: string) => (db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined)?.value || null;
  db.prepare('UPDATE kiosk_devices SET lastUsedAt = ? WHERE id = ?').run(new Date().toISOString(), req.kiosk!.id);
  // The tablet's photos cookie (a turn may have been the last to set one): pictures only
  setKioskFilesCookie(res, req.kiosk!.id);
  res.json({
    dataVersion: d.dataVersion,
    device: { id: req.kiosk!.id, name: req.kiosk!.name },
    people: people.map((p) => ({ ...p, hasPin: !!p.hasPin, isParticipant: p.role !== 'admin' || !!p.isParticipant })),
    chores,
    done,
    familyGoal: goal && goal.target > 0 ? goal : null,
    quietHours: { start: setting('quietStart'), end: setting('quietEnd') },
    turnMinutes: KIOSK_TURN_MINUTES,
    gamification: setting('gamificationEnabled') !== '0',
    language: own?.language || 'en',
    theme: own?.theme || null,
    holidayColors: own?.holidayColors !== 0,
    holidaysOff: d.holidaysOff ?? [],
    features: d.features,
    look: d.look,
    strictMode: d.strictMode,
    timeZone: d.timeZone,
  });
});

/** Tap a picture, type the PIN: a short turn as that person on this tablet. */
router.post('/switch', kioskMiddleware, (req: KioskRequest, res: Response) => {
  if (!isFeatureOn('kiosk')) return kioskOff(res);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(req.body?.userId)) as any;
  if (!user) return res.status(404).json({ error: 'User not found' });
  const check = checkPin(req.kiosk!.id, user, req.body?.pin);
  if (!check.ok) {
    const status = check.code === 'wrong-pin' ? 401 : check.code === 'no-pin' ? 400 : 423;
    return res.status(status).json({ error: 'PIN not accepted', ...check });
  }
  // Hosted: members and children wait for a parent's confirmed email (NEW-34), as at sign-in
  if (isHosted() && user.role !== 'admin' && !familyConsented(req.familyId!)) {
    return res.status(403).json({ error: 'A parent needs to confirm their email first', code: 'awaiting-parent' });
  }
  if (isHosted()) openFamily(req.familyId); // now it counts as activity
  const { passwordHash: _p, pinHash: _h, tokenVersion: _v, ...safeUser } = user;
  res.json({ token: kioskTurnToken(user.id, req.kiosk!.id), user: safeUser, minutes: KIOSK_TURN_MINUTES });
});

/**
 * Turn kiosk mode off on this tablet (also the way to Settings): a parent's password. The tablet stops being a
 * kiosk and the parent whose password it is gets signed in on it, as after a normal login.
 */
router.post('/exit', kioskMiddleware, (req: KioskRequest, res: Response) => {
  const key = `kiosk-exit:${req.familyId ?? ''}:${req.kiosk!.id}`;
  const ipKey = `ip:${clientIp(req)}`;
  if (failuresOf(key) >= 10 || failuresOf(ipKey) >= 20) return res.status(429).json({ error: 'Too many tries. Please try again later.' });
  // Any parent's password will do (the tablet doesn't ask which parent): that parent is the one signed in
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const parents = db.prepare("SELECT * FROM users WHERE role = 'admin' ORDER BY id").all() as any[];
  const user = password ? parents.find((p) => p.passwordHash && bcrypt.compareSync(password, p.passwordHash)) : undefined;
  if (!user) {
    addFailure(key);
    addFailure(ipKey);
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  clearFailures(key);
  db.prepare('DELETE FROM kiosk_devices WHERE id = ?').run(req.kiosk!.id);
  sendLogin(res, user);
});

export default router;
