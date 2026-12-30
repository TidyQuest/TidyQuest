import { Router, Response } from 'express';
import { FOCUS_MODES } from '../utils/focus';
import { readHomeLayout } from '../utils/homeLayout';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import db from '../database';
import { AuthRequest, authMiddleware, loginToken, revokeTokens } from '../middleware/auth';
import { TOO_MANY_TRIES, checkOwnPassword, minPassword, shortPassword } from '../utils/passwords';
import { DEFAULT_COINS_BY_EFFORT, normalizeCoinsByEffortConfig } from '../utils/health';
import { notifyCoinsAdjusted } from '../utils/notifyMessages';
import { NOTIFICATION_KINDS, NotificationTypeSettings, sendTelegramMessageDetailed, sendNtfyMessageDetailed } from '../utils/notifications';
import { pushOn } from '../utils/push';
import { ensureAdmin, getCoinsByEffortConfig, getGlobalVacation, isHidePrivateRoomsEnabled, isStrictModeEnabled } from '../utils/adminHelpers';
import { endDueVacations, endFamilyVacation, endPersonVacation } from '../utils/vacation';
import { isRealDay } from '../utils/schedule';
import { realignWeeklyGoals, syncPrimaryGoal } from '../utils/goals';
import { UNLOCKABLE_THEMES, canUse } from '../utils/unlocks';
import { currentLocalWeek, weekStartDay } from '../utils/periods';
import { canonicalZone, familyZone } from '../utils/clock';
import { LOCALES, tr } from '../utils/i18n';
import { releaseRewardsOf } from '../utils/rewardRules';
import { isHosted } from '../hosted/context';
import { removeAccount } from '../hosted/accounts';
import { fileUrl, oneFile, removeFile, uploadDir } from '../hosted/files';
import { NTFY_ONLY_ERROR, filesFullError, ntfyServerAllowed, overFilesLimit, tooManyPeople } from '../hosted/limits';
import { grownUpDoneSetting, setGrownUpDone } from '../utils/grownUpDone';

const router = Router();
router.use(authMiddleware);

// The 8 free themes, then the ones unlocked by levels (utils/unlocks.ts)
export const THEMES = ['orange', 'blue', 'rose', 'mint', 'grape', 'sunny', 'night', 'ocean', ...UNLOCKABLE_THEMES];

const USER_SELECT = 'id, username, displayName, role, avatarColor, avatarType, avatarPreset, avatarPhotoUrl, coins, currentStreak, streakShields, goalCoins, goalStartAt, goalEndAt, isVacationMode, vacationStartDate, vacationEndDate, language, createdAt, isParticipant, taskView, kidMode, birthday, theme, holidayColors, focusMode, homeLayout, canLogIn, (pinHash IS NOT NULL) AS hasPin';

function normalizeNotificationTime(value: string | undefined): string | null {
  if (value === undefined) return null;
  const trimmed = String(value).trim();
  return /^([01]\d|2[0-3]):([0-5]\d)$/.test(trimmed) ? trimmed : null;
}

function normalizeNotificationTypes(value: unknown): NotificationTypeSettings | null {
  if (value === undefined) return null;
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const toBool = (v: unknown, fallback: boolean) => typeof v === 'boolean' ? v : fallback;
  return Object.fromEntries(NOTIFICATION_KINDS.map((k) => [k, toBool(raw[k], true)])) as unknown as NotificationTypeSettings;
}

function readNotificationTypesSetting(): NotificationTypeSettings {
  const rawTypes = (db.prepare("SELECT value FROM app_settings WHERE key = 'notificationTypes'").get() as any)?.value
    || (db.prepare("SELECT value FROM app_settings WHERE key = 'telegramNotificationTypes'").get() as any)?.value || '';
  if (!rawTypes) return (Object.fromEntries(NOTIFICATION_KINDS.map((k) => [k, true])) as unknown as NotificationTypeSettings);
  try {
    return normalizeNotificationTypes(JSON.parse(rawTypes)) || (Object.fromEntries(NOTIFICATION_KINDS.map((k) => [k, true])) as unknown as NotificationTypeSettings);
  } catch {
    return (Object.fromEntries(NOTIFICATION_KINDS.map((k) => [k, true])) as unknown as NotificationTypeSettings);
  }
}

// Setup multer for avatar uploads (data/avatars, or the family's folder in hosted mode)
const storage = multer.diskStorage({
  destination: (req, _file, cb) => cb(null, uploadDir('avatars', (req as AuthRequest).familyId)),
  filename: (req, _file, cb) => {
    const ALLOWED_EXTS = ['.jpg', '.jpeg', '.png', '.webp'];
    const rawExt = path.extname(_file.originalname).toLowerCase();
    const ext = ALLOWED_EXTS.includes(rawExt) ? rawExt : '.jpg';
    const targetId = parseInt((req as any).params?.id as string, 10);
    const safeId = Number.isFinite(targetId) ? targetId : (req as AuthRequest).userId;
    cb(null, `user-${safeId}-${Date.now()}${ext}`);
  },
});

const upload = oneFile('avatar', () => 2, {
  storage,
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Only image files are allowed'));
    }
  },
});

// List all users (family)
router.get('/', (req: AuthRequest, res: Response) => {
  const users = db.prepare(`SELECT ${USER_SELECT} FROM users`).all();
  res.json(users);
});

router.get('/coins-config', (_req: AuthRequest, res: Response) => {
  res.json({ coinsByEffort: getCoinsByEffortConfig() });
});

router.put('/coins-config', (req: AuthRequest, res: Response) => {
  const requester = db.prepare('SELECT id, role FROM users WHERE id = ?').get(req.userId) as any;
  if (!requester || requester.role !== 'admin') {
    return res.status(403).json({ error: 'Admin only' });
  }

  const { coinsByEffort, useDefault } = req.body as { coinsByEffort?: Record<string, number>; useDefault?: boolean };
  const next = useDefault ? DEFAULT_COINS_BY_EFFORT : normalizeCoinsByEffortConfig(coinsByEffort || {});
  db.prepare("UPDATE app_settings SET value = ?, updatedAt = datetime('now') WHERE key = 'coinsByEffort'")
    .run(JSON.stringify(next));
  res.json({ coinsByEffort: next });
});

/** A password hash nobody can match, for someone who doesn't log in (ENH-16) */
export const unusableHash = () => bcrypt.hashSync(crypto.randomBytes(32).toString('hex'), 10);

/** A free username from a display name, for someone added without a login: "Grandma Jo" -> grandmajo, grandmajo2…
 *  `reserved` (lowercase) holds names about to be used by others added at the same time (the setup wizard) */
export function freeUsername(displayName: string, reserved: Set<string> = new Set()): string {
  const base = displayName.normalize('NFKD').replace(/[^A-Za-z0-9]/g, '').toLowerCase().slice(0, 24) || 'member';
  const taken = (name: string) => reserved.has(name) || !!db.prepare('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE').get(name);
  let name = base;
  for (let i = 2; taken(name); i++) name = `${base}${i}`;
  return name;
}

// Parents always log in (ENH-16), so a family can't lock every parent out
const PARENT_LOGS_IN = { error: 'A parent always logs in', code: 'parent_logs_in' };

