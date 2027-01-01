import { useState, useRef } from 'react';
import { UserAvatar } from '../shared/UserAvatar';
import { AVATAR_PRESETS, AvatarPresetIcon } from '../icons/AvatarPresets';
import { GlobeIcon } from '../icons/UIIcons';
import { api } from '../../hooks/useApi';
import { hostedError, limitError } from '../../utils/hosted';
import { useTranslation } from '../../hooks/useTranslation';
import { MyNotifications } from '../shared/MyNotifications';
import { OidcSettings } from '../shared/OidcSettings';
import { ThemePicker } from '../shared/ThemePicker';
import { Toggle } from '../shared/Toggle';
import { UnlocksCard } from '../shared/UnlocksCard';
import { useCosmetic } from '../../utils/unlocks';
import type { Theme } from '../../utils/themes';
import type { User } from '../../hooks/useAuth';

const COLORS = [
  '#F97316', '#EF4444', '#EC4899', '#A855F7',
  '#6366F1', '#3B82F6', '#06B6D4', '#10B981',
  '#84CC16', '#F59E0B', '#78716C', '#64748B',
];

interface ProfileProps {
  user: User;
  theme: Theme;
  onChangeTheme: (theme: Theme) => void | Promise<void>;
  /** A frame, celebration or title was picked (the app reloads everyone's looks) */
  onUnlocksChanged?: () => void;
  onSave: () => void;
  onLogout: () => void;
}

