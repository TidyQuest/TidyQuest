import { useEffect, useRef, useState } from 'react';
import { api, type OidcLink } from '../../hooks/useApi';
import { useTranslation } from '../../hooks/useTranslation';
import { hostedError } from '../../utils/hosted';
import { isKioskTurn } from '../../utils/kiosk';

export function OidcSettings({ language, dirty }: { language: string; dirty: boolean }) {
  const { t } = useTranslation(language);
  const [info, setInfo] = useState<OidcLink>();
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
      setInfo(status);
      if (result === 'error' || (result === 'ready' && !status.pending)) setError(failed);
    }).catch(() => { if (active && result) setError(failed); });
    return () => { active = false; };
  }, [result, failed]);
  if (!info) return error ? <div ref={section} role="alert">{error}</div> : null;

  const { linked, pending, issuer } = info;
  const action = linked ? 'auth.oidcUnlink' : pending ? 'auth.oidcConfirm' : 'auth.oidcConnect';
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
    <div ref={section} style={{ display: 'grid', gap: 8, marginBottom: 24, overflowWrap: 'anywhere' }}>
      <strong className="tq-label">OpenID Connect</strong>
      <span>{linked?.issuer ?? issuer}</span>
      {(linked || pending) && <>
        {!linked && pending?.label && <bdi>{pending.label}</bdi>}
        <code>{linked?.subject ?? pending?.subject}</code>
        <span>{t(linked ? 'auth.oidcLinked' : 'auth.oidcCheck')}</span>
        <input type="password" autoComplete="current-password" className="tq-input"
          value={password} placeholder={t('settings.currentPassword')} aria-label={t('settings.currentPassword')}
          onChange={event => setPassword(event.target.value)} />
      </>}
      {dirty && !linked && !pending && <span>{t('auth.oidcSave')}</span>}
      <button type="button" className="tq-btn tq-btn-secondary tq-btn-sm" onClick={submit}
        disabled={busy || (linked || pending ? !password : dirty)}>{t(action)}</button>
      {pending && !linked && <button type="button" disabled={busy} className="tq-btn tq-btn-secondary tq-btn-sm"
        onClick={async () => {
          setBusy(true);
          setPassword('');
          try { await api.oidcCancel(); setInfo({ issuer }); setError(''); }
          catch { setError(failed); }
          finally { setBusy(false); }
        }}>{t('common.cancel')}</button>}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}