// Create member (admin only). canLogIn: false adds someone who doesn't log in: no username or password needed.
router.post('/', (req: AuthRequest, res: Response) => {
  const requester = db.prepare('SELECT id, role FROM users WHERE id = ?').get(req.userId) as any;
  if (!requester || requester.role !== 'admin') {
    return res.status(403).json({ error: 'Admin only' });
  }

  const { password, avatarColor, language, role, canLogIn } = req.body as any;
  const noLogin = canLogIn === false;
  // Spaces around a name are typos, and logging in ignores capitals, so `Sam` is taken when `sam` exists (BUG-44)
  const clean = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const displayName = clean(req.body.displayName);
  const typedUsername = clean(req.body.username);
  if (!displayName || (!noLogin && (!typedUsername || !password))) {
    return res.status(400).json({ error: 'username, password, and displayName are required' });
  }
  if (noLogin && role === 'admin') return res.status(400).json(PARENT_LOGS_IN);
  const username = typedUsername || freeUsername(displayName);

  const existing = db.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE').get(username);
  if (existing) {
    return res.status(409).json({ error: 'Username already taken' });
  }
  // Hosted mode: up to MAX_PEOPLE (15) in a family
  const tooMany = tooManyPeople((db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n + 1);
  if (tooMany) return res.status(403).json(tooMany);

  const safeRole = role === 'admin' ? 'admin' : role === 'child' ? 'child' : 'member';
  if (!noLogin && String(password).length < minPassword(safeRole)) return res.status(400).json(shortPassword(minPassword(safeRole)));
  const passwordHash = noLogin ? unusableHash() : bcrypt.hashSync(password, 10);
  const result = db.prepare(
    'INSERT INTO users (username, displayName, passwordHash, role, avatarColor, language, canLogIn) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(
    username,
    displayName,
    passwordHash,
    safeRole,
    avatarColor || '#F97316',
    language || 'en',
    noLogin ? 0 : 1,
  );

  const created = db.prepare(`SELECT ${USER_SELECT} FROM users WHERE id = ?`).get(result.lastInsertRowid);
  res.status(201).json(created);
});

// Update user profile (display name, avatar, language)
router.put('/:id/profile', (req: AuthRequest, res: Response) => {
  const userId = parseInt(req.params.id as string);
  const requester = db.prepare('SELECT id, role FROM users WHERE id = ?').get(req.userId) as any;
  const target = db.prepare('SELECT id, role FROM users WHERE id = ?').get(userId) as any;
  if (!target) return res.status(404).json({ error: 'User not found' });

  const isSelf = userId === req.userId;
  const canAdminEditOther = requester?.role === 'admin' && userId !== req.userId;
  if (!isSelf && !canAdminEditOther) {
    return res.status(403).json({ error: 'Cannot modify another user' });
  }

  const { displayName, avatarType, avatarColor, avatarPreset, language, birthday, theme, holidayColors, homeLayout } = req.body;

  const updates: string[] = [];
  const values: any[] = [];

  if (displayName !== undefined) { updates.push('displayName = ?'); values.push(displayName); }
  if (avatarType !== undefined) { updates.push('avatarType = ?'); values.push(avatarType); }
  if (avatarColor !== undefined) { updates.push('avatarColor = ?'); values.push(avatarColor); }
  if (avatarPreset !== undefined) { updates.push('avatarPreset = ?'); values.push(avatarPreset); }
  if (language !== undefined) { updates.push('language = ?'); values.push(language); }
  // Color theme (follows the person to every device; empty clears it)
  if (theme !== undefined) {
    if (theme !== null && theme !== '' && !THEMES.includes(theme)) return res.status(400).json({ error: 'invalid_theme' });
    if (theme && !canUse(userId, 'theme', theme)) return res.status(400).json({ error: 'locked' });
    updates.push('theme = ?'); values.push(theme || null);
  }
  // Holiday colors over the theme during seasonal styling (on by default)
  if (holidayColors !== undefined) { updates.push('holidayColors = ?'); values.push(holidayColors ? 1 : 0); }
  // Home: card order and hidden cards (null = back to the default)
  if (homeLayout !== undefined) {
    const layout = readHomeLayout(homeLayout);
    if ('error' in layout) return res.status(400).json({ error: layout.error });
    updates.push('homeLayout = ?'); values.push(layout.value);
  }
  // Birthday as 'MM-DD' (empty clears it)
  if (birthday !== undefined) {
    const b = typeof birthday === 'string' ? birthday.trim() : '';
    if (b && !/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(b)) return res.status(400).json({ error: 'invalid_birthday' });
    updates.push('birthday = ?'); values.push(b || null);
  }

  if (updates.length > 0) {
    values.push(userId);
    db.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).run(...values);
  }

  const updated = db.prepare(`SELECT ${USER_SELECT} FROM users WHERE id = ?`).get(userId);
  res.json(updated);
});

// Upload avatar photo
router.post('/:id/avatar-upload', upload, (req: AuthRequest, res: Response) => {
  const userId = parseInt(req.params.id as string);
  const requester = db.prepare('SELECT id, role FROM users WHERE id = ?').get(req.userId) as any;
  const target = db.prepare('SELECT id, role FROM users WHERE id = ?').get(userId) as any;
  const discard = () => { if (req.file) fs.rmSync(req.file.path, { force: true }); };
  if (!target) { discard(); return res.status(404).json({ error: 'User not found' }); }
  const isSelf = userId === req.userId;
  const canAdminEditOther = requester?.role === 'admin' && userId !== req.userId;
  if (!isSelf && !canAdminEditOther) {
    discard();
    return res.status(403).json({ error: 'Cannot modify another user' });
  }

  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded' });
  }
  // Hosted mode: the family's avatars and photos have a space limit (the old avatar is kept if it's full)
  if (overFilesLimit(req.familyId)) {
    discard();
    return res.status(413).json(filesFullError());
  }

  // Delete previous avatar file if it exists
  const prev = db.prepare('SELECT avatarPhotoUrl FROM users WHERE id = ?').get(userId) as any;
  if (prev?.avatarPhotoUrl) {
    const oldFilename = path.basename(prev.avatarPhotoUrl);
    const oldPath = path.join(uploadDir('avatars'), oldFilename);
    try { fs.unlinkSync(oldPath); } catch { /* file may already be gone */ }
  }

  const photoUrl = fileUrl('avatars', req.file.filename);
  db.prepare('UPDATE users SET avatarType = ?, avatarPhotoUrl = ? WHERE id = ?')
    .run('photo', photoUrl, userId);

  const updated = db.prepare(`SELECT ${USER_SELECT} FROM users WHERE id = ?`).get(userId);
  res.json(updated);
});

