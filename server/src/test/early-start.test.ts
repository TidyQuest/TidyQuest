import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTestApp, createAdmin, createUser, loginAs } from './setup';
import { at, wall } from '../utils/clock';
import { localDateStr } from '../utils/dateHelpers';
import type supertest from 'supertest';

// BUG-73 (issue #193): a Done before a chore's "Starts on" date counts, so an "Every N days" chore isn't due
// again on that date. Every test walks through days counted from today (day 0), always at noon.

let agent: supertest.Agent;
let token: string;
let room: number;
let today: ReturnType<typeof wall>;

const noon = (n: number) => at(today.year, today.month, today.date + n, 12);
const day = (n: number) => localDateStr(noon(n));
const goTo = (n: number) => vi.setSystemTime(noon(n));
const auth = (tok = token) => ({ Authorization: `Bearer ${tok}` });

beforeEach(async () => {
  today = wall(new Date());
  vi.useFakeTimers({ toFake: ['Date'] });
  goTo(0);
  ({ agent } = createTestApp());
  token = (await createAdmin(agent)).token;
  room = (await agent.post('/api/rooms').set(auth()).send({ name: 'Kitchen', roomType: 'kitchen' })).body.id;
});
afterEach(() => { vi.useRealTimers(); });

const add = async (body: object): Promise<number> =>
  (await agent.post(`/api/rooms/${room}/tasks`).set(auth()).send({ name: 'Clean dishwasher', effort: 2, ...body }).expect(201)).body.id;
const edit = (id: number, body: object) => agent.put(`/api/tasks/${id}`).set(auth()).send(body).expect(200);
const done = (id: number, tok = token) => agent.post(`/api/tasks/${id}/complete`).set(auth(tok)).send({});
/** The chore as its room shows it: the day it's next due, and its health */
async function look(id: number) {
  const t = ((await agent.get('/api/rooms').set(auth())).body as any[]).flatMap((r) => r.tasks).find((x: any) => x.id === id);
  return { due: localDateStr(new Date(t.nextDueAt)), health: t.health as number, shares: t.sharedCompletions as Array<{ userId: number }> | undefined };
}
const overdueIds = async () => ((await agent.get('/api/tasks/overdue').set(auth()).expect(200)).body as { id: number }[]).map((t) => t.id);

