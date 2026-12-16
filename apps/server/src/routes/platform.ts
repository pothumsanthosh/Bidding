import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { queryAll, queryOne } from '../db/schema.js';
import { requirePortalRole, type AuthenticatedRequest } from '../middleware/auth.js';

const updatePlatformSettingsSchema = z.object({
  platformName: z.string().trim().min(2).max(60).optional(),
  tagline: z.string().trim().min(2).max(120).optional(),
  logoUrl: z.string().trim().max(500).nullable().optional(),
  primaryAccent: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  allowPublicSignup: z.boolean().optional(),
});

const updateUserStatusSchema = z.object({
  status: z.enum(['ACTIVE', 'SUSPENDED']),
});

export function createPlatformRouter(db: DatabaseSync) {
  const router = Router();

  router.get('/admin/overview', requirePortalRole('CREATOR'), (_req, res) => {
    const analytics = queryOne<Record<string, number>>(
      db,
      `SELECT
        (SELECT COUNT(*) FROM users) as totalUsers,
        (SELECT COUNT(*) FROM users WHERE platform_role = 'ORGANIZER') as totalOrganizers,
        (SELECT COUNT(*) FROM users WHERE platform_role = 'USER') as totalRegularUsers,
        (SELECT COUNT(*) FROM users WHERE status = 'ACTIVE') as activeUsers,
        (SELECT COUNT(*) FROM organizations) as totalOrganizations,
        (SELECT COUNT(*) FROM events) as totalEvents,
        (SELECT COUNT(*) FROM events WHERE status IN ('LIVE', 'REGISTRATION_OPEN')) as activeEvents,
        (SELECT COUNT(*) FROM events WHERE status = 'LIVE') as liveEvents,
        (SELECT COUNT(*) FROM events WHERE status = 'COMPLETED') as completedEvents,
        (SELECT COUNT(*) FROM events WHERE status IN ('DRAFT', 'UPCOMING')) as upcomingEvents,
        (SELECT COUNT(*) FROM teams) as totalTeams,
        (SELECT COUNT(*) FROM transactions) as totalTransactions`,
    );

    const users = queryAll(
      db,
      `SELECT id, email, display_name as displayName, platform_role as platformRole, status, created_at as createdAt,
              (SELECT COUNT(*) FROM events e WHERE e.owner_user_id = users.id) as eventsOwned
       FROM users ORDER BY created_at DESC`,
    );

    const events = queryAll(
      db,
      `SELECT e.id, e.name, e.status, e.visibility, e.category, e.mode, e.starts_at as startsAt,
              e.created_at as createdAt, o.name as organizationName,
              u.display_name as ownerName, u.email as ownerEmail,
              (SELECT COUNT(*) FROM teams t WHERE t.event_id = e.id) as teamCount,
              (SELECT COUNT(*) FROM team_members tm WHERE tm.event_id = e.id) as participantCount
       FROM events e
       JOIN organizations o ON o.id = e.organization_id
       JOIN users u ON u.id = e.owner_user_id
       ORDER BY e.created_at DESC`,
    );

    // Safe platform-wide oversight activity log (metadata & lifecycle events only — never exposes sealed bids, unreleased questions, or answers)
    const activityLogs = queryAll(
      db,
      `SELECT a.id, a.event_id as eventId, e.name as eventName, u.display_name as organizerName,
              a.actor_role as actorRole, a.type, a.message, a.created_at as createdAt
       FROM event_activities a
       JOIN events e ON e.id = a.event_id
       JOIN users u ON u.id = e.owner_user_id
       ORDER BY a.created_at DESC
       LIMIT 40`,
    );

    res.json({ analytics, users, events, activityLogs });
  });

  router.patch('/admin/settings', requirePortalRole('CREATOR'), (req, res) => {
    const parsed = updatePlatformSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid settings payload.' });
      return;
    }

    const current = queryOne<{
      platform_name: string;
      tagline: string;
      logo_url: string | null;
      primary_accent: string;
      allow_public_signup: number;
    }>(db, `SELECT * FROM platform_settings WHERE id = 'default'`);

    const now = new Date().toISOString();
    const d = parsed.data;
    db.prepare(
      `UPDATE platform_settings
       SET platform_name = ?, tagline = ?, logo_url = ?, primary_accent = ?, allow_public_signup = ?, updated_at = ?
       WHERE id = 'default'`,
    ).run(
      d.platformName ?? current?.platform_name ?? 'AUCTION HUB',
      d.tagline ?? current?.tagline ?? 'CREATE. COMPETE. CONQUER.',
      d.logoUrl !== undefined ? d.logoUrl : (current?.logo_url ?? null),
      d.primaryAccent ?? current?.primary_accent ?? '#43D9C5',
      d.allowPublicSignup !== undefined
        ? d.allowPublicSignup
          ? 1
          : 0
        : (current?.allow_public_signup ?? 1),
      now,
    );

    const updated = queryOne<Record<string, unknown>>(
      db,
      `SELECT id, platform_name as platformName, tagline, logo_url as logoUrl, primary_accent as primaryAccent, allow_public_signup as allowPublicSignup, updated_at as updatedAt FROM platform_settings WHERE id = 'default'`,
    );

    res.json({
      settings: {
        ...updated,
        allowPublicSignup: Boolean(updated?.allowPublicSignup),
      },
    });
  });

  router.patch('/admin/users/:userId/status', requirePortalRole('CREATOR'), (req: AuthenticatedRequest, res) => {
    const parsed = updateUserStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid status.' });
      return;
    }

    const userId = String(req.params.userId);
    if (userId === req.user!.id) {
      res.status(400).json({ error: 'Platform Owner cannot suspend their own account.' });
      return;
    }

    const target = queryOne<{ id: string }>(db, `SELECT id FROM users WHERE id = ?`, userId);
    if (!target) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    db.prepare(`UPDATE users SET status = ?, updated_at = ? WHERE id = ?`).run(
      parsed.data.status,
      new Date().toISOString(),
      userId,
    );

    res.json({ ok: true, userId, status: parsed.data.status });
  });

  return router;
}
