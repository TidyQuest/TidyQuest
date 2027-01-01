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
  const passwordInput = useRef<HTMLInputElement>(null);
  const [disconnected, setDisconnected] = useState(false);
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
  const disabled = busy || (!showIdentity && dirty);
  const name = linked && linked.issuer !== issuer ? 'OpenID Connect' : provider;
  const label = !linked && pending?.label?.trim();
  const identity = <>
    <bdi>{linked?.issuer ?? issuer}</bdi>
    <span>ID: <bdi>{linked?.subject ?? pending?.subject}</bdi></span>
  </>;
  const submit = async () => {
    if (disabled) return;
    // Password managers can fill the field without firing a React change event.
    const password = passwordInput.current?.value ?? '';
    if (showIdentity && !password) {
      setError(t('auth.oidcPassword'));
      passwordInput.current?.focus();
      return;
    }
    setBusy(true);
    setDisconnected(false);
    setError('');
    try {
      if (linked) {
        await api.oidcUnlink(password);
        setInfo({ issuer });
        setExpanded(false);
        setDisconnected(true);
      } else if (pending) {
        await api.oidcConfirm(password, pending.confirmation);
        setInfo(await api.oidcLink());
      } else await api.oidcStart(true);
    } catch (err) {
      setError(hostedError(err, t, t('auth.oidcFailed')));
      if (pending && (err as { body?: { code?: string } }).body?.code !== 'wrong-password') {
        setInfo({ issuer });
      }
      if (passwordInput.current) {
        passwordInput.current.value = '';
        passwordInput.current.focus();
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <div ref={section} className="tq-card tq-card-padded" style={{ display: 'grid', gap: 12, marginTop: 16,
      overflowWrap: 'anywhere', fontSize: 13, fontWeight: 600, color: 'var(--warm-text-secondary)' }}>
      <h3 className="tq-card-title" style={{ margin: 0 }}>🔐 {t('auth.oidcTitle').replace('{provider}', () => name)}</h3>
      {linked && <button type="button" className="tq-btn tq-btn-secondary tq-btn-sm"
        style={{ width: 'fit-content' }} aria-expanded={expanded} disabled={busy}
        onClick={() => { setExpanded(!expanded); setError(''); }}>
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
      </>}
      {disconnected && <span role="status">{t('auth.oidcUnlinked')}</span>}
      {dirty && !linked && !pending && <span>{t('auth.oidcSave')}</span>}
      {(!linked || expanded) && <form style={{ display: 'grid', gap: 12 }}
        onSubmit={event => { event.preventDefault(); void submit(); }}>
        {showIdentity && <input ref={passwordInput} type="password" autoComplete="current-password" className="tq-input"
          placeholder={t('settings.currentPassword')} aria-label={t('settings.currentPassword')} aria-required="true"
          readOnly={busy} onInput={() => setError('')} />}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <button type="submit" className={`tq-btn tq-btn-sm ${pending && !linked ? 'tq-btn-primary' : 'tq-btn-secondary'}`}
            style={{ opacity: disabled ? 0.6 : 1 }} disabled={disabled}>
            {busy ? t('common.loading') : t(linked ? 'auth.oidcUnlink' : pending ? 'auth.oidcConfirm' : 'auth.oidcConnect')}
          </button>
          {pending && !linked && <button type="button" disabled={busy} className="tq-btn tq-btn-secondary tq-btn-sm"
            onClick={async () => {
              setBusy(true);
              try { await api.oidcCancel(); setInfo({ issuer }); setError(''); }
              catch { setError(failed); }
              finally { setBusy(false); }
            }}>{t('common.cancel')}</button>}
        </div>
      </form>}
      {error && <span role="alert" style={{ color: 'var(--warm-badge-text)', fontWeight: 700 }}>{error}</span>}
    </div>
  );
}
