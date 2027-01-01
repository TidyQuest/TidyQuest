import { useEffect, useRef, useState } from 'react';
import { api, type OidcLink } from '../../hooks/useApi';
import { useTranslation } from '../../hooks/useTranslation';
import { hostedError } from '../../utils/hosted';
import { isKioskTurn } from '../../utils/kiosk';
import UserAvatar from './UserAvatar';

export function OidcSettings({ language, dirty }: { language: string; dirty: boolean }) {
  const { t } = useTranslation(language);
  const [info, setInfo] = useState<OidcLink>();
  const [provider, setProvider] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result] = useState(() => new URLSearchParams(location.search).get('oidc'));
  const failed = t('auth.oidcFailed');
  const section = useRef<HTMLDivElement>(null);
  const visible = !!info || !!error;

  // The confirmation is below the profile editor on phones. Show it as soon as we return.
  useEffect(() => {
    if (result && visible) section.current?.scrollIntoView({ block: 'center' });
  }, [result, visible]);

  useEffect(() => {
    if (isKioskTurn()) return;
    if (result) history.replaceState(history.state, '', '/profile');
    let active = true;
    api.oidcConfig().then(async config => {
      if (!config.issuer) {
        if (active && result) setError(failed);
        return;
      }
      const status = await api.oidcLink();
      if (!active) return;
      setProvider(config.providerName || 'OpenID Connect');
      setInfo(status);
      if (result === 'error' || (result === 'ready' && !status.pending)) setError(failed);
    }).catch(() => { if (active && result) setError(failed); });
    return () => { active = false; };
  }, [result, failed]);
  if (!info) return error ? <div ref={section} role="alert">{error}</div> : null;

  const { linked, pending, issuer } = info;
  const showIdentity = linked ? expanded : !!pending;
  const disabled = busy || (showIdentity ? !password : dirty);
  const name = linked && linked.issuer !== issuer ? 'OpenID Connect' : provider;
  const label = !linked && pending?.label?.trim();
  const identity = <>
    <bdi>{linked?.issuer ?? issuer}</bdi>
    <span>ID: <bdi>{linked?.subject ?? pending?.subject}</bdi></span>
  </>;
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      if (linked) await api.oidcUnlink(password);
      else if (pending) await api.oidcConfirm(password, pending.confirmation);
      else {
        await api.oidcStart(true);
        setBusy(false);
        return;
      }
      setPassword('');
      setInfo(await api.oidcLink());
      setExpanded(false);
      setBusy(false);
    } catch (err) {
      setError(hostedError(err, t, t('auth.oidcFailed')));
      if (pending && (err as { body?: { code?: string } }).body?.code !== 'wrong-password') {
        setInfo({ issuer });
      }
      setPassword('');
      setBusy(false);
    }
  };
  return (
    <div ref={section} className="tq-card tq-card-padded" style={{ display: 'grid', gap: 12, marginTop: 16,
      overflowWrap: 'anywhere', fontSize: 13, fontWeight: 600, color: 'var(--warm-text-secondary)' }}>
      <h3 className="tq-card-title" style={{ margin: 0 }}>🔐 {t('auth.oidcTitle').replace('{provider}', () => name)}</h3>
      {linked && <button type="button" className="tq-btn tq-btn-secondary tq-btn-sm"
        style={{ width: 'fit-content' }} aria-expanded={expanded} disabled={busy}
        onClick={() => { setExpanded(!expanded); setPassword(''); setError(''); }}>
        {t('auth.oidcConnected')} <span aria-hidden="true">{expanded ? '▴' : '▾'}</span>
      </button>}
      {showIdentity && <>
        <div style={{ display: 'grid', gap: 6, padding: '10px 12px', fontSize: 12,
          borderRadius: 'var(--shape-radius-control)', background: 'var(--warm-bg-subtle)' }}>
          {label ? <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <UserAvatar name={label} color="var(--warm-accent)" size={36} solid />
              <div style={{ display: 'grid', minWidth: 0 }}>
                <bdi style={{ color: 'var(--warm-text)', fontSize: 15, fontWeight: 800 }}>{label}</bdi>
                <span>{new URL(issuer).host}</span>
              </div>
            </div>
            <details>
              <summary style={{ cursor: 'pointer', fontWeight: 700 }}>{t('auth.oidcDetails')}</summary>
              <div style={{ display: 'grid', gap: 4, marginTop: 6 }}>{identity}</div>
            </details>
          </> : identity}
        </div>
        <span>{t(linked ? 'auth.oidcLinked' : 'auth.oidcCheck')}</span>
        <input type="password" autoComplete="current-password" className="tq-input"
          value={password} placeholder={t('settings.currentPassword')} aria-label={t('settings.currentPassword')}
          onChange={event => setPassword(event.target.value)} />
      </>}
      {dirty && !linked && !pending && <span>{t('auth.oidcSave')}</span>}
      {(!linked || expanded) && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <button type="button" className={`tq-btn tq-btn-sm ${pending && !linked ? 'tq-btn-primary' : 'tq-btn-secondary'}`}
          style={{ opacity: disabled ? 0.6 : 1 }} onClick={submit} disabled={disabled}>
          {t(linked ? 'auth.oidcUnlink' : pending ? 'auth.oidcConfirm' : 'auth.oidcConnect')}
        </button>
        {pending && !linked && <button type="button" disabled={busy} className="tq-btn tq-btn-secondary tq-btn-sm"
          onClick={async () => {
            setBusy(true);
            setPassword('');
            try { await api.oidcCancel(); setInfo({ issuer }); setError(''); }
            catch { setError(failed); }
            finally { setBusy(false); }
          }}>{t('common.cancel')}</button>}
      </div>}
      {error && <span role="alert" style={{ color: 'var(--warm-badge-text)', fontWeight: 700 }}>{error}</span>}
    </div>
  );
}
