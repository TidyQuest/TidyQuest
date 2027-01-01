import { createHash, generateKeyPairSync } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAdmin, createTestApp, createUser, HOSTED_RUN } from './setup';
import { kioskTurnToken } from '../middleware/auth';

const issuer = 'https://id.example.test';
const origin = 'https://chores.example.test';
const base = '/api/auth/oidc';
const redirect = `${origin}${base}/callback`;
const clientId = 'tidyquest';
const password = 'local-password';

function configure() {
  vi.stubEnv('OIDC_ISSUER', issuer);
  vi.stubEnv('OIDC_REDIRECT_URI', redirect);
  vi.stubEnv('OIDC_CLIENT_ID', clientId);
  vi.stubEnv('OIDC_CLIENT_SECRET', 'test-client-secret');
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('keeps OIDC off without complete HTTPS settings and in hosted mode', async () => {
  configure();
  vi.stubEnv('OIDC_PROVIDER_NAME', 'Private login');
  if (!HOSTED_RUN) vi.stubEnv('OIDC_REDIRECT_URI', 'http://chores.example.test/api/auth/oidc/callback');
  const { agent } = createTestApp();
  expect((await agent.get(base)).body).toEqual({ issuer: null });
  await agent.post(`${base}/start`).set('Origin', origin).send({}).expect(404);
  await agent.get(`${base}/callback`).expect(404);
});

it.runIf(!HOSTED_RUN).each([['  Family ID  ', 'Family ID'], ['  ', 'OpenID Connect'], [undefined, 'OpenID Connect']])(
  'uses a display name (%s) without changing the issuer or exposing credentials',
  async (name, providerName) => {
    configure();
    vi.stubEnv('OIDC_PROVIDER_NAME', name);
    const { agent } = createTestApp();
    expect((await agent.get(base)).body).toEqual({ issuer, providerName });
  },
);

// Stub only the provider's HTTP transport. Exercise discovery, PKCE, signature and claim checks
// in the real openid-client library, and use the application's regular SQLite and login routes.
describe.runIf(!HOSTED_RUN)('OpenID Connect', () => {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
  let agent: ReturnType<typeof createTestApp>['agent'];
  let db: ReturnType<typeof createTestApp>['db'];
  let token: string;
  let params: URLSearchParams;
  let claims: Record<string, unknown>;
  let signingKey: typeof keys.privateKey;
  let exchanges: number;
  let metadata: Record<string, unknown>;
  let onExchange: (() => Promise<void>) | undefined;

  beforeEach(async () => {
    configure();
    exchanges = 0;
    onExchange = undefined;
    claims = {};
    signingKey = keys.privateKey;
    metadata = {
      issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`,
      jwks_uri: `${issuer}/keys`, id_token_signing_alg_values_supported: ['RS256'],
    };
    vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit) => {
      const url = String(input);
      if (url === `${issuer}/.well-known/openid-configuration`) return Response.json(metadata);
      if (url === `${issuer}/keys`) return Response.json({ keys: [keys.publicKey.export({ format: 'jwk' })] });
      if (url !== `${issuer}/token`) throw new Error('Unexpected request');
      exchanges++;
      await onExchange?.();
      const body = new URLSearchParams(String(init.body));
      expect(body.get('redirect_uri')).toBe(redirect);
      expect(body.get('code')).toBe('test-code');
      expect(createHash('sha256').update(body.get('code_verifier')!).digest('base64url')).toBe(params.get('code_challenge'));
      const idToken = jwt.sign({
        iss: issuer, sub: 'person-1', aud: clientId, nonce: params.get('nonce'),
        exp: Math.floor(Date.now() / 1000) + 60, auth_time: Math.floor(Date.now() / 1000),
        preferred_username: 'admin', email: 'admin@example.test',
        ...claims,
      }, signingKey, { algorithm: 'RS256' });
      return Response.json({ id_token: idToken, access_token: 'provider-only', token_type: 'Bearer' });
    });
    ({ agent, db } = createTestApp());
    ({ token } = await createAdmin(agent, 'admin', password));
  });

  const post = (path: string) => agent.post(base + path).set('Origin', origin);
  const auth = () => `Bearer ${token}`;
  const cookie = (res: { headers: Record<string, any> }) =>
    res.headers['set-cookie'].at(-1).split(';')[0] as string;
  const callback = () => `${base}/callback?code=test-code&state=${params.get('state')}`;

  async function start(link = false) {
    const request = post(link ? '/link/start' : '/start');
    if (link) request.set('Authorization', auth());
    const res = await request.send({}).expect(200);
    expect(res.headers['set-cookie'][0]).toMatch(/^__Host-tq-oidc=.*Path=\/;.*HttpOnly; Secure; SameSite=Lax/);
    params = new URL(res.body.url).searchParams;
    expect(params.get('scope')).toBe(link ? 'openid profile' : 'openid');
    expect(params.get('prompt')).toBe('login');
    expect(params.get('max_age')).toBe('0');
    expect(params.get('redirect_uri')).toBe(redirect);
    expect(params.get('code_challenge_method')).toBe('S256');
    expect(params.get('nonce')).toBeTruthy();
    expect(params.get('state')).toBeTruthy();
    expect(res.text).not.toContain('test-client-secret');
    return cookie(res);
  }

  async function authorize(link = false) {
    const browser = await start(link);
    const res = await agent.get(callback()).set('Cookie', browser).expect(303);
    expect(res.headers.location).toBe(`${link ? '/profile' : '/login'}?oidc=ready`);
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers.location).not.toContain('test-code');
    return browser;
  }

  async function prepareLink() {
    const browser = await authorize(true);
    const res = await agent.get(`${base}/link`).set('Authorization', auth()).set('Cookie', browser).expect(200);
    expect(res.body.pending.subject).toBe('person-1');
    expect(res.body.pending.label).toBe('admin');
    return { browser, confirmation: res.body.pending.confirmation };
  }
  function confirm(browser: string, confirmation: string, pw = password) {
    return post('/link').set('Authorization', auth()).set('Cookie', browser).send({ password: pw, confirmation });
  }
  const finish = (browser: string) => post('/finish').set('Cookie', browser).send({});
  function seedLink() {
    db.prepare('INSERT INTO oidc_links VALUES (1, ?, ?)').run(issuer, 'person-1');
  }

  it('links only after explicit password confirmation, signs in once, then disconnects and revokes sessions', async () => {
    const { browser, confirmation } = await prepareLink();
    await finish(browser).expect(403);
    await confirm(browser, confirmation, 'wrong').expect(403);
    await confirm(browser, 'wrong').expect(403);
    await confirm(browser, confirmation).expect(200);
    await confirm(browser, confirmation).expect(403);
    const ticket = await authorize();
    const signedIn = await finish(ticket).expect(200);
    expect(Object.keys(signedIn.body)).toEqual(['token']);
    expect(signedIn.text).not.toContain('provider-only');
    expect(signedIn.headers['set-cookie']).not.toEqual(expect.arrayContaining([expect.stringMatching(/^tq_files=/)]));
    await finish(ticket).expect(403);
    const me = (value: string) => agent.get('/api/auth/me').set('Authorization', `Bearer ${value}`);
    const profile = await me(signedIn.body.token).expect(200);
    expect(profile.body.username).toBe('admin');
    expect(profile.body.passwordHash).toBeUndefined();
    expect(profile.headers['set-cookie']).toEqual(expect.arrayContaining([expect.stringMatching(/^tq_files=/)]));
    const inFlight = await authorize();
    const removed = await post('/unlink').set('Authorization', auth()).send({ password }).expect(200);
    await finish(inFlight).expect(403);
    await me(signedIn.body.token).expect(401);
    await me(removed.body.token).expect(200);
    await agent.post('/api/auth/login').send({ username: 'admin', password }).expect(200);
  });

  it('never auto-registers or matches names, emails or subjects from another issuer', async () => {
    db.prepare('INSERT INTO oidc_links VALUES (1, ?, ?)').run('https://old.example.test', 'person-1');
    const browser = await start();
    await agent.get(callback()).set('Cookie', browser).expect('location', '/login?oidc=error');
    expect(db.prepare('SELECT count(*) AS n FROM users').get()).toEqual({ n: 1 });
    await finish(browser).expect(403);
  });

  it('rejects duplicate links, another local login and signed-out linking sessions', async () => {
    seedLink();
    const child = await createUser(agent, token, { username: 'kid', displayName: 'Kid', password });
    const admin = token;
    token = child.token;
    const { browser, confirmation } = await prepareLink();
    token = admin;
    await confirm(browser, confirmation).expect(403);
    token = child.token;
    await confirm(browser, confirmation).expect(409);
    const next = await prepareLink();
    token = (await agent.post('/api/auth/logout-others').set('Authorization', auth()).send({})).body.token;
    await confirm(next.browser, next.confirmation).expect(403);
    expect(db.prepare('SELECT userId FROM oidc_links').all()).toEqual([{ userId: 1 }]);
  });

  it('ignores missing cookies, wrong or duplicate state, and accepts a valid callback once', async () => {
    seedLink();
    const browser = await start();
    await agent.get(callback()).expect('location', '/login?oidc=error');
    await agent.get(callback() + 'x').set('Cookie', browser).expect('location', '/login?oidc=error');
    await agent.get(callback() + '&state=another').set('Cookie', browser).expect('location', '/login?oidc=error');
    expect(exchanges).toBe(0);
    await agent.get(callback()).set('Cookie', browser).expect('location', '/login?oidc=ready');
    await agent.get(callback()).set('Cookie', browser).expect('location', '/login?oidc=error');
    expect(exchanges).toBe(1);
    await agent.post('/api/auth/logout').set('Cookie', browser).expect(200);
    await finish(browser).expect(403);
  });

  it.each([true, false])('requires fresh authentication even with a provider session (link=%s)', async link => {
    if (!link) seedLink();
    const page = link ? '/profile' : '/login';
    for (const time of [undefined, Math.floor(Date.now() / 1000) - 90, Math.floor(Date.now() / 1000) + 90]) {
      claims.auth_time = time;
      const stale = await start(link);
      await agent.get(callback()).set('Cookie', stale).expect('location', `${page}?oidc=error`);
      await finish(stale).expect(403);
    }
  });

  it('expires attempts and verified sign-ins', async () => {
    seedLink();
    const ticket = await authorize();
    const expired = await start();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 301_000);
    await agent.get(callback()).set('Cookie', expired).expect('location', '/login?oidc=error');
    await finish(ticket).expect(403);
    expect(exchanges).toBe(1);
  });

  it('cancels a pending link; route variants never disconnect the account', async () => {
    const { browser, confirmation } = await prepareLink();
    await post('/cancel').set('Authorization', auth()).set('Cookie', browser).send({}).expect(200);
    await confirm(browser, confirmation).expect(403);
    seedLink();
    await post('/link/').set('Authorization', auth()).send({ password }).expect(403);
    expect(db.prepare('SELECT userId FROM oidc_links').all()).toEqual([{ userId: 1 }]);
  });

  it('does not resurrect a session if logout happens during token exchange', async () => {
    seedLink();
    const browser = await start();
    onExchange = async () => {
      await agent.post('/api/auth/logout').set('Cookie', browser).expect(200);
    };
    await agent.get(callback()).set('Cookie', browser).expect('location', '/login?oidc=error');
    expect(exchanges).toBe(1);
    await finish(browser).expect(403);
  });

  it('rejects a cancelled authorization without reflecting provider messages or contacting the token endpoint', async () => {
    const browser = await start();
    const result = await agent.get(`${base}/callback?state=${params.get('state')}&error=access_denied&error_description=private`)
      .set('Cookie', browser).expect('location', '/login?oidc=error');
    expect(result.text).not.toContain('private');
    await agent.get(callback()).set('Cookie', browser).expect('location', '/login?oidc=error');
    expect(exchanges).toBe(0);
  });

  it('applies local password limits and never transfers a link when an account is replaced', async () => {
    seedLink();
    for (let n = 0; n < 5; n++) {
      await post('/unlink').set('Authorization', auth()).send({ password: 'wrong' }).expect(403);
    }
    await post('/unlink').set('Authorization', auth()).send({ password }).expect(429);
    expect(db.prepare('SELECT userId FROM oidc_links').all()).toEqual([{ userId: 1 }]);
    db.prepare('DELETE FROM users WHERE id=1').run();
    expect(db.prepare('SELECT * FROM oidc_links').all()).toEqual([]);
  });

  it.each(['issuer', 'audience', 'nonce', 'signature', 'expiry', 'subject'])('rejects invalid %s', async which => {
    seedLink();
    if (which === 'issuer') claims.iss = 'https://other.example.test';
    if (which === 'audience') claims.aud = 'other-client';
    if (which === 'nonce') claims.nonce = 'different';
    if (which === 'signature') signingKey = other.privateKey;
    if (which === 'expiry') claims.exp = 1;
    if (which === 'subject') claims.sub = '';
    const browser = await start();
    await agent.get(callback()).set('Cookie', browser).expect('location', '/login?oidc=error');
    expect(exchanges).toBe(1);
    await finish(browser).expect(403);
  });

  it('rejects cross-origin requests, unavailable providers and kiosk linking; password login remains available', async () => {
    await agent.post(`${base}/start`).set('Origin', 'https://other.example.test').send({}).expect(403);
    await post('/link/start').send({}).expect(401);
    db.prepare("INSERT INTO kiosk_devices (id,name) VALUES (1,'Kitchen')").run();
    const turn = `Bearer ${kioskTurnToken(1, 1)}`;
    await post('/link/start').set('Authorization', turn).send({}).expect(403);
    await agent.get(`${base}/link`).set('Authorization', turn).expect(403);
    metadata.issuer = 'https://other.example.test';
    await post('/start').send({}).expect(503);
    await agent.post('/api/auth/login').send({ username: 'admin', password }).expect(200);
  });

  it('enforces login permissions, drops credentials on reset and excludes them from exports', async () => {
    seedLink();
    const backup = await agent.get('/api/export').set('Authorization', auth()).expect(200);
    expect(backup.text).not.toContain('person-1');
    const ticket = await authorize();
    db.prepare('UPDATE users SET canLogIn=0 WHERE id=1').run();
    await finish(ticket).expect(403);
    db.prepare('UPDATE users SET canLogIn=1 WHERE id=1').run();
    await agent.put('/api/users/1/password').set('Authorization', auth())
      .send({ currentPassword: password, newPassword: 'new-password' }).expect(200);
    expect(db.prepare('SELECT * FROM oidc_links').all()).toEqual([]);
  });

  it('clears links on import and ignores identities supplied in a backup', async () => {
    seedLink();
    const ticket = await authorize();
    const backup = await agent.get('/api/export').set('Authorization', auth()).expect(200);
    await agent.post('/api/import').set('Authorization', auth())
      .send({ ...backup.body, oidc_links: [{ userId: 1, issuer, subject: 'person-1' }] }).expect(200);
    expect(db.prepare('SELECT * FROM oidc_links').all()).toEqual([]);
    await finish(ticket).expect(403);
  });
});
