import { useState, type CSSProperties } from 'react';
import { UsersIcon } from '../icons/UIIcons';
import { choresOf, fill, upForGrabs, type KioskPerson } from '../../utils/kiosk';
import { Avatar, KioskHeader, PinSheet, Ring, type LayoutProps } from './KioskParts';
import { leftText } from './kioskHelpers';
import { TurnScreen, type TurnTab } from './KioskTurnScreen';
import type { Kiosk } from './useKiosk';

/**
 * Who's here?: the home screen is only faces, so there's one kind of thing to tap. Tap yours, type your PIN, and
 * your own screen opens (TurnScreen): tap a chore to tick it. Done, or a minute without a tap, goes back to the
 * faces. The Up for grabs face asks who's doing one first.
 */
export function KioskFaces(props: LayoutProps) {
  const { k } = props;
  const { board, t, live } = k;
  const [firstTab, setFirstTab] = useState<TurnTab | null>(null);
  const grabs = upForGrabs(board);
  const people = [...k.participants, ...k.grownUps];

  if (live) {
    return (
      <div className="kq-layout kq-faces turn">
        <TurnScreen key={live.person.id} k={k} person={live.person} firstTab={firstTab} />
        <PinSheet k={k} />
      </div>
    );
  }
  const start = (p: KioskPerson, tab: TurnTab | null) => { setFirstTab(tab); k.begin(p); };
  return (
    <div className="kq-layout kq-faces">
      <KioskHeader {...props} />
      <h1 className="kq-hello">{t('kiosk.whoHere')}</h1>
      <div className="kq-face-grid" style={{ '--faces': people.length + (grabs.length > 0 ? 1 : 0) } as CSSProperties}>
        {people.map((p) => <Face key={p.id} k={k} person={p} onClick={() => start(p, null)} />)}
        {grabs.length > 0 && (
          <button type="button" className="kq-face grabs" onClick={() => k.pickWho(t('kiosk.whoGrabs'), k.participants, (p) => start(p, 'grabs'))}>
            <span className="kq-grabs-icon big" aria-hidden><UsersIcon /></span>
            <span className="kq-face-name">{t('kiosk.upForGrabs')}</span>
            <span className="kq-face-sub">{fill(t('kiosk.left'), { n: grabs.length })}</span>
          </button>
        )}
      </div>
      <PinSheet k={k} />
    </div>
  );
}

function Face({ k, person: p, onClick }: { k: Kiosk; person: KioskPerson; onClick: () => void }) {
  const { t } = k;
  const { open, done } = choresOf(k.board, p.id);
  return (
    <button type="button" className="kq-face" onClick={onClick} aria-label={fill(t('kiosk.turnFor'), { name: p.displayName })}>
      <span className="kq-face-pic">
        <Avatar person={p} size={88} />
        {p.isParticipant && <Ring open={open.length} done={done.length} t={t} />}
      </span>
      <span className="kq-face-name">{p.displayName}</span>
      <span className="kq-face-sub">{!p.hasPin ? t('kiosk.noPinShort') : p.isParticipant ? leftText(t, open.length, done.length) : t('kiosk.grownUp')}</span>
    </button>
  );
}