export function Profile({ user, theme, onChangeTheme, onUnlocksChanged, onSave, onLogout }: ProfileProps) {
  const myLevel = useCosmetic(user.id)?.level;
  const { t } = useTranslation(user.language);
  const [displayName, setDisplayName] = useState(user.displayName);
  const [avatarType, setAvatarType] = useState<'letter' | 'preset' | 'photo'>(user.avatarType || 'letter');
  const [avatarColor, setAvatarColor] = useState(user.avatarColor);
  const [avatarPreset, setAvatarPreset] = useState(user.avatarPreset || 'cat');
  const [avatarPhotoUrl, setAvatarPhotoUrl] = useState(user.avatarPhotoUrl);
  const [language, setLanguage] = useState(user.language);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordMsg, setPasswordMsg] = useState('');
  const [passwordRevision, setPasswordRevision] = useState(0);
  const [logoutOthersMsg, setLogoutOthersMsg] = useState('');
  const [uploadMsg, setUploadMsg] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.updateProfile(user.id, {
        displayName,
        avatarType,
        avatarColor,
        avatarPreset: avatarType === 'preset' ? avatarPreset : undefined,
        language,
      });
      setSaved(true);
      onSave();
      setTimeout(() => setSaved(false), 2000);
    } finally {
      setSaving(false);
    }
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadMsg('');
    // Big photos are scaled down before uploading; the server says if one is still too big
    setSaving(true);
    try {
      const result = await api.uploadAvatar(user.id, file);
      setAvatarType('photo');
      setAvatarPhotoUrl(result.avatarPhotoUrl);
      setUploadMsg('');
      onSave();
    } catch (err: any) {
      setUploadMsg(limitError(err, t, err?.message || t('profile.uploadFailed')));
    } finally {
      setSaving(false);
    }
  };

  const handlePasswordChange = async () => {
    setPasswordMsg('');
    if (!currentPassword || !newPassword) return;
    if (newPassword !== confirmPassword) {
      setPasswordMsg(t('settings.passwordMismatch'));
      return;
    }
    setSaving(true);
    try {
      await api.updatePassword(user.id, { currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordMsg(t('profile.passwordUpdatedElsewhere'));
      setPasswordRevision(n => n + 1);
    } catch (err: any) {
      setPasswordMsg(hostedError(err, t, err?.message || t('settings.passwordUpdateFailed')));
    } finally {
      setSaving(false);
    }
  };

  const handleLogoutOthers = async () => {
    if (!confirm(t('profile.logoutOthersConfirm'))) return;
    try {
      await api.logoutOthers();
      setLogoutOthersMsg(t('profile.logoutOthersDone'));
    } catch {
      setLogoutOthersMsg(t('profile.logoutOthersFailed'));
    }
  };

  const tabs: Array<{ key: 'letter' | 'preset' | 'photo'; label: string }> = [
    { key: 'letter', label: t('profile.letterMode') },
    { key: 'preset', label: t('profile.characterMode') },
    { key: 'photo', label: t('profile.photoMode') },
  ];

  return (
    <div className="page-enter tq-page-narrow">
      <div className="tq-card" style={{ padding: 'var(--space-3xl)' }}>
        {/* Avatar preview */}
        <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 28 }}>
          <UserAvatar
            userId={user.id}
            name={displayName}
            color={avatarColor}
            size={80}
            avatarType={avatarType}
            avatarPreset={avatarPreset}
            avatarPhotoUrl={avatarPhotoUrl}
          />
        </div>

        {/* Display name */}
        <div style={{ marginBottom: 24 }}>
          <label className="tq-label">
            {t('profile.displayName')}
          </label>
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className="tq-input" style={{ fontWeight: 700 }}
          />
        </div>

        {/* Avatar mode tabs */}
        <div style={{ marginBottom: 20 }}>
          <label className="tq-label">
            {t('profile.avatarMode')}
          </label>
          <div style={{ display: 'flex', gap: 6, marginBottom: 16 }}>
            {tabs.map((tab) => (
              <button
                key={tab.key}
                onClick={() => setAvatarType(tab.key)}
                className="tq-btn"
                style={{
                  flex: 1, padding: '8px 12px', fontSize: 12, fontWeight: 700,
                  backgroundColor: avatarType === tab.key ? 'var(--warm-accent)' : 'var(--warm-accent-light)',
                  color: avatarType === tab.key ? '#fff' : 'var(--warm-accent)',
                  border: avatarType === tab.key ? 'none' : 'var(--shape-border-w) solid var(--warm-border)',
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Letter mode: color picker */}
          {avatarType === 'letter' && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 8 }}>
              {COLORS.map((c) => (
                <button
                  key={c}
                  onClick={() => setAvatarColor(c)}
                  style={{
                    width: '100%', aspectRatio: '1', borderRadius: 12, border: avatarColor === c ? `3px solid ${c}` : 'var(--shape-border-w) solid var(--warm-border)',
                    backgroundColor: c, cursor: 'pointer', outline: 'none',
                    boxShadow: avatarColor === c ? `0 0 0 3px ${c}33` : 'none',
                  }}
                />
              ))}
            </div>
          )}

          {/* Preset mode: grid of animal faces */}
          {avatarType === 'preset' && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
              {Object.entries(AVATAR_PRESETS).map(([id]) => (
                <button
                  key={id}
                  onClick={() => setAvatarPreset(id)}
                  style={{
                    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4,
                    padding: 8, borderRadius: 14, cursor: 'pointer', outline: 'none',
                    border: avatarPreset === id ? '2.5px solid var(--warm-accent)' : 'var(--shape-border-w) solid var(--warm-border)',
                    backgroundColor: avatarPreset === id ? 'var(--warm-accent-light)' : 'var(--warm-bg-subtle)',
                    boxShadow: avatarPreset === id ? '0 0 0 3px var(--warm-primary-shadow)' : 'none',
                  }}
                >
                  <AvatarPresetIcon presetId={id} size={44} />
                  <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--warm-text-muted)' }}>{t(`avatars.${id}`)}</span>
                </button>
              ))}
            </div>
          )}

          {/* Photo mode: upload button */}
          {avatarType === 'photo' && (
            <div style={{ textAlign: 'center' }}>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                onChange={handlePhotoUpload}
                style={{ display: 'none' }}
              />
              <button
                className="tq-btn"
                onClick={() => fileRef.current?.click()}
                style={{
                  padding: '10px 24px', backgroundColor: 'var(--warm-accent-light)', color: 'var(--warm-accent)',
                  fontSize: 13, fontWeight: 700, border: 'var(--shape-border-w) solid var(--warm-border)',
                }}
              >
                {t('profile.uploadPhoto')}
              </button>
              {avatarPhotoUrl && !uploadMsg && (
                <div style={{ marginTop: 8, fontSize: 12, color: 'var(--warm-text-muted)', fontWeight: 600 }}>
                  {t('profile.photoUploaded')}
                </div>
              )}
              {uploadMsg && (
                <div style={{
                  marginTop: 10, padding: '8px 14px', borderRadius: 10,
                  backgroundColor: 'var(--warm-badge-bg)', color: 'var(--warm-badge-text)',
                  fontSize: 12, fontWeight: 700, textAlign: 'center',
                }}>
                  {uploadMsg}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Language */}
        <div style={{ marginBottom: 28 }}>
          <label className="tq-label">
            {t('profile.language')}
          </label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <GlobeIcon />
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="tq-input" style={{ flex: 1, fontWeight: 700, cursor: 'pointer' }}
            >
              <option value="en">English</option>
              <option value="fr">Fran{'\u00E7'}ais</option>
              <option value="de">Deutsch</option>
              <option value="es">Espa{'\u00F1'}ol</option>
              <option value="it">Italiano</option>
              <option value="nl">Nederlands</option>
              <option value="ru">Русский</option>
            </select>
          </div>
        </div>

        <div style={{ marginBottom: 24, display: 'grid', gap: 8 }}>
          <label className="tq-label">
            {t('settings.passwordSection')}
          </label>
          <input type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} placeholder={t('settings.currentPassword')} className="tq-input" />
          <input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder={t('settings.newPassword')} className="tq-input" />
          <input type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} placeholder={t('settings.confirmPassword')} className="tq-input" />
          <button className="tq-btn tq-btn-secondary tq-btn-sm" onClick={handlePasswordChange} style={{ width: 'fit-content' }}>
            {t('settings.updatePassword')}
          </button>
          {passwordMsg && <div style={{ fontSize: 12, color: 'var(--warm-text-light)', fontWeight: 700 }}>{passwordMsg}</div>}
        </div>

        <OidcSettings key={`${user.id}:${passwordRevision}`} language={user.language}
          dirty={saving || displayName !== user.displayName || language !== user.language ||
            avatarColor !== user.avatarColor || avatarType !== user.avatarType ||
            (avatarType === 'preset' && avatarPreset !== user.avatarPreset)} />

        {/* Save */}
        <button
          className="tq-btn tq-btn-primary tq-btn-lg"
          onClick={handleSave}
          disabled={saving}
          style={{ width: '100%', fontWeight: 800 }}
        >
          {saving ? t('common.loading') : saved ? t('profile.saved') : t('profile.save')}
        </button>
        <button
          className="tq-btn tq-btn-secondary tq-btn-md"
          onClick={onLogout}
          style={{ width: '100%', fontWeight: 800, marginTop: 10 }}
        >
          {t('profile.logout')}
        </button>
        <button
          className="tq-btn tq-btn-secondary tq-btn-sm"
          onClick={handleLogoutOthers}
          style={{ width: '100%', fontWeight: 700, marginTop: 8 }}
        >
          🚪 {t('profile.logoutOthers')}
        </button>
        <div style={{ fontSize: 12, color: 'var(--warm-text-light)', fontWeight: logoutOthersMsg ? 700 : 600, marginTop: 4, textAlign: 'center' }}>
          {logoutOthersMsg || t('profile.logoutOthersDesc')}
        </div>
      </div>
      <div className="tq-card tq-card-padded" style={{ marginTop: 16, display: 'grid', gap: 8 }}>
        <h3 className="tq-card-title" style={{ margin: 0 }}>🎨 {t('settings.theme')}</h3>
        <div style={{ fontSize: 12, color: 'var(--warm-text-light)', fontWeight: 600 }}>{t('profile.themeDesc')}</div>
        <ThemePicker value={theme} onChange={(next) => void onChangeTheme(next)} language={user.language} level={myLevel} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, paddingTop: 8, borderTop: '1px solid var(--warm-border)' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--warm-text)' }}>🎃 {t('profile.holidayColors')}</div>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--warm-text-light)' }}>{t('profile.holidayColorsDesc')}</div>
          </div>
          <Toggle checked={user.holidayColors !== 0} label={t('profile.holidayColors')}
            onChange={async (on) => { await api.updateProfile(user.id, { holidayColors: on }); onSave(); }} />
        </div>
      </div>
      <UnlocksCard user={user} onChanged={onUnlocksChanged} />
      <MyNotifications userId={user.id} language={user.language} />
    </div>
  );
}
