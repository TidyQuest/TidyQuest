import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import db from '../database';
import { currentFamily, isHosted, runInFamily } from '../hosted/context';
import { familyStatusOf, openFamily } from '../hosted/families';
import { isLocked } from '../hosted/accounts';
import { familyConsented, mustAgree, type AgreementRow } from '../hosted/legal';

// Security: Require JWT_SECRET in production
if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  console.error('FATAL: JWT_SECRET environment variable is required in production mode.');
  console.error('Generate a secure secret: openssl rand -base64 32');
  console.error('Set it in your .env file or docker-compose.yml');
  process.exit(1);
}

const JWT_SECRET: string = process.env.JWT_SECRET || (() => {
  const secret = require('crypto').randomBytes(32).toString('hex');
  console.warn('[WARN] JWT_SECRET not set — using random secret. Tokens will invalidate on restart. Set JWT_SECRET in your environment.');
  return secret;
})();

export interface AuthRequest extends Request {
  userId?: number;
  /** Hosted mode: the family this request belongs to. */
  familyId?: string;
  /** When the login token was signed (seconds), so /me can hand out a fresh one (BUG-47). */
  tokenIssuedAt?: number;
  /** Set when this person is acting on a kiosk tablet (NEW-36): only the KIOSK_ALLOWED actions get through */
  kioskDeviceId?: number;
}

type TokenPayload = { userId: number; v?: number; fid?: string; aud?: unknown; iat?: number; kd?: number };

export function authMiddleware(req: AuthRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'No token provided' });
  }

  const token = header.slice(7);
  let payload: TokenPayload;
  try {
    payload = jwt.verify(token, JWT_SECRET) as TokenPayload;
  } catch {
    return res.status(401).json({ error: 'Invalid token' });
  }
  // An operator-page token (it has an audience) never opens a family
  if (payload.aud !== undefined) return res.status(401).json({ error: 'Invalid token' });
  if (!isHosted()) return checkUser(req, res, next, payload);
  // Hosted mode: the token names the family. The rest of the request runs with that family's database.
  const family = openFamily(payload.fid);
  if (!family) return res.status(401).json({ error: 'Signed out' });
  req.familyId = family.familyId;
  // A suspended or expired family, or one that hasn't confirmed a parent's email within 30 days (decision 3),
  // can only see its account and export. The app shows why from /api/hosted/account.
  const shutOut = () => {
    if (OPEN_WHEN_LOCKED.test(req.originalUrl)) return next();
    const code = shutOutCode(family.familyId);
    if (code === 'suspended') return res.status(403).json({ error: 'This family is paused', code });
    if (code === 'expired') return res.status(403).json({ error: 'The free trial has ended', code });
    if (code === 'confirm-email') return res.status(403).json({ error: 'Confirm your email to keep using TidyQuest', code });
    const own = personShutOutCode(family.familyId, req.userId!);
    if (own === 'awaiting-parent') return res.status(403).json({ error: 'A parent needs to confirm their email first', code: own });
    if (own === 'must-agree') return res.status(403).json({ error: 'Please agree to the terms and the privacy policy first', code: own });
    next();
  };
  runInFamily(family, () => checkUser(req, res, shutOut, payload));
}

/** Why a hosted family can only see its account and export, or null when it's open. */
export function shutOutCode(familyId: string): 'suspended' | 'expired' | 'confirm-email' | null {
  const status = familyStatusOf(familyId);
  if (status === 'suspended' || status === 'expired') return status;
  return isLocked(familyId) ? 'confirm-email' : null;
}

/**
 * Why this one person can only see their account (NEW-34), or null: members and children wait until a parent
 * has confirmed their email (the COPPA consent), and parents and members first agree to the terms.
 */
export function personShutOutCode(familyId: string, userId: number): 'awaiting-parent' | 'must-agree' | null {
  const user = db.prepare('SELECT role, agreedAt, agreedTerms, agreedPrivacy FROM users WHERE id = ?').get(userId) as AgreementRow | undefined;
  if (!user) return null;
  if (user.role !== 'admin' && !familyConsented(familyId)) return 'awaiting-parent';
  return mustAgree(user) ? 'must-agree' : null;
}

// What a locked, suspended or expired family can still reach: its account (confirming, changing the
// email), its export (always, ROADMAP rule 2), who's signed in
const OPEN_WHEN_LOCKED = /^\/api\/(hosted\/|export(\?|$)|auth\/me(\?|$))/;

