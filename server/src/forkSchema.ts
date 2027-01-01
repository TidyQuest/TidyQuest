import type Database from 'better-sqlite3';
import { recordWhatsNewArrivals } from './utils/whatsNew';

/**
 * Schema added by this fork, kept in one place: the server applies it at startup
 * (initDatabase) and the tests apply it on their in-memory database, so the two can't drift.
 * Everything here must be idempotent.
 */

const NEW_TABLES: string[] = [
  // Login credentials stay out of JSON exports/imports. Replacing users on import drops their links.
  `CREATE TABLE IF NOT EXISTS oidc_links (
    userId INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    UNIQUE (issuer, subject)
  )`,
  // A password reset (including recovery and turning login off) must also end alternate access.
  `CREATE TRIGGER IF NOT EXISTS oidc_password_change AFTER UPDATE OF passwordHash ON users
    WHEN OLD.passwordHash != NEW.passwordHash
    BEGIN DELETE FROM oidc_links WHERE userId = OLD.id; END`,
  // Coin ledger: every manual coin change a parent makes, with the amount actually applied
  `CREATE TABLE IF NOT EXISTS coin_adjustments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    userId INTEGER NOT NULL,
    amount INTEGER NOT NULL,
    reason TEXT,
    createdBy INTEGER,
    createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (createdBy) REFERENCES users(id) ON DELETE SET NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_coin_adjustments_user ON coin_adjustments(userId, createdAt)`,
  // Who can see a reward (no rows = everyone) and per-person prices
  `CREATE TABLE IF NOT EXISTS reward_visibility (
    rewardId INTEGER NOT NULL,
    userId INTEGER NOT NULL,
    PRIMARY KEY (rewardId, userId),
    FOREIGN KEY (rewardId) REFERENCES rewards(id) ON DELETE CASCADE,
    FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS reward_prices (
    rewardId INTEGER NOT NULL,
    userId INTEGER NOT NULL,
    costCoins INTEGER NOT NULL,
    PRIMARY KEY (rewardId, userId),
    FOREIGN KEY (rewardId) REFERENCES rewards(id) ON DELETE CASCADE,
    FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
  )`,
  // Coins chipped into a shared reward's pot; redemptionId is set once the pot became a request
  `CREATE TABLE IF NOT EXISTS reward_contributions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rewardId INTEGER NOT NULL,
    userId INTEGER NOT NULL,
    amount INTEGER NOT NULL,
    redemptionId INTEGER,
    createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    FOREIGN KEY (rewardId) REFERENCES rewards(id) ON DELETE CASCADE,
    FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_reward_contributions_reward ON reward_contributions(rewardId, redemptionId)`,
  // Double coins events: completions in the chosen rooms (NULL = every room) pay multiplier × coins
  // while the boost runs. notifiedStart / notifiedEnding make each notification go out once.
  `CREATE TABLE IF NOT EXISTS coin_boosts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    multiplier REAL NOT NULL DEFAULT 2,
    startAt TEXT NOT NULL,
    endAt TEXT NOT NULL,
    roomIds TEXT,
    createdBy INTEGER REFERENCES users(id) ON DELETE SET NULL,
    createdAt TEXT NOT NULL DEFAULT (datetime('now')),
    notifiedStart INTEGER NOT NULL DEFAULT 0,
    notifiedEnding INTEGER NOT NULL DEFAULT 0
  )`,
  // Deleted tasks and rewards, kept for 30 days so they can be restored. snapshot is JSON: for a task
  // { task, assignees, completions }, for a reward { reward, redemptions, visibility, prices, contributions }.
  `CREATE TABLE IF NOT EXISTS trash (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    itemId INTEGER NOT NULL,
    title TEXT NOT NULL,
    roomId INTEGER,
    roomName TEXT,
    snapshot TEXT NOT NULL,
    deletedBy INTEGER REFERENCES users(id) ON DELETE SET NULL,
    deletedAt TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  // Badges parents make (utils/badges.ts). metric: what counts; taskIds (JSON array) or roomId when the
  // metric needs them; userIds (JSON array, NULL = everyone who does chores); bonusCoins paid once when earned.
  // Earned ones are recorded in user_achievement_notifications as 'custom_<id>'.
  `CREATE TABLE IF NOT EXISTS custom_badges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT,
    icon TEXT NOT NULL DEFAULT '🏅',
    metric TEXT NOT NULL,
    taskIds TEXT,
    roomId INTEGER REFERENCES rooms(id) ON DELETE SET NULL,
    threshold INTEGER NOT NULL DEFAULT 1,
    bonusCoins INTEGER NOT NULL DEFAULT 0,
    userIds TEXT,
    secret INTEGER NOT NULL DEFAULT 0,
    createdBy INTEGER REFERENCES users(id) ON DELETE SET NULL,
    createdAt TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  // Every notification sent (or tried): Settings → Notification log; dedupeKey stops repeats
  `CREATE TABLE IF NOT EXISTS notification_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sentAt TEXT NOT NULL,
    userId INTEGER REFERENCES users(id) ON DELETE CASCADE,
    channel TEXT NOT NULL,
    kind TEXT NOT NULL,
    message TEXT NOT NULL,
    ok INTEGER NOT NULL,
    error TEXT,
    dedupeKey TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_notification_log_dedupe ON notification_log(dedupeKey, userId)`,
  // Messages waiting for quiet hours or school hours to end (userId NULL = family channel)
  `CREATE TABLE IF NOT EXISTS notification_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    userId INTEGER REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    message TEXT NOT NULL,
    notBefore TEXT NOT NULL,
    dedupeKey TEXT
  )`,
  // Home: tasks a person pinned to "Your usual", and chores they snoozed in "Maybe you forgot"
  `CREATE TABLE IF NOT EXISTS task_pins (
    userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    taskId INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    createdAt TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (userId, taskId)
  )`,
  `CREATE TABLE IF NOT EXISTS task_snoozes (
    userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    taskId INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    until TEXT NOT NULL,
    PRIMARY KEY (userId, taskId)
  )`,
  // The Rescue Mission of each day (utils/rescue.ts): the chore, its multiplier, who claimed it
  `CREATE TABLE IF NOT EXISTS rescue_missions (
    day TEXT PRIMARY KEY,
    taskId INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    multiplier REAL NOT NULL DEFAULT 2,
    completedBy INTEGER REFERENCES users(id) ON DELETE SET NULL,
    completionId INTEGER,
    skipped INTEGER NOT NULL DEFAULT 0,
    createdAt TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  // Cheers on someone's finished chore: one per person per completion (👏 🎉 💪 ⭐)
  `CREATE TABLE IF NOT EXISTS cheers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    completionId INTEGER NOT NULL REFERENCES task_completions(id) ON DELETE CASCADE,
    fromUserId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL,
    createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (completionId, fromUserId)
  )`,
  // Team-ups: doing one chore together today (utils/teamups.ts). status 'open' | 'done' | 'cancelled'
  `CREATE TABLE IF NOT EXISTS teamups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    taskId INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    createdBy INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    invitedUserId INTEGER REFERENCES users(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'open',
    createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  // Accessories bought for the house mascot (the outfit itself is app_settings 'mascotOutfit')
  `CREATE TABLE IF NOT EXISTS mascot_purchases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    itemId TEXT NOT NULL,
    price INTEGER NOT NULL,
    createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE TABLE IF NOT EXISTS teamup_members (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    teamupId INTEGER NOT NULL REFERENCES teamups(id) ON DELETE CASCADE,
    userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    joinedAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (teamupId, userId)
  )`,
  // Someone said no to an "anyone" team-up invite: it no longer shows for them (utils/teamups.ts)
  `CREATE TABLE IF NOT EXISTS teamup_declines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    teamupId INTEGER NOT NULL REFERENCES teamups(id) ON DELETE CASCADE,
    userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (teamupId, userId)
  )`,
  // Streak shields (utils/streaks.ts): earned, bought, given by a parent, or used up on a missed day.
  // coins is what a bought one cost; streak is the streak it was earned at or saved.
  `CREATE TABLE IF NOT EXISTS streak_shield_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('earned', 'bought', 'given', 'used')),
    count INTEGER NOT NULL DEFAULT 1,
    coins INTEGER NOT NULL DEFAULT 0,
    streak INTEGER NOT NULL DEFAULT 0,
    byUserId INTEGER REFERENCES users(id) ON DELETE SET NULL,
    createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  // Insights (utils/insights.ts): chores left overdue at the end of each local day, recorded nightly
  `CREATE TABLE IF NOT EXISTS chore_overdue_days (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    day TEXT NOT NULL,
    taskId INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    roomId INTEGER,
    dueAt TEXT NOT NULL,
    daysOverdue INTEGER NOT NULL,
    UNIQUE(day, taskId)
  )`,
  // Web push (NEW-5, utils/push.ts): each phone or computer that turned on notifications. tokenVersion is the
  // login that made it: once that login ends, nothing is sent there. Not in backups (they only work with this
  // server's keys); a device signs itself up again when the app opens.
  `CREATE TABLE IF NOT EXISTS push_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    tokenVersion INTEGER NOT NULL DEFAULT 0,
    createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    lastOkAt TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(userId)`,
  // "What's new" slides after a big update (NEW-38, utils/whatsNew.ts): who has seen (or skipped) which one
  `CREATE TABLE IF NOT EXISTS whats_new_seen (
    userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    itemId TEXT NOT NULL,
    seenAt TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (userId, itemId)
  )`,
  // Quest Trail (NEW-40, utils/quest.ts): one trail a month ('YYYY-MM'), its spaces as JSON so a month's board
  // never changes once it's made
  `CREATE TABLE IF NOT EXISTS quest_trails (
    month TEXT PRIMARY KEY,
    world TEXT NOT NULL,
    length INTEGER NOT NULL,
    spaces TEXT NOT NULL,
    startDay TEXT NOT NULL,
    closedAt TEXT,
    createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  // Each player's piece on a month's trail (the stars they have left are worked out from their chores)
  `CREATE TABLE IF NOT EXISTS quest_players (
    month TEXT NOT NULL,
    userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    joinDay TEXT NOT NULL,
    finishedAt TEXT,
    place INTEGER,
    prizeWon INTEGER NOT NULL DEFAULT 0,
    endSeenAt TEXT,
    PRIMARY KEY (month, userId)
  )`,
  // Every roll (and, after the finish, every star turned into coins): roll 0 = a star cashed in
  `CREATE TABLE IF NOT EXISTS quest_rolls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    month TEXT NOT NULL,
    userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    roll INTEGER NOT NULL,
    fromPos INTEGER NOT NULL,
    toPos INTEGER NOT NULL,
    events TEXT NOT NULL DEFAULT '[]',
    coins INTEGER NOT NULL DEFAULT 0,
    auto INTEGER NOT NULL DEFAULT 0,
    rolledBy INTEGER REFERENCES users(id) ON DELETE SET NULL,
    createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_quest_rolls_player ON quest_rolls(month, userId)`,
  // Stars that don't come from the day's chores: a parent's gift, a chore card (counts once a chore is done
  // after it), a day on your own vacation. One card and one vacation star a day at most.
  `CREATE TABLE IF NOT EXISTS quest_stars (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    month TEXT NOT NULL,
    userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    kind TEXT NOT NULL,
    createdBy INTEGER REFERENCES users(id) ON DELETE SET NULL,
    createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_quest_stars_daily ON quest_stars(userId, day, kind) WHERE kind IN ('card', 'vacation')`,
  `CREATE INDEX IF NOT EXISTS idx_quest_stars_player ON quest_stars(month, userId)`,
  // The stars each roll kept, by day (the chores' 0–2 and the chore card's 0–1): a Done taken back after a roll
  // takes nothing back
  `CREATE TABLE IF NOT EXISTS quest_kept (
    month TEXT NOT NULL,
    userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    stars INTEGER NOT NULL DEFAULT 0,
    card INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (month, userId, day)
  )`,
  // Kiosk mode (NEW-36): a shared family tablet. Each row is one tablet a parent turned it on for; its kiosk token
  // names the row, so removing the row (Settings, or turning kiosk mode off on it) ends it. Not backed up: a
  // restored server has a different secret, so the tablet sets up again anyway.
  `CREATE TABLE IF NOT EXISTS kiosk_devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    createdBy INTEGER REFERENCES users(id) ON DELETE SET NULL,
    createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    lastUsedAt TEXT
  )`,
  // Wrong PINs on a kiosk, per person (utils/kiosk.ts): 5 in a row lock that person on that tablet for 15 minutes;
  // the third lock in a day turns their PIN off there until a parent sets it again
  `CREATE TABLE IF NOT EXISTS kiosk_pin_locks (
    deviceId INTEGER NOT NULL REFERENCES kiosk_devices(id) ON DELETE CASCADE,
    userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    failures INTEGER NOT NULL DEFAULT 0,
    lockedUntil TEXT,
    lockDay TEXT,
    locksToday INTEGER NOT NULL DEFAULT 0,
    blocked INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (deviceId, userId)
  )`,
];

/** Columns added to existing tables (ignored when they already exist). */
const NEW_COLUMNS: string[] = [
  // One-time chores ("Fix the screen door"): done once, then archived (archivedAt set; kept for history).
  // doBy is an optional local date 'YYYY-MM-DD'.
  `ALTER TABLE tasks ADD COLUMN oneTime INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE tasks ADD COLUMN doBy TEXT`,
  `ALTER TABLE tasks ADD COLUMN archivedAt TEXT`,
  // Each person's color theme (NULL = the device's choice)
  `ALTER TABLE users ADD COLUMN theme TEXT`,
  // Birthday as 'MM-DD' (for the secret Birthday Helper badge)
  // Personal notification channels and which kinds this person wants (JSON {kind: false} to turn off)
  `ALTER TABLE users ADD COLUMN ntfyTopic TEXT`,
  `ALTER TABLE users ADD COLUMN telegramChatId TEXT`,
  `ALTER TABLE users ADD COLUMN haNotifyService TEXT`,
  `ALTER TABLE users ADD COLUMN notifyPrefs TEXT`,
  // A reminder for a task at a set time ('HH:MM') on its due day, or the evening before
  `ALTER TABLE tasks ADD COLUMN reminderTime TEXT`,
  `ALTER TABLE tasks ADD COLUMN reminderDayBefore INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE users ADD COLUMN birthday TEXT`,
  // Per-person views set by a parent: taskView 'all' | 'mine' (starts on Mine) | 'mineOnly' (locked)
  `ALTER TABLE users ADD COLUMN taskView TEXT NOT NULL DEFAULT 'all'`,
  `ALTER TABLE users ADD COLUMN kidMode INTEGER NOT NULL DEFAULT 0`,
  // Optional proof a kid attaches when finishing a chore
  `ALTER TABLE task_completions ADD COLUMN note TEXT`,
  `ALTER TABLE task_completions ADD COLUMN photoUrl TEXT`,
  // Reward rules: an optional limit (count per day/week/month/ever, per person or for everyone),
  // an optional date window (local YYYY-MM-DD, inclusive), weekly rotation and shared saving
  `ALTER TABLE rewards ADD COLUMN limitCount INTEGER`,
  `ALTER TABLE rewards ADD COLUMN limitPeriod TEXT NOT NULL DEFAULT 'ever'`,
  `ALTER TABLE rewards ADD COLUMN limitScope TEXT NOT NULL DEFAULT 'person'`,
  `ALTER TABLE rewards ADD COLUMN availableFrom TEXT`,
  `ALTER TABLE rewards ADD COLUMN availableUntil TEXT`,
  `ALTER TABLE rewards ADD COLUMN isRotating INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE rewards ADD COLUMN isShared INTEGER NOT NULL DEFAULT 0`,
  // Anytime quests: at most repeatLimit completions per person per repeatPeriod ('day' | 'week'); NULL = no limit
  `ALTER TABLE tasks ADD COLUMN repeatLimit INTEGER`,
  `ALTER TABLE tasks ADD COLUMN repeatPeriod TEXT`,
  // A goal that sets up next week's copy of itself when its week ends (see rollOverRepeatingGoals)
  `ALTER TABLE user_goals ADD COLUMN repeatWeekly INTEGER NOT NULL DEFAULT 0`,
  // Scheduling (utils/schedule.ts): a season (months 1–12, may wrap), set weekdays (bitmask, bit 0 =
  // Sunday) instead of the rolling interval, and rotation by calendar week instead of per completion
  `ALTER TABLE tasks ADD COLUMN seasonStartMonth INTEGER`,
  `ALTER TABLE tasks ADD COLUMN seasonEndMonth INTEGER`,
  `ALTER TABLE tasks ADD COLUMN scheduleWeekdays INTEGER`,
  `ALTER TABLE tasks ADD COLUMN rotationPeriod TEXT NOT NULL DEFAULT 'completion'`,
  // Reward categories (free text) and the parents' manual order ("Featured"; 0 = not placed yet)
  `ALTER TABLE rewards ADD COLUMN category TEXT`,
  `ALTER TABLE rewards ADD COLUMN sortOrder INTEGER NOT NULL DEFAULT 0`,
  // Seasonal styling: 0 = keep your own theme's colors during holidays (decorations still show)
  `ALTER TABLE users ADD COLUMN holidayColors INTEGER NOT NULL DEFAULT 1`,
  // Double coins events can also name chores (JSON array of task ids), on top of their rooms
  `ALTER TABLE coin_boosts ADD COLUMN taskIds TEXT`,
  // A parent's note when approving a chore ("Great job!")
  `ALTER TABLE task_completions ADD COLUMN approvalNote TEXT`,
  // Unlockables picked by each person: an avatar frame, a celebration style, a title ('level' or 'badge:<id>')
  `ALTER TABLE users ADD COLUMN avatarFrame TEXT`,
  `ALTER TABLE users ADD COLUMN celebration TEXT`,
  `ALTER TABLE users ADD COLUMN title TEXT`,
  // A completion done as a team (each member gets one, all with the same teamupId)
  `ALTER TABLE task_completions ADD COLUMN teamupId INTEGER`,
  // Deleting a chore or room hides it (deletedAt set) but keeps the row, so its completions keep their
  // name in Activity, the Board, goals and badges. Lists filter deletedAt IS NULL next to archivedAt.
  `ALTER TABLE tasks ADD COLUMN deletedAt TEXT`,
  `ALTER TABLE rooms ADD COLUMN deletedAt TEXT`,
  // A countdown timer for the chore, in minutes (NULL = none). Set in the chore editor, never read from the name.
  `ALTER TABLE tasks ADD COLUMN timerMinutes INTEGER`,
  // One thing at a time (utils/focus.ts): a chore's steps (JSON array of strings, NULL = none), shown as
  // tick boxes, and each person's Focus view ('off' | 'button' | 'home'; NULL = a button for kids)
  `ALTER TABLE tasks ADD COLUMN steps TEXT`,
  `ALTER TABLE users ADD COLUMN focusMode TEXT`,
  // Each person's Home: card order and hidden cards (JSON {order, hidden}; NULL = the default), utils/homeLayout.ts
  `ALTER TABLE users ADD COLUMN homeLayout TEXT`,
  // Monthly chores (utils/schedule.ts): a day of the month (1–31; 29–31 fall on the last day of shorter
  // months), or the nth weekday (week 1–4 or -1 = last, weekday like Date.getDay())
  `ALTER TABLE tasks ADD COLUMN scheduleMonthDay INTEGER`,
  `ALTER TABLE tasks ADD COLUMN scheduleMonthWeek INTEGER`,
  `ALTER TABLE tasks ADD COLUMN scheduleMonthWeekday INTEGER`,
  // A repeating chore's start date ('YYYY-MM-DD', local): nothing is due before it, and it's first due on it
  `ALTER TABLE tasks ADD COLUMN startsOn TEXT`,
  // Streak shields held (0–2): each one covers a missed day so the streak carries on
  `ALTER TABLE users ADD COLUMN streakShields INTEGER NOT NULL DEFAULT 0`,
  // "Done earlier…" (ENH-7): when a late log was tapped; its completedAt is noon on the day it was done
  `ALTER TABLE task_completions ADD COLUMN loggedAt TEXT`,
  // The streak that last broke and the gap that broke it (last counted day, day it restarted), so a
  // late log that fills the gap can bring it back
  `ALTER TABLE users ADD COLUMN brokenStreak INTEGER`,
  `ALTER TABLE users ADD COLUMN brokenStreakAfter TEXT`,
  `ALTER TABLE users ADD COLUMN brokenStreakOn TEXT`,
  // Pausing a chore (ENH-1, utils/pause.ts): when it was paused (NULL = active) and an optional local day
  // 'YYYY-MM-DD' it switches back on by itself. Lists filter pausedAt IS NULL next to archivedAt; parents
  // still see it greyed in its room.
  `ALTER TABLE tasks ADD COLUMN pausedAt TEXT`,
  `ALTER TABLE tasks ADD COLUMN pausedUntil TEXT`,
  // Log out everywhere (NEW-8): login tokens carry this number and stop working once it's raised
  // (middleware/auth.ts). Raised by "Log out everywhere else", a parent's "Log out of all devices"
  // and every password change.
  `ALTER TABLE users ADD COLUMN tokenVersion INTEGER NOT NULL DEFAULT 0`,
  // Deleting a reward hides it (deletedAt set) but keeps the row, like chores (FIX-22): its purchases keep their
  // name in Insights, the coins chart and Approvals. The shop, the catalog and reward rules filter deletedAt IS NULL.
  `ALTER TABLE rewards ADD COLUMN deletedAt TEXT`,
  // Hosted mode (NEW-34): when this person agreed to the terms and the privacy policy, and which versions
  // (TERMS_VERSION, PRIVACY_VERSION). The first parent agrees at sign-up; other parents and members the
  // first time they sign in, and again after either changes. Children sign nothing.
  `ALTER TABLE users ADD COLUMN agreedAt TEXT`,
  `ALTER TABLE users ADD COLUMN agreedTerms TEXT`,
  `ALTER TABLE users ADD COLUMN agreedPrivacy TEXT`,
  // Family members who don't log in (ENH-16): 0 = a parent does everything for them. Their passwordHash is an
  // unusable random one, they're left out of the login picker and get no notifications. Never 0 for a parent.
  `ALTER TABLE users ADD COLUMN canLogIn INTEGER NOT NULL DEFAULT 1`,
  // The parent who bought this reward for someone (ENH-16); NULL = the person bought it themselves
  `ALTER TABLE reward_redemptions ADD COLUMN boughtBy INTEGER`,
  // Shared chores (BUG-26, utils/shares.ts): shares done before this moment no longer count (set by Reset to
  // dirty and the health slider, so everyone can do theirs again).
  `ALTER TABLE tasks ADD COLUMN sharesResetAt TEXT`,
  // The last-done date the latest completion replaced, so undoing that completion puts it back (BUG-46)
  `ALTER TABLE tasks ADD COLUMN prevLastCompletedAt TEXT`,
  // A held message's end date and the one thing that must still be true when it goes out (BUG-41; utils/notifyChecks.ts)
  `ALTER TABLE notification_queue ADD COLUMN expiresAt TEXT`,
  `ALTER TABLE notification_queue ADD COLUMN onlyIf TEXT`,
  // The optional one-line note a parent gave when rejecting this reward request (ENH-23)
  `ALTER TABLE reward_redemptions ADD COLUMN rejectNote TEXT`,
  // The Quest Trail month whose prize this is (a won reward, not a bought one: Activity says so)
  `ALTER TABLE reward_redemptions ADD COLUMN questMonth TEXT`,
  // The "turn on notifications" card on Today (ENH-31, utils/notifyCard.ts): JSON {done, snoozes, until}
  `ALTER TABLE users ADD COLUMN notifyCard TEXT`,
  // BUG-50: the person's streak just before and after this Done moved it (JSON {before, after}), so
  // taking the Done back can put the streak back (utils/streaks.ts restoreStreak)
  `ALTER TABLE task_completions ADD COLUMN streakBefore TEXT`,
  // FIX-37: the grown-up who marked this Done for someone else (Activity's "by Dad"), and the badges a
  // grown-up's one-tap Done earned (JSON ids), taken back if they hand the Done to someone else
  `ALTER TABLE task_completions ADD COLUMN markedByUserId INTEGER`,
  `ALTER TABLE task_completions ADD COLUMN changeBadges TEXT`,
  // NEW-36: the person's 4-digit kiosk PIN (bcrypt), only ever checked on a kiosk tablet (utils/kiosk.ts)
  `ALTER TABLE users ADD COLUMN pinHash TEXT`,
  // NEW-36: the kiosk tablet's layout, picked per tablet by a parent (utils/kiosk.ts KIOSK_LAYOUTS); none = Family + me (Next up until 2026-12-09, but every tablet made before then stored its layout)
  `ALTER TABLE kiosk_devices ADD COLUMN layout TEXT`,
];

/** Fork tables included in backup export/import: key in the backup file -> table. */
export const BACKUP_TABLES: Array<{ key: string; table: string }> = [
  { key: 'coinAdjustments', table: 'coin_adjustments' },
  { key: 'rewardVisibility', table: 'reward_visibility' },
  { key: 'rewardPrices', table: 'reward_prices' },
  { key: 'rewardContributions', table: 'reward_contributions' },
  { key: 'coinBoosts', table: 'coin_boosts' },
  { key: 'trash', table: 'trash' },
  { key: 'customBadges', table: 'custom_badges' },
  { key: 'taskPins', table: 'task_pins' },
  { key: 'cheers', table: 'cheers' },
  { key: 'teamups', table: 'teamups' },
  { key: 'teamupMembers', table: 'teamup_members' },
  { key: 'teamupDeclines', table: 'teamup_declines' },
  { key: 'mascotPurchases', table: 'mascot_purchases' },
  { key: 'streakShieldEvents', table: 'streak_shield_events' },
  { key: 'choreOverdueDays', table: 'chore_overdue_days' },
  // Records of what already happened (BUG-22), so a restore doesn't pay badge bonuses or today's Rescue
  // Mission again, or resend reminders and notifications
  { key: 'earnedBadges', table: 'user_achievement_notifications' },
  { key: 'rescueMissions', table: 'rescue_missions' },
  { key: 'notificationLog', table: 'notification_log' },
  { key: 'dueReminders', table: 'task_due_notifications' },
  // Who has seen which "What's new" (NEW-38), so a restore doesn't show them again
  { key: 'whatsNewSeen', table: 'whats_new_seen' },
  // Quest Trail (NEW-40): the month's trail, the pieces, the rolls and the extra stars
  { key: 'questTrails', table: 'quest_trails' },
  { key: 'questPlayers', table: 'quest_players' },
  { key: 'questRolls', table: 'quest_rolls' },
  { key: 'questStars', table: 'quest_stars' },
  { key: 'questKept', table: 'quest_kept' },
];

export function applyForkSchema(instance: InstanceType<typeof Database>) {
  for (const sql of NEW_TABLES) instance.exec(sql);
  for (const sql of NEW_COLUMNS) {
    try {
      instance.exec(sql);
    } catch (e: any) {
      if (!e.message?.includes('duplicate column')) throw e;
    }
  }
  // Prizes won before questMonth existed: the free, self-bought redemption made when that player won the prize
  instance.exec(`UPDATE reward_redemptions SET questMonth = (
      SELECT qp.month FROM quest_players qp WHERE qp.userId = reward_redemptions.userId AND qp.prizeWon = 1
        AND abs(julianday(qp.finishedAt) - julianday(reward_redemptions.redeemedAt)) < 0.01 LIMIT 1)
    WHERE questMonth IS NULL AND costCoins = 0 AND boughtBy IS NULL AND EXISTS (
      SELECT 1 FROM quest_players qp WHERE qp.userId = reward_redemptions.userId AND qp.prizeWon = 1
        AND abs(julianday(qp.finishedAt) - julianday(reward_redemptions.redeemedAt)) < 0.01)`);
  // "What's new" (NEW-38): when each announcement reached this database
  recordWhatsNewArrivals(instance);
}