describe('Done before the start date: every N days', () => {
  it('is next due N days after it was done, not on the start date', async () => {
    const id = await add({ frequencyDays: 30, allowEarlyCompletion: true, startsOn: day(5) });
    expect((await look(id)).due).toBe(day(5));
    goTo(3);
    await done(id).expect(200);
    expect(await look(id)).toMatchObject({ due: day(33), health: 100 });
    // Two days after the start date it isn't overdue, in its room or in the overdue list
    goTo(7);
    const later = await look(id);
    expect(later.due).toBe(day(33));
    expect(later.health).toBeGreaterThan(80);
    expect(await overdueIds()).not.toContain(id);
    goTo(34);
    token = await loginAs(agent, 'admin', 'admin123'); // a login lasts 30 days
    expect((await look(id)).health).toBe(0);
    expect(await overdueIds()).toContain(id);
  });

  it('never comes due before the start date', async () => {
    const id = await add({ frequencyDays: 7, allowEarlyCompletion: true, startsOn: day(20) });
    goTo(2);
    await done(id).expect(200);
    expect(await look(id)).toMatchObject({ due: day(20), health: 100 });
    goTo(12);
    expect(await look(id)).toMatchObject({ due: day(20), health: 100 });
    goTo(20);
    expect((await look(id)).health).toBe(0);
    // Done again a week before it: that one counts from its own day
    goTo(15);
    await done(id).expect(200);
    expect((await look(id)).due).toBe(day(22));
  });

  it("a Done from before the date was set doesn't count: the chore is due on the new date", async () => {
    const id = await add({ frequencyDays: 30 });
    await done(id).expect(200);
    goTo(1);
    await edit(id, { startsOn: day(10) });
    expect(await look(id)).toMatchObject({ due: day(10), health: 100 });
    goTo(12);
    expect(await look(id)).toMatchObject({ due: day(10), health: 0 });
  });

  it('a new start date starts over; saving the chore with the same date does not', async () => {
    const id = await add({ frequencyDays: 30, startsOn: day(5) });
    goTo(3);
    await done(id).expect(200);
    await edit(id, { name: 'Clean the dishwasher', frequencyDays: 30, startsOn: day(5) });
    expect((await look(id)).due).toBe(day(33));
    goTo(4);
    await edit(id, { startsOn: day(10) });
    expect((await look(id)).due).toBe(day(10));
  });

  it('undo makes it due on the start date again, and the next early Done counts', async () => {
    const id = await add({ frequencyDays: 30, allowEarlyCompletion: true });
    await done(id).expect(200);
    goTo(1);
    await edit(id, { startsOn: day(10) });
    goTo(8);
    const completionId = (await done(id).expect(200)).body.completionId;
    expect((await look(id)).due).toBe(day(38));
    await agent.delete(`/api/completions/${completionId}`).set(auth()).expect(200);
    expect((await look(id)).due).toBe(day(10));
    goTo(9);
    await done(id).expect(200);
    expect((await look(id)).due).toBe(day(39));
  });

  it("a kid's early Done counts while it waits for approval, and from the day it was done once approved", async () => {
    const kid = await createUser(agent, token, { username: 'sam', displayName: 'Sam', password: 'pass123', role: 'child' });
    await agent.put('/api/users/strict-mode-config').set(auth()).send({ strictMode: true }).expect(200);
    const id = await add({ frequencyDays: 30, startsOn: day(5) });
    goTo(3);
    const waiting = await done(id, kid.token).expect(200);
    expect(waiting.body.pendingApproval).toBe(true);
    // The start date passes before a parent gets to it: it's waiting, so it can't be done a second time
    goTo(6);
    expect((await done(id).expect(409)).body.error).toBe('not_yet_due');
    await agent.post(`/api/completions/${waiting.body.completionId}/approve`).set(auth()).expect(200);
    expect((await look(id)).due).toBe(day(33));
  });

  it("a shared chore keeps the shares done before the start date", async () => {
    const sam = await createUser(agent, token, { username: 'sam', displayName: 'Sam', password: 'pass123', role: 'child' });
    const leo = await createUser(agent, token, { username: 'leo', displayName: 'Leo', password: 'pass123', role: 'child' });
    const id = await add({ frequencyDays: 14, startsOn: day(5), assignmentMode: 'shared', assignedUserIds: [sam.user.id, leo.user.id] });
    goTo(3);
    await done(id, sam.token).expect(200);
    // The other half is due from the start date; Sam's half stands
    goTo(6);
    const half = await look(id);
    expect([half.due, half.health]).toEqual([day(5), 0]);
    expect(half.shares!.map((s) => s.userId)).toEqual([sam.user.id]);
    expect((await done(id, sam.token).expect(409)).body.error).toBe('not_yet_due');
    await done(id, leo.token).expect(200);
    expect((await look(id)).due).toBe(day(20));
  });

  it("pausing and resuming before the start date isn't a Done", async () => {
    const id = await add({ frequencyDays: 30, startsOn: day(10) });
    goTo(1);
    await edit(id, { paused: true });
    goTo(4);
    await edit(id, { paused: false });
    expect((await look(id)).due).toBe(day(10));
  });

  it('a copy starts on the start date, and a restored backup remembers the early Done', async () => {
    const id = await add({ frequencyDays: 30, startsOn: day(5) });
    goTo(3);
    await done(id).expect(200);
    const copy = (await agent.post(`/api/tasks/${id}/duplicate`).set(auth()).expect(201)).body.id as number;
    expect((await look(copy)).due).toBe(day(5));
    const backup = (await agent.get('/api/export').set(auth()).expect(200)).body;
    token = (await agent.post('/api/import').set(auth()).send({ ...backup, confirm: true }).expect(200)).body.token ?? token;
    expect((await look(id)).due).toBe(day(33));
  });
});

describe('Done before the start date: set days', () => {
  it('stays due on its first scheduled day from the start date', async () => {
    const weekly = await add({ frequencyDays: 7, scheduleWeekdays: 1 << wall(noon(8)).weekday, startsOn: day(5), allowEarlyCompletion: true });
    goTo(3);
    await done(weekly).expect(200);
    expect((await look(weekly)).due).toBe(day(8));
    goTo(8);
    expect((await look(weekly)).health).toBe(0);
    await done(weekly).expect(200);
    expect((await look(weekly)).due).toBe(day(15));
  });
});
