import { useEffect, useState } from 'react';
import { api } from '../../hooks/useApi';
import { useTranslation } from '../../hooks/useTranslation';
import { becomeKiosk, KIOSK_LAYOUTS, type KioskLayout } from '../../utils/kiosk';
import { UserAvatar } from './UserAvatar';

type Person = {
  id: number; displayName: string; role?: string; avatarColor: string; avatarType?: string; avatarPreset?: string | null;
  avatarPhotoUrl?: string | null; hasPin?: number | boolean;
};
type Device = { id: number; name: string; layout: KioskLayout; createdAt: string; lastUsedAt: string | null };

/** The text keys for each layout's name and its one-line summary */
const LAYOUT_KEYS: Record<KioskLayout, string> = { next: 'layoutNext', glance: 'layoutGlance', faces: 'layoutFaces', family: 'layoutFamily' };

/**
 * Settings → Kiosk mode (NEW-36). Parents turn this device into the family's shared tablet (once someone has a PIN),
 * pick each tablet's layout, see and remove the tablets, and set anyone's 4-digit PIN. Everyone else sets their own
 * PIN here.
 */
export function KioskAdmin({ user, family, isAdmin, onChanged }: { user: Person & { language?: string }; family: Person[]; isAdmin: boolean; onChanged: () => void }) {
  const { t } = useTranslation(user.language);
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [name, setName] = useState('');
  const [layout, setLayout] = useState<KioskLayout>('family');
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
    api.createKiosk(name.trim() || t('kiosk.defaultName'), layout)
      .then((r) => becomeKiosk(r.token))
      .catch((e: { body?: { code?: string } }) => setMessage(t(e?.body?.code === 'no-pins' ? 'kiosk.needPin' : 'common.error')));
  };
  const changeLayout = (d: Device, next: KioskLayout) => {
    setDevices((list) => list && list.map((x) => (x.id === d.id ? { ...x, layout: next } : x)));
    api.setKioskLayout(d.id, next).then(() => setMessage(t('kiosk.layoutSaved'))).catch(() => { setMessage(t('common.error')); loadDevices(); });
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
  // Without a PIN nobody could use the tablet, so it can't start yet
  const anyPin = family.some(hasPin);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <p style={{ margin: 0, fontSize: 13, fontWeight: 600, color: 'var(--warm-text-light)' }}>{t(isAdmin ? 'kiosk.adminIntro' : 'kiosk.memberIntro')}</p>

      {isAdmin && (
        <section>
          <h4 style={sub}>{t('kiosk.thisDevice')}</h4>
          {!confirming ? (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 6 }}>
              <button type="button" className="tq-btn tq-btn-primary tq-btn-sm" disabled={!anyPin} onClick={() => setConfirming(true)}>{t('kiosk.makeThisKiosk')}</button>
              {!anyPin && <p style={{ margin: 0, fontSize: 13, fontWeight: 600, color: 'var(--warm-text-light)' }}>{t('kiosk.needPin')}</p>}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <p style={{ margin: 0, fontSize: 13, fontWeight: 600, color: 'var(--warm-text)' }}>{t('kiosk.makeConfirm')}</p>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder={t('kiosk.defaultName')} aria-label={t('kiosk.nameLabel')}
                style={{ padding: '8px 10px', borderRadius: 10, border: '1px solid var(--warm-border)', fontSize: 15, fontFamily: 'inherit', maxWidth: 280 }} />
              <LayoutPicker value={layout} onChange={setLayout} t={t} />
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="tq-btn tq-btn-primary tq-btn-sm" disabled={!anyPin} onClick={start}>{t('kiosk.startKiosk')}</button>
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
            <div key={d.id} style={{ ...row, flexWrap: 'wrap' }}>
              <span aria-hidden>🖥️</span>
              <div style={{ flex: 1, minWidth: 140 }}>
                <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--warm-text)' }}>{d.name}</div>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--warm-text-light)' }}>
                  {d.lastUsedAt ? t('kiosk.lastUsed').replace('{date}', new Date(d.lastUsedAt).toLocaleString()) : t('kiosk.notUsedYet')}
                </div>
              </div>
              <select value={d.layout} onChange={(e) => changeLayout(d, e.target.value as KioskLayout)} aria-label={`${t('kiosk.layoutTitle')}: ${d.name}`}
                style={{ padding: '6px 8px', borderRadius: 10, border: '1px solid var(--warm-border)', background: 'var(--warm-bg-input, var(--warm-card))', color: 'var(--warm-text)', fontSize: 14, fontFamily: 'inherit', maxWidth: 150 }}>
                {KIOSK_LAYOUTS.map((l) => <option key={l} value={l}>{t(`kiosk.${LAYOUT_KEYS[l]}`)}</option>)}
              </select>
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

/** The four layouts, each with what it looks like in a line */
function LayoutPicker({ value, onChange, t }: { value: KioskLayout; onChange: (l: KioskLayout) => void; t: (key: string) => string }) {
  return (
    <fieldset style={{ margin: 0, padding: 0, border: 'none', display: 'flex', flexDirection: 'column', gap: 6, maxWidth: 520 }}>
      <legend style={{ padding: 0, marginBottom: 4, fontSize: 13, fontWeight: 800, color: 'var(--warm-text)' }}>{t('kiosk.layoutTitle')}</legend>
      {KIOSK_LAYOUTS.map((l) => (
        <label key={l} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '8px 10px', borderRadius: 12, cursor: 'pointer',
          border: `2px solid ${value === l ? 'var(--warm-accent)' : 'var(--warm-border)'}`, background: 'var(--warm-card)' }}>
          <input type="radio" name="kiosk-layout" value={l} checked={value === l} onChange={() => onChange(l)} style={{ marginTop: 3, accentColor: 'var(--warm-accent)' }} />
          <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <strong style={{ fontSize: 14, color: 'var(--warm-text)' }}>{t(`kiosk.${LAYOUT_KEYS[l]}`)}</strong>
            <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--warm-text-light)' }}>{t(`kiosk.${LAYOUT_KEYS[l]}Sum`)}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

const sub = { margin: '0 0 8px', fontSize: 14, fontWeight: 800, color: 'var(--warm-text)' } as const;
const row = { display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderTop: '1px solid var(--warm-border)' } as const;
