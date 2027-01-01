import compression from 'compression';
import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import type { Server } from 'http';
import { currentDatabase, initDatabase } from './database';
import authRoutes from './routes/auth';
import { mountOidc } from './routes/oidc';
import roomsRoutes from './routes/rooms';
import zonesRoutes from './routes/zones';
import tasksRoutes from './routes/tasks';
import dashboardRoutes from './routes/dashboard';
import leaderboardRoutes from './routes/leaderboard';
import historyRoutes from './routes/history';
import usersRoutes from './routes/users';
import dataRoutes from './routes/data';
import achievementsRoutes from './routes/achievements';
import rewardsRoutes from './routes/rewards';
import { sendDueTaskNotificationsIfNeeded } from './utils/notifications';
import { sendCoinBoostNotificationsIfNeeded } from './utils/boosts';
import { runScheduledNotifications } from './utils/notifySchedule';
import notifyRoutes from './routes/notify';
import todosRoutes from './routes/todos';
import setupRoutes from './routes/setup';
import rescueRoutes from './routes/rescue';
import questRoutes from './routes/quest';
import shieldsRoutes from './routes/shields';
import featuresRoutes from './routes/features';
import cheersRoutes from './routes/cheers';
import unlocksRoutes from './routes/unlocks';
import teamupsRoutes from './routes/teamups';
import mascotRoutes from './routes/mascot';
import whatsNewRoutes from './routes/whatsNew';
import kioskRoutes from './routes/kiosk';
import boostsRoutes from './routes/boosts';
import csvRoutes from './routes/csv';
import trashRoutes from './routes/trash';
import { proxyHint, trustProxySetting } from './utils/proxy';
import { sourceUrl } from './utils/source';
import { closeOldTeamups } from './utils/teamups';
import { settleAllStreaks } from './utils/streaks';
import { endDueVacations } from './utils/vacation';
import { snapshotOverdueChores } from './utils/insights';
import { resumeDuePauses } from './utils/pause';
import { expireTrash } from './utils/trash';
import { questJob } from './utils/quest';
import insightsRoutes from './routes/insights';
import { countRequests, isHosted } from './hosted/context';
import { closeAllFamilies, startHosted } from './hosted/families';
import { mainDb } from './hosted/mainDb';
import { startJobs, stopJobs, type Job } from './hosted/jobs';
import { filesRouter, proofsRouter } from './hosted/files';
import hostedRoutes from './hosted/routes';
import operatorRoutes, { operatorFromEnv } from './hosted/operator';
import { startEmail } from './hosted/email';
import { hostedCorsOrigin, securityHeaders } from './hosted/headers';
import { limits } from './hosted/limits';

export function createApp() {
  const app = express();
  app.set('trust proxy', trustProxySetting());
  if (isHosted()) app.use(countRequests);
  app.use(proxyHint);
  // Hosted mode: security headers (helmet), and CORS only for the app's own address
  if (isHosted()) app.use(securityHeaders());

  // CORS: allow only in dev or via explicit env var (in production, frontend is served from same origin)
  const corsOrigin = isHosted() ? hostedCorsOrigin() : process.env.CORS_ORIGIN || (process.env.NODE_ENV !== 'production' ? true : false);
  app.use(cors({ origin: corsOrigin }));

  // Squeeze text answers (JSON, the script, the styles) for browsers that accept it (ENH-22). Photos and fonts
  // are left alone: compression skips types that are already compressed.
  app.use(compression());

  // The biggest body is an import: 50 MB self-hosted, 5 MB in hosted mode (MAX_IMPORT_MB)
  const bodyMb = isHosted() ? limits().importMb : 50;
  app.use(express.json({ limit: `${bodyMb}mb` }));
  // Express 5 leaves req.body undefined when nothing was sent; the routes expect {} as in Express 4
  app.use((req, _res, next) => { req.body ??= {}; next(); });

  // Prevent browser caching of API responses
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Which version is running (no login needed): {"version":"0.7.0","build":"main · 7e18930"}, and the link
  // to its code (utils/source.ts)
  app.get('/api/version', (_req, res) => {
    let version: string | null = null;
    try {
      version = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf-8')).version ?? null;
    } catch { /* not there in some setups */ }
    res.json({ version, build: process.env.APP_BUILD || null, hosted: isHosted(), source: sourceUrl(version) });
  });

  if (isHosted()) {
    // Each family's avatars and proof photos, from its own folder (hosted/files.ts)
    app.use('/api/files', filesRouter);
  } else {
    // Serve uploaded avatars
    const avatarsDir = path.join(__dirname, '..', '..', 'data', 'avatars');
    app.use('/api/avatars', express.static(avatarsDir));
    // Proof photos attached to completions: only for the people allowed to see them (the photos cookie)
    app.use('/api/proofs', proofsRouter);
  }

  // API routes
  mountOidc(app);
  app.use('/api/auth', authRoutes);
  // Before the routers mounted on /api itself: those ask for a login on everything that reaches them
  app.use('/api/kiosk', kioskRoutes);
  // Sign-up, parents' emails and the family code (hosted mode only)
  if (isHosted()) app.use('/api/hosted', hostedRoutes);
  // The operator page, for the people running the server (hosted mode only)
  if (isHosted()) app.use('/api/operator', operatorRoutes);
  app.use('/api/rooms', roomsRoutes);
  app.use('/api/zones', zonesRoutes);
  app.use('/api', tasksRoutes);
  app.use('/api/dashboard', dashboardRoutes);
  app.use('/api/leaderboard', leaderboardRoutes);
  app.use('/api/history', historyRoutes);
  app.use('/api/users', usersRoutes);
  app.use('/api', dataRoutes);
  app.use('/api/achievements', achievementsRoutes);
  app.use('/api/rewards', rewardsRoutes);
  app.use('/api/boosts', boostsRoutes);
  app.use('/api/csv', csvRoutes);
  app.use('/api/trash', trashRoutes);
  app.use('/api/notify', notifyRoutes);
  app.use('/api/todos', todosRoutes);
  app.use('/api/setup', setupRoutes);
  app.use('/api/rescue', rescueRoutes);
  app.use('/api/quest', questRoutes);
  app.use('/api/shields', shieldsRoutes);
  app.use('/api/insights', insightsRoutes);
  app.use('/api/features', featuresRoutes);
  app.use('/api/cheers', cheersRoutes);
  app.use('/api/unlocks', unlocksRoutes);
  app.use('/api/teamups', teamupsRoutes);
  app.use('/api/mascot', mascotRoutes);
  app.use('/api/whats-new', whatsNewRoutes);

  // 404 handler for unknown API routes (after every API router, so whatever reaches it is unknown)
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  // A body over the limit (an import, mostly) answers in JSON, so the app can say so
  app.use((err: { type?: string }, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err?.type !== 'entity.too.large') return next(err);
    res.status(413).json({ error: `That file is too big (the limit is ${bodyMb} MB)`, code: 'too-large', limit: bodyMb });
  });

  return app;
}

