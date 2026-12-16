import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { generateInviteCode } from '../auth/crypto.js';
import { queryAll, queryOne, runInTransaction } from '../db/schema.js';
import { requireAuth, requirePortalRole, type AuthenticatedRequest } from '../middleware/auth.js';
import { getEventAccess } from '../middleware/eventAccess.js';
import { logEventActivity } from './events.js';

const createTeamSchema = z.object({
  name: z.string().trim().min(2, 'Team name must be at least 2 characters').max(60),
  logoUrl: z.string().max(500).nullable().optional(),
  avatarUrl: z.string().max(500).nullable().optional(),
  leadEmail: z.string().trim().email().optional(),
});

const joinTeamSchema = z.object({
  teamInviteCode: z.string().trim().min(3).max(40),
});

const updateTeamSchema = z.object({
  name: z.string().trim().min(2).max(60).optional(),
  logoUrl: z.string().max(500).nullable().optional(),
  avatarUrl: z.string().max(500).nullable().optional(),
  status: z.enum(['ACTIVE', 'DISQUALIFIED']).optional(),
});

const inviteMemberSchema = z.object({
  email: z.string().trim().email(),
});

export function createTeamsRouter(db: DatabaseSync) {
  const router = Router({ mergeParams: true });

  router.get('/', (req: AuthenticatedRequest, res) => {
    const eventId = String(req.params.eventId);
    const access = getEventAccess(db, eventId, req.user);
    if (!access) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }
    if (!access.canView) {
      res.status(403).json({ error: 'You do not have access to this private event.' });
      return;
    }

    const teams = queryAll<{
      id: string;
      eventId: string;
      name: string;
      logoUrl: string | null;
      avatarUrl: string | null;
      leadUserId: string;
      inviteCode: string;
      balance: number;
      correctAnswers: number;
      incorrectAnswers: number;
      recoveryUsed: number;
      status: string;
      createdAt: string;
    }>(
      db,
      `SELECT id, event_id as eventId, name, logo_url as logoUrl, avatar_url as avatarUrl,
              captain_user_id as leadUserId,
              invite_code as inviteCode, balance, correct_answers as correctAnswers,
              incorrect_answers as incorrectAnswers, recovery_used as recoveryUsed, status, created_at as createdAt
       FROM teams WHERE event_id = ? ORDER BY balance DESC, created_at ASC`,
      eventId,
    );

    const members = queryAll<{
      id: string;
      teamId: string;
      userId: string;
      role: string;
      displayName: string;
      email: string;
      joinedAt: string;
    }>(
      db,
      `SELECT tm.id, tm.team_id as teamId, tm.user_id as userId, tm.role,
              u.display_name as displayName, u.email, tm.joined_at as joinedAt
       FROM team_members tm
       JOIN users u ON u.id = tm.user_id
       WHERE tm.event_id = ?
       ORDER BY tm.joined_at ASC`,
      eventId,
    );

    const canSeeCodes = access.hasPermission('event:manage_teams');
    const myMembership = req.user ? members.find((m) => m.userId === req.user!.id) : undefined;

    const enrichedTeams = teams.map((t) => {
      const teamRoster = members.filter((m) => m.teamId === t.id);
      const isMyTeam = myMembership?.teamId === t.id;
      return {
        ...t,
        inviteCode: canSeeCodes || isMyTeam ? t.inviteCode : undefined,
        members: teamRoster.map((m) => ({
          id: m.id,
          userId: m.userId,
          role: m.role,
          displayName: m.displayName,
          email: canSeeCodes || isMyTeam ? m.email : undefined,
          joinedAt: m.joinedAt,
        })),
      };
    });

    res.json({
      teams: enrichedTeams,
      myTeamId: myMembership?.teamId ?? null,
      myRole: access.role,
    });
  });

  router.post('/', requireAuth, (req: AuthenticatedRequest, res) => {
    const eventId = String(req.params.eventId);
    const access = getEventAccess(db, eventId, req.user);
    if (!access) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }

    const canManageTeams =
      req.user!.platformRole === 'ORGANIZER' && access.hasPermission('event:manage_teams');
    const isUserParticipant = req.user!.platformRole === 'USER';

    if (!canManageTeams && !isUserParticipant) {
      res.status(403).json({
        error: 'Only Users or assigned Event Organizers can register teams.',
      });
      return;
    }

    const isRegistrationOpen =
      access.event.status === 'REGISTRATION_OPEN' || access.event.status === 'LIVE';

    if (!canManageTeams && !isRegistrationOpen) {
      res.status(403).json({ error: 'Team registration is not currently open for this event.' });
      return;
    }

    const parsed = createTeamSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid team details.' });
      return;
    }

    const currentTeamCount =
      queryOne<{ cnt: number }>(db, `SELECT COUNT(*) as cnt FROM teams WHERE event_id = ?`, eventId)
        ?.cnt ?? 0;
    if (currentTeamCount >= access.event.config.maxTeams) {
      res.status(400).json({ error: 'Maximum number of teams for this event has been reached.' });
      return;
    }

    let leadUserId = req.user!.id;
    if (parsed.data.leadEmail) {
      if (!canManageTeams) {
        res.status(403).json({
          error: 'Only organizers can register teams on behalf of another participant.',
        });
        return;
      }
      const targetUser = queryOne<{ id: string }>(
        db,
        `SELECT id FROM users WHERE LOWER(email) = LOWER(?)`,
        parsed.data.leadEmail,
      );
      if (!targetUser) {
        res.status(404).json({ error: 'Lead email does not match any registered user.' });
        return;
      }
      leadUserId = targetUser.id;
    }

    const existingMembership = queryOne<{ id: string }>(
      db,
      `SELECT id FROM team_members WHERE event_id = ? AND user_id = ?`,
      eventId,
      leadUserId,
    );
    if (existingMembership) {
      res.status(409).json({ error: 'This user is already registered in a team for this event.' });
      return;
    }

    const duplicateName = queryOne<{ id: string }>(
      db,
      `SELECT id FROM teams WHERE event_id = ? AND LOWER(name) = LOWER(?)`,
      eventId,
      parsed.data.name,
    );
    if (duplicateName) {
      res.status(409).json({ error: 'A team with this name already exists in this event.' });
      return;
    }

    const teamId = `team_${crypto.randomUUID()}`;
    const teamInviteCode = generateInviteCode('TM');
    const startingBalance = access.event.config.startingCredits;
    const now = new Date().toISOString();

    runInTransaction(db, () => {
      db.prepare(
        `INSERT INTO teams (id, event_id, name, logo_url, captain_user_id, invite_code, balance, correct_answers, incorrect_answers, recovery_used, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 'ACTIVE', ?)`,
      ).run(
        teamId,
        eventId,
        parsed.data.name,
        parsed.data.logoUrl ?? null,
        leadUserId,
        teamInviteCode,
        startingBalance,
        now,
      );

      db.prepare(
        `INSERT INTO team_members (id, event_id, team_id, user_id, role, joined_at)
         VALUES (?, ?, ?, ?, 'TEAM_LEAD', ?)`,
      ).run(`tm_${crypto.randomUUID()}`, eventId, teamId, leadUserId, now);

      const existingEventMember = queryOne<{ id: string; role: string }>(
        db,
        `SELECT id, role FROM event_members WHERE event_id = ? AND user_id = ?`,
        eventId,
        leadUserId,
      );
      if (!existingEventMember) {
        db.prepare(
          `INSERT INTO event_members (id, event_id, user_id, role, permissions_json, joined_at)
           VALUES (?, ?, ?, 'TEAM_LEAD', '{}', ?)`,
        ).run(`em_${crypto.randomUUID()}`, eventId, leadUserId, now);
      } else if (existingEventMember.role === 'SPECTATOR') {
        db.prepare(`UPDATE event_members SET role = 'TEAM_LEAD' WHERE id = ?`).run(
          existingEventMember.id,
        );
      }

      if (startingBalance > 0) {
        db.prepare(
          `INSERT INTO transactions (id, idempotency_key, event_id, team_id, round_id, previous_balance, amount, new_balance, type, reason, admin_user_id, created_at)
           VALUES (?, ?, ?, ?, NULL, 0, ?, ?, 'STARTING_BALANCE', 'Initial event starting credit allocation', ?, ?)`,
        ).run(
          crypto.randomUUID(),
          `start-${teamId}`,
          eventId,
          teamId,
          startingBalance,
          startingBalance,
          req.user!.id,
          now,
        );
      }

      logEventActivity(
        db,
        eventId,
        req.user!.id,
        access.role ?? 'TEAM_LEAD',
        'TEAM_REGISTERED',
        `Team "${parsed.data.name}" registered with ${startingBalance} starting credits.`,
      );
    });

    const created = queryOne(
      db,
      `SELECT id, event_id as eventId, name, logo_url as logoUrl, captain_user_id as leadUserId,
              invite_code as inviteCode, balance, correct_answers as correctAnswers,
              incorrect_answers as incorrectAnswers, recovery_used as recoveryUsed, status, created_at as createdAt
       FROM teams WHERE id = ?`,
      teamId,
    );

    res.status(201).json({ team: created });
  });

  router.post('/join', requirePortalRole('USER'), (req: AuthenticatedRequest, res) => {
    const eventId = String(req.params.eventId);
    const access = getEventAccess(db, eventId, req.user);
    if (!access) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }

    const parsed = joinTeamSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid team invite code is required.' });
      return;
    }

    const team = queryOne<{ id: string; name: string }>(
      db,
      `SELECT id, name FROM teams WHERE event_id = ? AND UPPER(invite_code) = ?`,
      eventId,
      parsed.data.teamInviteCode.toUpperCase(),
    );
    if (!team) {
      res.status(404).json({ error: 'No team found with that invite code in this event.' });
      return;
    }

    const existing = queryOne<{ id: string }>(
      db,
      `SELECT id FROM team_members WHERE event_id = ? AND user_id = ?`,
      eventId,
      req.user!.id,
    );
    if (existing) {
      res.status(409).json({ error: 'You are already a member of a team in this event.' });
      return;
    }

    const memberCount =
      queryOne<{ cnt: number }>(
        db,
        `SELECT COUNT(*) as cnt FROM team_members WHERE team_id = ?`,
        team.id,
      )?.cnt ?? 0;

    if (memberCount >= access.event.config.teamSize) {
      res.status(400).json({
        error: `Team "${team.name}" is already full (max ${access.event.config.teamSize} members).`,
      });
      return;
    }

    const now = new Date().toISOString();
    runInTransaction(db, () => {
      db.prepare(
        `INSERT INTO team_members (id, event_id, team_id, user_id, role, joined_at)
         VALUES (?, ?, ?, ?, 'TEAM_MEMBER', ?)`,
      ).run(`tm_${crypto.randomUUID()}`, eventId, team.id, req.user!.id, now);

      const existingEventMember = queryOne<{ id: string; role: string }>(
        db,
        `SELECT id, role FROM event_members WHERE event_id = ? AND user_id = ?`,
        eventId,
        req.user!.id,
      );
      if (!existingEventMember) {
        db.prepare(
          `INSERT INTO event_members (id, event_id, user_id, role, permissions_json, joined_at)
           VALUES (?, ?, ?, 'TEAM_MEMBER', '{}', ?)`,
        ).run(`em_${crypto.randomUUID()}`, eventId, req.user!.id, now);
      } else if (existingEventMember.role === 'SPECTATOR') {
        db.prepare(`UPDATE event_members SET role = 'TEAM_MEMBER' WHERE id = ?`).run(
          existingEventMember.id,
        );
      }

      logEventActivity(
        db,
        eventId,
        req.user!.id,
        'TEAM_MEMBER',
        'TEAM_JOINED',
        `${req.user!.displayName} joined team "${team.name}".`,
      );
    });

    res.status(201).json({ ok: true, teamId: team.id, teamName: team.name });
  });

  router.post('/spectate', requirePortalRole('USER'), (req: AuthenticatedRequest, res) => {
    const eventId = String(req.params.eventId);
    const access = getEventAccess(db, eventId, req.user);
    if (!access) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }
    if (access.event.visibility === 'PRIVATE' && !access.role) {
      res.status(403).json({ error: 'Private events require an invitation or team invite code.' });
      return;
    }

    const existing = queryOne<{ id: string; role: string }>(
      db,
      `SELECT id, role FROM event_members WHERE event_id = ? AND user_id = ?`,
      eventId,
      req.user!.id,
    );
    if (!existing) {
      db.prepare(
        `INSERT INTO event_members (id, event_id, user_id, role, permissions_json, joined_at)
         VALUES (?, ?, ?, 'SPECTATOR', '{}', ?)`,
      ).run(`em_${crypto.randomUUID()}`, eventId, req.user!.id, new Date().toISOString());
    }

    res.status(201).json({ ok: true, role: existing?.role ?? 'SPECTATOR' });
  });

  router.patch('/:teamId', requireAuth, (req: AuthenticatedRequest, res) => {
    const eventId = String(req.params.eventId);
    const teamId = String(req.params.teamId);
    const access = getEventAccess(db, eventId, req.user);
    if (!access) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }

    const team = queryOne<{
      id: string;
      name: string;
      logo_url: string | null;
      avatar_url: string | null;
      captain_user_id: string;
      status: string;
    }>(db, `SELECT * FROM teams WHERE id = ? AND event_id = ?`, teamId, eventId);
    if (!team) {
      res.status(404).json({ error: 'Team not found.' });
      return;
    }

    const canManage =
      req.user!.platformRole === 'ORGANIZER' && access.hasPermission('event:manage_teams');
    const isTeamLead = team.captain_user_id === req.user!.id;
    if (!canManage && !isTeamLead) {
      res.status(403).json({ error: 'Only the team lead or organizer can update team info.' });
      return;
    }

    const parsed = updateTeamSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid team update.' });
      return;
    }

    if (parsed.data.status && !canManage) {
      res.status(403).json({ error: 'Only organizers can change team status.' });
      return;
    }

    const nextLogo = parsed.data.logoUrl !== undefined ? parsed.data.logoUrl : team.logo_url;
    const nextAvatar =
      parsed.data.avatarUrl !== undefined ? parsed.data.avatarUrl : (team.avatar_url ?? null);

    db.prepare(`UPDATE teams SET name = ?, logo_url = ?, avatar_url = ?, status = ? WHERE id = ?`).run(
      parsed.data.name ?? team.name,
      nextLogo,
      nextAvatar,
      parsed.data.status ?? team.status,
      team.id,
    );

    for (const url of [nextLogo, nextAvatar]) {
      if (url && url.startsWith('/api/media/')) {
        const medId = url.slice('/api/media/'.length).split('?')[0];
        db.prepare(`UPDATE media_assets SET event_id = ?, team_id = ? WHERE id = ?`).run(
          eventId,
          team.id,
          medId,
        );
      }
    }

    res.json({ ok: true });
  });

  router.post('/:teamId/invite', requireAuth, (req: AuthenticatedRequest, res) => {
    const eventId = String(req.params.eventId);
    const teamId = String(req.params.teamId);
    const access = getEventAccess(db, eventId, req.user);
    if (!access) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }

    const team = queryOne<{ id: string; captain_user_id: string; invite_code: string }>(
      db,
      `SELECT id, captain_user_id, invite_code FROM teams WHERE id = ? AND event_id = ?`,
      teamId,
      eventId,
    );
    if (!team) {
      res.status(404).json({ error: 'Team not found.' });
      return;
    }

    const canManage =
      req.user!.platformRole === 'ORGANIZER' && access.hasPermission('event:manage_teams');
    if (team.captain_user_id !== req.user!.id && !canManage) {
      res.status(403).json({ error: 'Only the team lead or organizer can invite members.' });
      return;
    }

    const parsed = inviteMemberSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid email is required.' });
      return;
    }

    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 7).toISOString();
    const token = crypto.randomBytes(12).toString('hex');

    db.prepare(
      `INSERT INTO invitations (id, event_id, team_id, email, role, token, status, expires_at, created_at)
       VALUES (?, ?, ?, ?, 'TEAM_MEMBER', ?, 'PENDING', ?, ?)`,
    ).run(
      `inv_${crypto.randomUUID()}`,
      eventId,
      teamId,
      parsed.data.email.toLowerCase(),
      token,
      expiresAt,
      now,
    );

    res.status(201).json({ ok: true, teamInviteCode: team.invite_code });
  });

  router.delete('/:teamId/members/:userId', requireAuth, (req: AuthenticatedRequest, res) => {
    const eventId = String(req.params.eventId);
    const teamId = String(req.params.teamId);
    const targetUserId = String(req.params.userId);
    const access = getEventAccess(db, eventId, req.user);
    if (!access) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }

    const team = queryOne<{ id: string; captain_user_id: string }>(
      db,
      `SELECT id, captain_user_id FROM teams WHERE id = ? AND event_id = ?`,
      teamId,
      eventId,
    );
    if (!team) {
      res.status(404).json({ error: 'Team not found.' });
      return;
    }

    const canManage =
      req.user!.platformRole === 'ORGANIZER' && access.hasPermission('event:manage_teams');
    const isTeamLead = team.captain_user_id === req.user!.id;
    if (!canManage && !isTeamLead && targetUserId !== req.user!.id) {
      res.status(403).json({ error: 'Not authorized to remove this team member.' });
      return;
    }

    if (targetUserId === team.captain_user_id) {
      res.status(400).json({ error: 'Team Lead cannot be removed directly.' });
      return;
    }

    db.prepare(`DELETE FROM team_members WHERE team_id = ? AND user_id = ?`).run(
      teamId,
      targetUserId,
    );
    res.json({ ok: true });
  });

  router.get('/my-team', requirePortalRole('USER'), (req: AuthenticatedRequest, res) => {
    const eventId = String(req.params.eventId);
    const access = getEventAccess(db, eventId, req.user);
    if (!access) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }

    const membership = queryOne<{ teamId: string; role: string }>(
      db,
      `SELECT team_id as teamId, role FROM team_members WHERE event_id = ? AND user_id = ?`,
      eventId,
      req.user!.id,
    );
    if (!membership) {
      res.status(404).json({ error: 'You are not registered in a team for this event.' });
      return;
    }

    const team = queryOne(
      db,
      `SELECT id, event_id as eventId, name, logo_url as logoUrl, avatar_url as avatarUrl,
              captain_user_id as leadUserId,
              invite_code as inviteCode, balance, correct_answers as correctAnswers,
              incorrect_answers as incorrectAnswers, recovery_used as recoveryUsed, status, created_at as createdAt
       FROM teams WHERE id = ?`,
      membership.teamId,
    );

    const members = queryAll(
      db,
      `SELECT tm.id, tm.user_id as userId, tm.role, u.display_name as displayName, u.email, tm.joined_at as joinedAt
       FROM team_members tm
       JOIN users u ON u.id = tm.user_id
       WHERE tm.team_id = ?`,
      membership.teamId,
    );

    const transactions = queryAll(
      db,
      `SELECT id, idempotency_key as idempotencyKey, round_id as roundId, previous_balance as previousBalance,
              amount, new_balance as newBalance, type, reason, created_at as createdAt
       FROM transactions WHERE team_id = ? ORDER BY created_at DESC`,
      membership.teamId,
    );

    const bids = queryAll(
      db,
      `SELECT b.id, b.round_id as roundId, r.round_number as roundNumber, r.category, r.difficulty,
              b.amount, b.is_pass as isPass, b.status, b.rank, b.created_at as createdAt
       FROM bids b
       JOIN auction_rounds r ON r.id = b.round_id
       WHERE b.team_id = ? ORDER BY r.round_number DESC`,
      membership.teamId,
    );

    res.json({
      event: access.event,
      team,
      myTeamRole: membership.role,
      members,
      transactions,
      bids,
    });
  });

  return router;
}