router.put('/:id/password', (req: AuthRequest, res: Response) => {
  const userId = parseInt(req.params.id as string);
  const { currentPassword, newPassword } = req.body as { currentPassword?: string; newPassword?: string };

  const requester = db.prepare('SELECT id, role FROM users WHERE id = ?').get(req.userId) as any;
  const target = db.prepare('SELECT id, role, passwordHash, canLogIn FROM users WHERE id = ?').get(userId) as any;
  if (!target) return res.status(404).json({ error: 'User not found' });
  if (typeof newPassword !== 'string' || newPassword.length < minPassword(target.role)) {
    return res.status(400).json(shortPassword(minPassword(target.role)));
  }
  // Someone who doesn't log in gets a password by turning "Can log in" back on (PUT /:id/login)
  if (target.canLogIn === 0) return res.status(400).json({ error: 'They can\'t log in', code: 'cannot_log_in' });

  const isSelf = userId === req.userId;
  const canAdminEditOther = requester?.role === 'admin' && userId !== req.userId;
  if (!isSelf && !canAdminEditOther) {
    return res.status(403).json({ error: 'Cannot modify another user password' });
  }

  if (isSelf) {
    if (!currentPassword) {
      return res.status(400).json({ error: 'currentPassword is required' });
    }
    // Wrong ones count (BUG-23). Not 401: the app treats a 401 as "signed out" and would drop this device's login
    const check = checkOwnPassword(`${req.familyId ?? ''}:${userId}`, currentPassword, target.passwordHash);
    if (check === 'blocked') return res.status(429).json(TOO_MANY_TRIES);
    if (check === 'wrong') return res.status(403).json({ error: 'Current password is incorrect', code: 'wrong-password' });
  }

  const hash = bcrypt.hashSync(newPassword, 10);
  db.prepare('UPDATE users SET passwordHash = ? WHERE id = ?').run(hash, userId);
  // A new password logs the person out everywhere; someone changing their own stays signed in here
  revokeTokens(userId);
  res.json(isSelf ? { success: true, token: loginToken(res, userId) } : { success: true });
});

// A parent logs someone out on every device, e.g. a lost tablet (NEW-8). Their own: "Log out everywhere else"
router.post('/:id/logout-all', (req: AuthRequest, res: Response) => {
  if (!ensureAdmin(req.userId)) return res.status(403).json({ error: 'Admin only' });
  const targetId = parseInt(req.params.id as string);
  if (targetId === req.userId) return res.status(400).json({ error: 'Use Log out everywhere else in your profile' });
  if (!db.prepare('SELECT id FROM users WHERE id = ?').get(targetId)) return res.status(404).json({ error: 'User not found' });
  revokeTokens(targetId);
  res.json({ success: true });
});

// "Can log in" (ENH-16). Off: signed out everywhere, an unusable password and no notifications; a parent does
// everything for them. On again: a parent sets their password. Their notification settings are kept for then.
router.put('/:id/login', (req: AuthRequest, res: Response) => {
  if (!ensureAdmin(req.userId)) return res.status(403).json({ error: 'Admin only' });
  const targetId = parseInt(req.params.id as string);
  const target = db.prepare('SELECT id, role FROM users WHERE id = ?').get(targetId) as { id: number; role: string } | undefined;
  if (!target) return res.status(404).json({ error: 'User not found' });
  const { canLogIn, password } = req.body as { canLogIn?: unknown; password?: unknown };
  if (typeof canLogIn !== 'boolean') return res.status(400).json({ error: 'canLogIn must be a boolean' });
  if (target.role === 'admin') return res.status(400).json(PARENT_LOGS_IN);
  if (canLogIn) {
    if (typeof password !== 'string' || password.length < 4) {
      return res.status(400).json({ error: 'password must be at least 4 characters', code: 'password_needed' });
    }
    db.prepare('UPDATE users SET canLogIn = 1, passwordHash = ? WHERE id = ?').run(bcrypt.hashSync(password, 10), targetId);
  } else {
    db.transaction(() => {
      db.prepare('UPDATE users SET canLogIn = 0, passwordHash = ? WHERE id = ?').run(unusableHash(), targetId);
      // Anything held back for quiet hours stays unsent
      db.prepare('DELETE FROM notification_queue WHERE userId = ?').run(targetId);
    })();
  }
  revokeTokens(targetId);
  res.json(db.prepare(`SELECT ${USER_SELECT} FROM users WHERE id = ?`).get(targetId));
});

// Update user settings
router.put('/:id/settings', (req: AuthRequest, res: Response) => {
  const { language, isVacationMode } = req.body;
  const userId = parseInt(req.params.id as string);

  if (userId !== req.userId) {
    return res.status(403).json({ error: 'Cannot modify another user' });
  }

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as any;
  if (!user) return res.status(404).json({ error: 'User not found' });

  if (user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin only' });
  }

  // Handle vacation mode toggle
  if (isVacationMode !== undefined) {
    if (isVacationMode && !user.isVacationMode) {
      db.prepare('UPDATE users SET isVacationMode = 1, vacationStartDate = ? WHERE id = ?')
        .run(new Date().toISOString(), userId);
    } else if (!isVacationMode && user.isVacationMode) {
      endPersonVacation(userId);
    }
  }

  if (language) {
    db.prepare('UPDATE users SET language = ? WHERE id = ?').run(language, userId);
  }

  const updated = db.prepare(`SELECT ${USER_SELECT} FROM users WHERE id = ?`).get(userId);
  res.json(updated);
});

router.put('/:id/role', (req: AuthRequest, res: Response) => {
  const targetId = parseInt(req.params.id as string);
  const { role } = req.body as { role?: 'admin' | 'member' | 'child' };

  if (!role || !['admin', 'member', 'child'].includes(role)) {
    return res.status(400).json({ error: 'role must be admin, member or child' });
  }

  const requester = db.prepare('SELECT id, role FROM users WHERE id = ?').get(req.userId) as any;
  if (!requester || requester.role !== 'admin') {
    return res.status(403).json({ error: 'Admin only' });
  }

  const target = db.prepare('SELECT id, role, canLogIn FROM users WHERE id = ?').get(targetId) as any;
  if (!target) return res.status(404).json({ error: 'User not found' });
  if (role === 'admin' && target.canLogIn === 0) return res.status(400).json(PARENT_LOGS_IN);

  if (target.role === 'admin' && role !== 'admin') {
    const adminCount = db.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'admin'").get() as { count: number };
    if (adminCount.count <= 1) {
      return res.status(400).json({ error: 'At least one admin is required' });
    }
  }

  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, targetId);
  // Hosted: only parents sign in by email, so one who isn't a parent any more lets theirs go: no emails, no
  // reset links, and the address is free again (BUG-25). They still sign in with the family code.
  if (isHosted() && target.role === 'admin' && role !== 'admin') removeAccount(req.familyId!, targetId);
  const updated = db.prepare(`SELECT ${USER_SELECT} FROM users WHERE id = ?`).get(targetId);
  res.json(updated);
});

