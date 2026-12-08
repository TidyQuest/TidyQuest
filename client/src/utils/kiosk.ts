/**
 * Kiosk mode (NEW-36): this device is the family's shared tablet. It keeps the kiosk token (not anyone's login)
 * under KIOSK_KEY; a person's turn after their PIN is a short login token in the usual place, and ending the turn
 * forgets it and reloads, so nothing of theirs stays on screen for the next person.
 */
const KIOSK_KEY = 'tidyquest_kiosk';
const TOKEN_KEY = 'tidyquest_token';

const read = (key: string): string | null => {
  try { return localStorage.getItem(key); } catch { return null; }
};

export const kioskToken = (): string | null => read(KIOSK_KEY);
export const isKioskDevice = (): boolean => !!kioskToken();
/** Someone is having a turn on this kiosk tablet */
export const isKioskTurn = (): boolean => isKioskDevice() && !!read(TOKEN_KEY);

/** This device becomes a kiosk: the parent's login goes, the kiosk token stays. */
export function becomeKiosk(token: string): void {
  localStorage.setItem(KIOSK_KEY, token);
  localStorage.removeItem(TOKEN_KEY);
  window.location.href = '/';
}

/** Kiosk mode is off on this device (a parent's password, or the tablet was removed in Settings). */
export function leaveKiosk(loginToken?: string): void {
  localStorage.removeItem(KIOSK_KEY);
  if (loginToken) localStorage.setItem(TOKEN_KEY, loginToken);
  else localStorage.removeItem(TOKEN_KEY);
  window.location.href = '/';
}

export function startTurn(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
  window.location.href = '/';
}

/** Back to the family board */
export function endTurn(): void {
  localStorage.removeItem(TOKEN_KEY);
  window.location.href = '/';
}

/** Event the app listens for to say "not from the family tablet" when a turn tries something it can't do */
export const KIOSK_BLOCKED_EVENT = 'tidyquest-kiosk-blocked';

/**
 * How the tablet shows the family's day, picked per tablet in Settings → Kiosk mode: Next up (the default),
 * Glance & tap, Who's here? and Family + me (components/kiosk).
 */
export const KIOSK_LAYOUTS = ['next', 'glance', 'faces', 'family'] as const;
export type KioskLayout = typeof KIOSK_LAYOUTS[number];

export type KioskPerson = {
  id: number; displayName: string; role: 'admin' | 'member' | 'child'; avatarColor: string; avatarType?: string; avatarPreset?: string | null;
  avatarPhotoUrl?: string | null; coins: number; currentStreak: number; isParticipant: boolean; hasPin: boolean; kidMode: boolean;
};
export type KioskChore = {
  id: number; name: string; translationKey: string | null; iconKey: string | null; roomName: string; roomColor: string | null;
  roomAccent: string | null; overdueDays: number; assignedUserIds: number[]; assignedToChildren: boolean; timerMinutes: number | null;
  /** Lower is more needed (the app's order) */
  health: number;
  assignmentMode: string;
};
export type KioskDone = {
  completionId: number; taskId: number; userId: number; name: string; translationKey: string | null; iconKey: string | null; completedAt: string;
  /** Done, waiting for a parent's check (Strict Mode) */
  pending?: boolean;
};
export type KioskBoard = {
  dataVersion: number;
  device: { id: number; name: string };
  layout: KioskLayout;
  people: KioskPerson[];
  chores: KioskChore[];
  done: KioskDone[];
  familyGoal: { target: number; prize: string; total: number; reached: boolean } | null;
  quietHours: { start: string | null; end: string | null };
  turnMinutes: number;
  gamification: boolean;
  language: string;
  /** The colours of the parent who set the tablet up (a turn shows the person's own) */
  theme: string | null;
  holidayColors: boolean;
  holidaysOff: string[];
  features: Record<string, boolean>;
  look?: string | null;
  strictMode: boolean;
  timeZone: string;
};

/** What the board's look needs from App (theme, family look, holiday styling) */
export type KioskStyle = { theme: string | null; look: string | null; seasonal: boolean; holidaysOff: string[]; holidayColors: boolean };
export const kioskStyleOf = (b: KioskBoard): KioskStyle => ({
  theme: b.theme, look: b.look ?? null, seasonal: b.features?.seasonal !== false, holidaysOff: b.holidaysOff ?? [], holidayColors: b.holidayColors,
});

export class KioskError extends Error {
  status: number;
  body: Record<string, unknown>;
  constructor(status: number, body: Record<string, unknown>) {
    super(String(body.error ?? 'Request failed'));
    this.status = status;
    this.body = body;
  }
}

/** A call as the person whose turn it is on the board (their PIN's short token), without leaving the board */
export async function turnFetch<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new KioskError(res.status, body);
  return body as T;
}

/** A call with the tablet's own token (the board, a PIN, turning kiosk mode off). */
export async function kioskFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api/kiosk${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kioskToken() ?? ''}` },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new KioskError(res.status, body);
  return body as T;
}

/** Whether a 'HH:MM' window (it may cross midnight) holds this minute of the day */
export function inWindow(start: string | null, end: string | null, minuteOfDay: number): boolean {
  const m = (s: string | null) => {
    const hit = /^(\d{1,2}):(\d{2})$/.exec(s ?? '');
    return hit ? Number(hit[1]) * 60 + Number(hit[2]) : null;
  };
  const a = m(start);
  const b = m(end);
  if (a === null || b === null || a === b) return false;
  return a < b ? minuteOfDay >= a && minuteOfDay < b : minuteOfDay >= a || minuteOfDay < b;
}

/** Whose chore this is on the board: its people, every kid on a kids' chore, or nobody (anyone can do it). */
export function choreOwners(chore: KioskChore, people: KioskPerson[]): number[] {
  if (chore.assignedUserIds.length > 0) return chore.assignedUserIds;
  if (chore.assignedToChildren) return people.filter((p) => p.role === 'child').map((p) => p.id);
  return [];
}

/** Done for this person today: on a 'shared' or 'custom' chore everyone on it does their own part; the rest count once */
export function doneFor(chore: KioskChore, personId: number, done: KioskDone[]): KioskDone | undefined {
  const perPerson = chore.assignmentMode === 'shared' || chore.assignmentMode === 'custom';
  return done.find((d) => d.taskId === chore.id && (!perPerson || d.userId === personId));
}

/** The longest overdue first, then the most needed (the app's One thing at a time order) */
const byNeed = (a: KioskChore, b: KioskChore) => b.overdueDays - a.overdueDays || a.health - b.health || a.id - b.id;

/** A person's chores today: the ones still to do, in order, and the ones they did */
export function choresOf(board: KioskBoard, personId: number): { open: KioskChore[]; done: KioskDone[] } {
  const open = board.chores
    .filter((c) => choreOwners(c, board.people).includes(personId) && !doneFor(c, personId, board.done))
    .sort(byNeed);
  return { open, done: board.done.filter((d) => d.userId === personId) };
}

/** Chores that are nobody's in particular and still to do: anyone can do them, the first Done counts */
export const upForGrabs = (board: KioskBoard): KioskChore[] =>
  board.chores.filter((c) => choreOwners(c, board.people).length === 0 && !board.done.some((d) => d.taskId === c.id)).sort(byNeed);

/** "{name} did it" style texts */
export const fill = (text: string, vars: Record<string, string | number>): string =>
  Object.entries(vars).reduce((out, [k, v]) => out.split(`{${k}}`).join(String(v)), text);
