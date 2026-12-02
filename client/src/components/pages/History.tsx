import { useState, useEffect, useRef } from 'react';
import { UserAvatar } from '../shared/UserAvatar';
import { CoinIcon } from '../icons/UIIcons';
import { formatCoins } from '../../utils/format';
import { api } from '../../hooks/useApi';
import { CheerBar } from '../shared/CheerBar';
import { rewardTitleText } from '../../utils/presetRewards';
import { UserTitle } from '../shared/UserTitle';
import { useTranslation } from '../../hooks/useTranslation';
import { PhotoViewer } from '../shared/PhotoViewer';
import { startOfWeek, useWeekStart } from '../../utils/week';
import { at, wall, startOfDay } from '../../utils/clock';

type Range = '' | 'today' | 'week' | 'month';

/** The start (at home) of today / this week (from the family's first day) / this month. */
function rangeStart(range: Range, weekStart: number): Date | null {
  const now = new Date();
  if (range === 'today') return startOfDay(now);
  if (range === 'week') return startOfWeek(now, weekStart);
  if (range === 'month') { const w = wall(now); return at(w.year, w.month, 1); }
  return null;
}

/** A kid's proof on a chore: a small photo (tap for full size) and their note. A photo that won't load is left out. */
function Proof({ note, photoUrl, label, closeLabel }: { note?: string | null; photoUrl?: string | null; label: string; closeLabel: string }) {
  const [broken, setBroken] = useState(false);
  const [open, setOpen] = useState(false);
  const photo = photoUrl && !broken;
  if (!photo && !note) return null;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4, minWidth: 0 }}>
      {photo && (
        <button type="button" onClick={() => setOpen(true)} title={label}
          style={{ position: 'relative', flexShrink: 0, display: 'block', padding: 0, border: 'none', background: 'none', cursor: 'zoom-in' }}>
          <img src={photoUrl} alt={label} loading="lazy" onError={() => setBroken(true)}
            style={{ display: 'block', width: 44, height: 44, borderRadius: 8, objectFit: 'cover', border: '1px solid var(--warm-border)' }} />
          <span aria-hidden="true" style={{ position: 'absolute', right: -5, bottom: -5, fontSize: 12 }}>📎</span>
        </button>
      )}
      {photo && open && <PhotoViewer url={photoUrl} alt={label} closeLabel={closeLabel} onClose={() => setOpen(false)} />}
      {note && <span style={{ fontSize: 12, color: 'var(--warm-text-secondary)', fontWeight: 600, overflowWrap: 'anywhere', minWidth: 0 }}>“{note}”</span>}
    </div>
  );
}

interface HistoryProps {
  language?: string;
  isAdmin?: boolean;
  users?: Array<{ id: number; displayName: string; role: string; isParticipant?: boolean | number }>;
  rooms?: Array<{ id: number; name: string; roomType: string }>;
  /** The viewer (you can't cheer your own chores) */
  userId?: number;
  /** The house mascot cheers every chore too (🐾) */
  mascotName?: string | null;
}