router.put('/:id/goal', (req: AuthRequest, res: Response) => {
  const targetId = parseInt(req.params.id as string);
  const { goalCoins, goalStartAt, goalEndAt } = req.body as { goalCoins?: number | null; goalStartAt?: string | null; goalEndAt?: string | null };

  const requester = db.prepare('SELECT id, role FROM users WHERE id = ?').get(req.userId) as any;
  if (!requester || requester.role !== 'admin') {
    return res.status(403).json({ error: 'Admin only' });
  }

  const target = db.prepare('SELECT id FROM users WHERE id = ?').get(targetId) as any;
  if (!target) return res.status(404).json({ error: 'User not found' });

  let normalizedGoalCoins: number | null = null;
  if (goalCoins !== null && goalCoins !== undefined) {
    const n = Math.round(Number(goalCoins));
    if (!Number.isFinite(n) || n <= 0) return res.status(400).json({ error: 'goalCoins must be > 0' });
    normalizedGoalCoins = n;
  }

  if (goalStartAt && Number.isNaN(new Date(goalStartAt).getTime())) {
    return res.status(400).json({ error: 'goalStartAt must be a valid date' });
  }
  if (goalEndAt && Number.isNaN(new Date(goalEndAt).getTime())) {
    return res.status(400).json({ error: 'goalEndAt must be a valid date' });
  }
  const normalizedGoalStartAt = goalStartAt ? new Date(goalStartAt).toISOString() : null;
  const normalizedGoalEndAt = goalEndAt ? new Date(goalEndAt).toISOString() : null;
  if (normalizedGoalStartAt && normalizedGoalEndAt && new Date(normalizedGoalEndAt).getTime() < new Date(normalizedGoalStartAt).getTime()) {
    return res.status(400).json({ error: 'goalEndAt must be after goalStartAt' });
  }

  if (normalizedGoalCoins === null) {
    db.prepare('UPDATE users SET goalCoins = NULL, goalStartAt = NULL, goalEndAt = NULL WHERE id = ?').run(targetId);
  } else {
    db.prepare('UPDATE users SET goalCoins = ?, goalStartAt = ?, goalEndAt = ? WHERE id = ?')
      .run(normalizedGoalCoins, normalizedGoalStartAt, normalizedGoalEndAt, targetId);
  }
  const updated = db.prepare(`SELECT ${USER_SELECT} FROM users WHERE id = ?`).get(targetId);
  res.json(updated);
});

// What a person sees: All/Mine default or lock, and Kid mode. Parents only, so kids can't unlock themselves.
router.put('/:id/view', (req: AuthRequest, res: Response) => {
  if (!ensureAdmin(req.userId)) return res.status(403).json({ error: 'Admin only' });
  const targetId = parseInt(req.params.id as string);
  if (!db.prepare('SELECT id FROM users WHERE id = ?').get(targetId)) return res.status(404).json({ error: 'User not found' });
  const { taskView, kidMode, focusMode } = req.body as { taskView?: string; kidMode?: boolean; focusMode?: string | null };
  // One thing at a time: 'off' | 'button' | 'home', or null for the default (a button for kids)
  if (focusMode !== undefined && focusMode !== null && !(FOCUS_MODES as readonly string[]).includes(focusMode)) {
    return res.status(400).json({ error: 'focusMode must be off, button or home' });
  }
  if (taskView !== undefined) {
    if (!['all', 'mine', 'mineOnly'].includes(taskView)) return res.status(400).json({ error: 'taskView must be all, mine or mineOnly' });
    db.prepare('UPDATE users SET taskView = ? WHERE id = ?').run(taskView, targetId);
  }
  if (kidMode !== undefined) {
    db.prepare('UPDATE users SET kidMode = ? WHERE id = ?').run(kidMode ? 1 : 0, targetId);
  }
  if (focusMode !== undefined) db.prepare('UPDATE users SET focusMode = ? WHERE id = ?').run(focusMode, targetId);
  res.json(db.prepare(`SELECT ${USER_SELECT} FROM users WHERE id = ?`).get(targetId));
});

router.put('/:id/participant', (req: AuthRequest, res: Response) => {
  const requester = db.prepare('SELECT id, role FROM users WHERE id = ?').get(req.userId) as any;
  if (!requester || requester.role !== 'admin') return res.status(403).json({ error: 'Admin only' });

  const targetId = parseInt(req.params.id as string);
  const target = db.prepare('SELECT id, role FROM users WHERE id = ?').get(targetId) as any;
  if (!target) return res.status(404).json({ error: 'User not found' });

  const { isParticipant } = req.body as { isParticipant?: boolean };
  if (typeof isParticipant !== 'boolean') return res.status(400).json({ error: 'isParticipant must be a boolean' });

  db.prepare('UPDATE users SET isParticipant = ? WHERE id = ?').run(isParticipant ? 1 : 0, targetId);
  const updated = db.prepare(`SELECT ${USER_SELECT} FROM users WHERE id = ?`).get(targetId);
  res.json(updated);
});

router.put('/:id/vacation', (req: AuthRequest, res: Response) => {
  const requester = db.prepare('SELECT id, role FROM users WHERE id = ?').get(req.userId) as any;
  if (!requester || requester.role !== 'admin') {
    return res.status(403).json({ error: 'Admin only' });
  }

  const targetId = parseInt(req.params.id as string);
  const target = db.prepare('SELECT id, isVacationMode FROM users WHERE id = ?').get(targetId) as any;
  if (!target) return res.status(404).json({ error: 'User not found' });

  const { isVacationMode, vacationEndDate } = req.body as { isVacationMode?: boolean; vacationEndDate?: string | null };
  if (vacationEndDate && !isRealDay(String(vacationEndDate))) return res.status(400).json({ error: 'invalid_return_date' });

  // Handle vacation toggle
  if (isVacationMode !== undefined) {
    if (isVacationMode && !target.isVacationMode) {
      db.prepare('UPDATE users SET isVacationMode = 1, vacationStartDate = ?, vacationEndDate = NULL WHERE id = ?')
        .run(new Date().toISOString(), targetId);
    } else if (!isVacationMode && target.isVacationMode) {
      endPersonVacation(targetId);
    }
  }

  // Handle vacation end date (independent update): the day they're back, over from the start of it
  if (vacationEndDate !== undefined) {
    db.prepare('UPDATE users SET vacationEndDate = ? WHERE id = ? AND (isVacationMode = 1 OR ? IS NULL)')
      .run(vacationEndDate || null, targetId, vacationEndDate || null);
    endDueVacations();
  }

  const updated = db.prepare(`SELECT ${USER_SELECT} FROM users WHERE id = ?`).get(targetId);
  res.json(updated);
});

router.get('/:id/goals', (req: AuthRequest, res: Response) => {
  const targetId = parseInt(req.params.id as string);
  const requester = db.prepare('SELECT id, role FROM users WHERE id = ?').get(req.userId) as any;
  const isSelf = targetId === req.userId;
  if (!isSelf && requester?.role !== 'admin') {
    return res.status(403).json({ error: 'Forbidden' });
  }

  const target = db.prepare('SELECT id FROM users WHERE id = ?').get(targetId) as any;
  if (!target) return res.status(404).json({ error: 'User not found' });

  const goals = db.prepare(
    'SELECT id, userId, title, goalCoins, startAt, endAt, rewardCoins, repeatWeekly, status, completedAt, createdBy, createdAt FROM user_goals WHERE userId = ? ORDER BY createdAt DESC, id DESC'
  ).all(targetId);
  res.json(goals);
});

