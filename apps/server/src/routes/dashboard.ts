import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { queryAll, queryOne } from '../db/schema.js';
import { requirePortalRole, type AuthenticatedRequest } from '../middleware/auth.js';

export function createDashboardRouter(db: DatabaseSync) {
  const router = Router();

  router.get('/organizer', requirePortalRole('ORGANIZER'), (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;

    // Organizers independently own and manage only their own created events
    const events = queryAll<{
      id: string;
      name: string;
      subtitle: string | null;
      templateId: string;
      category: string;
      mode: string;
      startsAt: string;
      status: string;
      visibility: string;
      inviteCode: string;
      themeColor: string;
      coverUrl: string | null;
      bannerUrl: string | null;
      posterUrl: string | null;
      organizationId: string;
      organizationName: string;
      teamCount: number;
      participantCount: number;
      roundCount: number;
    }>(
      db,
      `SELECT e.id, e.name, e.subtitle, e.template_id as templateId, e.category, e.mode,
              e.starts_at as startsAt, e.status, e.visibility, e.invite_code as inviteCode,
              e.theme_color as themeColor, e.cover_url as coverUrl, e.banner_url as bannerUrl,
              e.poster_url as posterUrl, e.organization_id as organizationId,
              o.name as organizationName,
              (SELECT COUNT(*) FROM teams t WHERE t.event_id = e.id) as teamCount,
              (SELECT COUNT(*) FROM team_members tm WHERE tm.event_id = e.id) as participantCount,
              (SELECT COUNT(*) FROM auction_rounds r WHERE r.event_id = e.id) as roundCount
       FROM events e
       JOIN organizations o ON o.id = e.organization_id
       WHERE e.owner_user_id = ?
       ORDER BY e.created_at DESC`,
      userId,
    );

    const totalEvents = events.length;
    const activeEvents = events.filter(
      (e) => e.status === 'LIVE' || e.status === 'REGISTRATION_OPEN',
    ).length;
    const completedEvents = events.filter((e) => e.status === 'COMPLETED').length;
    const upcomingEvents = events.filter((e) => e.status === 'UPCOMING' || e.status === 'DRAFT').length;
    const totalTeams = events.reduce((acc, e) => acc + (e.teamCount ?? 0), 0);
    const totalParticipants = events.reduce((acc, e) => acc + (e.participantCount ?? 0), 0);

    const eventIds = events.map((e) => e.id);
    const recentActivities =
      eventIds.length > 0
        ? queryAll(
            db,
            `SELECT a.id, a.event_id as eventId, e.name as eventName, a.actor_role as actorRole,
                    a.type, a.message, a.created_at as createdAt
             FROM event_activities a
             JOIN events e ON e.id = a.event_id
             WHERE a.event_id IN (${eventIds.map(() => '?').join(',')})
             ORDER BY a.created_at DESC
             LIMIT 15`,
            ...eventIds,
          )
        : [];

    const performanceSeries = events.slice(0, 8).map((e) => ({
      name: e.name.length > 16 ? `${e.name.slice(0, 14)}…` : e.name,
      teams: e.teamCount,
      participants: e.participantCount,
      rounds: e.roundCount,
    }));

    res.json({
      kpis: {
        totalEvents,
        activeEvents,
        completedEvents,
        upcomingEvents,
        totalParticipants,
        totalTeams,
      },
      events,
      recentActivities,
      performanceSeries,
    });
  });

  router.get('/user', requirePortalRole('USER'), (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;

    const myEvents = queryAll(
      db,
      `SELECT DISTINCT e.id, e.name, e.subtitle, e.category, e.mode, e.starts_at as startsAt,
              e.status, e.visibility, e.invite_code as inviteCode, e.theme_color as themeColor,
              e.cover_url as coverUrl, e.banner_url as bannerUrl,
              o.name as organizationName,
              em.role as myRole,
              (SELECT COUNT(*) FROM teams t WHERE t.event_id = e.id) as teamCount,
              (SELECT COUNT(*) FROM team_members tm WHERE tm.event_id = e.id) as participantCount
       FROM events e
       JOIN organizations o ON o.id = e.organization_id
       JOIN event_members em ON em.event_id = e.id AND em.user_id = ?
       WHERE em.role IN ('TEAM_LEAD', 'TEAM_MEMBER', 'SPECTATOR')
       ORDER BY e.starts_at DESC`,
      userId,
    );

    const discoverEvents = queryAll(
      db,
      `SELECT e.id, e.name, e.subtitle, e.category, e.mode, e.starts_at as startsAt,
              e.status, e.invite_code as inviteCode, e.cover_url as coverUrl, e.banner_url as bannerUrl,
              o.name as organizationName,
              (SELECT COUNT(*) FROM teams t WHERE t.event_id = e.id) as teamCount
       FROM events e
       JOIN organizations o ON o.id = e.organization_id
       WHERE e.visibility = 'PUBLIC' AND e.status IN ('REGISTRATION_OPEN', 'LIVE', 'UPCOMING')
       ORDER BY e.starts_at ASC
       LIMIT 12`,
    );

    const myTeams = queryAll(
      db,
      `SELECT t.id, t.event_id as eventId, t.name, t.logo_url as logoUrl, t.avatar_url as avatarUrl,
              t.balance, t.invite_code as inviteCode,
              t.correct_answers as correctAnswers, tm.role as teamRole, e.name as eventName, e.status as eventStatus
       FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
       JOIN events e ON e.id = t.event_id
       WHERE tm.user_id = ?
       ORDER BY t.created_at DESC`,
      userId,
    );

    const pendingInvitations = queryAll(
      db,
      `SELECT i.id, i.event_id as eventId, i.team_id as teamId, i.role, i.token, i.expires_at as expiresAt,
              e.name as eventName
       FROM invitations i
       JOIN events e ON e.id = i.event_id
       WHERE LOWER(i.email) = LOWER(?) AND i.status = 'PENDING'
       ORDER BY i.created_at DESC`,
      req.user!.email,
    );

    const orgCount =
      queryOne<{ cnt: number }>(
        db,
        `SELECT COUNT(*) as cnt FROM team_members WHERE user_id = ?`,
        userId,
      )?.cnt ?? 0;

    res.json({ myEvents, discoverEvents, myTeams, pendingInvitations, teamMembershipCount: orgCount });
  });

  return router;
}