function checkUser(req: AuthRequest, res: Response, next: NextFunction, payload: TokenPayload) {
  // Turn away a removed person, or a token from before their last "log out everywhere" or password
  // change. Tokens made before NEW-8 have no version and count as 0.
  const row = db.prepare('SELECT tokenVersion FROM users WHERE id = ?').get(payload.userId) as { tokenVersion: number } | undefined;
  if (!row || (payload.v ?? 0) !== row.tokenVersion) {
    return res.status(401).json({ error: 'Signed out' });
  }
  req.userId = payload.userId;
  req.tokenIssuedAt = payload.iat;
  // Someone acting on a kiosk tablet (NEW-36): the tablet must still be a kiosk, and only the everyday actions
  // of KIOSK_ALLOWED get through, even for a parent. Settings and edits need their own device; approvals are allowed.
  if (payload.kd !== undefined) {
    if (!db.prepare('SELECT 1 FROM kiosk_devices WHERE id = ?').get(payload.kd)) return res.status(401).json({ error: 'Signed out' });
    if (!kioskAllows(req.method, req.originalUrl)) {
      return res.status(403).json({ error: 'Not from the family tablet', code: 'kiosk' });
    }
    req.kioskDeviceId = payload.kd;
  }
  next();
}

/**
 * What a person can do on a kiosk tablet after their PIN (NEW-36). Their own pages load as usual (reading is
 * what that person may read anyway), except exports, notification settings (they hold channel keys), the
 * account and the kiosk set-up. Changes are only the everyday ones: mark chores done (with a photo when
 * Strict Mode asks), take back a Done, ask for or chip in on a reward, cheer, team up, roll on the Quest Trail, (a parent) approve or reject waiting chores and reward requests,
 * snooze or pin a chore for themselves, and close "What's new" and the notifications card.
 */
const KIOSK_NO_READ = /^\/api\/(export|csv|notify|hosted|kiosk|setup|trash)(\/|$)/;
const KIOSK_ALLOWED: Array<[string, RegExp]> = [
  ['POST', /^\/api\/tasks\/\d+\/(complete|snooze|pin)$/],
  ['DELETE', /^\/api\/tasks\/\d+\/(snooze|pin)$/],
  ['POST', /^\/api\/completions\/\d+\/photo$/],
  ['DELETE', /^\/api\/completions\/\d+$/],
  ['POST', /^\/api\/rewards\/\d+\/(redeem|contribute)$/],
  ['POST', /^\/api\/rewards\/redemptions\/\d+\/cancel$/],
  ['POST', /^\/api\/cheers$/],
  ['POST', /^\/api\/teamups(\/\d+\/(join|decline|leave))?$/],
  ['POST', /^\/api\/quest\/(roll|end-seen)$/],
  ['POST', /^\/api\/whats-new\/seen$/],
  ['POST', /^\/api\/notify\/card$/],
  // A parent's turn can say yes or no to what's waiting for them (the routes still check it's a parent)
  ['POST', /^\/api\/completions\/(\d+\/approve|approve-batch|reject-batch)$/],
  ['DELETE', /^\/api\/completions\/\d+\/reject$/],
  ['PUT', /^\/api\/rewards\/redemptions\/\d+$/],
];

export function kioskAllows(method: string, url: string): boolean {
  const path = url.split('?')[0].replace(/\/+$/, '');
  if (path.includes('..')) return false;
  if (method === 'GET') return !KIOSK_NO_READ.test(path);
  return KIOSK_ALLOWED.some(([m, re]) => m === method && re.test(path));
}

function tokenPayload(userId: number): TokenPayload {
  const row = db.prepare('SELECT tokenVersion FROM users WHERE id = ?').get(userId) as { tokenVersion: number } | undefined;
  const fid = isHosted() ? currentFamily()?.familyId : undefined;
  return { userId, v: row?.tokenVersion ?? 0, ...(fid && { fid }) };
}

/** A login token for this person, carrying their current token version. */
export function generateToken(userId: number): string {
  return jwt.sign(tokenPayload(userId), JWT_SECRET, { expiresIn: '30d' });
}

/**
 * A fresh login token for a request whose own is more than a day old, or null (BUG-47). The app saves it, so
 * a login lasts as long as the app is opened at least once in 30 days. The request has already passed the
 * token-version check, so a login ended by "Log out everywhere" or a new password is never renewed.
 */
export function renewedToken(req: AuthRequest): string | null {
  // A kiosk turn is never swapped for a real login
  if (req.kioskDeviceId !== undefined) return null;
  const age = Date.now() / 1000 - (req.tokenIssuedAt ?? 0);
  return req.userId && age > 24 * 60 * 60 ? generateToken(req.userId) : null;
}

/** A login token, plus the photos cookie for the same person (every answer that signs someone in uses this). */
export function loginToken(res: Response, userId: number): string {
  setFilesCookie(res, userId);
  return generateToken(userId);
}

// Photos (NEW-29). An <img> can't send the login header, so the server also sets a cookie that the browser
// sends only to the photo addresses (hosted/files.ts). It carries its own token, marked "files": the family
// routes refuse it like an operator token, so it can't be used for anything but loading photos.
const FILES_AUDIENCE = 'files';
const FILES_COOKIE = 'tq_files';
export type FilesViewer = { userId?: number; v?: number; fid?: string; kd?: number };

