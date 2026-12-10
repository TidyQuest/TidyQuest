import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestApp, createAdmin, createUser, familyField } from './setup';
import { setNotifyTransport, type Delivery } from '../utils/notify';
import { kioskAllows } from '../middleware/auth';
import type supertest from 'supertest';
import type Database from 'better-sqlite3';

let agent: supertest.Agent;
let db: InstanceType<typeof Database>;
let sent: Delivery[];
beforeEach(() => {
  ({ agent, db } = createTestApp());
  sent = [];
  setNotifyTransport(async (d) => { sent.push(d); return { ok: true }; });
});
afterEach(() => setNotifyTransport());
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function family() {
  const admin = await createAdmin(agent);
  const leo = await createUser(agent, admin.token, { username: 'leo', displayName: 'Leo', password: 'pass123', role: 'child' });
  const maya = await createUser(agent, admin.token, { username: 'maya', displayName: 'Maya', password: 'pass123', role: 'child' });
  const room = (await agent.post('/api/rooms').set(auth(admin.token)).send({ name: 'Kitchen', roomType: 'kitchen' })).body.id as number;
  const chore = (name: string, extra: object = {}) =>
    agent.post(`/api/rooms/${room}/tasks`).set(auth(admin.token)).send({ name, frequencyDays: 1, effort: 2, ...extra }).then((r) => r.body.id as number);
  // A tablet needs someone's PIN before it starts
  await setPin(admin.token, admin.user.id, '0000');
  const kiosk = (await agent.post('/api/kiosk/devices').set(auth(admin.token)).send({ name: 'Kitchen tablet' })).body as { token: string; device: { id: number } };
  return { admin, leo, maya, room, chore, kiosk };
}

function setPin(token: string, userId: number, pin: string) {
  return agent.put(`/api/kiosk/pin/${userId}`).set(auth(token)).send({ pin });
}
const turn = (kioskToken: string, userId: number, pin: string) => agent.post('/api/kiosk/switch').set(auth(kioskToken)).send({ userId, pin });

