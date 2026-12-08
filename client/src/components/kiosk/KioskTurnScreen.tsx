import { useState } from 'react';
import { choresOf, fill, upForGrabs, type KioskPerson } from '../../utils/kiosk';
import { Avatar, ChoreTicks } from './KioskParts';
import { leftText } from './kioskHelpers';
import { WARN_MS, type Kiosk } from './useKiosk';

export type TurnTab = 'mine' | 'grabs' | 'family';

/**
 * Someone's turn on the tablet, in the Who's here? and Family + me layouts: their chores to tick (picture tiles in
 * kid mode), the chores up for grabs, and for a parent the Family tab, where they tick chores for the kids (who
 * still get the coins). A grown-up without chores opens on Family. Rewards & more opens their own pages.
 */
export function TurnScreen({ k, person, firstTab }: { k: Kiosk; person: KioskPerson; firstTab?: TurnTab | null }) {
  const { board, t, taskName } = k;
  const grabs = upForGrabs(board);
  const parent = person.role === 'admin';
  const tabs: TurnTab[] = [
    ...(person.isParticipant ? ['mine' as const] : []),
    ...(grabs.length > 0 ? ['grabs' as const] : []),
    ...(parent ? ['family' as const] : []),
  ];
  const [picked, setPicked] = useState<TurnTab | null>(firstTab ?? null);
  // A tab can empty out under you (the last chore up for grabs went): fall back to the first one there is
  const tab = picked && tabs.includes(picked) ? picked : tabs[0] ?? 'mine';
  const { open, done } = choresOf(board, person.id);
  const label: Record<TurnTab, string> = { mine: t('kiosk.myChores'), grabs: t('kiosk.upForGrabs'), family: t('kiosk.familyTab') };
  const secs = Math.max(0, Math.ceil(k.left / 1000));

  return (
    <section className="kq-ts" aria-label={fill(t('kiosk.turnOf'), { name: person.displayName })}>
      <div className="kq-ts-head">
        <Avatar person={person} size={52} />
        <span className="kq-ts-who">
          <strong>{fill(t('kiosk.turnOf'), { name: person.displayName })}</strong>
          <span>
            {person.isParticipant ? leftText(t, open.length, done.length) : t('kiosk.tickForKids')}
            {k.left <= WARN_MS && <span aria-live="polite"> · {fill(t('kiosk.endsIn'), { n: secs })}</span>}
          </span>
        </span>
        <button type="button" className="tq-btn kq-turn-more" onClick={() => k.app(person)}>{t('kiosk.rewardsMore')}</button>
        <button type="button" className="tq-btn kq-turn-done" onClick={k.end}>{t('kiosk.done')}</button>
      </div>

      {tabs.length > 1 && (
        <div role="tablist" className="kq-tabs">
          {tabs.map((tb) => (
            <button key={tb} type="button" role="tab" aria-selected={tab === tb} className="kq-tab" onClick={() => setPicked(tb)}>
              {tb === 'grabs' ? `${label[tb]} · ${grabs.length}` : label[tb]}
            </button>
          ))}
        </div>
      )}

      <div className="kq-ts-body" role={tabs.length > 1 ? 'tabpanel' : undefined}>
        {tab === 'mine' && (
          <ChoreTicks open={k.order(open)} done={done} kid={person.kidMode} t={t} taskName={taskName}
            onTick={(c) => k.tick(c, person)} onUntick={k.untick} />
        )}
        {tab === 'grabs' && (
          <ChoreTicks open={grabs} done={[]} kid={person.kidMode} t={t} taskName={taskName} onTick={(c) => k.tick(c, person)} />
        )}
        {tab === 'family' && <FamilyTicks k={k} except={person.id} />}
      </div>
    </section>
  );
}

/** Everyone else's chores, to tick for them (a parent's turn) */
export function FamilyTicks({ k, except }: { k: Kiosk; except?: number }) {
  const { board, t, taskName } = k;
  const people = k.participants.filter((p) => p.id !== except);
  if (people.length === 0) return <p className="kq-empty">{t('kiosk.nothingToday')}</p>;
  return (
    <div className="kq-family-ticks">
      {people.map((p) => {
        const { open, done } = choresOf(board, p.id);
        return (
          <section key={p.id} className="kq-ft">
            <div className="kq-ft-who">
              <Avatar person={p} size={36} />
              <strong>{p.displayName}</strong>
              <span>{leftText(t, open.length, done.length)}</span>
            </div>
            <ChoreTicks open={open} done={done} t={t} taskName={taskName} onTick={(c) => k.tick(c, p)} onUntick={k.untick} />
          </section>
        );
      })}
    </div>
  );
}