router.post('/:id/goals', (req: AuthRequest, res: Response) => {
  const targetId = parseInt(req.params.id as string);
  if (!ensureAdmin(req.userId)) return res.status(403).json({ error: 'Admin only' });

  const target = db.prepare('SELECT id, role, isParticipant FROM users WHERE id = ?').get(targetId) as any;
  if (!target) return res.status(404).json({ error: 'User not found' });
  if (target.role === 'admin' && !target.isParticipant) return res.status(400).json({ error: 'Cannot assign goals to a non-participating admin' });

  const { title, goalCoins, startAt, endAt, rewardCoins, repeatWeekly } = req.body as { title?: string; goalCoins?: number; startAt?: string | null; endAt?: string | null; rewardCoins?: number; repeatWeekly?: boolean };
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) return res.status(400).json({ error: 'title is required' });
  const n = Math.round(Number(goalCoins));
  if (!Number.isFinite(n) || n <= 0) return res.status(400).json({ error: 'goalCoins must be > 0' });
  if (startAt && Number.isNaN(new Date(startAt).getTime())) return res.status(400).json({ error: 'startAt must be a valid date' });
  if (endAt && Number.isNaN(new Date(endAt).getTime())) return res.status(400).json({ error: 'endAt must be a valid date' });
  let normStart = startAt ? new Date(startAt).toISOString() : null;
  let normEnd = endAt ? new Date(endAt).toISOString() : null;
  if (normStart && normEnd && new Date(normEnd).getTime() < new Date(normStart).getTime()) {
    return res.status(400).json({ error: 'endAt must be after startAt' });
  }
  // A weekly goal needs a window to roll over from: without dates it covers this calendar week
  if (repeatWeekly && !normEnd) ({ startAt: normStart, endAt: normEnd } = currentLocalWeek());
  const normRewardCoins = (rewardCoins !== undefined && rewardCoins !== null)
    ? Math.max(0, Math.round(Number(rewardCoins)) || 0) : 0;

  const result = db.prepare(
    'INSERT INTO user_goals (userId, title, goalCoins, startAt, endAt, rewardCoins, repeatWeekly, createdBy) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(targetId, cleanTitle, n, normStart, normEnd, normRewardCoins, repeatWeekly ? 1 : 0, req.userId);

  syncPrimaryGoal(targetId);
  const created = db.prepare(
    'SELECT id, userId, title, goalCoins, startAt, endAt, rewardCoins, repeatWeekly, status, completedAt, createdBy, createdAt FROM user_goals WHERE id = ?'
  ).get(result.lastInsertRowid);
  res.status(201).json(created);
});

router.put('/goals/:goalId', (req: AuthRequest, res: Response) => {
  const goalId = parseInt(req.params.goalId as string);
  if (!ensureAdmin(req.userId)) return res.status(403).json({ error: 'Admin only' });
  const goal = db.prepare('SELECT id, userId FROM user_goals WHERE id = ?').get(goalId) as any;
  if (!goal) return res.status(404).json({ error: 'Goal not found' });

  const { title, goalCoins, startAt, endAt, rewardCoins, repeatWeekly } = req.body as { title?: string; goalCoins?: number; startAt?: string | null; endAt?: string | null; rewardCoins?: number | null; repeatWeekly?: boolean };
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) return res.status(400).json({ error: 'title is required' });
  const n = Math.round(Number(goalCoins));
  if (!Number.isFinite(n) || n <= 0) return res.status(400).json({ error: 'goalCoins must be > 0' });
  if (startAt && Number.isNaN(new Date(startAt).getTime())) return res.status(400).json({ error: 'startAt must be a valid date' });
  if (endAt && Number.isNaN(new Date(endAt).getTime())) return res.status(400).json({ error: 'endAt must be a valid date' });
  let normStart = startAt ? new Date(startAt).toISOString() : null;
  let normEnd = endAt ? new Date(endAt).toISOString() : null;
  if (normStart && normEnd && new Date(normEnd).getTime() < new Date(normStart).getTime()) {
    return res.status(400).json({ error: 'endAt must be after startAt' });
  }
  if (repeatWeekly && !normEnd) ({ startAt: normStart, endAt: normEnd } = currentLocalWeek());

  db.prepare('UPDATE user_goals SET title = ?, goalCoins = ?, startAt = ?, endAt = ? WHERE id = ?')
    .run(cleanTitle, n, normStart, normEnd, goalId);
  // Optional: bonus coins and "repeat weekly" (left unchanged when not sent)
  if (rewardCoins !== undefined) {
    db.prepare('UPDATE user_goals SET rewardCoins = ? WHERE id = ?').run(Math.max(0, Math.round(Number(rewardCoins)) || 0), goalId);
  }
  if (repeatWeekly !== undefined) {
    db.prepare('UPDATE user_goals SET repeatWeekly = ? WHERE id = ?').run(repeatWeekly ? 1 : 0, goalId);
  }
  syncPrimaryGoal(goal.userId);
  const updated = db.prepare('SELECT id, userId, title, goalCoins, startAt, endAt, rewardCoins, repeatWeekly, status, completedAt, createdBy, createdAt FROM user_goals WHERE id = ?').get(goalId);
  res.json(updated);
});

router.delete('/goals/:goalId', (req: AuthRequest, res: Response) => {
  const goalId = parseInt(req.params.goalId as string);
  if (!ensureAdmin(req.userId)) return res.status(403).json({ error: 'Admin only' });
  const goal = db.prepare('SELECT id, userId FROM user_goals WHERE id = ?').get(goalId) as any;
  if (!goal) return res.status(404).json({ error: 'Goal not found' });

  db.prepare('DELETE FROM user_goals WHERE id = ?').run(goalId);
  syncPrimaryGoal(goal.userId);
  res.json({ success: true });
});

router.get('/notifications-config', (req: AuthRequest, res: Response) => {
  const requester = db.prepare('SELECT id, role FROM users WHERE id = ?').get(req.userId) as any;
  if (!requester || requester.role !== 'admin') {
    return res.status(403).json({ error: 'Admin only' });
  }

  const notificationsEnabled = (db.prepare("SELECT value FROM app_settings WHERE key = 'notificationsEnabled'").get() as any)?.value === '1';
  const telegramEnabled = (db.prepare("SELECT value FROM app_settings WHERE key = 'telegramEnabled'").get() as any)?.value === '1';
  const botToken = (db.prepare("SELECT value FROM app_settings WHERE key = 'telegramBotToken'").get() as any)?.value || '';
  const chatId = (db.prepare("SELECT value FROM app_settings WHERE key = 'telegramChatId'").get() as any)?.value || '';
  const notificationTime = (db.prepare("SELECT value FROM app_settings WHERE key = 'notificationTime'").get() as any)?.value
    || (db.prepare("SELECT value FROM app_settings WHERE key = 'telegramNotificationTime'").get() as any)?.value || '09:00';
  const notificationTypes = readNotificationTypesSetting();
  const ntfyEnabled = (db.prepare("SELECT value FROM app_settings WHERE key = 'ntfyEnabled'").get() as any)?.value === '1';
  const ntfyServerUrl = (db.prepare("SELECT value FROM app_settings WHERE key = 'ntfyServerUrl'").get() as any)?.value || 'https://ntfy.sh';
  const ntfyTopic = (db.prepare("SELECT value FROM app_settings WHERE key = 'ntfyTopic'").get() as any)?.value || '';
  const ntfyToken = (db.prepare("SELECT value FROM app_settings WHERE key = 'ntfyToken'").get() as any)?.value || '';
  res.json({ notificationsEnabled, telegramEnabled, chatId, hasToken: !!botToken, notificationTime, notificationTypes, ntfyEnabled, ntfyServerUrl, ntfyTopic, hasNtfyToken: !!ntfyToken });
});

/** A notification settings save that's turned down; thrown inside the transaction so nothing is kept */
class Refused extends Error {
  constructor(public body: { error: string; code?: string }) { super(body.error); }
}

