import { describe, it, expect } from 'vitest';
import { join } from 'path';

// What a grown-up's Done tap does (FIX-37, FIX-43) is decided in the app (client/src/utils/grownUpDone.ts). It's
// plain TypeScript, so it's tested here; loaded by path so the server's own build leaves it out.
type Mode = 'pick' | 'give' | 'change' | 'plain';
interface Person { id: number; role?: string; isParticipant?: number }
interface Chore {
  effectiveAssignedUserIds?: number[];
  assignedToChildren?: boolean;
  assignmentMode?: string;
  sharedCompletions?: Array<{ userId: number }>;
  completedTodayBy?: { userId: number } | null;
}
interface GrownUpDone {
  doneMode: (task: Chore, me: Person, people: Person[] | undefined, setting: 'mine' | 'ask' | undefined) => Mode;
  onlyPerson: (task: Chore, people: Person[] | undefined) => Person | null;
}
const load = async () => (await import(join(__dirname, '../../../client/src/utils/grownUpDone.ts'))) as GrownUpDone;

const dad: Person = { id: 1, role: 'admin', isParticipant: 1 };
const mom: Person = { id: 2, role: 'member', isParticipant: 1 };
const leo: Person = { id: 3, role: 'child', isParticipant: 1 };
const maya: Person = { id: 4, role: 'child', isParticipant: 1 };
const family = [dad, mom, leo, maya];

describe('A grown-up\'s Done on a chore with only one person (FIX-43)', () => {
  it('their own chore: just done, no question, whatever the family setting', async () => {
    const { doneMode } = await load();
    for (const setting of ['mine', 'ask', undefined] as const) {
      expect(doneMode({ effectiveAssignedUserIds: [1] }, dad, family, setting)).toBe('plain');
      expect(doneMode({ effectiveAssignedUserIds: [2] }, mom, family, setting)).toBe('plain');
    }
  });

  it('a kid\'s chore or room: it goes to the kid (with Undo)', async () => {
    const { doneMode, onlyPerson } = await load();
    const chore = { effectiveAssignedUserIds: [3] };
    expect(doneMode(chore, dad, family, 'mine')).toBe('give');
    expect(doneMode(chore, mom, family, 'ask')).toBe('give');
    expect(onlyPerson(chore, family)).toBe(leo);
  });

  it('a kids\' chore in a family with one kid goes to that kid; with two, the picker asks', async () => {
    const { doneMode, onlyPerson } = await load();
    const chore = { assignedToChildren: true };
    expect(doneMode(chore, dad, [dad, mom, leo], 'mine')).toBe('give');
    expect(onlyPerson(chore, [dad, mom, leo])).toBe(leo);
    expect(doneMode(chore, dad, family, 'mine')).toBe('pick');
  });

  it('two or more people: the picker asks', async () => {
    const { doneMode, onlyPerson } = await load();
    expect(doneMode({ effectiveAssignedUserIds: [3, 4] }, dad, family, 'mine')).toBe('pick');
    expect(doneMode({ effectiveAssignedUserIds: [1, 3], assignmentMode: 'rotating' }, dad, family, 'mine')).toBe('pick');
    expect(onlyPerson({ effectiveAssignedUserIds: [3, 4] }, family)).toBeNull();
  });

  it('a shared chore counts only the people who haven\'t done their part today', async () => {
    const { doneMode, onlyPerson } = await load();
    const shared = (done: number[], mode = 'shared') => ({ effectiveAssignedUserIds: [1, 3], assignmentMode: mode, sharedCompletions: done.map((userId) => ({ userId })) });
    expect(doneMode(shared([]), dad, family, 'mine')).toBe('pick');
    expect(doneMode(shared([1]), dad, family, 'mine')).toBe('give');
    expect(onlyPerson(shared([1]), family)).toBe(leo);
    expect(doneMode(shared([3], 'custom'), dad, family, 'mine')).toBe('plain');
    expect(doneMode(shared([1, 3]), dad, family, 'mine')).toBe('pick'); // everyone's done: the picker says so
  });

  it('a "first come" chore someone already did today still opens the picker, which says who', async () => {
    const { doneMode } = await load();
    expect(doneMode({ effectiveAssignedUserIds: [3], completedTodayBy: { userId: 3 } }, dad, family, 'mine')).toBe('pick');
  });

  it('kids, and chores anyone can do, work as before (FIX-37)', async () => {
    const { doneMode } = await load();
    expect(doneMode({ effectiveAssignedUserIds: [4] }, leo, family, 'mine')).toBe('plain');
    expect(doneMode({}, dad, family, 'mine')).toBe('change');
    expect(doneMode({}, dad, family, 'ask')).toBe('pick');
    expect(doneMode({}, dad, [dad, { id: 5, role: 'member', isParticipant: 0 }], 'ask')).toBe('plain');
  });
});