describe('Kiosk mode: setting up a tablet (NEW-36)', () => {
  it('only a parent turns a device into a kiosk, and its token opens nothing but the kiosk', async () => {
    const { leo, kiosk } = await family();
    expect((await agent.post('/api/kiosk/devices').set(auth(leo.token)).send({ name: 'Mine' })).status).toBe(403);
    expect(kiosk.token).toBeTruthy();
    // The tablet's own token isn't a login
    expect((await agent.get('/api/dashboard').set(auth(kiosk.token))).status).toBe(401);
    expect((await agent.get('/api/auth/me').set(auth(kiosk.token))).status).toBe(401);
    // And a login isn't a kiosk
    expect((await agent.get('/api/kiosk/board').set(auth(leo.token))).body.code).toBe('not-kiosk');
  });

  it('the family board shows everyone, today\'s chores with whose they are, and what is done', async () => {
    const { admin, leo, chore, kiosk } = await family();
    const dishes = await chore('Dishes', { assignedUserIds: [leo.user.id] });
    await chore('Sweep');
    await setPin(admin.token, leo.user.id, '1234');
    const board = (await agent.get('/api/kiosk/board').set(auth(kiosk.token))).body;
    expect(board.people.map((p: any) => p.displayName)).toEqual(['Leo', 'Maya', expect.any(String)]);
    expect(board.people.find((p: any) => p.id === leo.user.id).hasPin).toBe(true);
    expect(board.people.some((p: any) => 'pinHash' in p)).toBe(false);
    const names = board.chores.map((c: any) => c.name);
    expect(names).toEqual(expect.arrayContaining(['Dishes', 'Sweep']));
    expect(board.chores.find((c: any) => c.id === dishes).assignedUserIds).toEqual([leo.user.id]);
    expect(board.done).toEqual([]);
  });

  it('the board takes the colours and language of the parent who set it up', async () => {
    const { admin, kiosk, chore } = await family();
    await chore('Dishes');
    await agent.put(`/api/users/${admin.user.id}/profile`).set(auth(admin.token)).send({ theme: 'night', holidayColors: false, language: 'fr' }).expect(200);
    const board = (await agent.get('/api/kiosk/board').set(auth(kiosk.token))).body;
    expect(board).toMatchObject({ theme: 'night', holidayColors: false, language: 'fr', holidaysOff: [] });
    expect(board.chores[0]).toHaveProperty('roomAccent');
  });

  it('removing the tablet in Settings ends it, and every turn on it', async () => {
    const { admin, leo, kiosk } = await family();
    await setPin(admin.token, leo.user.id, '1234');
    const t = (await turn(kiosk.token, leo.user.id, '1234')).body.token;
    expect((await agent.get('/api/kiosk/devices').set(auth(admin.token))).body).toHaveLength(1);
    await agent.delete(`/api/kiosk/devices/${kiosk.device.id}`).set(auth(admin.token)).expect(200);
    expect((await agent.get('/api/kiosk/board').set(auth(kiosk.token))).status).toBe(401);
    expect((await agent.get('/api/dashboard').set(auth(t))).status).toBe(401);
  });

  it('turning kiosk mode off takes a parent\'s password and signs that parent in', async () => {
    const { admin, leo, kiosk } = await family();
    expect((await agent.post('/api/kiosk/exit').set(auth(kiosk.token)).send({ password: 'nope' })).status).toBe(401);
    // A kid's password isn't a parent's
    expect((await agent.post('/api/kiosk/exit').set(auth(kiosk.token)).send({ password: 'pass123' })).status).toBe(401);
    void leo;
    const out = await agent.post('/api/kiosk/exit').set(auth(kiosk.token)).send({ password: 'admin123' });
    expect(out.status).toBe(200);
    expect(out.body.user.id).toBe(admin.user.id);
    expect(out.body.user.pinHash).toBeUndefined();
    expect((await agent.get('/api/kiosk/board').set(auth(kiosk.token))).status).toBe(401);
  });

  it('is a feature switch: off, the tablet shows nothing and no new kiosk can be made', async () => {
    const { admin, kiosk } = await family();
    db.prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('features', ?)").run(JSON.stringify({ kiosk: false, rescue: false }));
    expect((await agent.get('/api/kiosk/board').set(auth(kiosk.token))).body.code).toBe('kiosk-off');
    expect((await agent.post('/api/kiosk/devices').set(auth(admin.token)).send({ name: 'Two' })).body.code).toBe('kiosk-off');
  });
});

