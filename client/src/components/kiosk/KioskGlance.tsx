import { useEffect, useRef, useState } from 'react';
import { LockIcon, UsersIcon } from '../icons/UIIcons';
import { choresOf, fill, upForGrabs, type KioskPerson } from '../../utils/kiosk';
import { Avatar, ChoreTicks, Clock, FullScreenButton, GoalBar, PinAskView, Ring, type LayoutProps } from './KioskParts';
import { leftText } from './kioskHelpers';
import { FamilyTicks } from './KioskTurnScreen';
import { WARN_MS, type Kiosk } from './useKiosk';

/** Each person (then the family) has the spotlight this long */
const ROTATE_MS = 8000;
/** A tap holds the spotlight this long after the last tap, unless a turn is open */
const HOLD_MS = 60_000;

type View = { kind: 'person'; id: number } | { kind: 'family' } | { kind: 'grabs' } | { kind: 'kids' };
const same = (a: View, b: View) => a.kind === b.kind && (a.kind !== 'person' || (b.kind === 'person' && a.id === b.id));

/**
 * Glance & tap: two zones. The top is for reading from across the room: a big clock and a spotlight with one
 * person's chores, then the family's day, taking turns every few seconds. The strip along the bottom is for
 * touching: everyone's face. Tap yours and the spotlight holds on your list while the strip turns into your PIN
 * pad; after the PIN, tap chores up top to tick them, and the strip has Up for grabs, Rewards & more and Done.
 */
