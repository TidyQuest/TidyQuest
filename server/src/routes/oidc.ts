import { Router, type Express, type Request, type Response } from 'express';
import type { Configuration } from 'openid-client';
import db from '../database';
import { isHosted } from '../hosted/context';
import { authMiddleware, generateToken, revokeTokens, type AuthRequest } from '../middleware/auth';
import { checkOwnPassword, TOO_MANY_TRIES } from '../utils/passwords';
import { checkRateLimit } from '../utils/throttle';
import { clientIp } from './auth';

const COOKIE = '__Host-tq-oidc';
const LOGIN_MS = 5 * 60_000;
const CONFIRM_MS = 2 * 60_000;
const CLOCK_SKEW_MS = 30_000;
const cookieOptions = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' } as const;
const failure = { error: 'OpenID Connect sign-in failed' };

function httpsUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('Expected HTTPS');
  return url;
}

function settings() {
  const { OIDC_ISSUER: issuer, OIDC_CLIENT_ID: id, OIDC_CLIENT_SECRET: secret, OIDC_REDIRECT_URI: redirect } = process.env;
  if (isHosted() || !(issuer || id || secret || redirect)) return;
  try {
    if (issuer && id && secret && redirect) {
      const callback = httpsUrl(redirect);
      if (!/[?#]/.test(issuer) && !issuer.includes('/.well-known/') &&
          redirect === `${callback.origin}/api/auth/oidc/callback`) {
        const providerName = process.env.OIDC_PROVIDER_NAME?.trim() || 'OpenID Connect';
        return { issuer, server: httpsUrl(issuer), id, secret, callback, providerName };
      }
    }
  } catch { /* Don't log configuration values. Password login must still work. */ }
  console.warn('[auth] Invalid or incomplete OIDC settings; OpenID Connect is disabled.');
}

type Account = { id: number; tokenVersion: number; passwordHash: string };
type Owner = Pick<Account, 'id' | 'tokenVersion'>;
type Attempt = { kind: 'start' | 'exchanging'; state: string; nonce: string; verifier: string; link?: Owner };
type Verified = { kind: 'login' | 'link'; owner: Owner; subject: string; label?: string; confirmation: string };
type Flow = (Attempt | Verified) & { expires: number };

function account(id: number) {
  return db.prepare('SELECT * FROM users WHERE id = ? AND canLogIn != 0').get(id) as Account | undefined;
}

function linkedUser(issuer: string, subject: string) {
  return db.prepare(`SELECT id, tokenVersion FROM users JOIN oidc_links ON users.id = oidc_links.userId
    WHERE issuer = ? AND subject = ? AND canLogIn != 0`).get(issuer, subject) as Owner | undefined;
}

export function mountOidc(app: Express) {
  const router = Router();
  app.use('/api/auth/oidc', router);
  const config = settings();
  router.get('/', (_req, res) => res.json({ issuer: config?.issuer ?? null, providerName: config?.providerName }));
  if (!config) {
    router.use((_req, res) => res.sendStatus(404));
    return;
  }
  const { issuer, server, id, secret, callback } = config;

  // Lazy discovery: a provider outage must not delay startup or local logins. Retry failures.
  let provider: Promise<Configuration> | undefined;
  function discover(oidc: typeof import('openid-client')) {
    return provider ??= oidc.discovery(server, id, { client_secret: secret }, oidc.ClientSecretBasic(secret), {
      execute: [oidc.enableNonRepudiationChecks], timeout: 8,
    }).then(client => {
      const metadata = client.serverMetadata();
      if (metadata.issuer !== issuer || !metadata.authorization_endpoint || !metadata.token_endpoint || !metadata.jwks_uri) {
        throw new Error('Invalid provider metadata');
      }
      [metadata.authorization_endpoint, metadata.token_endpoint, metadata.jwks_uri].forEach(httpsUrl);
      return client;
    }).catch(error => { provider = undefined; throw error; });
  }

  // One short-lived flow per browser. The random handle stays in an HttpOnly cookie, independent
  // of the public state. A restart discards pending flows. Never keep provider tokens.
  const flows = new Map<string, Flow>();
  const handle = (req: Request) => req.headers.cookie?.split(/;\s*/).find(c => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? '';
  function current(req: Request) {
    const flow = flows.get(handle(req));
    return flow && flow.expires > Date.now() ? flow : undefined;
  }
  function save(res: Response, key: string, flow: Attempt) {
    flows.delete(handle(res.req));
    for (const [k, item] of flows) if (item.expires <= Date.now()) flows.delete(k);
    if (flows.size >= 512) throw new Error('Too many pending logins');
    flows.set(key, { ...flow, expires: Date.now() + LOGIN_MS });
    res.cookie(COOKIE, key, { ...cookieOptions, maxAge: LOGIN_MS + CONFIRM_MS });
  }
  function consume(req: Request, res: Response) {
    flows.delete(handle(req));
    res.clearCookie(COOKIE, cookieOptions);
  }
  app.post('/api/auth/logout', (req, res, next) => {
    if (handle(req)) consume(req, res);
    next();
  });

  router.use((req, res, next) => {
    res.set('Referrer-Policy', 'no-referrer');
    if (req.method === 'POST' && (req.get('Origin') !== callback.origin || !req.is('application/json'))) {
      return res.status(403).json(failure);
    }
    next();
  });

  async function start(req: AuthRequest, res: Response) {
    if (!checkRateLimit(`oidc:${clientIp(req)}`)) return res.status(429).json(TOO_MANY_TRIES);
    const user = req.userId ? account(req.userId) : undefined;
    if (req.userId && !user) return res.status(403).json(failure);
    const link = user && { id: user.id, tokenVersion: user.tokenVersion };
    try {
      const oidc = await import('openid-client');
      const client = await discover(oidc);
      const state = oidc.randomState(), nonce = oidc.randomNonce(), verifier = oidc.randomPKCECodeVerifier();
      const url = oidc.buildAuthorizationUrl(client, {
        redirect_uri: callback.href, scope: link ? 'openid profile' : 'openid', response_type: 'code', state, nonce,
        prompt: 'login', max_age: '0',
        code_challenge_method: 'S256', code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      });
      save(res, oidc.randomState(), { kind: 'start', state, nonce, verifier, link });
      res.json({ url: url.href });
    } catch { res.status(503).json(failure); }
  }
  router.post('/start', start);
  router.post('/link/start', authMiddleware, start);

  router.get('/callback', async (req, res) => {
    const flow = current(req);
    if (flow?.kind !== 'start') return res.redirect(303, '/login?oidc=error');
    const page = flow.link ? '/profile' : '/login';
    const url = new URL(callback);
    url.search = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
    const states = url.searchParams.getAll('state');
    if (states.length !== 1 || states[0] !== flow.state) return res.redirect(303, `${page}?oidc=error`);
    flow.kind = 'exchanging'; // Before the first await: consume once, but allow logout to cancel it.
    try {
      const oidc = await import('openid-client');
      const tokens = await oidc.authorizationCodeGrant(await discover(oidc), url, {
        expectedState: flow.state, expectedNonce: flow.nonce, pkceCodeVerifier: flow.verifier, idTokenExpected: true,
        maxAge: LOGIN_MS / 1000,
      });
      const claims = tokens.claims();
      const subject = claims?.sub;
      if (typeof subject !== 'string' || !/^[\x20-\x7e]{1,255}$/.test(subject)) throw new Error('Invalid subject');
      // On a shared browser, require a fresh provider login even for an already linked account.
      const started = flow.expires - LOGIN_MS;
      if (!claims?.auth_time || claims.auth_time * 1000 < started - CLOCK_SKEW_MS ||
          claims.auth_time * 1000 > Date.now() + CLOCK_SKEW_MS) throw new Error('Fresh sign-in required');
      const label = claims?.preferred_username ?? claims?.name;
      const owner = flow.link ?? linkedUser(issuer, subject);
      if (!owner || current(req) !== flow) throw new Error('No matching login');
      flows.set(handle(req), {
        kind: flow.link ? 'link' : 'login', owner, subject, confirmation: oidc.randomState(),
        label: typeof label === 'string' ? label.slice(0, 120) : undefined, expires: Date.now() + CONFIRM_MS,
      });
      res.redirect(303, `${page}?oidc=ready`);
    } catch {
      flows.delete(handle(req));
      // No provider error text, authorization codes or tokens in the redirect, response or logs.
      res.redirect(303, `${page}?oidc=error`);
    }
  });

  router.post('/finish', (req, res) => {
    const flow = current(req);
    if (flow?.kind !== 'login') return res.status(403).json(failure);
    consume(req, res);
    const owner = linkedUser(issuer, flow.subject);
    if (!owner || owner.id !== flow.owner.id || owner.tokenVersion !== flow.owner.tokenVersion) {
      return res.status(403).json(failure);
    }
    // Let /me set the photos cookie only after the browser accepts this login. A late response
    // arriving after logout in another tab must not restore access to photos.
    res.json({ token: generateToken(owner.id) });
  });

  function pending(req: AuthRequest, user: Account) {
    const flow = current(req);
    if (flow?.kind === 'link' && flow.owner.id === user.id && flow.owner.tokenVersion === user.tokenVersion) return flow;
  }
  router.get('/link', authMiddleware, (req: AuthRequest, res) => {
    const user = account(req.userId!);
    if (!user || req.kioskDeviceId !== undefined) return res.status(403).json(failure);
    const linked = db.prepare('SELECT issuer, subject FROM oidc_links WHERE userId = ?').get(user.id);
    const flow = pending(req, user);
    res.json({ issuer, linked, pending: flow && { subject: flow.subject, label: flow.label, confirmation: flow.confirmation } });
  });
  router.post('/cancel', authMiddleware, (req, res) => {
    consume(req, res);
    res.json({ success: true });
  });

  // Always require a live, non-kiosk login and the local password *after* showing the exact
  // external identity. Never match an email/name, accept a subject from the client or create a user.
  function confirmPassword(req: AuthRequest, res: Response, next: () => void) {
    const user = account(req.userId!);
    if (!user) return res.status(403).json(failure);
    const check = checkOwnPassword(`:${user.id}`, req.body.password, user.passwordHash);
    if (check === 'blocked') return res.status(429).json(TOO_MANY_TRIES);
    if (check !== 'ok') return res.status(403).json({ ...failure, code: 'wrong-password' });
    next();
  }
  router.post('/link', authMiddleware, confirmPassword, (req: AuthRequest, res) => {
    const user = account(req.userId!)!;
    const flow = pending(req, user);
    if (!flow || flow.confirmation !== req.body.confirmation) return res.status(403).json(failure);
    consume(req, res);
    const inserted = db.prepare('INSERT INTO oidc_links (userId, issuer, subject) VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
      .run(user.id, issuer, flow.subject);
    if (!inserted.changes) return res.status(409).json(failure);
    res.json({ success: true });
  });
  router.post('/unlink', authMiddleware, confirmPassword, (req: AuthRequest, res) => {
    consume(req, res);
    db.transaction(() => {
      db.prepare('DELETE FROM oidc_links WHERE userId = ?').run(req.userId!);
      revokeTokens(req.userId!);
    })();
    res.json({ success: true, token: generateToken(req.userId!) });
  });
}