router.put('/notifications-config', (req: AuthRequest, res: Response) => {
  const requester = db.prepare('SELECT id, role FROM users WHERE id = ?').get(req.userId) as any;
  if (!requester || requester.role !== 'admin') {
    return res.status(403).json({ error: 'Admin only' });
  }

  const { notificationsEnabled, telegramEnabled, botToken, chatId, notificationTime, notificationTypes, ntfyEnabled, ntfyServerUrl, ntfyTopic, ntfyToken } = req.body as {
    notificationsEnabled?: boolean;
    telegramEnabled?: boolean;
    botToken?: string;
    chatId?: string;
    notificationTime?: string;
    notificationTypes?: NotificationTypeSettings;
    ntfyEnabled?: boolean;
    ntfyServerUrl?: string;
    ntfyTopic?: string;
    ntfyToken?: string;
  };
  const normalizedTime = normalizeNotificationTime(notificationTime);
  if (notificationTime !== undefined && !normalizedTime) {
    return res.status(400).json({ error: 'notificationTime must be in HH:MM format' });
  }
  const normalizedTypes = normalizeNotificationTypes(notificationTypes);
  if (notificationTypes !== undefined && !normalizedTypes) {
    return res.status(400).json({ error: 'notificationTypes is invalid' });
  }
  // Hosted mode only sends to ntfy.sh (hosted/limits.ts)
  if (ntfyServerUrl?.trim() && !ntfyServerAllowed(ntfyServerUrl.trim())) return res.status(400).json(NTFY_ONLY_ERROR);
  // All of it is checked before any of it is kept: a refused save changes nothing (it used to leave the
  // Notifications switch saved as on, with the page showing the error)
  let saved: { masterNow: boolean; tgEnabledNow: boolean; ntfyEnabledNow: boolean; tokenNow: string; chatNow: string; ntfyTopicNow: string };
  try {
    saved = db.transaction(() => {
      if (notificationsEnabled !== undefined) {
        db.prepare("UPDATE app_settings SET value = ?, updatedAt = datetime('now') WHERE key = 'notificationsEnabled'")
          .run(notificationsEnabled ? '1' : '0');
      }
      if (telegramEnabled !== undefined) {
        db.prepare("UPDATE app_settings SET value = ?, updatedAt = datetime('now') WHERE key = 'telegramEnabled'")
          .run(telegramEnabled ? '1' : '0');
      }
      if (botToken !== undefined) {
        db.prepare("UPDATE app_settings SET value = ?, updatedAt = datetime('now') WHERE key = 'telegramBotToken'")
          .run(botToken.trim());
      }
      if (chatId !== undefined) {
        db.prepare("UPDATE app_settings SET value = ?, updatedAt = datetime('now') WHERE key = 'telegramChatId'")
          .run(chatId.trim());
      }
      if (normalizedTime) {
        db.prepare("UPDATE app_settings SET value = ?, updatedAt = datetime('now') WHERE key = 'notificationTime'")
          .run(normalizedTime);
      }
      if (normalizedTypes) {
        db.prepare("UPDATE app_settings SET value = ?, updatedAt = datetime('now') WHERE key = 'notificationTypes'")
          .run(JSON.stringify(normalizedTypes));
      }
      if (ntfyEnabled !== undefined) {
        db.prepare("UPDATE app_settings SET value = ?, updatedAt = datetime('now') WHERE key = 'ntfyEnabled'")
          .run(ntfyEnabled ? '1' : '0');
      }
      if (ntfyServerUrl !== undefined) {
        db.prepare("UPDATE app_settings SET value = ?, updatedAt = datetime('now') WHERE key = 'ntfyServerUrl'")
          .run(ntfyServerUrl.trim() || 'https://ntfy.sh');
      }
      if (ntfyTopic !== undefined) {
        db.prepare("UPDATE app_settings SET value = ?, updatedAt = datetime('now') WHERE key = 'ntfyTopic'")
          .run(ntfyTopic.trim());
      }
      if (ntfyToken !== undefined) {
        db.prepare("UPDATE app_settings SET value = ?, updatedAt = datetime('now') WHERE key = 'ntfyToken'")
          .run(ntfyToken.trim());
      }

      const value = (key: string): string => (db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value?: string } | undefined)?.value || '';
      const masterNow = value('notificationsEnabled') === '1';
      let tgEnabledNow = value('telegramEnabled') === '1';
      let ntfyEnabledNow = value('ntfyEnabled') === '1';
      const tokenNow = value('telegramBotToken');
      const chatNow = value('telegramChatId');
      const ntfyTopicNow = value('ntfyTopic');

      // A channel left on without its details (an older refused save could do that) never sent anything: it's
      // switched off rather than blocking this save. Turning one on now without its details is still refused below.
      if (tgEnabledNow && (!tokenNow || !chatNow) && telegramEnabled === undefined) {
        db.prepare("UPDATE app_settings SET value = '0' WHERE key = 'telegramEnabled'").run();
        tgEnabledNow = false;
      }
      if (ntfyEnabledNow && !ntfyTopicNow && ntfyEnabled === undefined) {
        db.prepare("UPDATE app_settings SET value = '0' WHERE key = 'ntfyEnabled'").run();
        ntfyEnabledNow = false;
      }

      // If notifications are on, there must be a way to send them. Personal channels (an ntfy topic, Telegram chat or
      // Home Assistant phone per person) count, and so do phone notifications (web push, NEW-5): each person turns
      // those on in Profile, so nothing needs setting up here.
      const haNow = !!value('haUrl') && !!value('haToken');
      const personalNow = !!db.prepare('SELECT 1 FROM users WHERE ntfyTopic IS NOT NULL OR telegramChatId IS NOT NULL OR haNotifyService IS NOT NULL LIMIT 1').get();
      if (masterNow && !tgEnabledNow && !ntfyEnabledNow && !haNow && !personalNow && !pushOn()) {
        throw new Refused({ error: 'Turn on at least one way to send notifications: phone notifications (Settings → Features), Telegram or ntfy.', code: 'provider_required' });
      }

      // A channel being turned on needs its details (only while notifications are on: with them off nothing is sent)
      if (masterNow && tgEnabledNow && (!tokenNow || !chatNow)) {
        throw new Refused({ error: 'To enable Telegram, both bot token and chat ID are required.' });
      }
      if (masterNow && ntfyEnabledNow && !ntfyTopicNow) {
        throw new Refused({ error: 'To enable ntfy, a topic is required.' });
      }

      return { masterNow, tgEnabledNow, ntfyEnabledNow, tokenNow, chatNow, ntfyTopicNow };
    })();
  } catch (err) {
    if (err instanceof Refused) return res.status(400).json(err.body);
    throw err;
  }
  const { masterNow, tgEnabledNow, ntfyEnabledNow, tokenNow, chatNow, ntfyTopicNow } = saved;

  const notificationTimeNow = (db.prepare("SELECT value FROM app_settings WHERE key = 'notificationTime'").get() as any)?.value || '09:00';
  const notificationTypesNow = readNotificationTypesSetting();
  const ntfyServerUrlNow = (db.prepare("SELECT value FROM app_settings WHERE key = 'ntfyServerUrl'").get() as any)?.value || 'https://ntfy.sh';
  const ntfyTokenNow = (db.prepare("SELECT value FROM app_settings WHERE key = 'ntfyToken'").get() as any)?.value || '';
  res.json({ notificationsEnabled: masterNow, telegramEnabled: tgEnabledNow, chatId: chatNow, hasToken: !!tokenNow, notificationTime: notificationTimeNow, notificationTypes: notificationTypesNow, ntfyEnabled: ntfyEnabledNow, ntfyServerUrl: ntfyServerUrlNow, ntfyTopic: ntfyTopicNow, hasNtfyToken: !!ntfyTokenNow });
});

