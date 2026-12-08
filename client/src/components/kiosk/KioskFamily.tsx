import { useState } from 'react';
import { UsersIcon } from '../icons/UIIcons';
import { choresOf, fill, upForGrabs, type KioskPerson } from '../../utils/kiosk';
import { Avatar, ChoreTicks, KioskHeader, PinAskView, PinSheet, Ring, type LayoutProps } from './KioskParts';
import { formatIn, leftText, usePortrait } from './kioskHelpers';
import { TurnScreen } from './KioskTurnScreen';
import type { Kiosk } from './useKiosk';

/**
 * Family + me: everyone's name is down the side all the time (across the top when the tablet stands up), and the
 * family's day is beside them: how far along everyone is, what's up for grabs, what got done today. Tap your
 * name and your chores show straight away, no PIN needed to look. Tap a chore or Start my turn: the PIN pad
 * opens beside your list, and after it ticks are instant (TurnScreen). Done, a minute without a tap, or another
 * name ends the turn.
 */
export function KioskFamily(props: LayoutProps) {
  const { k } = props;
  const { board, t, live, ask } = k;
  const portrait = usePortrait();
  const [selected, setSelected] = useState<number | null>(null);
  const people = [...k.participants, ...k.grownUps];
  const shown = live ? live.person : board.people.find((p) => p.id === selected) ?? null;
  // The PIN pad goes beside the list it's for; standing up, or for anything else, it comes up from the bottom
  const inline = !!ask && !live && !!shown && !portrait;

  const pick = (p: KioskPerson) => {
    if (live && live.person.id !== p.id) k.end();
    if (ask) k.cancelPin();
    setSelected((s) => (s === p.id && !live ? null : p.id));
  };

  return (
    <div className="kq-layout kq-family">
      <KioskHeader {...props} />
      <div className="kq-family-main">
        <nav className="kq-rail" aria-label={t('kiosk.title')}>
          {people.map((p) => {
            const { open, done } = choresOf(board, p.id);
            const on = shown?.id === p.id;
            return (
              <button key={p.id} type="button" className={`kq-rail-btn${on ? ' on' : ''}${live?.person.id === p.id ? ' is-turn' : ''}`} aria-pressed={on} onClick={() => pick(p)}>
                <Avatar person={p} size={44} />
                <span className="kq-rail-who">
                  <span className="kq-rail-name">{p.displayName}</span>
                  <span className="kq-rail-sub">{!p.hasPin ? t('kiosk.noPinShort') : p.isParticipant ? leftText(t, open.length, done.length) : t('kiosk.grownUp')}</span>
                </span>
                {p.isParticipant && <Ring open={open.length} done={done.length} t={t} />}
              </button>
            );
          })}
        </nav>
        <section className={`kq-panel${inline ? ' split' : ''}`}>
          {live ? (
            <TurnScreen key={live.person.id} k={k} person={live.person} />
          ) : shown ? (
            <>
              <PersonPanel k={k} person={shown} />
              {inline && <div className="kq-panel-pin"><PinAskView key={ask!.id} k={k} /></div>}
            </>
          ) : (
            <FamilyPanel k={k} onPick={pick} />
          )}
        </section>
      </div>
      {!inline && <PinSheet k={k} />}
    </div>
  );
}

/** A person's list before their PIN: looking needs none; a chore or Start my turn asks for it */
function PersonPanel({ k, person: p }: { k: Kiosk; person: KioskPerson }) {
  const { t } = k;
  const { open, done } = choresOf(k.board, p.id);
  return (
    <div className="kq-pp">
      <div className="kq-pp-head">
        <Avatar person={p} size={56} />
        <span className="kq-pp-who">
          <strong>{fill(t('kiosk.listOf'), { name: p.displayName })}</strong>
          <span>{p.isParticipant ? leftText(t, open.length, done.length) : t('kiosk.grownUpHint')}</span>
        </span>
        <button type="button" className="tq-btn tq-btn-primary kq-start" onClick={() => k.begin(p)}>{t('kiosk.startTurn')}</button>
      </div>
      {p.isParticipant && (
        <div className="kq-pp-body">
          <ChoreTicks open={k.order(open)} done={done} kid={p.kidMode} t={t} taskName={k.taskName} onTick={(c) => k.tick(c, p)} onUntick={k.untick} />
        </div>
      )}
    </div>
  );
}

/** Today at home: how far along everyone is, what's up for grabs, what got done today */
function FamilyPanel({ k, onPick }: { k: Kiosk; onPick: (p: KioskPerson) => void }) {
  const { board, t } = k;
  const grabs = upForGrabs(board);
  const byId = new Map(board.people.map((p) => [p.id, p]));
  const lately = [...board.done].sort((a, b) => b.completedAt.localeCompare(a.completedAt)).slice(0, 8);
  return (
    <div className="kq-fp">
      <div className="kq-fp-col">
        <h2 className="kq-fp-title">{t('kiosk.title')}</h2>
        <p className="kq-fp-hint">{t('kiosk.tapName')}</p>
        <div className="kq-progress">
          {k.participants.map((p) => {
            const { open, done } = choresOf(board, p.id);
            const total = open.length + done.length;
            return (
              <button key={p.id} type="button" className="kq-progress-row" onClick={() => onPick(p)}>
                <Avatar person={p} size={36} />
                <span className="kq-progress-name">{p.displayName}</span>
                <span className="kq-bar" aria-hidden><span style={{ width: `${total ? Math.round((done.length / total) * 100) : 100}%` }} /></span>
                <span className="kq-progress-n">{leftText(t, open.length, done.length)}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="kq-fp-col">
        {grabs.length > 0 && (
          <>
            <h3 className="kq-fp-sub"><UsersIcon /> {t('kiosk.upForGrabs')} · {grabs.length}</h3>
            <ChoreTicks open={grabs.slice(0, 4)} done={[]} t={t} taskName={k.taskName} onTick={(c) => k.grab(c)} />
          </>
        )}
        <h3 className="kq-fp-sub">{t('kiosk.doneToday')}</h3>
        {lately.length === 0 ? <p className="kq-empty small">{t('kiosk.nothingDone')}</p> : (
          <ul className="kq-feed">
            {lately.map((d) => {
              const who = byId.get(d.userId);
              return (
                <li key={d.completionId}>
                  {who && <Avatar person={who} size={28} />}
                  <span className="kq-feed-text"><strong>{who?.displayName}</strong> · {k.choreName(d)}</span>
                  {d.pending && <span role="img" aria-label={t('kiosk.waiting')} title={t('kiosk.waiting')}>⏳</span>}
                  <time>{formatIn(new Date(d.completedAt).getTime(), board.language, board.timeZone, { hour: 'numeric', minute: '2-digit' })}</time>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