/** The background jobs: every 30 seconds, for each family (hosted/jobs.ts). */
export const backgroundJobs: Job[] = [
  sendDueTaskNotificationsIfNeeded,
  sendCoinBoostNotificationsIfNeeded,
  runScheduledNotifications,
  closeOldTeamups,
  endDueVacations, // before the streaks are settled: the days away aren't missed days
  settleAllStreaks,
  snapshotOverdueChores,
  resumeDuePauses,
  expireTrash,
  questJob, // after the vacations end: today's vacation stars go to who's still away
];

/**
 * The built app (client/dist): its files, and the app's page for every other address. A missing file under
 * /assets/ answers 404: it's a piece of an older version that a tab left open asked for (BUG-48), and the app
 * reloads itself when it gets that instead of trying to run the home page as a script.
 */
export function serveClient(app: express.Express, clientDist: string): void {
  // Files under /assets/ are named after their contents, so a new version always has new names: browsers keep
  // them for a year without asking (ENH-22). Everything else (index.html, sw.js, the manifest, the icons) is
  // checked on every open, which is how an update gets picked up.
  app.use(express.static(clientDist, {
    setHeaders: (res, file) => {
      const inAssets = path.relative(clientDist, file).split(path.sep)[0] === 'assets';
      res.setHeader('Cache-Control', inAssets ? 'public, max-age=31536000, immutable' : 'no-cache');
    },
  }));
  app.use('/assets', (_req, res) => {
    res.status(404).type('text/plain').send('Not found');
  });
  // Any other page is the app's (Express 5 names the wildcard; {…} makes it match "/" too)
  app.get('/{*page}', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

/**
 * A clean stop (BUG-48): take no new requests, let the ones running finish, then close the databases so
 * nothing is cut off halfway. Resolves when it's all closed.
 */
export function stopServer(server: Server): Promise<void> {
  stopJobs();
  return new Promise((resolve) => {
    server.close(() => {
      try {
        if (isHosted()) {
          closeAllFamilies();
          mainDb().close();
        } else currentDatabase()?.close();
      } catch (err) {
        console.error('[stop] Closing the database failed:', err);
      }
      resolve();
    });
    // Connections that are only being kept open for a next request don't hold the stop up
    server.closeIdleConnections();
  });
}

// Start server only when run directly (not imported by tests)
if (require.main === module || !process.env.VITEST) {
  const PORT = process.env.PORT || 3000;
  if (isHosted()) {
    startHosted();
    operatorFromEnv();
    startEmail();
  } else initDatabase();
  const app = createApp();

  // Serve static frontend in production
  serveClient(app, path.join(__dirname, '..', '..', 'client', 'dist'));

  const server = app.listen(PORT, () => {
    console.log(`TidyQuest server running on http://localhost:${PORT}${isHosted() ? ' (hosted mode)' : ''}`);
    startJobs(backgroundJobs);
  });

  // "docker stop", an update or Ctrl-C: finish what's running and exit, instead of being killed 10 seconds later
  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal}: stopping`);
    // A request that never ends doesn't keep the server from stopping (Docker kills it at 10 seconds)
    setTimeout(() => process.exit(0), 8000).unref();
    void stopServer(server).then(() => process.exit(0));
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}