router.post('/notifications-test', async (req: AuthRequest, res: Response) => {
  const requester = db.prepare('SELECT id, role, displayName, language FROM users WHERE id = ?').get(req.userId) as any;
  if (!requester || requester.role !== 'admin') {
    return res.status(403).json({ error: 'Admin only' });
  }
  const { botToken, chatId, provider, ntfyServerUrl, ntfyTopic, ntfyToken } = req.body as {
    botToken?: string; chatId?: string; provider?: 'telegram' | 'ntfy';
    ntfyServerUrl?: string; ntfyTopic?: string; ntfyToken?: string;
  };
  const time = new Date().toLocaleTimeString(LOCALES[requester.language] ?? 'en-US', { hour: 'numeric', minute: '2-digit', timeZone: familyZone() });
  const testMessage = tr(requester.language, 'notify.testFamily', { name: requester.displayName, time });

  if (provider === 'ntfy') {
    const result = await sendNtfyMessageDetailed(testMessage, { ignoreEnabled: true, serverUrl: ntfyServerUrl, topic: ntfyTopic, token: ntfyToken });
    if (!result.ok) return res.status(400).json({ error: result.error || 'ntfy notification failed.' });
    return res.json({ success: true });
  }

  // Default: Telegram
  const result = await sendTelegramMessageDetailed(testMessage, { ignoreEnabled: true, botToken, chatId });
  if (!result.ok) return res.status(400).json({ error: result.error || 'Telegram notification failed.' });
  res.json({ success: true });
});

router.delete('/:id', (req: AuthRequest, res: Response) => {
  const targetId = parseInt(req.params.id as string);

  const requester = db.prepare('SELECT id, role FROM users WHERE id = ?').get(req.userId) as any;
  if (!requester || requester.role !== 'admin') {
    return res.status(403).json({ error: 'Admin only' });
  }
  if (targetId === req.userId) {
    return res.status(400).json({ error: 'Cannot delete your own account' });
  }

  const target = db.prepare('SELECT id, role FROM users WHERE id = ?').get(targetId) as any;
  if (!target) return res.status(404).json({ error: 'User not found' });

  if (target.role === 'admin') {
    const adminCount = db.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'admin'").get() as { count: number };
    if (adminCount.count <= 1) {
      return res.status(400).json({ error: 'At least one admin is required' });
    }
  }

  // Their completions go with them, and so do the proof photos on them and their avatar photo (NEW-34)
  const photos = db.prepare('SELECT photoUrl FROM task_completions WHERE userId = ? AND photoUrl IS NOT NULL').all(targetId) as { photoUrl: string }[];
  const avatar = db.prepare('SELECT avatarPhotoUrl FROM users WHERE id = ?').get(targetId) as { avatarPhotoUrl: string | null };
  db.transaction(() => {
    // Waiting shared rewards are refunded, and rewards only they could see are hidden (BUG-44)
    releaseRewardsOf(targetId);
    db.prepare('DELETE FROM users WHERE id = ?').run(targetId);
  })();
  for (const p of photos) removeFile('proofs', p.photoUrl);
  removeFile('avatars', avatar.avatarPhotoUrl);
  // Hosted mode: their sign-in email goes with them
  if (isHosted()) removeAccount(req.familyId!, targetId);
  res.json({ success: true });
});

// Admin: adjust coins for a user (positive = add, negative = remove)
router.post('/:id/adjust-coins', (req: AuthRequest, res: Response) => {
  if (!ensureAdmin(req.userId)) {
    return res.status(403).json({ error: 'Admin only' });
  }

  const targetUser = db.prepare(`SELECT ${USER_SELECT} FROM users WHERE id = ?`).get(req.params.id) as any;
  if (!targetUser) return res.status(404).json({ error: 'User not found' });

  const amount = Math.round(Number(req.body.amount));
  if (!Number.isFinite(amount) || amount === 0) {
    return res.status(400).json({ error: 'amount must be a non-zero number' });
  }
  const rawReason = req.body.reason;
  if (rawReason != null && typeof rawReason !== 'string') return res.status(400).json({ error: 'reason must be text' });
  const reason = (rawReason || '').trim();
  if (reason.length > 200) return res.status(400).json({ error: 'reason must be 200 characters or fewer' });

  // The balance can't go below 0, so the ledger records the change actually applied
  const applied = db.transaction(() => {
    db.prepare('UPDATE users SET coins = MAX(0, coins + ?) WHERE id = ?').run(amount, targetUser.id);
    const after = (db.prepare('SELECT coins FROM users WHERE id = ?').get(targetUser.id) as { coins: number }).coins;
    const delta = after - targetUser.coins;
    if (delta !== 0) {
      db.prepare('INSERT INTO coin_adjustments (userId, amount, reason, createdBy, createdAt) VALUES (?, ?, ?, ?, ?)')
        .run(targetUser.id, delta, reason || null, req.userId, new Date().toISOString());
    }
    return delta;
  })();
  const updated = db.prepare(`SELECT ${USER_SELECT} FROM users WHERE id = ?`).get(req.params.id) as any;
  if (applied !== 0) void notifyCoinsAdjusted(targetUser.id, req.userId!, applied, reason || null);
  res.json({ ...updated, applied });
});

// A person's coin adjustments, newest first (parents, or that person)
router.get('/:id/coin-adjustments', (req: AuthRequest, res: Response) => {
  const targetId = parseInt(req.params.id as string, 10);
  if (targetId !== req.userId && !ensureAdmin(req.userId)) return res.status(403).json({ error: 'Forbidden' });
  if (!db.prepare('SELECT id FROM users WHERE id = ?').get(targetId)) return res.status(404).json({ error: 'User not found' });
  const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 50, 1), 200);
  const offset = Math.max(parseInt(req.query.offset as string) || 0, 0);
  const adjustments = db.prepare(`
    SELECT a.id, a.userId, a.amount, a.reason, a.createdBy, a.createdAt, c.displayName AS createdByName
    FROM coin_adjustments a
    LEFT JOIN users c ON c.id = a.createdBy
    WHERE a.userId = ?
    ORDER BY a.createdAt DESC, a.id DESC
    LIMIT ? OFFSET ?
  `).all(targetId, limit, offset);
  const total = (db.prepare('SELECT COUNT(*) AS n FROM coin_adjustments WHERE userId = ?').get(targetId) as { n: number }).n;
  res.json({ adjustments, total });
});

router.get('/vacation-config', (req: AuthRequest, res: Response) => {
  if (!ensureAdmin(req.userId)) return res.status(403).json({ error: 'Admin only' });
  const v = getGlobalVacation();
  res.json({ vacationMode: v.isVacation, vacationStartDate: v.startDate, vacationEndDate: v.endDate });
});

