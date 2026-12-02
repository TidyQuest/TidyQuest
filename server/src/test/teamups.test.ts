import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestApp, createAdmin, createUser } from './setup';
import { setNotifyTransport, type Delivery } from '../utils/notify';
import { closeOldTeamups } from '../utils/teamups';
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
const HOUR = 3600000;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();

async function family() {
  const admin = await createAdmin(agent);
  const kid = (username: string, displayName: string) => createUser(agent, admin.token, { username, displayName, password: 'pass123', role: 'child' });
  const leo = await kid('leo', 'Leo');
  const maya = await kid('maya', 'Maya');
  const sam = await kid('sam', 'Sam');
  const room = (await agent.post('/api/rooms').set(auth(admin.token)).send({ name: 'Bathroom', roomType: 'other' })).body.id as number;
  const chore = async (name: string, coins: number, effort = 2) =>
    (await agent.post(`/api/rooms/${room}/tasks`).set(auth(admin.token)).send({ name, effort, onDemand: true, showInDashboard: true, customCoins: coins })).body.id as number;
  return { admin, leo, maya, sam, room, chore };
}
const earnedBy = (taskId: number) => (db.prepare('SELECT u.displayName AS who, c.coinsEarned AS coins, c.status FROM task_completions c JOIN users u ON u.id = c.userId WHERE c.taskId = ? ORDER BY u.displayName').all(taskId) as any[]);

