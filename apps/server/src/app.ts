import type { NextFunction, Request, Response } from 'express';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import type { DatabaseSync } from 'node:sqlite';
import { attachUser } from './middleware/auth.js';
import type { FirebaseTokenVerifier } from './auth/firebaseAdmin.js';
import type { MediaStorageBackend } from './media/mediaStorage.js';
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
  mediaStorage?: MediaStorageBackend;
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
    try {
      ctx.db.prepare('SELECT 1 as ok').get();
      res.json({
        ok: true,
        service: 'auction-hub-server',
        db: 'ok',
        mediaProvider: ctx.mediaStorage?.provider ?? 'local',
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.status(503).json({
        ok: false,
        service: 'auction-hub-server',
        db: 'unavailable',
        timestamp: new Date().toISOString(),
      });
    }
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
  app.use('/api/media', createMediaRouter(ctx.db, mediaDir, ctx.mediaStorage));
  app.use('/api/events/:eventId/teams', createTeamsRouter(ctx.db));
  app.use('/api/events/:eventId/questions', createQuestionsRouter(ctx.db, mediaDir));
  app.use('/api/events/:eventId/live', createAuctionRouter(ctx.db, ctx.hub));
  app.use('/api/events/:eventId/credits', createCreditsRouter(ctx.db, ctx.hub));
  app.use('/api/events/:eventId', createAnalyticsRouter(ctx.db));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status =
      typeof (err as { status?: unknown })?.status === 'number'
        ? (err as { status: number }).status
        : 500;
    const isProd = process.env.NODE_ENV === 'production';
    const message =
      status < 500 && err instanceof Error
        ? err.message
        : isProd
          ? 'Internal server error.'
          : err instanceof Error
            ? err.message
            : 'Internal server error.';
    if (status >= 500) {
      console.error('[AUCTION HUB][http] Unhandled request error', {
        status,
        reason: err instanceof Error ? err.message : 'unknown',
      });
    }
    res.status(status).json({ error: message });
  });

  return app;
}