router.put('/vacation-config', (req: AuthRequest, res: Response) => {
  if (!ensureAdmin(req.userId)) return res.status(403).json({ error: 'Admin only' });

  const { vacationMode, vacationEndDate } = req.body as { vacationMode?: boolean; vacationEndDate?: string | null };
  if (vacationEndDate && !isRealDay(String(vacationEndDate))) return res.status(400).json({ error: 'invalid_return_date' });

  if (vacationMode !== undefined) {
    const currentMode = (db.prepare("SELECT value FROM app_settings WHERE key = 'vacationMode'").get() as any)?.value;
    if (vacationMode && currentMode !== '1') {
      db.prepare("UPDATE app_settings SET value = '1', updatedAt = datetime('now') WHERE key = 'vacationMode'").run();
      db.prepare("UPDATE app_settings SET value = ?, updatedAt = datetime('now') WHERE key = 'vacationStartDate'").run(new Date().toISOString());
      db.prepare("UPDATE app_settings SET value = '', updatedAt = datetime('now') WHERE key = 'vacationEndDate'").run(); // no return date left from last time
    } else if (!vacationMode) {
      endFamilyVacation();
    }
  }

  if (vacationEndDate !== undefined) {
    db.prepare("UPDATE app_settings SET value = ?, updatedAt = datetime('now') WHERE key = 'vacationEndDate'")
      .run(vacationEndDate || ''); // the day itself: it ends when that day starts here, not at midnight UTC (BUG-45)
  }

  const v = getGlobalVacation();
  res.json({ vacationMode: v.isVacation, vacationStartDate: v.startDate, vacationEndDate: v.endDate });
});

router.get('/kids-config', (req: AuthRequest, res: Response) => {
  if (!ensureAdmin(req.userId)) return res.status(403).json({ error: 'Admin only' });
  res.json({ hidePrivateRooms: isHidePrivateRoomsEnabled() });
});

router.put('/kids-config', (req: AuthRequest, res: Response) => {
  if (!ensureAdmin(req.userId)) return res.status(403).json({ error: 'Admin only' });
  const { hidePrivateRooms } = req.body as { hidePrivateRooms?: boolean };
  if (typeof hidePrivateRooms !== 'boolean') return res.status(400).json({ error: 'hidePrivateRooms must be a boolean' });
  db.prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('hidePrivateRooms', ?)").run(hidePrivateRooms ? '1' : '0');
  res.json({ hidePrivateRooms });
});

// The week's first day (Settings → General): 1 = Monday (the default), 0 = Sunday. Running weekly goals follow.
router.put('/week-start', (req: AuthRequest, res: Response) => {
  if (!ensureAdmin(req.userId)) return res.status(403).json({ error: 'Admin only' });
  const { weekStart } = req.body as { weekStart?: number };
  if (weekStart !== 0 && weekStart !== 1) return res.status(400).json({ error: 'weekStart must be 0 (Sunday) or 1 (Monday)' });
  const old = weekStartDay();
  db.prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('weekStart', ?)").run(String(weekStart));
  for (const userId of realignWeeklyGoals(old, weekStart)) syncPrimaryGoal(userId);
  res.json({ weekStart });
});

// The family's time zone (Settings → General), e.g. "America/Los_Angeles"; null goes back to the server's
// own (TZ). Days start at midnight there from now on; running weekly goals move to the new zone's weeks.
router.put('/time-zone', (req: AuthRequest, res: Response) => {
  if (!ensureAdmin(req.userId)) return res.status(403).json({ error: 'Admin only' });
  const { timeZone } = req.body as { timeZone?: unknown };
  const zone = timeZone === null ? null : canonicalZone(timeZone);
  if (timeZone !== null && !zone) return res.status(400).json({ error: 'invalid_time_zone' });
  const old = familyZone();
  if (zone) db.prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('timeZone', ?)").run(zone);
  else db.prepare("DELETE FROM app_settings WHERE key = 'timeZone'").run();
  const first = weekStartDay();
  for (const userId of realignWeeklyGoals(first, first, new Date(), old, familyZone())) syncPrimaryGoal(userId);
  res.json({ timeZone: familyZone(), timeZoneSet: zone !== null });
});

// FIX-37: what a grown-up's Done on a chore anyone can do does ('mine' or 'ask'; null = automatic)
router.get('/grown-up-done', (_req: AuthRequest, res: Response) => res.json(grownUpDoneSetting()));

router.put('/grown-up-done', (req: AuthRequest, res: Response) => {
  if (!ensureAdmin(req.userId)) return res.status(403).json({ error: 'Admin only' });
  const { value } = req.body as { value?: unknown };
  if (value !== null && value !== 'mine' && value !== 'ask') return res.status(400).json({ error: 'invalid_value' });
  setGrownUpDone(value);
  res.json(grownUpDoneSetting());
});

router.get('/strict-mode-config', (req: AuthRequest, res: Response) => {
  if (!ensureAdmin(req.userId)) return res.status(403).json({ error: 'Admin only' });
  res.json({ strictMode: isStrictModeEnabled() });
});

router.put('/strict-mode-config', (req: AuthRequest, res: Response) => {
  if (!ensureAdmin(req.userId)) return res.status(403).json({ error: 'Admin only' });
  const { strictMode } = req.body as { strictMode?: boolean };
  if (typeof strictMode !== 'boolean') {
    return res.status(400).json({ error: 'strictMode must be a boolean' });
  }
  db.prepare("UPDATE app_settings SET value = ?, updatedAt = datetime('now') WHERE key = 'strictMode'")
    .run(strictMode ? '1' : '0');
  res.json({ strictMode });
});

router.get('/gamification-config', authMiddleware, (_req: AuthRequest, res: Response) => {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = 'gamificationEnabled'").get() as { value: string } | undefined;
  const gamificationEnabled = row ? row.value !== '0' : true;
  res.json({ gamificationEnabled });
});

router.put('/gamification-config', authMiddleware, (req: AuthRequest, res: Response) => {
  const requestingUser = db.prepare('SELECT role FROM users WHERE id = ?').get(req.userId) as { role: string } | undefined;
  if (!requestingUser || requestingUser.role !== 'admin') {
    return res.status(403).json({ error: 'Admin only' });
  }

  const { gamificationEnabled } = req.body;
  if (typeof gamificationEnabled !== 'boolean') {
    return res.status(400).json({ error: 'gamificationEnabled must be a boolean' });
  }

  db.prepare("UPDATE app_settings SET value = ?, updatedAt = datetime('now') WHERE key = 'gamificationEnabled'")
    .run(gamificationEnabled ? '1' : '0');

  res.json({ gamificationEnabled });
});

router.get('/registration-config', authMiddleware, (req: AuthRequest, res: Response) => {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = 'registrationEnabled'").get() as { value: string } | undefined;
  const registrationEnabled = row ? row.value !== '0' : true;
  res.json({ registrationEnabled });
});

router.put('/registration-config', authMiddleware, (req: AuthRequest, res: Response) => {
  const requestingUser = db.prepare('SELECT role FROM users WHERE id = ?').get(req.userId) as { role: string } | undefined;
  if (!requestingUser || requestingUser.role !== 'admin') {
    return res.status(403).json({ error: 'Admin only' });
  }

  const { registrationEnabled } = req.body;
  if (typeof registrationEnabled !== 'boolean') {
    return res.status(400).json({ error: 'registrationEnabled must be a boolean' });
  }

  db.prepare("UPDATE app_settings SET value = ?, updatedAt = datetime('now') WHERE key = 'registrationEnabled'")
    .run(registrationEnabled ? '1' : '0');

  res.json({ registrationEnabled });
});

export default router;