describe('Team-ups: doing a chore together', () => {
  it('only works on ★★ chores and up (whatever their coins) (ENH-48)', async () => {
    const { leo, maya, chore } = await family();
    const start = (taskId: number) => agent.post('/api/teamups').set(auth(leo.token)).send({ taskId, partnerId: maya.user.id });
    expect((await start(await chore('Wipe sink', 12, 1))).body.error).toBe('not_teamable');
    expect((await start(await chore('Sweep step', 3, 2))).status).toBe(200);
    expect((await agent.post('/api/teamups').set(auth(leo.token)).send({ taskId: await chore('Tub', 12), partnerId: leo.user.id })).body.error).toBe('invalid_partner');
  });

  it('on someone\'s own chore, only they can start one, and a helper can finish it with them (issue #193)', async () => {
    const { admin, leo, maya, chore } = await family();
    const startAs = (token: string, taskId: number) => agent.post('/api/teamups').set(auth(token)).send({ taskId, partnerId: null });
    const duty = await chore('Leo duty', 12);
    db.prepare('INSERT INTO task_assignees (taskId, userId) VALUES (?, ?)').run(duty, leo.user.id);
    expect((await startAs(maya.token, duty)).body.error).toBe('not_assigned');
    expect((await startAs(leo.token, duty)).status).toBe(200);

    const owned = (await agent.post('/api/rooms').set(auth(admin.token)).send({ name: "Leo's Room", roomType: 'other', assignedUserId: leo.user.id })).body.id;
    const bed = (await agent.post(`/api/rooms/${owned}/tasks`).set(auth(admin.token)).send({ name: 'Make bed', effort: 2, onDemand: true, customCoins: 12 })).body.id;
    // The room page reads the rooms list
    const canStart = async (token: string) => ((await agent.get('/api/rooms').set(auth(token))).body as any[])
      .flatMap((r) => r.tasks ?? []).find((t: any) => t.id === bed)?.teamUp?.canStart;
    expect(await canStart(leo.token)).toBe(true);
    expect(await canStart(maya.token)).toBeFalsy();
    expect((await startAs(maya.token, bed)).body.error).toBe('not_assigned');
    // Maya can't see Leo's room (private rooms are hidden from kids), so only a parent can help there
    expect((await agent.post('/api/teamups').set(auth(leo.token)).send({ taskId: bed, partnerId: maya.user.id })).body.error).toBe('invalid_partner');
    const team = (await startAs(leo.token, bed)).body.teamup;
    expect((await agent.post(`/api/teamups/${team.id}/join`).set(auth(maya.token))).body.error).toBe('not_assigned');
    // With private rooms shown, a sibling can join and finish it with them
    db.prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('hidePrivateRooms', '0')").run();
    await agent.post(`/api/teamups/${team.id}/join`).set(auth(maya.token)).expect(200);
    await agent.post(`/api/tasks/${bed}/complete`).set(auth(maya.token)).expect(200);
    expect(earnedBy(bed).map((r) => r.who)).toEqual(['Leo', 'Maya']);
  });

  it('claims the chore for the team and gives everyone a share plus the team bonus', async () => {
    const { admin, leo, maya, sam, chore } = await family();
    const tub = await chore('Clean Shower & Tub', 12);
    const team = (await agent.post('/api/teamups').set(auth(leo.token)).send({ taskId: tub, partnerId: maya.user.id })).body.teamup;
    expect((await agent.post(`/api/teamups/${team.id}/join`).set(auth(sam.token))).body.error).toBe('not_invited');
    // Not claimed until someone joins; then Maya sees it on Home with their share
    const invite = (await agent.get('/api/dashboard').set(auth(maya.token))).body.teamups;
    expect(invite).toMatchObject([{ id: team.id, taskName: 'Clean Shower & Tub', canJoin: true, mine: false }]);
    await agent.post(`/api/teamups/${team.id}/join`).set(auth(maya.token)).expect(200);
    const blocked = await agent.post(`/api/tasks/${tub}/complete`).set(auth(sam.token));
    expect([blocked.status, blocked.body.error, blocked.body.names]).toEqual([409, 'claimed_by_team', ['Leo', 'Maya']]);
    const samSees = (await agent.get('/api/dashboard').set(auth(sam.token))).body.onDemandQuests.find((q: any) => q.id === tub);
    expect(samSees.teamUp.claimedBy).toEqual(['Leo', 'Maya']);

    // Either one taps Done: 12 × 1.2 ÷ 2 = 7 each
    const done = (await agent.post(`/api/tasks/${tub}/complete`).set(auth(maya.token))).body;
    expect([done.team, done.coinsEarned]).toEqual([true, 7]);
    expect(earnedBy(tub)).toEqual([{ who: 'Leo', coins: 7, status: 'approved' }, { who: 'Maya', coins: 7, status: 'approved' }]);
    const row = (await agent.get('/api/history').set(auth(admin.token))).body.history.find((h: any) => h.taskId === tub);
    expect(row.participants.map((p: any) => p.displayName).sort()).toEqual(['Leo', 'Maya']);
    expect((await agent.get('/api/dashboard').set(auth(maya.token))).body.teamups).toEqual([]);
  });

  it('lets a parent help a kid (the kid keeps the full coins), and multiplies each share', async () => {
    const { admin, leo, chore } = await family();
    const tub = await chore('Clean Shower & Tub', 12);
    await agent.post('/api/boosts').set(auth(admin.token)).send({ title: 'Party prep', multiplier: 2, startAt: at(-HOUR), endAt: at(HOUR) });
    const team = (await agent.post('/api/teamups').set(auth(admin.token)).send({ taskId: tub })).body.teamup;
    await agent.post(`/api/teamups/${team.id}/join`).set(auth(leo.token)).expect(200);
    await agent.post(`/api/tasks/${tub}/complete`).set(auth(leo.token)).expect(200);
    expect(earnedBy(tub)).toEqual([{ who: 'Admin', coins: 0, status: 'approved' }, { who: 'Leo', coins: 24, status: 'approved' }]);
  });

  it('under Strict Mode waits for one approval for the team; a rejection gives it back to the team', async () => {
    const { admin, leo, maya, chore } = await family();
    await agent.put('/api/users/strict-mode-config').set(auth(admin.token)).send({ strictMode: true });
    await agent.put('/api/features').set(auth(admin.token)).send({ teamBonus: 30 }).expect(200);
    const tub = await chore('Clean Shower & Tub', 12);
    const team = (await agent.post('/api/teamups').set(auth(leo.token)).send({ taskId: tub })).body.teamup;
    await agent.post(`/api/teamups/${team.id}/join`).set(auth(maya.token)).expect(200);
    expect((await agent.post(`/api/tasks/${tub}/complete`).set(auth(leo.token))).body.pendingApproval).toBe(true);
    let pending = (await agent.get('/api/completions/pending').set(auth(admin.token))).body.pending;
    expect(pending.map((p: any) => [p.displayName, p.coinsEarned])).toEqual([['Leo + Maya', 16]]); // 12 × 1.3 ÷ 2 = 8 each
    const onHome = (await agent.get('/api/dashboard').set(auth(admin.token))).body.pendingCompletions;
    expect(onHome.map((p: any) => p.displayName)).toEqual(['Leo + Maya']);

    await agent.delete(`/api/completions/${pending[0].id}/reject`).set(auth(admin.token)).expect(200);
    expect(earnedBy(tub)).toEqual([]);
    expect((db.prepare('SELECT status FROM teamups WHERE id = ?').get(team.id) as any).status).toBe('open');

    await agent.post(`/api/tasks/${tub}/complete`).set(auth(maya.token)).expect(200);
    pending = (await agent.get('/api/completions/pending').set(auth(admin.token))).body.pending;
    await agent.post(`/api/completions/${pending[0].id}/approve`).set(auth(admin.token)).expect(200);
    expect(earnedBy(tub)).toEqual([{ who: 'Leo', coins: 8, status: 'approved' }, { who: 'Maya', coins: 8, status: 'approved' }]);
  });

  it('undoes a team chore for everyone: coins back and the team-up open again', async () => {
    const { admin, leo, maya, chore } = await family();
    const tub = await chore('Clean Shower & Tub', 12);
    const team = (await agent.post('/api/teamups').set(auth(leo.token)).send({ taskId: tub })).body.teamup;
    await agent.post(`/api/teamups/${team.id}/join`).set(auth(maya.token)).expect(200);
    await agent.post(`/api/tasks/${tub}/complete`).set(auth(leo.token)).expect(200);
    const coinsOf = (id: number) => (db.prepare('SELECT coins FROM users WHERE id = ?').get(id) as { coins: number }).coins;
    expect([coinsOf(leo.user.id), coinsOf(maya.user.id)]).toEqual([7, 7]);

    const mayaRow = (db.prepare('SELECT id FROM task_completions WHERE taskId = ? AND userId = ?').get(tub, maya.user.id) as { id: number }).id;
    await agent.delete(`/api/completions/${mayaRow}`).set(auth(leo.token)).expect(409); // approved: a parent's job
    const res = await agent.delete(`/api/completions/${mayaRow}`).set(auth(admin.token)).expect(200);
    expect(res.body.coinsDeducted).toBe(14);
    expect(earnedBy(tub)).toEqual([]);
    expect([coinsOf(leo.user.id), coinsOf(maya.user.id)]).toEqual([0, 0]);
    expect((db.prepare('SELECT status FROM teamups WHERE id = ?').get(team.id) as any).status).toBe('open');
  });

  it("lets a teammate take back the team's Done while it waits for approval", async () => {
    const { admin, leo, maya, sam, chore } = await family();
    await agent.put('/api/users/strict-mode-config').set(auth(admin.token)).send({ strictMode: true });
    const tub = await chore('Clean Shower & Tub', 12);
    const team = (await agent.post('/api/teamups').set(auth(leo.token)).send({ taskId: tub })).body.teamup;
    await agent.post(`/api/teamups/${team.id}/join`).set(auth(maya.token)).expect(200);
    await agent.post(`/api/tasks/${tub}/complete`).set(auth(leo.token)).expect(200);
    const quest = (await agent.get('/api/dashboard').set(auth(maya.token))).body.onDemandQuests.find((q: any) => q.id === tub);
    expect(quest.myPendingCount).toBe(1);
    await agent.delete(`/api/completions/${quest.myPendingId}`).set(auth(sam.token)).expect(403);
    await agent.delete(`/api/completions/${quest.myPendingId}`).set(auth(maya.token)).expect(200);
    expect(earnedBy(tub)).toEqual([]);
    expect((db.prepare('SELECT status FROM teamups WHERE id = ?').get(team.id) as any).status).toBe('open');
    expect((await agent.get('/api/completions/pending').set(auth(admin.token))).body.pending).toEqual([]);
  });

  it('closes team-ups left open from an earlier day', async () => {
    const { leo, chore } = await family();
    const tub = await chore('Clean Shower & Tub', 12);
    const team = (await agent.post('/api/teamups').set(auth(leo.token)).send({ taskId: tub })).body.teamup;
    const status = () => (db.prepare('SELECT status FROM teamups WHERE id = ?').get(team.id) as { status: string }).status;
    expect(closeOldTeamups()).toBe(0);
    expect(status()).toBe('open');
    expect(closeOldTeamups(new Date(Date.now() + 24 * HOUR))).toBe(1);
    expect(status()).toBe('cancelled');
  });

  it('ends the invite when the chore gets done another way, and counts toward the Teamwork badge', async () => {
    const { leo, maya, chore } = await family();
    const tub = await chore('Clean Shower & Tub', 12);
    const team = (await agent.post('/api/teamups').set(auth(leo.token)).send({ taskId: tub, partnerId: maya.user.id })).body.teamup;
    await agent.post(`/api/tasks/${tub}/complete`).set(auth(maya.token)).expect(200);
    expect((db.prepare('SELECT status FROM teamups WHERE id = ?').get(team.id) as any).status).toBe('cancelled');

    for (let i = 0; i < 5; i++) {
      const t = await chore(`Job ${i}`, 10);
      const tu = (await agent.post('/api/teamups').set(auth(leo.token)).send({ taskId: t })).body.teamup;
      await agent.post(`/api/teamups/${tu.id}/join`).set(auth(maya.token)).expect(200);
      await agent.post(`/api/tasks/${t}/complete`).set(auth(leo.token)).expect(200);
    }
    const badge = ((await agent.get('/api/achievements').set(auth(maya.token))).body.me.achievements as any[]).find((a) => a.id === 'teamwork_5');
    expect(badge.unlocked).toBe(true);
  });

  it('lets someone say no thanks: a personal invite ends and the starter hears; an "anyone" invite just goes away for them', async () => {
    const { leo, maya, sam, chore } = await family();
    for (const [k, v] of [['notificationsEnabled', '1'], ['ntfyEnabled', '1'], ['ntfyTopic', 'family']]) db.prepare('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)').run(k, v);
    db.prepare("UPDATE users SET ntfyTopic = 'leo-phone' WHERE id = ?").run(leo.user.id);
    const tub = await chore('Clean Shower & Tub', 12);
    const personal = (await agent.post('/api/teamups').set(auth(leo.token)).send({ taskId: tub, partnerId: maya.user.id })).body.teamup;
    expect((await agent.post(`/api/teamups/${personal.id}/decline`).set(auth(sam.token))).body.error).toBe('not_invited');
    expect((await agent.post(`/api/teamups/${personal.id}/decline`).set(auth(leo.token))).status).toBe(404);
    await agent.post(`/api/teamups/${personal.id}/decline`).set(auth(maya.token)).expect(200);
    expect((db.prepare('SELECT status FROM teamups WHERE id = ?').get(personal.id) as any).status).toBe('cancelled');
    await new Promise((r) => setTimeout(r, 20));
    expect(sent.filter((d) => d.target === 'leo-phone').map((d) => d.message)).toEqual(['🤝 Maya can\'t do “Clean Shower & Tub” with you this time. You can ask someone else.']);
    expect((await agent.get('/api/dashboard').set(auth(leo.token))).body.teamups).toEqual([]);

    // The chore is free again: Leo asks anyone; Maya says no, Sam still sees it and joins
    const open = (await agent.post('/api/teamups').set(auth(leo.token)).send({ taskId: tub })).body.teamup;
    await agent.post(`/api/teamups/${open.id}/decline`).set(auth(maya.token)).expect(200);
    await agent.post(`/api/teamups/${open.id}/decline`).set(auth(maya.token)).expect(200);
    expect((db.prepare('SELECT status FROM teamups WHERE id = ?').get(open.id) as any).status).toBe('open');
    expect((await agent.get('/api/dashboard').set(auth(maya.token))).body.teamups).toEqual([]);
    expect((await agent.post(`/api/teamups/${open.id}/join`).set(auth(maya.token))).body.error).toBe('declined');
    expect((await agent.get('/api/dashboard').set(auth(sam.token))).body.teamups).toMatchObject([{ id: open.id, canJoin: true }]);
    await agent.post(`/api/teamups/${open.id}/join`).set(auth(sam.token)).expect(200);
    expect((await agent.post(`/api/teamups/${open.id}/decline`).set(auth(sam.token))).status).toBe(404);
  });
});
