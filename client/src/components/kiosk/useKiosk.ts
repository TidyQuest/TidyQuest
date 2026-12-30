import { useEffect, useRef, useState } from 'react';
import {
  fill, KioskError, startTurn, turnFetch,
  type KioskBoard, type KioskChore, type KioskDone, type KioskPerson,
} from '../../utils/kiosk';

/**
 * What every kiosk layout shares (NEW-36): a turn on the board, the PIN it takes, ticking chores and taking a
 * Done back, picking who did a chore anyone can do, and the short message after each. The layouts
 * (components/kiosk) only arrange it.
 */

/** A turn on the board stays open this long after the last tap, like a turn in the app (KioskTurnBar) */
export const TURN_MS = 60_000;
/** The countdown shows for the last few seconds */
export const WARN_MS = 15_000;
const TOAST_MS = 3500;

export type T = (key: string) => string;
export type TaskName = (name: string, key: string | null) => string;

/** Someone's PIN was right: for a minute their taps need no PIN. A parent's turn ticks anyone's chores. */
export type Turn = { person: KioskPerson; token: string; parent: boolean; until: number };

/** A PIN being asked for, and what happens once it's right */
export type PinAsk = {
  id: number;
  /** Whose PIN; null asks which parent first */
  person: KioskPerson | null;
  /** The chore it's for, shown beside the keys */
  chore?: KioskChore | null;
  /** Whose chore it is (a parent's PIN ticks it for them) */
  owner?: KioskPerson | null;
  /** What it's for when it's not ticking a chore */
  what?: string;
  /** Offer "A parent can do it" */
  parentOk?: boolean;
  run: (turn: Turn) => void;
};

export type WhoAsk = { title: string; people: KioskPerson[]; then: (person: KioskPerson) => void };

export type Kiosk = ReturnType<typeof useKiosk>;

