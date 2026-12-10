import { useState, type CSSProperties } from 'react';
import { UsersIcon } from '../icons/UIIcons';
import { choresOf, fill, upForGrabs, type KioskChore, type KioskPerson } from '../../utils/kiosk';
import { Avatar, ChoreTile, GroupedTicks, KioskHeader, PinSheet, Ring, Sheet, TurnBar, type LayoutProps } from './KioskParts';
import type { Kiosk } from './useKiosk';

/**
 * Next up (the default layout): a lane for each person with only their next chore, big enough to read across the
 * room, and one big Done. Done asks for that person's PIN (or a parent's), ticks it and the lane moves on. For a
 * minute after a PIN, Done needs none and Skip puts a chore at the back. Whole list shows all of theirs. The order
 * is the app's: the longest overdue first, then the most needed. Lanes stand side by side on a wide screen and one
 * under the other on a tall one.
 */
export function KioskNext(props: LayoutProps) {
  const { k } = props;
  const [list, setList] = useState<KioskPerson | 'grabs' | null>(null);
  const grabs = upForGrabs(k.board);
  const lanes = k.participants.length + (grabs.length > 0 ? 1 : 0);
  return (
    <div className="kq-layout kq-next" style={{ '--lanes': Math.max(1, lanes) } as CSSProperties}>
      <KioskHeader {...props} grownUps />
      <TurnBar k={k} />
      <div className="kq-lanes">
        {k.participants.map((p) => <Lane key={p.id} k={k} person={p} onList={() => setList(p)} />)}
        {grabs.length > 0 && <GrabLane k={k} grabs={grabs} onList={() => setList('grabs')} />}
        {lanes === 0 && <p className="kq-empty">{k.t('kiosk.nothingToday')}</p>}
      </div>
      {list && <ListSheet k={k} of={list} onClose={() => setList(null)} />}
      <PinSheet k={k} />
    </div>
  );
}

function NextChore({ k, chore, rest, big, eyebrow }: { k: Kiosk; chore: KioskChore; rest: KioskChore[]; big?: boolean; eyebrow: string }) {
  const { t } = k;
  return (
    <div className="kq-lane-next">
      <span className={`kq-eyebrow${chore.overdueDays > 0 ? ' late' : ''}`}>
        {chore.overdueDays > 0 ? fill(t('kiosk.late'), { n: chore.overdueDays }) : eyebrow}
      </span>
      <span className="kq-lane-chore">
        <ChoreTile chore={chore} size={big ? 88 : 64} icon={big ? 50 : 36} />
        <span className="kq-lane-chore-name">{k.choreName(chore)}</span>
      </span>
      {rest.length > 0 && (
        <span className="kq-then">
          {rest.length > 1 ? fill(t('kiosk.thenMore'), { chore: k.choreName(rest[0]), n: rest.length - 1 }) : fill(t('kiosk.then'), { chore: k.choreName(rest[0]) })}
        </span>
      )}
    </div>
  );
}

function Lane({ k, person: p, onList }: { k: Kiosk; person: KioskPerson; onList: () => void }) {
  const { t } = k;
  const { open: line, done } = choresOf(k.board, p.id);
  const open = k.order(line);
  const next = open[0];
  const mine = k.live?.person.id === p.id;
  return (
    <section className={`kq-lane${mine ? ' is-turn' : ''}`} aria-label={p.displayName}>
      <div className="kq-lane-who">
        <Avatar person={p} size={p.kidMode ? 56 : 46} />
        <span className="kq-lane-name">{p.displayName}</span>
        <Ring open={open.length} done={done.length} t={t} />
      </div>
      {next ? (
        <>
          <NextChore k={k} chore={next} rest={open.slice(1)} big={p.kidMode} eyebrow={t('kiosk.nextUp')} />
          <div className="kq-lane-actions">
            <button type="button" className="tq-btn tq-btn-primary kq-big" onClick={() => k.tick(next, p)} aria-label={fill(t('kiosk.markDone'), { chore: k.choreName(next) })}>
              ✓ {t('kiosk.done')}
            </button>
          </div>
        </>
      ) : (
        <p className="kq-lane-empty">{done.length > 0 ? t('today.allDone') : t('kiosk.nothingToday')}</p>
      )}
      <div className="kq-lane-foot">
        {open.length + done.length > 0 && <button type="button" className="kq-link" onClick={onList}>{t('kiosk.wholeList')}</button>}
        {mine && open.length > 1 && <button type="button" className="kq-link" onClick={() => k.skip(next)}>{t('kiosk.skip')}</button>}
        {!p.hasPin && <span className="kq-no-pin">{t('kiosk.noPinShort')}</span>}
      </div>
    </section>
  );
}

function GrabLane({ k, grabs, onList }: { k: Kiosk; grabs: KioskChore[]; onList: () => void }) {
  const { t } = k;
  return (
    <section className="kq-lane grabs" aria-label={t('kiosk.upForGrabs')}>
      <div className="kq-lane-who">
        <span className="kq-grabs-icon" aria-hidden><UsersIcon /></span>
        <span className="kq-lane-name">{t('kiosk.upForGrabs')}</span>
        <span className="kq-count">{grabs.length}</span>
      </div>
      <NextChore k={k} chore={grabs[0]} rest={grabs.slice(1)} eyebrow={t('kiosk.anyoneCan')} />
      <div className="kq-lane-actions">
        <button type="button" className="tq-btn tq-btn-primary kq-big" onClick={() => k.grab(grabs[0])}>{t('kiosk.illDoIt')}</button>
      </div>
      <div className="kq-lane-foot">
        {grabs.length > 1 && <button type="button" className="kq-link" onClick={onList}>{t('kiosk.allGrabs')}</button>}
      </div>
    </section>
  );
}

/** Whole list: all of a person's chores today (or everything up for grabs), each one a tap to tick */
function ListSheet({ k, of, onClose }: { k: Kiosk; of: KioskPerson | 'grabs'; onClose: () => void }) {
  const { t, taskName } = k;
  if (of === 'grabs') {
    return (
      <Sheet label={t('kiosk.upForGrabs')} onClose={onClose}>
        <strong className="kq-sheet-title">{t('kiosk.upForGrabs')}</strong>
        <div className="kq-sheet-list">
          <GroupedTicks open={upForGrabs(k.board)} by="room" t={t} taskName={taskName} onTick={(c) => k.grab(c)} />
        </div>
        <button type="button" className="tq-btn tq-btn-secondary kq-cancel" onClick={onClose}>{t('common.close')}</button>
      </Sheet>
    );
  }
  const { open, done } = choresOf(k.board, of.id);
  const title = fill(t('kiosk.listOf'), { name: of.displayName });
  return (
    <Sheet label={title} onClose={onClose}>
      <div className="kq-sheet-head">
        <Avatar person={of} size={44} />
        <strong className="kq-sheet-title">{title}</strong>
      </div>
      <div className="kq-sheet-list">
        <GroupedTicks open={k.order(open)} done={done} by="due" kid={of.kidMode} t={t} taskName={taskName} onTick={(c) => k.tick(c, of)} onUntick={k.untick} />
      </div>
      <div className="kq-sheet-buttons">
        <button type="button" className="tq-btn tq-btn-secondary" onClick={() => k.app(of)}>{t('kiosk.rewardsMore')}</button>
        <button type="button" className="tq-btn tq-btn-primary" onClick={onClose}>{t('common.close')}</button>
      </div>
    </Sheet>
  );
}
