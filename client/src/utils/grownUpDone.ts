import { isKioskTurn } from './kiosk';

/**
 * What a Done tap does (FIX-37, FIX-43):
 * - 'pick': open "Who did it?" (a grown-up on a chore with two or more people to pick from, or on any chore when
 *   the family chose "Always ask")
 * - 'give': it goes to the chore's only person, someone other than the grown-up, with "went to … · Undo"
 * - 'change': count it as the grown-up's, with "counted as yours · Change" for a few seconds
 * - 'plain': just done (kids, a grown-up whose own chore it is, and a grown-up with nobody else who could get the credit)
 */
export type DoneMode = 'pick' | 'give' | 'change' | 'plain';

interface DoneTask {
  effectiveAssignedUserIds?: number[];
  assignedToChildren?: boolean;
  assignmentMode?: string;
  sharedCompletions?: Array<{ userId: number }>;
  completedTodayBy?: { userId: number } | null;
}
interface Person { id: number; role?: string; isParticipant?: number | boolean }

export const hasAssignees = (task: DoneTask) => (task.effectiveAssignedUserIds?.length ?? 0) > 0 || !!task.assignedToChildren;

/** Who "Who did it?" lists on an assigned chore: its people (or the room's owner), or every kid on a kids' chore */
export function assignedPeople<P extends Person>(task: DoneTask, people: P[]): P[] {
  const ids = task.effectiveAssignedUserIds ?? [];
  if (ids.length > 0) return people.filter((p) => ids.includes(p.id));
  if (task.assignedToChildren) return people.filter((p) => p.role === 'child' || p.role === undefined);
  return [];
}

/**
 * The one person a Done on an assigned chore can go to (FIX-43), or null: two or more, nobody, or a "first come"
 * chore someone already did today (the picker says who). On a shared chore, people who did their part today
 * don't count.
 */
export function onlyPerson<P extends Person>(task: DoneTask, people: P[] | undefined): P | null {
  const perPerson = task.assignmentMode === 'shared' || task.assignmentMode === 'custom';
  if (!perPerson && task.completedTodayBy) return null;
  const done = new Set(perPerson ? (task.sharedCompletions ?? []).map((c) => c.userId) : []);
  const left = assignedPeople(task, people ?? []).filter((p) => !done.has(p.id));
  return left.length === 1 ? left[0] : null;
}

/** Someone other than me who can get credit for a chore anyone can do */
export const someoneElseCanGetIt = (meId: number, people: Person[] | undefined) =>
  (people ?? []).some((p) => p.id !== meId && p.isParticipant !== 0 && p.isParticipant !== false);

export function doneMode(task: DoneTask, me: { id: number; role?: string }, people: Person[] | undefined, setting: 'mine' | 'ask' | undefined): DoneMode {
  if (me.role !== 'admin' && me.role !== 'member') return 'plain';
  // On the family's kiosk tablet a grown-up's Done always asks who did it (NEW-36)
  if (isKioskTurn()) return 'pick';
  if (hasAssignees(task)) {
    // Only one name to pick: no question (FIX-43)
    const only = onlyPerson(task, people);
    if (!only) return 'pick';
    return only.id === me.id ? 'plain' : 'give';
  }
  if (!someoneElseCanGetIt(me.id, people)) return 'plain';
  return setting === 'ask' ? 'pick' : 'change';
}
