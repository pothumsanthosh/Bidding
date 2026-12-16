import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { EVENT_TEMPLATES } from '@auction-hub/shared';

export function createPublicRouter(db: DatabaseSync) {
  const router = Router();

  router.get('/overview', (_req, res) => {
    const totals = db
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM events) as totalEvents,
          (SELECT COUNT(*) FROM events WHERE status IN ('LIVE', 'REGISTRATION_OPEN', 'UPCOMING')) as activeEvents,
          (SELECT COUNT(*) FROM teams) as totalTeams,
          (SELECT COUNT(*) FROM organizations) as totalOrganizations,
          (SELECT COUNT(*) FROM team_members) as totalParticipants`,
      )
      .get() as Record<string, number>;

    const publicEvents = db
      .prepare(
        `SELECT e.id, e.name, e.subtitle, e.tagline, e.description, e.category, e.mode, e.venue,
                e.starts_at as startsAt, e.status, e.invite_code as inviteCode, e.theme_color as themeColor,
                e.cover_url as coverUrl, e.banner_url as bannerUrl, e.poster_url as posterUrl,
                o.name as organizationName,
                (SELECT COUNT(*) FROM teams t WHERE t.event_id = e.id) as teamCount,
                (SELECT COUNT(*) FROM team_members tm WHERE tm.event_id = e.id) as participantCount
         FROM events e
         JOIN organizations o ON o.id = e.organization_id
         WHERE e.visibility = 'PUBLIC' AND e.status != 'DRAFT'
         ORDER BY CASE e.status WHEN 'LIVE' THEN 0 WHEN 'REGISTRATION_OPEN' THEN 1 WHEN 'UPCOMING' THEN 2 ELSE 3 END, e.starts_at ASC
         LIMIT 6`,
      )
      .all();

    res.json({
      stats: {
        totalEvents: totals.totalEvents ?? 0,
        activeEvents: totals.activeEvents ?? 0,
        totalTeams: totals.totalTeams ?? 0,
        totalOrganizations: totals.totalOrganizations ?? 0,
        totalParticipants: totals.totalParticipants ?? 0,
      },
      featuredEvents: publicEvents,
      templates: EVENT_TEMPLATES,
    });
  });

  return router;
}
