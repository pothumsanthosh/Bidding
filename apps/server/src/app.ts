import os from 'node:os';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import type { DatabaseSync } from 'node:sqlite';
import { attachUser } from './middleware/auth.js';
import type { FirebaseTokenVerifier } from './auth/firebaseAdmin.js';
import { createAuthRouter } from './routes/auth.js';
import { createPublicRouter } from './routes/public.js';
import { createOrganizationsRouter } from './routes/organizations.js';
import { createDashboardRouter } from './routes/dashboard.js';
import { createPlatformRouter } from './routes/platform.js';
import { createEventsRouter } from './routes/events.js';
import { createTeamsRouter } from './routes/teams.js';
import { createQuestionsRouter } from './routes/questions.js';
import { createAuctionRouter } from './routes/auction.js';
import { createCreditsRouter } from './routes/credits.js';
import { createAnalyticsRouter } from './routes/analytics.js';
import { createMediaRouter } from './routes/media.js';
import type { TrustProxySetting } from './config.js';
import type { RealtimeHub } from './realtime/hub.js';

export interface AppContext {
  db: DatabaseSync;
  jwtSecret: string;
  hub?: RealtimeHub;
  mediaDir?: string;
  corsOrigins?: string[] | true;
  trustProxy?: TrustProxySetting;
  verifyFirebaseToken?: FirebaseTokenVerifier;
}

export function createApp(ctx: AppContext) {
  const app = express();
  app.set('trust proxy', ctx.trustProxy ?? false);
  const mediaDir =
    ctx.mediaDir ??
    (ctx.db as unknown as { __mediaDir?: string }).__mediaDir ??
    process.env.MEDIA_DIR ??
    path.join(os.tmpdir(), `auction-hub-media-${process.pid}`);
  app.use(cors({ origin: ctx.corsOrigins ?? true, credentials: true }));
  app.use(express.json({ limit: '2mb' }));
  app.use(attachUser(ctx.db, ctx.jwtSecret));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'auction-hub-server', timestamp: new Date().toISOString() });
  });

  app.get('/api/platform/settings', (_req, res) => {
    const row = ctx.db
      .prepare(
        `SELECT id, platform_name as platformName, tagline, logo_url as logoUrl, primary_accent as primaryAccent, allow_public_signup as allowPublicSignup, updated_at as updatedAt FROM platform_settings WHERE id = 'default'`,
      )
      .get() as Record<string, unknown> | undefined;

    if (!row) {
      res.json({
        id: 'default',
        platformName: 'AUCTION HUB',
        tagline: 'CREATE. COMPETE. CONQUER.',
        logoUrl: null,
        primaryAccent: '#43D9C5',
        allowPublicSignup: true,
        updatedAt: new Date().toISOString(),
      });
      return;
    }

    res.json({
      ...row,
      allowPublicSignup: Boolean(row.allowPublicSignup),
    });
  });

  app.use('/api/auth', createAuthRouter(ctx.db, ctx.jwtSecret, ctx.verifyFirebaseToken));
  app.use('/api/public', createPublicRouter(ctx.db));
  app.use('/api/organizations', createOrganizationsRouter(ctx.db));
  app.use('/api/dashboard', createDashboardRouter(ctx.db));
  app.use('/api/platform', createPlatformRouter(ctx.db));
  app.use('/api/events', createEventsRouter(ctx.db, mediaDir));
  app.use('/api/media', createMediaRouter(ctx.db, mediaDir));
  app.use('/api/events/:eventId/teams', createTeamsRouter(ctx.db));
  app.use('/api/events/:eventId/questions', createQuestionsRouter(ctx.db, mediaDir));
  app.use('/api/events/:eventId/live', createAuctionRouter(ctx.db, ctx.hub));
  app.use('/api/events/:eventId/credits', createCreditsRouter(ctx.db, ctx.hub));
  app.use('/api/events/:eventId', createAnalyticsRouter(ctx.db));

  return app;
}