describe('Kiosk mode: PINs and turns (NEW-36)', () => {
  it('a parent sets anyone\'s PIN; everyone else only their own; always 4 digits', async () => {
    const { admin, leo, maya } = await family();
    expect((await setPin(leo.token, maya.user.id, '1111')).status).toBe(403);
    expect((await setPin(leo.token, leo.user.id, '12a4')).body.code).toBe('bad-pin');
    expect((await setPin(leo.token, leo.user.id, '4321')).status).toBe(200);
    expect((await setPin(admin.token, maya.user.id, '1111')).status).toBe(200);
    // Never in a login answer or a backup
    expect((await agent.post('/api/auth/login').send({ username: 'leo', password: 'pass123', ...familyField() })).body.user.pinHash).toBeUndefined();
    const backup = (await agent.get('/api/export').set(auth(admin.token))).body;
    expect(backup.users.some((u: any) => 'pinHash' in u)).toBe(false);
  });

  it('the right PIN gives a short turn as that person; no PIN yet says so', async () => {
    const { admin, leo, maya, chore, kiosk } = await family();
    const dishes = await chore('Dishes');
    expect((await turn(kiosk.token, maya.user.id, '1234')).body.code).toBe('no-pin');
    await setPin(admin.token, leo.user.id, '1234');
    const ok = await turn(kiosk.token, leo.user.id, '1234');
    expect(ok.status).toBe(200);
    expect(ok.body.user.displayName).toBe('Leo');
    expect(ok.body.user.pinHash).toBeUndefined();
    // As Leo: see Today and mark a chore done
    expect((await agent.get('/api/dashboard').set(auth(ok.body.token))).body.currentUser.id).toBe(leo.user.id);
    expect((await agent.post(`/api/tasks/${dishes}/complete`).set(auth(ok.body.token)).send({})).status).toBe(200);
    const board = (await agent.get('/api/kiosk/board').set(auth(kiosk.token))).body;
    expect(board.done.map((d: any) => [d.name, d.userId])).toEqual([['Dishes', leo.user.id]]);
    // The tablet's token can't be used to switch on someone else's behalf without a PIN
    expect((await turn(kiosk.token, leo.user.id, '')).body.code).toBe('wrong-pin');
  });

  it('a turn is locked down, even a parent\'s: no settings, edits or coin changes', async () => {
    const { admin, leo, room, kiosk } = await family();
    await setPin(admin.token, admin.user.id, '9999');
    const t = (await turn(kiosk.token, admin.user.id, '9999')).body.token;
    const blocked = [
      agent.post(`/api/rooms/${room}/tasks`).set(auth(t)).send({ name: 'X', frequencyDays: 1 }),
      agent.post(`/api/users/${leo.user.id}/adjust-coins`).set(auth(t)).send({ amount: 100 }),
      agent.get('/api/export').set(auth(t)),
      agent.get('/api/notify/settings').set(auth(t)),
      agent.put(`/api/kiosk/pin/${leo.user.id}`).set(auth(t)).send({ pin: '0000' }),
      agent.post('/api/kiosk/devices').set(auth(t)).send({ name: 'More' }),
      agent.post('/api/auth/logout-others').set(auth(t)),
    ];
    for (const r of await Promise.all(blocked)) expect(r.body.code).toBe('kiosk');
    // /me never swaps a turn for a full login
    const me = await agent.get('/api/auth/me').set(auth(t));
    expect(me.status).toBe(200);
    expect(me.body.renewedToken).toBeUndefined();
  });

  it('a parent\'s turn can approve or reject what waits for them; a kid\'s turn can\'t', async () => {
    const { admin, leo, chore, kiosk } = await family();
    await setPin(admin.token, leo.user.id, '1234');
    await setPin(admin.token, admin.user.id, '9999');
    db.prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('strictMode', '1')").run();
    const leoTurn = (await turn(kiosk.token, leo.user.id, '1234')).body.token;
    const done = async (name: string) =>
      (await agent.post(`/api/tasks/${await chore(name, { assignedUserIds: [leo.user.id] })}/complete`).set(auth(leoTurn)).send({})).body.completionId as number;
    const [mop, dishes] = [await done('Mop'), await done('Dishes')];
    const kidTry = await agent.post(`/api/completions/${mop}/approve`).set(auth(leoTurn));
    expect(kidTry.status).toBe(403);
    expect(kidTry.body.code).toBeUndefined();
    const dadTurn = (await turn(kiosk.token, admin.user.id, '9999')).body.token;
    expect((await agent.post(`/api/completions/${mop}/approve`).set(auth(dadTurn))).status).toBe(200);
    expect((await agent.delete(`/api/completions/${dishes}/reject`).set(auth(dadTurn)).send({})).status).toBe(200);
    expect(db.prepare('SELECT COUNT(*) AS n FROM task_completions WHERE id = ?').get(mop)).toEqual({ n: 1 });
  });

  it('5 wrong PINs lock that person on that tablet for 15 minutes and tell the parents', async () => {
    for (const [k, v] of [['notificationsEnabled', '1'], ['ntfyEnabled', '1'], ['ntfyTopic', 'family']]) {
      db.prepare('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)').run(k, v);
    }
    const { admin, leo, maya, kiosk } = await family();
    await setPin(admin.token, leo.user.id, '1234');
    await setPin(admin.token, maya.user.id, '5678');
    for (let i = 4; i >= 1; i--) expect((await turn(kiosk.token, leo.user.id, '0000')).body.triesLeft).toBe(i);
    expect((await turn(kiosk.token, leo.user.id, '0000')).body.code).toBe('pin-locked');
    // Now even the right PIN waits
    expect((await turn(kiosk.token, leo.user.id, '1234')).body.code).toBe('pin-locked');
    // Maya isn't affected
    expect((await turn(kiosk.token, maya.user.id, '5678')).status).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    expect(sent.filter((d) => d.message.includes('Too many wrong PINs for Leo'))).toHaveLength(1);
  });

  it('the third lock in a day turns the PIN off there until a parent sets it again', async () => {
    const { admin, leo, kiosk } = await family();
    await setPin(admin.token, leo.user.id, '1234');
    const lockOnce = async () => {
      for (let i = 0; i < 5; i++) await turn(kiosk.token, leo.user.id, '0000');
      db.prepare('UPDATE kiosk_pin_locks SET lockedUntil = ? WHERE userId = ?').run(new Date(Date.now() - 1000).toISOString(), leo.user.id);
    };
    await lockOnce();
    await lockOnce();
    expect((await turn(kiosk.token, leo.user.id, '1234')).status).toBe(200);
    await lockOnce();
    expect((await turn(kiosk.token, leo.user.id, '1234')).body.code).toBe('pin-off');
    await setPin(admin.token, leo.user.id, '2468');
    expect((await turn(kiosk.token, leo.user.id, '2468')).status).toBe(200);
  });
});