export function KioskGlance({ k, lang, onExit }: LayoutProps) {
  const { board, t, live, ask } = k;
  const [now, setNow] = useState(() => Date.now());
  const [held, setHeld] = useState<{ view: View; until: number } | null>(null);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const slides: View[] = [...k.participants.map((p) => ({ kind: 'person' as const, id: p.id })), { kind: 'family' }];
  const holding = held && (live || ask || now < held.until) ? held.view : null;
  // While nobody touches it, the spotlight follows the clock (so every tablet in the house shows the same one)
  const slide = Math.floor(now / ROTATE_MS) % slides.length;
  const view = holding ?? slides[slide];
  // `now` is at most a second old: near enough for a minute's hold
  const hold = (v: View) => setHeld({ view: v, until: now + HOLD_MS });
  const person = view.kind === 'person' ? board.people.find((p) => p.id === view.id) ?? null : null;
  const nextSlide = slides[(slide + 1) % slides.length];
  const nextName = nextSlide.kind === 'person' ? board.people.find((p) => p.id === nextSlide.id)?.displayName ?? '' : t('kiosk.title');
  // Back and forward by hand (arrows, a swipe or a dot): that card holds, like a tap on a face. Not during a turn.
  const at = slides.findIndex((s) => same(s, view));
  const canMove = !live && !ask && at >= 0;
  const move = (by: number) => { if (canMove) hold(slides[(at + by + slides.length) % slides.length]); };
  // Where a finger went down on the spotlight, and whether it just swiped (that tap mustn't tick a chore)
  const swipe = useRef<{ x: number; moved: boolean }>({ x: NaN, moved: false });
  const slideName = (v: View) => v.kind === 'person' ? board.people.find((p) => p.id === v.id)?.displayName ?? '' : t('kiosk.title');

  const face = (p: KioskPerson) => {
    hold(p.isParticipant ? { kind: 'person', id: p.id } : { kind: 'kids' });
    k.begin(p);
  };
  const backToAll = () => { setHeld(null); k.end(); };

  return (
    <div className="kq-layout kq-glance" onPointerDown={() => { if (held) setHeld({ ...held, until: Date.now() + HOLD_MS }); }}>
      <div className="kq-glance-bar">
        <Clock lang={lang} timeZone={board.timeZone} date />
        <span className="kq-glance-next">
          {!live && !ask && (
            <span className="kq-dots">
              {slides.map((s, i) => (
                <button key={i} type="button" className={same(s, view) ? `on${holding ? '' : ' running'}` : undefined} onClick={() => hold(s)}
                  aria-label={slideName(s)} aria-current={same(s, view) || undefined}
                  style={same(s, view) && !holding ? { animationDelay: `-${now % ROTATE_MS}ms`, animationDuration: `${ROTATE_MS}ms` } : undefined} />
              ))}
            </span>
          )}
          {holding ? (
            <button type="button" className="tq-btn tq-btn-secondary" onClick={backToAll}>{t('kiosk.backToAll')}</button>
          ) : (
            <span>{fill(t('kiosk.nextIs'), { name: nextName })}</span>
          )}
        </span>
        <span className="kq-top-end">
          <FullScreenButton t={t} />
          <button type="button" className="kiosk-icon-btn" onClick={onExit} aria-label={t('kiosk.exit')} title={t('kiosk.exit')}><LockIcon /></button>
        </span>
      </div>

      <section className={`kq-spot${canMove ? ' can-move' : ''}`} aria-live="polite"
        onPointerDown={(e) => { swipe.current = { x: e.clientX, moved: false }; }}
        onPointerUp={(e) => {
          const dx = e.clientX - swipe.current.x;
          if (canMove && Math.abs(dx) > 60) { swipe.current.moved = true; move(dx < 0 ? 1 : -1); }
          swipe.current.x = NaN;
        }}
        onClickCapture={(e) => { if (swipe.current.moved) { e.stopPropagation(); e.preventDefault(); swipe.current.moved = false; } }}>
        {canMove && (
          <>
            <button type="button" className="kq-spot-arrow prev" onClick={() => move(-1)} aria-label={t('history.previous')}>‹</button>
            <button type="button" className="kq-spot-arrow next" onClick={() => move(1)} aria-label={t('history.next')}>›</button>
          </>
        )}
        {person && <PersonSpot k={k} person={person} />}
        {view.kind === 'family' && <FamilySpot k={k} />}
        {view.kind === 'grabs' && (
          <>
            <div className="kq-spot-head"><span className="kq-grabs-icon big" aria-hidden><UsersIcon /></span><span className="kq-spot-name">{t('kiosk.upForGrabs')}</span></div>
            <div className="kq-spot-body">
              <ChoreTicks open={upForGrabs(board)} done={[]} t={t} taskName={k.taskName} onTick={(c) => k.grab(c)} empty={t('kiosk.nothingToday')} />
            </div>
          </>
        )}
        {view.kind === 'kids' && (
          <>
            <div className="kq-spot-head"><span className="kq-spot-name">{t('kiosk.tickForKids')}</span></div>
            <div className="kq-spot-body"><FamilyTicks k={k} /></div>
          </>
        )}
      </section>

      <div className={`kq-dock${ask ? ' pin' : live ? ' turn' : ''}`}>
        {ask ? (
          <PinAskView key={ask.id} k={k} rows />
        ) : live ? (
          <TurnDock k={k} onGrabs={() => hold({ kind: 'grabs' })} onMine={() => hold(live.person.isParticipant ? { kind: 'person', id: live.person.id } : { kind: 'kids' })} showingGrabs={view.kind === 'grabs'} />
        ) : (
          <>
            <span className="kq-dock-label">{t('kiosk.tapFace')}</span>
            <div className="kq-dock-faces">
              {[...k.participants, ...k.grownUps].map((p) => {
                const { open, done } = choresOf(board, p.id);
                return (
                  <button key={p.id} type="button" className="kq-dock-face" onClick={() => face(p)} aria-label={fill(t('kiosk.turnFor'), { name: p.displayName })}>
                    <Avatar person={p} size={52} />
                    <span className="kq-dock-name">{p.displayName}</span>
                    <span className="kq-dock-sub">{!p.hasPin ? t('kiosk.noPinShort') : p.isParticipant ? leftText(t, open.length, done.length) : t('kiosk.grownUp')}</span>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function PersonSpot({ k, person: p }: { k: Kiosk; person: KioskPerson }) {
  const { t } = k;
  const { open, done } = choresOf(k.board, p.id);
  return (
    <>
      <div className="kq-spot-head">
        <Avatar person={p} size={64} />
        <span className="kq-spot-who">
          <span className="kq-spot-name">{p.displayName}</span>
          <span className="kq-spot-sub">{leftText(t, open.length, done.length)}</span>
        </span>
        <Ring open={open.length} done={done.length} t={t} size="big" />
      </div>
      <div className="kq-spot-body">
        <ChoreTicks open={k.order(open)} done={done} kid={p.kidMode} t={t} taskName={k.taskName} onTick={(c) => k.tick(c, p)} onUntick={k.untick}
          empty={t('kiosk.nothingToday')} />
      </div>
    </>
  );
}

/** Today at home: how far along everyone is, what's up for grabs, the family goal */
function FamilySpot({ k }: { k: Kiosk }) {
  const { board, t } = k;
  const grabs = upForGrabs(board);
  return (
    <>
      <div className="kq-spot-head"><span className="kq-spot-name">{t('kiosk.title')}</span></div>
      <div className="kq-spot-body kq-progress">
        {k.participants.map((p) => {
          const { open, done } = choresOf(board, p.id);
          const total = open.length + done.length;
          return (
            <div key={p.id} className="kq-progress-row">
              <Avatar person={p} size={40} />
              <span className="kq-progress-name">{p.displayName}</span>
              <span className="kq-bar" aria-hidden><span style={{ width: `${total ? Math.round((done.length / total) * 100) : 100}%` }} /></span>
              <span className="kq-progress-n">{leftText(t, open.length, done.length)}</span>
            </div>
          );
        })}
        {grabs.length > 0 && <p className="kq-progress-grabs"><UsersIcon /> {t('kiosk.upForGrabs')} · {grabs.length}</p>}
        {board.familyGoal && <GoalBar goal={board.familyGoal} t={t} />}
      </div>
    </>
  );
}

/** The strip during a turn: whose turn, Up for grabs / My chores, Rewards & more, Done */
function TurnDock({ k, onGrabs, onMine, showingGrabs }: { k: Kiosk; onGrabs: () => void; onMine: () => void; showingGrabs: boolean }) {
  const { t, live } = k;
  if (!live) return null;
  const grabs = upForGrabs(k.board);
  const name = live.person.displayName;
  return (
    <div className="kq-turn-dock">
      <span className="kq-turn-dock-who">
        <Avatar person={live.person} size={44} />
        <span>
          <strong>{fill(t(live.parent ? 'kiosk.parentTurn' : 'kiosk.turnOf'), { name })}</strong>
          <span className="kq-turn-dock-sub">
            {t('kiosk.tapToTick')}
            {k.left <= WARN_MS && <span aria-live="polite"> · {fill(t('kiosk.endsIn'), { n: Math.max(0, Math.ceil(k.left / 1000)) })}</span>}
          </span>
        </span>
      </span>
      {showingGrabs ? (
        <button type="button" className="tq-btn tq-btn-secondary kq-dock-btn" onClick={onMine}>{live.person.isParticipant ? t('kiosk.myChores') : t('kiosk.tickForKids')}</button>
      ) : grabs.length > 0 && (
        <button type="button" className="tq-btn tq-btn-secondary kq-dock-btn" onClick={onGrabs}>{t('kiosk.upForGrabs')} · {grabs.length}</button>
      )}
      <button type="button" className="tq-btn tq-btn-secondary kq-dock-btn" onClick={() => k.app(live.person)}>{t('kiosk.rewardsMore')}</button>
      <button type="button" className="tq-btn tq-btn-primary kq-dock-btn" onClick={k.end}>{t('kiosk.done')}</button>
    </div>
  );
}