/** Where the cookie is sent: hosted photos are all under /api/files; self-hosted avatars stay open. */
const filesCookiePath = () => (isHosted() ? '/api/files' : '/api/proofs');
const filesCookieOptions = (res: Response) =>
  ({ httpOnly: true, sameSite: 'strict', secure: res.req.secure, path: filesCookiePath() }) as const;

export function setFilesCookie(res: Response, userId: number): void {
  const token = jwt.sign(tokenPayload(userId), JWT_SECRET, { audience: FILES_AUDIENCE, expiresIn: '30d' });
  res.cookie(FILES_COOKIE, token, { ...filesCookieOptions(res), maxAge: 30 * 24 * 60 * 60 * 1000 });
}

export function clearFilesCookie(res: Response): void {
  res.clearCookie(FILES_COOKIE, filesCookieOptions(res));
}

/** Who's asking for a photo, from the cookie (not yet checked against the person's token version). */
export function filesViewer(req: Request): FilesViewer | null {
  const pair = (req.headers.cookie ?? '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${FILES_COOKIE}=`));
  if (!pair) return null;
  try {
    return jwt.verify(decodeURIComponent(pair.slice(FILES_COOKIE.length + 1)), JWT_SECRET, { audience: FILES_AUDIENCE }) as FilesViewer;
  } catch {
    return null;
  }
}

/** A signature for a value in a link that needs no sign-in (a news email's unsubscribe link, NEW-34). */
export function linkSignature(purpose: string, value: string): string {
  return crypto.createHmac('sha256', JWT_SECRET).update(`${purpose}:${value}`).digest('base64url').slice(0, 32);
}

/** Logs this person out on every device: their existing tokens stop working. */
export function revokeTokens(userId: number): void {
  db.prepare('UPDATE users SET tokenVersion = tokenVersion + 1 WHERE id = ?').run(userId);
  // Their phones stop getting notifications too (NEW-5); a device that stays signed in signs up again
  db.prepare('DELETE FROM push_subscriptions WHERE userId = ?').run(userId);
}

// Kiosk tablets (NEW-36). The tablet's own token is marked "kiosk": the family routes refuse it like an operator
// token, so it only opens the kiosk routes (routes/kiosk.ts). A person's turn on the tablet is a normal login
// token with the tablet's id in it (kd): short, never renewed, and limited to KIOSK_ALLOWED above.
const KIOSK_AUDIENCE = 'kiosk';
export type KioskTokenPayload = { kd: number; fid?: string };
/** How long one person's turn on a kiosk can last; the tablet ends it sooner after a minute idle or on Done. */
export const KIOSK_TURN_MINUTES = 15;

export function signKioskToken(deviceId: number): string {
  const fid = isHosted() ? currentFamily()?.familyId : undefined;
  return jwt.sign({ kd: deviceId, ...(fid && { fid }) }, JWT_SECRET, { audience: KIOSK_AUDIENCE });
}

export function verifyKioskToken(token: string): KioskTokenPayload | null {
  try {
    return jwt.verify(token, JWT_SECRET, { audience: KIOSK_AUDIENCE }) as KioskTokenPayload;
  } catch {
    return null;
  }
}

/** A person's turn on a kiosk tablet, after their PIN. */
export function kioskTurnToken(userId: number, deviceId: number): string {
  return jwt.sign({ ...tokenPayload(userId), kd: deviceId }, JWT_SECRET, { expiresIn: `${KIOSK_TURN_MINUTES}m` });
}

/** The photos cookie for a kiosk tablet itself: it shows everyone's picture, never a proof photo. */
export function setKioskFilesCookie(res: Response, deviceId: number): void {
  const fid = isHosted() ? currentFamily()?.familyId : undefined;
  const token = jwt.sign({ kd: deviceId, ...(fid && { fid }) }, JWT_SECRET, { audience: FILES_AUDIENCE, expiresIn: '30d' });
  res.cookie(FILES_COOKIE, token, { ...filesCookieOptions(res), maxAge: 30 * 24 * 60 * 60 * 1000 });
}

// Operator-page tokens (hosted/operator.ts) are marked with their own audience and last 12 hours. The
// family routes refuse them above, and the operator routes refuse every token without it.
const OPERATOR_AUDIENCE = 'operator';
export type OperatorTokenPayload = { op: number; v: number };

export function signOperatorToken(payload: OperatorTokenPayload): string {
  return jwt.sign(payload, JWT_SECRET, { audience: OPERATOR_AUDIENCE, expiresIn: '12h' });
}

export function verifyOperatorToken(token: string): OperatorTokenPayload | null {
  try {
    return jwt.verify(token, JWT_SECRET, { audience: OPERATOR_AUDIENCE }) as OperatorTokenPayload;
  } catch {
    return null;
  }
}