describe('Kiosk mode: layouts, and ticking chores from the board (NEW-36)', () => {
  it('a tablet starts on Family + me, and a parent picks its layout', async () => {
    const { admin, leo, kiosk } = await family();
    expect((await agent.get('/api/kiosk/board').set(auth(kiosk.token))).body.layout).toBe('family');
    expect((await agent.get('/api/kiosk/devices').set(auth(admin.token))).body[0].layout).toBe('family');
    const patch = (token: string, layout: unknown) => agent.patch(`/api/kiosk/devices/${kiosk.device.id}`).set(auth(token)).send({ layout });
    expect((await patch(leo.token, 'glance')).status).toBe(403);
    expect((await patch(admin.token, 'cards')).body.code).toBe('bad-layout');
    expect((await patch(admin.token, 'glance')).status).toBe(200);
    expect((await agent.get('/api/kiosk/board').set(auth(kiosk.token))).body.layout).toBe('glance');
    expect((await agent.patch('/api/kiosk/devices/9999').set(auth(admin.token)).send({ layout: 'faces' })).status).toBe(404);
    // Picked when the tablet is started
    const second = (await agent.post('/api/kiosk/devices').set(auth(admin.token)).send({ name: 'Hall', layout: 'next' })).body;
    expect(second.device.layout).toBe('next');
    expect((await agent.get('/api/kiosk/board').set(auth(second.token))).body.layout).toBe('next');
    expect((await agent.post('/api/kiosk/devices').set(auth(admin.token)).send({ name: 'Hall', layout: 'cards' })).body.code).toBe('bad-layout');
  });

  it('kiosk mode can\'t start while nobody has a PIN', async () => {
    const admin = await createAdmin(agent);
    const start = () => agent.post('/api/kiosk/devices').set(auth(admin.token)).send({ name: 'Kitchen tablet' });
    const refused = await start();
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('no-pins');
    await setPin(admin.token, admin.user.id, '1234');
    expect((await start()).status).toBe(201);
  });

  it('the board says whose chores are done per person, in what order, and who is in kid mode', async () => {
    const { leo, maya, chore, kiosk } = await family();
    const together = await chore('Tidy toys', { assignedUserIds: [leo.user.id, maya.user.id], assignmentMode: 'shared' });
    const turns = await chore('Feed the cat', { assignedUserIds: [leo.user.id, maya.user.id], assignmentMode: 'rotating' });
    db.prepare('UPDATE tasks SET rotationCurrentUserId = ? WHERE id = ?').run(maya.user.id, turns);
    db.prepare('UPDATE users SET kidMode = 1 WHERE id = ?').run(leo.user.id);
    const board = (await agent.get('/api/kiosk/board').set(auth(kiosk.token))).body;
    const c = board.chores.find((x: any) => x.id === together);
    expect(c.assignmentMode).toBe('shared');
    expect(typeof c.health).toBe('number');
    // A chore that takes turns is only on the list of the person whose turn it is
    expect(board.chores.find((x: any) => x.id === turns).assignedUserIds).toEqual([maya.user.id]);
    expect(board.people.find((p: any) => p.id === leo.user.id).kidMode).toBe(true);
    expect(board.people.find((p: any) => p.id === maya.user.id).kidMode).toBe(false);
  });

  it('a turn ticks chores from the board: your own, or a parent\'s for a kid (who gets the coins), and a parent takes them back', async () => {
    const { admin, leo, chore, kiosk } = await family();
    const dishes = await chore('Dishes', { assignedUserIds: [leo.user.id] });
    const sweep = await chore('Sweep', { assignedUserIds: [leo.user.id] });
    await setPin(admin.token, leo.user.id, '1234');
    const leoTurn = (await turn(kiosk.token, leo.user.id, '1234')).body.token as string;
    const own = await agent.post(`/api/tasks/${dishes}/complete`).set(auth(leoTurn)).send({});
    expect(own.body).toMatchObject({ pendingApproval: false });
    expect(own.body.coinsEarned).toBeGreaterThan(0);
    const parentTurn = (await turn(kiosk.token, admin.user.id, '0000')).body.token as string;
    const forKid = await agent.post(`/api/tasks/${sweep}/complete`).set(auth(parentTurn)).send({ onBehalfOfUserId: leo.user.id });
    expect(forKid.body).toMatchObject({ pendingApproval: false });
    expect((db.prepare('SELECT userId FROM task_completions WHERE id = ?').get(forKid.body.completionId) as { userId: number }).userId).toBe(leo.user.id);
    const board = (await agent.get('/api/kiosk/board').set(auth(kiosk.token))).body;
    expect(board.done.map((d: any) => d.taskId).sort()).toEqual([dishes, sweep].sort());
    // A kid's Done that waits for a parent's check (Strict Mode) is on the board as done, waiting; the kid can take that one back
    db.prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('strictMode', '1')").run();
    const mop = await chore('Mop', { assignedUserIds: [leo.user.id] });
    const waiting = await agent.post(`/api/tasks/${mop}/complete`).set(auth(leoTurn)).send({});
    expect(waiting.body.pendingApproval).toBe(true);
    const withWaiting = (await agent.get('/api/kiosk/board').set(auth(kiosk.token))).body;
    expect(withWaiting.done.find((d: any) => d.taskId === mop)).toMatchObject({ userId: leo.user.id, pending: true });
    expect(withWaiting.done.find((d: any) => d.taskId === dishes).pending).toBeUndefined();
    expect((await agent.delete(`/api/completions/${waiting.body.completionId}`).set(auth(leoTurn))).status).toBe(200);
    // Taking a Done back is a parent's, as on a phone
    expect((await agent.delete(`/api/completions/${own.body.completionId}`).set(auth(leoTurn))).status).toBe(409);
    expect((await agent.delete(`/api/completions/${own.body.completionId}`).set(auth(parentTurn))).status).toBe(200);
    expect((await agent.get('/api/kiosk/board').set(auth(kiosk.token))).body.done.map((d: any) => d.taskId)).toEqual([sweep]);
  });
});

