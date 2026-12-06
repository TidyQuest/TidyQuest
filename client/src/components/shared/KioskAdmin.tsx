import { useEffect, useState } from 'react';
import { api } from '../../hooks/useApi';
import { useTranslation } from '../../hooks/useTranslation';
import { becomeKiosk } from '../../utils/kiosk';
import { UserAvatar } from './UserAvatar';

type Person = {
  id: number; displayName: string; role?: string; avatarColor: string; avatarType?: string; avatarPreset?: string | null;
  avatarPhotoUrl?: string | null; hasPin?: number | boolean;
};
type Device = { id: number; name: string; createdAt: string; lastUsedAt: string | null };

/**
 * Settings → Kiosk mode (NEW-36). Parents turn this device into the family's shared tablet, see and remove the
 * tablets, and set anyone's 4-digit PIN. Everyone else sets their own PIN here.
 */
export function KioskAdmin({ user, family, isAdmin, onChanged }: { user: Person & { language?: string }; family: Person[]; isAdmin: boolean; onChanged: () => void }) {
  const { t } = useTranslation(user.language);
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [name, setName] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [pin, setPin] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  // PINs set or removed here, before the family list is next loaded
  const [pinNow, setPinNow] = useState<Record<number, boolean>>({});
  const hasPin = (p: Person) => pinNow[p.id] ?? !!p.hasPin;

  const loadDevices = () => {
    if (isAdmin) api.kioskDevices().then(setDevices).catch(() => setDevices([]));
  };
  useEffect(loadDevices, [isAdmin]);

  const start = () => {
    api.createKiosk(name.trim() || t('kiosk.defaultName'))
      .then((r) => becomeKiosk(r.token))
      .catch(() => setMessage(t('common.error')));
  };
  const remove = (d: Device) => {
    if (!window.confirm(t('kiosk.removeConfirm').replace('{name}', d.name))) return;
    api.removeKiosk(d.id).then(loadDevices).catch(() => setMessage(t('common.error')));
  };
  const savePin = (id: number) => {
    if (!/^\d{4}$/.test(pin)) return setMessage(t('kiosk.pinRule'));
    api.setPin(id, pin).then(() => {
      setEditing(null);
      setPin('');
      setPinNow((m) => ({ ...m, [id]: true }));
      setMessage(t('kiosk.pinSaved'));
      onChanged();
    }).catch(() => setMessage(t('common.error')));
  };
  const clearPin = (id: number) => {
    api.clearPin(id).then(() => { setPinNow((m) => ({ ...m, [id]: false })); setMessage(t('kiosk.pinRemoved')); onChanged(); }).catch(() => setMessage(t('common.error')));
  };

  const people = isAdmin ? family : family.filter((p) => p.id === user.id);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <p style={{ margin: 0, fontSize: 13, fontWeight: 600, color: 'var(--warm-text-light)' }}>{t(isAdmin ? 'kiosk.adminIntro' : 'kiosk.memberIntro')}</p>

      {isAdmin && (
        <section>
          <h4 style={sub}>{t('kiosk.thisDevice')}</h4>
          {!confirming ? (
            <button type="button" className="tq-btn tq-btn-primary tq-btn-sm" onClick={() => setConfirming(true)}>{t('kiosk.makeThisKiosk')}</button>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <p style={{ margin: 0, fontSize: 13, fontWeight: 600, color: 'var(--warm-text)' }}>{t('kiosk.makeConfirm')}</p>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder={t('kiosk.defaultName')} aria-label={t('kiosk.nameLabel')}
                style={{ padding: '8px 10px', borderRadius: 10, border: '1px solid var(--warm-border)', fontSize: 15, fontFamily: 'inherit', maxWidth: 280 }} />
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="tq-btn tq-btn-primary tq-btn-sm" onClick={start}>{t('kiosk.startKiosk')}</button>
                <button type="button" className="tq-btn tq-btn-secondary tq-btn-sm" onClick={() => setConfirming(false)}>{t('common.cancel')}</button>
              </div>
            </div>
          )}
        </section>
      )}

      {isAdmin && devices && devices.length > 0 && (
        <section>
          <h4 style={sub}>{t('kiosk.tablets')}</h4>
          {devices.map((d) => (
            <div key={d.id} style={row}>
              <span aria-hidden>🖥️</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--warm-text)' }}>{d.name}</div>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--warm-text-light)' }}>
                  {d.lastUsedAt ? t('kiosk.lastUsed').replace('{date}', new Date(d.lastUsedAt).toLocaleString()) : t('kiosk.notUsedYet')}
                </div>
              </div>
              <button type="button" className="tq-btn tq-btn-secondary tq-btn-sm" onClick={() => remove(d)}>{t('push.remove')}</button>
            </div>
          ))}
        </section>
      )}

      <section>
        <h4 style={sub}>{t(isAdmin ? 'kiosk.pins' : 'kiosk.yourPin')}</h4>
        {people.map((p) => (
          <div key={p.id} style={{ ...row, flexWrap: 'wrap' }}>
            <UserAvatar name={p.displayName} color={p.avatarColor} size={28} avatarType={p.avatarType as 'letter' | 'preset' | 'photo'} avatarPreset={p.avatarPreset} avatarPhotoUrl={p.avatarPhotoUrl} />
            <div style={{ flex: 1, minWidth: 120 }}>
              <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--warm-text)' }}>{p.displayName}</div>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--warm-text-light)' }}>{t(hasPin(p) ? 'kiosk.hasPin' : 'kiosk.noPinYet')}</div>
            </div>
            {editing === p.id ? (
              <form onSubmit={(e) => { e.preventDefault(); savePin(p.id); }} style={{ display: 'flex', gap: 6 }}>
                <input value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))} inputMode="numeric" autoComplete="off"
                  aria-label={t('kiosk.newPin').replace('{name}', p.displayName)} placeholder="••••" autoFocus
                  style={{ width: 72, padding: '6px 8px', borderRadius: 10, border: '1px solid var(--warm-border)', fontSize: 16, letterSpacing: 4, textAlign: 'center', fontFamily: 'inherit' }} />
                <button type="submit" className="tq-btn tq-btn-primary tq-btn-sm" disabled={pin.length !== 4}>{t('common.save')}</button>
                <button type="button" className="tq-btn tq-btn-secondary tq-btn-sm" onClick={() => { setEditing(null); setPin(''); }}>{t('common.cancel')}</button>
              </form>
            ) : (
              <div style={{ display: 'flex', gap: 6 }}>
                <button type="button" className="tq-btn tq-btn-secondary tq-btn-sm" onClick={() => { setEditing(p.id); setPin(''); setMessage(null); }}>
                  {t(hasPin(p) ? 'kiosk.changePin' : 'kiosk.setPin')}
                </button>
                {hasPin(p) && <button type="button" className="tq-btn tq-btn-secondary tq-btn-sm" onClick={() => clearPin(p.id)}>{t('push.remove')}</button>}
              </div>
            )}
          </div>
        ))}
      </section>
      {message && <div role="status" style={{ fontSize: 13, fontWeight: 700, color: 'var(--warm-text)' }}>{message}</div>}
    </div>
  );
}

const sub = { margin: '0 0 8px', fontSize: 14, fontWeight: 800, color: 'var(--warm-text)' } as const;
const row = { display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderTop: '1px solid var(--warm-border)' } as const;