export function useKiosk(board: KioskBoard, reload: () => void, t: T, taskName: TaskName) {
  const [turn, setTurn] = useState<Turn | null>(null);
  const [ask, setAsk] = useState<PinAsk | null>(null);
  const [who, setWho] = useState<WhoAsk | null>(null);
  const [toast, setToast] = useState<{ text: string; id: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // Skip (Next up): chores put at the back of the line, until the board is next opened
  const [skipped, setSkipped] = useState<number[]>([]);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // The turn's clock ticks only while there's a turn; once it has run out the turn goes
  useEffect(() => {
    if (!turn) return;
    const timer = setInterval(() => {
      const at = Date.now();
      setNow(at);
      setTurn((tn) => (tn && tn.until <= at ? null : tn));
    }, 1000);
    return () => clearInterval(timer);
  }, [turn]);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const live = turn && turn.until > now ? turn : null;
  const participants = board.people.filter((p) => p.isParticipant);
  const grownUps = board.people.filter((p) => !p.isParticipant);
  /** The parents whose PIN can tick for a kid or take a Done back */
  const parents = board.people.filter((p) => p.role === 'admin' && p.hasPin);
  const choreName = (c: { name: string; translationKey: string | null }) => taskName(c.name, c.translationKey);

  const say = (text: string) => {
    clearTimeout(toastTimer.current);
    setToast({ text, id: Date.now() });
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  };

  const problem = (e: unknown): string => {
    if (e instanceof KioskError && e.status === 401) return t('kiosk.turnOver');
    const code = e instanceof KioskError ? String(e.body.error ?? '') : '';
    if (code.startsWith('already_done')) return t('kiosk.alreadyDone');
    if (['not_your_turn', 'claimed_by_team', 'not_assigned', 'forbidden'].includes(code)) return t('kiosk.notThisOne');
    if (code === 'not_yet_due' || code === 'before_start') return t('kiosk.notDue');
    if (code === 'repeat_limit_reached') return t('kiosk.limitReached');
    return t('kiosk.didntWork');
  };
  const failed = (e: unknown) => {
    if (e instanceof KioskError && e.status === 401) setTurn(null);
    say(problem(e));
  };

  const complete = (chore: KioskChore, owner: KioskPerson, tn: Turn) => {
    const forOther = tn.person.id !== owner.id;
    turnFetch<{ coinsEarned: number; pendingApproval: boolean }>(tn.token, `/tasks/${chore.id}/complete`, {
      method: 'POST', body: JSON.stringify(forOther ? { onBehalfOfUserId: owner.id } : {}),
    }).then((r) => {
      const name = owner.displayName;
      if (r.pendingApproval) say(fill(t('kiosk.toastWaiting'), { name }));
      else if (forOther) say(fill(t('kiosk.toastFor'), { chore: choreName(chore), name }));
      else if (board.gamification && r.coinsEarned > 0) say(fill(t('kiosk.toastCoins'), { name, n: r.coinsEarned }));
      else say(fill(t('kiosk.toastDone'), { name }));
    }).catch(failed).finally(reload);
  };

  const takeBack = (d: KioskDone, tn: Turn) => {
    turnFetch(tn.token, `/completions/${d.completionId}`, { method: 'DELETE' })
      .then(() => say(fill(t('kiosk.toastBack'), { chore: choreName(d) })))
      .catch(failed).finally(reload);
  };

  /** Runs `then` as this person: in their open turn, or once their PIN is right */
  const asPerson = (person: KioskPerson, then: (tn: Turn) => void, extra: Partial<Omit<PinAsk, 'id' | 'person' | 'run'>> = {}) => {
    if (live && live.person.id === person.id) return then(live);
    setAsk({ id: Date.now(), person, ...extra, run: then });
  };

  return {
    board, t, taskName, choreName, live, ask, who, toast, participants, grownUps, parents,
    /** Milliseconds left in the open turn */
    left: live ? live.until - now : 0,

    /** Tap your face or name: your PIN opens your turn */
    begin: (person: KioskPerson) => asPerson(person, () => {}),

    /** Done on a chore: as its owner (their turn, or their PIN), or ticked for them in a parent's open turn */
    tick: (chore: KioskChore, owner: KioskPerson) => {
      if (live && (live.person.id === owner.id || live.parent)) return complete(chore, owner, live);
      asPerson(owner, (tn) => complete(chore, owner, tn), { chore, owner, parentOk: owner.role !== 'admin' });
    },

    /** A chore anyone can do: the open turn's person does it, or pick who (then their PIN) */
    grab: (chore: KioskChore) => {
      if (live && !live.parent) return complete(chore, live.person, live);
      setWho({ title: fill(t('kiosk.whoDoes'), { chore: choreName(chore) }), people: participants, then: (p) => {
        if (live && (live.person.id === p.id || live.parent)) return complete(chore, p, live);
        asPerson(p, (tn) => complete(chore, p, tn), { chore, owner: p, parentOk: p.role !== 'admin' });
      } });
    },

    /**
     * Tapping a ✓: taking a Done back is a parent's, as on a phone. One still waiting for a parent's check
     * (Strict Mode) its doer can take back too.
     */
    untick: (d: KioskDone) => {
      const what = fill(t('kiosk.takeBackWhat'), { chore: choreName(d) });
      if (live && (live.parent || (d.pending && live.person.id === d.userId))) return takeBack(d, live);
      const doer = board.people.find((p) => p.id === d.userId);
      if (d.pending && doer?.hasPin) return asPerson(doer, (tn) => takeBack(d, tn), { what, parentOk: doer.role !== 'admin' });
      if (parents.length === 0) return say(t('kiosk.noParentPin'));
      setAsk({ id: Date.now(), person: parents.length === 1 ? parents[0] : null, what, run: (tn) => takeBack(d, tn) });
    },

    /** Rewards & more: your own pages, as a turn in the app (the same PIN carries over) */
    app: (person: KioskPerson) => asPerson(person, (tn) => startTurn(tn.token)),

    /** The PIN was right (PinPad): the turn opens and what was waiting for it runs */
    onPin: (person: KioskPerson, token: string) => {
      const waiting = ask;
      const tn: Turn = { person, token, parent: person.role === 'admin', until: Date.now() + TURN_MS };
      setTurn(tn);
      setNow(Date.now());
      setAsk(null);
      waiting?.run(tn);
    },
    cancelPin: () => setAsk(null),
    end: () => { setTurn(null); setAsk(null); },
    /** Any tap keeps the turn open a while longer */
    touch: () => {
      const at = Date.now();
      setTurn((tn) => (tn && tn.until > at && tn.until - at < TURN_MS - 1000 ? { ...tn, until: at + TURN_MS } : tn));
    },

    pickWho: (title: string, people: KioskPerson[], then: (p: KioskPerson) => void) => setWho({ title, people, then }),
    closeWho: () => setWho(null),

    skip: (chore: KioskChore) => setSkipped((s) => [...s.filter((id) => id !== chore.id), chore.id]),
    /** A line with the skipped chores moved to the back */
    order: (open: KioskChore[]) => [
      ...open.filter((c) => !skipped.includes(c.id)),
      ...skipped.map((id) => open.find((c) => c.id === id)).filter((c): c is KioskChore => !!c),
    ],
  };
}