describe('kioskAllows', () => {
  it('lets the everyday actions through and nothing else', () => {
    expect(kioskAllows('POST', '/api/tasks/12/complete')).toBe(true);
    expect(kioskAllows('GET', '/api/dashboard?x=1')).toBe(true);
    expect(kioskAllows('POST', '/api/rewards/3/redeem')).toBe(true);
    expect(kioskAllows('PUT', '/api/tasks/12')).toBe(false);
    // Approving gets through (the route checks it's a parent); changing who did it doesn't
    expect(kioskAllows('POST', '/api/completions/4/approve')).toBe(true);
    expect(kioskAllows('PUT', '/api/rewards/redemptions/4')).toBe(true);
    expect(kioskAllows('POST', '/api/completions/4/change')).toBe(false);
    expect(kioskAllows('POST', '/api/rewards/redemptions/4/refund')).toBe(false);
    expect(kioskAllows('POST', '/api/tasks/12/complete/../../users')).toBe(false);
    // Their own pages load; exports and notification settings don't
    expect(kioskAllows('GET', '/api/rooms/3/tasks')).toBe(true);
    expect(kioskAllows('GET', '/api/export')).toBe(false);
    expect(kioskAllows('GET', '/api/csv/tasks')).toBe(false);
    expect(kioskAllows('GET', '/api/notify/people')).toBe(false);
    expect(kioskAllows('POST', '/api/notify/card')).toBe(true);
  });
});