export function History({ language, isAdmin, users = [], rooms = [], userId, mascotName }: HistoryProps) {
  const { taskName, t, roomDisplayName, timeAgo } = useTranslation(language);
  // What a Quest Trail roll led to, in words (the server sends the kinds)
  const questTags = (events: string[] = []) => [...new Set(events.map((e) => ({
    shortcut: t('history.questShortcut'), slide: t('history.questSlide'), card: `🃏 ${t('quest.keyCard')}`,
    treat: `🎁 ${t('quest.keyTreat')}`, treatCoins: `🎁 ${t('quest.keyTreat')}`, highFive: `🙌 ${t('quest.keyHigh')}`,
  } as Record<string, string>)[e]).filter(Boolean))];
  const weekStart = useWeekStart();
  const [history, setHistory] = useState<any[]>([]);
  // The viewer's own chores still waiting for a parent (Strict Mode)
  const [pending, setPending] = useState<Array<{ id: number; completedAt: string; coinsEarned: number; taskName: string; translationKey?: string; roomName: string; roomType?: string; note?: string | null; photoUrl?: string | null }>>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [confirmCancel, setConfirmCancel] = useState<number | null>(null);
  const [person, setPerson] = useState('');
  const [roomId, setRoomId] = useState('');
  const [range, setRange] = useState<Range>('');
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const latestRequest = useRef(0);
  const limit = 20;
  const hasFilters = !!(person || roomId || range || text);
  const people = users.filter((u) => u.role !== 'admin' || (u.isParticipant !== false && u.isParticipant !== 0));

  const loadHistory = () => {
    const requestId = ++latestRequest.current;
    api.history(limit, offset, {
      userId: person ? Number(person) : undefined,
      roomId: roomId ? Number(roomId) : undefined,
      from: rangeStart(range, weekStart)?.toISOString(),
      q: query || undefined,
    }).then((data) => {
      if (requestId !== latestRequest.current) return; // a newer filter change already won
      setHistory(data.history);
      if (offset === 0) setPending(data.pending || []);
      setTotal(data.total);
    });
  };

  useEffect(() => {
    loadHistory();
  }, [offset, person, roomId, range, query, weekStart]); // eslint-disable-line react-hooks/exhaustive-deps

  // Search the server once typing pauses
  useEffect(() => {
    const id = setTimeout(() => { setQuery(text.trim()); setOffset(0); }, 300);
    return () => clearTimeout(id);
  }, [text]);

  const clearFilters = () => {
    setPerson(''); setRoomId(''); setRange(''); setText(''); setQuery(''); setOffset(0);
  };
  const filterSelectStyle = { padding: '8px 10px', fontSize: 13, cursor: 'pointer', flex: '1 1 140px', minWidth: 0 };

  const handleCancel = async (id: number) => {
    await api.cancelCompletion(id);
    setConfirmCancel(null);
    loadHistory();
  };

  return (
    <div className="page-enter">
      <div className="tq-card tq-card-padded">
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 16, alignItems: 'center' }}>
          <input
            type="search"
            className="tq-input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t('history.searchPlaceholder')}
            aria-label={t('history.searchPlaceholder')}
            style={{ flex: '2 1 200px', minWidth: 0 }}
          />
          <select className="tq-input-compact" style={filterSelectStyle} value={person} onChange={(e) => { setPerson(e.target.value); setOffset(0); }}>
            <option value="">{t('history.everyone')}</option>
            {people.map((u) => <option key={u.id} value={String(u.id)}>{u.displayName}</option>)}
          </select>
          <select className="tq-input-compact" style={filterSelectStyle} value={roomId} onChange={(e) => { setRoomId(e.target.value); setOffset(0); }}>
            <option value="">{t('history.allRooms')}</option>
            {rooms.map((r) => <option key={r.id} value={String(r.id)}>{roomDisplayName(r.name, r.roomType)}</option>)}
          </select>
          <select className="tq-input-compact" style={filterSelectStyle} value={range} onChange={(e) => { setRange(e.target.value as Range); setOffset(0); }}>
            <option value="">{t('history.anyTime')}</option>
            <option value="today">{t('history.today')}</option>
            <option value="week">{t('history.thisWeek')}</option>
            <option value="month">{t('history.thisMonth')}</option>
          </select>
          {hasFilters && (
            <button className="tq-btn tq-btn-secondary tq-btn-sm" onClick={clearFilters}>{t('history.clearFilters')}</button>
          )}
        </div>
        {pending.length > 0 && (
          <div style={{ marginBottom: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {pending.map((p) => (
              <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 14, border: '1.5px dashed var(--warm-streak-border)', backgroundColor: 'var(--warm-accent-light)' }}>
                <span style={{ fontSize: 18 }}>⏳</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--warm-text)' }}>{taskName(p.taskName, p.translationKey)}</div>
                  <div style={{ fontSize: 12, color: 'var(--warm-text-light)', fontWeight: 600 }}>
                    {roomDisplayName(p.roomName, p.roomType || '')} · {timeAgo(p.completedAt)} · {t('app.waitingForApproval')}
                  </div>
                  <Proof note={p.note} photoUrl={p.photoUrl} label={t('approvals.proofPhoto')} closeLabel={t('common.close')} />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13, fontWeight: 800, color: 'var(--warm-text-light)' }}>+{p.coinsEarned} <CoinIcon /></div>
              </div>
            ))}
          </div>
        )}
        <div className="history-table-scroll">
          <div className="history-header" style={{
            display: 'grid', gridTemplateColumns: isAdmin ? '44px minmax(0, 1fr) 120px 100px 80px 60px' : '44px minmax(0, 1fr) 120px 100px 80px',
            gap: 12, padding: '0 8px 14px', borderBottom: 'var(--shape-border-w) solid var(--warm-border)',
            fontSize: 12, fontWeight: 800, color: 'var(--warm-text-light)',
          }}>
            <div></div>
            <div>{t('history.task')}</div>
            <div>{t('history.room')}</div>
            <div>{t('history.when')}</div>
            <div style={{ textAlign: 'right' }}>{t('history.earned')}</div>
            {isAdmin && <div></div>}
          </div>

          {history.map((h) => {
            const isAdjustment = h.type === 'adjustment';
            // A chip-in to a shared reward (Family Goal); refunded ones are crossed out
            const isChipIn = h.type === 'contribution';
            const isPurchase = h.type === 'mascotPurchase';
            const isShield = h.type === 'shield';
            // A reward bought, maybe by a parent for someone who doesn't log in (ENH-16)
            const isReward = h.type === 'rewardPurchase';
            // The Quest Trail: a roll, reaching the finish, a star from a parent (their coins are coin lines)
            const isQuest = h.type === 'questRoll' || h.type === 'questFinish' || h.type === 'questGift';
            const notChore = isAdjustment || isChipIn || isPurchase || isShield || isReward || isQuest;
            // A mascot treat or the trail's prize: won, not bought, so no coins
            const noCoins = isQuest || (isShield && !h.coinsEarned) || (isPurchase && !!h.questTreat) || (isReward && !!h.questMonth);
            const refunded = isChipIn && h.potStatus === 'rejected';
            const isDuo = h.participants && h.participants.length > 1;
            const byName = isDuo
              ? h.participants.map((p: any) => p.displayName).join(' & ')
              : h.displayName;
            return (
            <div key={`${h.type || 'completion'}-${h.id}`} className="history-row" style={{
              display: 'grid', gridTemplateColumns: isAdmin ? '44px minmax(0, 1fr) 120px 100px 80px 60px' : '44px minmax(0, 1fr) 120px 100px 80px',
              gap: 12, padding: '14px 8px', alignItems: 'center',
              borderBottom: '1px solid var(--warm-border-subtle)',
            }}>
              {isDuo ? (
                <div style={{ position: 'relative', width: 44, height: 34, flexShrink: 0 }}>
                  {h.participants.map((p: any, i: number) => (
                    <div key={p.id} style={{ position: 'absolute', left: i * 14, top: 0, zIndex: h.participants.length - i, outline: '2px solid var(--warm-card)', borderRadius: '50%' }}>
                      <UserAvatar userId={p.id} name={p.displayName} color={p.avatarColor} size={28} avatarType={p.avatarType} avatarPreset={p.avatarPreset} avatarPhotoUrl={p.avatarPhotoUrl} />
                    </div>
                  ))}
                </div>
              ) : (
                <UserAvatar userId={h.userId} name={h.displayName} color={h.avatarColor} size={34} avatarType={h.avatarType} avatarPreset={h.avatarPreset} avatarPhotoUrl={h.avatarPhotoUrl} />
              )}
              <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                {isQuest ? (
                  <>
                    <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--warm-text)' }}>
                      {h.type === 'questRoll' ? `🎲 ${t('history.questRoll').replace('{n}', String(h.roll))}`
                        : h.type === 'questFinish' ? `🏁 ${t('history.questFinished').replace('{n}', String(h.place))}`
                        : `⭐ ${t('history.questGift')}`}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--warm-text-light)', fontWeight: 600 }}>
                      {[
                        h.displayName,
                        h.type === 'questRoll' && t('history.questMove').replace('{from}', String(h.fromPos)).replace('{to}', String(h.toPos)),
                        ...(h.type === 'questRoll' ? questTags(h.events) : []),
                        h.auto && t('history.questAuto'),
                        (h.rolledByName || h.createdByName) && t('coins.by').replace('{name}', h.rolledByName || h.createdByName),
                      ].filter(Boolean).join(' · ')}
                    </div>
                    <div className="history-mobile-meta">{timeAgo(h.completedAt)}</div>
                  </>
                ) : isShield ? (
                  <>
                    <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--warm-text)' }}>
                      🛡️ {t(h.shieldKind === 'used' && h.shieldCount > 1 ? 'history.shield_usedMany' : `history.shield_${h.shieldKind}`).replace('{n}', String(h.streak)).replace('{count}', String(h.shieldCount))}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--warm-text-light)', fontWeight: 600 }}>
                      {h.displayName}{h.createdByName ? ` · ${t('coins.by').replace('{name}', h.createdByName)}` : ''}
                    </div>
                    <div className="history-mobile-meta">{timeAgo(h.completedAt)}</div>
                  </>
                ) : isPurchase ? (
                  <>
                    <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--warm-text)' }}>{t(h.questTreat ? 'history.questWonTreat' : 'history.boughtForMascot').replace('{item}', t(`mascot.item_${h.itemId}`))}</div>
                    <div style={{ fontSize: 12, color: 'var(--warm-text-light)', fontWeight: 600 }}>{h.displayName}</div>
                    <div className="history-mobile-meta">{timeAgo(h.completedAt)}</div>
                  </>
                ) : isReward ? (
                  <>
                    <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--warm-text)' }}>🎁 {t(h.questMonth ? 'history.questPrize' : 'history.boughtReward').replace('{reward}', rewardTitleText(h.rewardTitle, t))}</div>
                    <div style={{ fontSize: 12, color: 'var(--warm-text-light)', fontWeight: 600 }}>
                      {h.displayName}{h.boughtByName ? ` · 🛒 ${t('rewards.boughtBy').replace('{name}', h.boughtByName)}` : ''}
                      {h.rewardStatus === 'requested' ? ` · ${t('rewards.statusPending')}` : ''}
                    </div>
                    <div className="history-mobile-meta">{timeAgo(h.completedAt)}</div>
                  </>
                ) : isChipIn ? (
                  <>
                    <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--warm-text)' }}>🏦 {t('history.chippedIn').replace('{reward}', h.rewardTitle)}</div>
                    <div style={{ fontSize: 12, color: 'var(--warm-text-light)', fontWeight: 600 }}>
                      {h.displayName} · {t(`history.pot_${h.potStatus}`)}
                    </div>
                    <div className="history-mobile-meta">{timeAgo(h.completedAt)}</div>
                  </>
                ) : isAdjustment ? (
                  <>
                    {/* A parent's coin adjustment or a goal bonus, from the coin ledger */}
                    <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--warm-text)' }}>🪙 {h.reason || t('coins.adjusted')}</div>
                    <div style={{ fontSize: 12, color: 'var(--warm-text-light)', fontWeight: 600 }}>
                      {h.displayName}{h.createdByName ? ` · ${t('coins.by').replace('{name}', h.createdByName)}` : ''}
                    </div>
                    <div className="history-mobile-meta">{timeAgo(h.completedAt)}</div>
                  </>
                ) : (
                  <>
                    <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--warm-text)' }}>{taskName(h.taskName, h.translationKey)}</div>
                    <div style={{ fontSize: 12, color: 'var(--warm-text-light)', fontWeight: 600 }}>{t('history.by')} {byName}{!isDuo && <> <UserTitle userId={h.userId} language={language} style={{ fontSize: 12 }} /></>}</div>
                    <div className="history-mobile-meta">{roomDisplayName(h.roomName, h.roomType || '')} · {timeAgo(h.completedAt)}</div>
                    {h.markedByName && <div style={{ fontSize: 12, color: 'var(--warm-text-muted)', fontWeight: 700, marginTop: 2, overflowWrap: 'anywhere' }}>👥 {t('history.markedBy').replace('{name}', h.markedByName)}</div>}
                    {h.approvedByName && <div style={{ fontSize: 12, color: 'var(--warm-text-muted)', fontWeight: 700, marginTop: 2, overflowWrap: 'anywhere' }}>✅ {t('history.approvedBy').replace('{name}', h.approvedByName)}</div>}
                    {h.loggedAt && <div style={{ fontSize: 12, color: 'var(--warm-text-muted)', fontWeight: 700, marginTop: 2 }}>🕘 {t('late.tag')}</div>}
                    <Proof note={h.note} photoUrl={h.photoUrl} label={t('approvals.proofPhoto')} closeLabel={t('common.close')} />
                    {h.approvalNote && <div style={{ fontSize: 12, color: 'var(--warm-text-secondary)', fontWeight: 600, marginTop: 2, overflowWrap: 'anywhere' }}>💬 “{h.approvalNote}”</div>}
                    {h.cheers && (
                      <CheerBar completionId={h.id} cheers={h.cheers} language={language} mascotName={h.mascotCheers ? mascotName : null}
                        canCheer={h.userId !== userId && !h.participants?.some((p: { id: number }) => p.id === userId)} />
                    )}
                  </>
                )}
              </div>
              <div className="history-col-room" style={{ fontSize: 13, color: 'var(--warm-text-secondary)', fontWeight: 600 }}>{notChore ? '—' : roomDisplayName(h.roomName, h.roomType || '')}</div>
              <div className="history-col-when" style={{ fontSize: 12, color: 'var(--warm-text-light)', fontWeight: 600 }}>{timeAgo(h.completedAt)}</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4, justifyContent: 'flex-end', fontSize: 13, fontWeight: 800, color: refunded ? 'var(--warm-text-light)' : h.coinsEarned < 0 ? 'var(--warm-danger)' : 'var(--warm-coin)', textDecoration: refunded ? 'line-through' : undefined }}>
                {noCoins ? '—' : <>{h.coinsEarned < 0 ? '' : '+'}{formatCoins(h.coinsEarned)} <CoinIcon /></>}
              </div>
              {isAdmin && notChore && <div />}
              {isAdmin && !notChore && (
                <div style={{ display: 'flex', justifyContent: 'center' }}>
                  {confirmCancel === h.id ? (
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button onClick={() => handleCancel(h.id)} style={{ background: 'none', border: '1px solid var(--warm-danger)', borderRadius: 8, padding: '3px 7px', fontSize: 12, fontWeight: 700, color: 'var(--warm-danger)', cursor: 'pointer', fontFamily: 'Nunito' }}>✓</button>
                      <button onClick={() => setConfirmCancel(null)} style={{ background: 'none', border: '1px solid var(--warm-text-light)', borderRadius: 8, padding: '3px 7px', fontSize: 12, fontWeight: 700, color: 'var(--warm-text-light)', cursor: 'pointer', fontFamily: 'Nunito' }}>✗</button>
                    </div>
                  ) : (
                    <button onClick={() => setConfirmCancel(h.id)} title={t('history.cancel')} style={{ background: 'none', border: '1px solid var(--warm-border)', borderRadius: 8, padding: '3px 8px', fontSize: 13, cursor: 'pointer', color: 'var(--warm-text-muted)' }}>🗑</button>
                  )}
                </div>
              )}
            </div>
            );
          })}

          {history.length === 0 && (
            <div className="tq-empty-state">
              {hasFilters ? t('history.noMatches') : t('history.noActivity')}
            </div>
          )}
        </div>

        {total > limit && (
          <div style={{ display: 'flex', justifyContent: 'center', gap: 10, padding: '18px 0 4px' }}>
            <button className="tq-btn tq-btn-secondary tq-btn-sm" disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - limit))}
              style={{ opacity: offset === 0 ? 0.4 : 1 }}>
              {t('history.previous')}
            </button>
            <span style={{ fontSize: 12, color: 'var(--warm-text-light)', fontWeight: 600, padding: '8px 0' }}>
              {offset + 1}-{Math.min(offset + limit, total)} {t('history.of')} {total}
            </span>
            <button className="tq-btn tq-btn-secondary tq-btn-sm" disabled={offset + limit >= total}
              onClick={() => setOffset(offset + limit)}
              style={{ opacity: offset + limit >= total ? 0.4 : 1 }}>
              {t('history.next')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
