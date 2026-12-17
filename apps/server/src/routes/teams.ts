import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { generateInviteCode } from '../auth/crypto.js';
import { COLLECTIONS, encodeLockPart, type FirestoreDb } from '../db/firestoreTypes.js';
import { deleteEventTeam, TeamDeletionBlockedError } from '../engine/auctionService.js';
import type { MediaStorageBackend } from '../media/mediaStorage.js';
import { asyncHandler, requireAuth, requirePortalRole, type AuthenticatedRequest } from '../middleware/auth.js';
import { getEventAccess } from '../middleware/eventAccess.js';
import { publishEventSync } from '../realtime/eventSync.js';
import type { RealtimeHub } from '../realtime/hub.js';
import { logEventActivityInTx } from './events.js';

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

export function createTeamsRouter(
  db: FirestoreDb,
  hub?: RealtimeHub,
  mediaStorage?: MediaStorageBackend,
) {
  const router = Router({ mergeParams: true });

  router.get(
    '/',
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      if (!access.canView) {
        res.status(403).json({ error: 'You do not have access to this private event.' });
        return;
      }

      const [teamsSnap, tmSnap] = await Promise.all([
        db.collection(COLLECTIONS.teams).where('eventId', '==', eventId).get(),
        db.collection(COLLECTIONS.teamMembers).where('eventId', '==', eventId).get(),
      ]);

      const teams = teamsSnap.docs
        .map((doc) => {
          const t = doc.data()!;
          return {
            id: doc.id,
            eventId: String(t.eventId ?? eventId),
            name: String(t.name ?? ''),
            logoUrl: (t.logoUrl ?? null) as string | null,
            avatarUrl: (t.avatarUrl ?? null) as string | null,
            leadUserId: String(t.captainUserId ?? ''),
            inviteCode: String(t.inviteCode ?? ''),
            balance: Number(t.balance ?? 0),
            correctAnswers: Number(t.correctAnswers ?? 0),
            incorrectAnswers: Number(t.incorrectAnswers ?? 0),
            recoveryUsed: Number(t.recoveryUsed ?? 0),
            status: String(t.status ?? 'ACTIVE'),
            createdAt: String(t.createdAt ?? ''),
          };
        })
        .sort((a, b) => {
          if (b.balance !== a.balance) return b.balance - a.balance;
          return a.createdAt.localeCompare(b.createdAt);
        });

      const uniqueUserIds = Array.from(
        new Set(tmSnap.docs.map((d) => String(d.data()?.userId ?? '')).filter(Boolean)),
      );
      const userSnaps = await Promise.all(
        uniqueUserIds.map((uid) => db.collection(COLLECTIONS.users).doc(uid).get()),
      );
      const userById = new Map<string, Record<string, unknown>>();
      for (const us of userSnaps) {
        if (us.exists && us.data()) userById.set(us.id, us.data()!);
      }

      const members = tmSnap.docs
        .map((doc) => {
          const m = doc.data()!;
          const u = userById.get(String(m.userId ?? ''));
          return {
            id: String(m.id ?? doc.id),
            teamId: String(m.teamId ?? ''),
            userId: String(m.userId ?? ''),
            role: String(m.role ?? 'TEAM_MEMBER'),
            displayName: String(u?.displayName ?? ''),
            email: String(u?.email ?? ''),
            joinedAt: String(m.joinedAt ?? ''),
          };
        })
        .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt));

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
    }),
  );

  router.post(
    '/',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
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

      let leadUserId = req.user!.id;
      if (parsed.data.leadEmail) {
        if (!canManageTeams) {
          res.status(403).json({
            error: 'Only organizers can register teams on behalf of another participant.',
          });
          return;
        }
        const normalizedLead = parsed.data.leadEmail.trim().toLowerCase();
        let targetSnap = await db
          .collection(COLLECTIONS.users)
          .where('emailLower', '==', normalizedLead)
          .limit(1)
          .get();
        if (targetSnap.empty) {
          targetSnap = await db
            .collection(COLLECTIONS.users)
            .where('email', '==', normalizedLead)
            .limit(1)
            .get();
        }
        if (targetSnap.empty) {
          res.status(404).json({ error: 'Lead email does not match any registered user.' });
          return;
        }
        leadUserId = targetSnap.docs[0]!.id;
      }

      const teamId = `team_${crypto.randomUUID()}`;
      const teamInviteCode = generateInviteCode('TM');
      const startingBalance = access.event.config.startingCredits;
      const now = new Date().toISOString();
      const nameLower = parsed.data.name.trim().toLowerCase();

      let createdTeam!: Record<string, unknown>;
      try {
        await db.runTransaction(async (tx) => {
          const teamsSnap = await tx.get(
            db.collection(COLLECTIONS.teams).where('eventId', '==', eventId),
          );
          const tmRef = db.collection(COLLECTIONS.teamMembers).doc(`${eventId}_${leadUserId}`);
          const tmSnap = await tx.get(tmRef);
          const nameLockRef = db
            .collection(COLLECTIONS.uniqueLocks)
            .doc(`team_name_${eventId}_${encodeLockPart(nameLower)}`);
          const nameLockSnap = await tx.get(nameLockRef);
          const emRef = db.collection(COLLECTIONS.eventMembers).doc(`${eventId}_${leadUserId}`);
          const emSnap = await tx.get(emRef);

          if (teamsSnap.size >= access.event.config.maxTeams) {
            throw new Error('MAX_TEAMS');
          }
          if (tmSnap.exists) {
            throw new Error('ALREADY_IN_TEAM');
          }
          if (
            nameLockSnap.exists ||
            teamsSnap.docs.some((d) => String(d.data()?.name ?? '').trim().toLowerCase() === nameLower)
          ) {
            throw new Error('DUPLICATE_TEAM_NAME');
          }

          createdTeam = {
            id: teamId,
            eventId,
            name: parsed.data.name,
            nameLower,
            logoUrl: parsed.data.logoUrl ?? null,
            avatarUrl: parsed.data.avatarUrl ?? null,
            captainUserId: leadUserId,
            inviteCode: teamInviteCode,
            inviteCodeUpper: teamInviteCode.toUpperCase(),
            balance: startingBalance,
            correctAnswers: 0,
            incorrectAnswers: 0,
            recoveryUsed: 0,
            status: 'ACTIVE',
            createdAt: now,
          };

          tx.set(nameLockRef, { teamId, eventId, nameLower, createdAt: now });
          tx.set(db.collection(COLLECTIONS.teams).doc(teamId), createdTeam);
          tx.set(tmRef, {
            id: `tm_${crypto.randomUUID()}`,
            eventId,
            teamId,
            userId: leadUserId,
            role: 'TEAM_LEAD',
            joinedAt: now,
          });

          if (!emSnap.exists) {
            tx.set(emRef, {
              id: `em_${crypto.randomUUID()}`,
              eventId,
              userId: leadUserId,
              role: 'TEAM_LEAD',
              permissions: {},
              joinedAt: now,
            });
          } else if (emSnap.data()?.role === 'SPECTATOR') {
            tx.update(emRef, { role: 'TEAM_LEAD' });
          }

          if (startingBalance > 0) {
            const txId = crypto.randomUUID();
            tx.set(db.collection(COLLECTIONS.transactions).doc(txId), {
              id: txId,
              idempotencyKey: `start-${teamId}`,
              eventId,
              teamId,
              roundId: null,
              previousBalance: 0,
              amount: startingBalance,
              newBalance: startingBalance,
              type: 'STARTING_BALANCE',
              reason: 'Initial event starting credit allocation',
              adminUserId: req.user!.id,
              createdAt: now,
            });
          }

          logEventActivityInTx(
            db,
            tx,
            eventId,
            req.user!.id,
            access.role ?? 'TEAM_LEAD',
            'TEAM_REGISTERED',
            `Team "${parsed.data.name}" registered with ${startingBalance} starting credits.`,
          );
        });
      } catch (err) {
        if (err instanceof Error) {
          if (err.message === 'MAX_TEAMS') {
            res.status(400).json({ error: 'Maximum number of teams for this event has been reached.' });
            return;
          }
          if (err.message === 'ALREADY_IN_TEAM') {
            res.status(409).json({ error: 'This user is already registered in a team for this event.' });
            return;
          }
          if (err.message === 'DUPLICATE_TEAM_NAME') {
            res.status(409).json({ error: 'A team with this name already exists in this event.' });
            return;
          }
        }
        throw err;
      }

      await publishEventSync(db, eventId, 'TEAM_REGISTERED', hub);

      res.status(201).json({
        team: {
          id: createdTeam.id,
          eventId: createdTeam.eventId,
          name: createdTeam.name,
          logoUrl: createdTeam.logoUrl,
          avatarUrl: createdTeam.avatarUrl,
          leadUserId: createdTeam.captainUserId,
          inviteCode: createdTeam.inviteCode,
          balance: createdTeam.balance,
          correctAnswers: 0,
          incorrectAnswers: 0,
          recoveryUsed: 0,
          status: createdTeam.status,
          createdAt: createdTeam.createdAt,
        },
      });
    }),
  );

  router.post(
    '/join',
    requirePortalRole('USER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }

      const parsed = joinTeamSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Valid team invite code is required.' });
        return;
      }

      const codeUpper = parsed.data.teamInviteCode.trim().toUpperCase();
      const teamsSnap = await db.collection(COLLECTIONS.teams).where('eventId', '==', eventId).get();
      const matchedTeamDoc = teamsSnap.docs.find(
        (d) => String(d.data()?.inviteCode ?? '').trim().toUpperCase() === codeUpper,
      );
      if (!matchedTeamDoc || !matchedTeamDoc.data()) {
        res.status(404).json({ error: 'No team found with that invite code in this event.' });
        return;
      }
      const team = { id: matchedTeamDoc.id, name: String(matchedTeamDoc.data()!.name ?? '') };
      const now = new Date().toISOString();

      try {
        await db.runTransaction(async (tx) => {
          const myTmRef = db.collection(COLLECTIONS.teamMembers).doc(`${eventId}_${req.user!.id}`);
          const myTmSnap = await tx.get(myTmRef);
          const rosterSnap = await tx.get(
            db.collection(COLLECTIONS.teamMembers).where('teamId', '==', team.id),
          );
          const emRef = db.collection(COLLECTIONS.eventMembers).doc(`${eventId}_${req.user!.id}`);
          const emSnap = await tx.get(emRef);

          if (myTmSnap.exists) {
            throw new Error('ALREADY_IN_TEAM');
          }
          if (rosterSnap.size >= access.event.config.teamSize) {
            throw new Error('TEAM_FULL');
          }

          tx.set(myTmRef, {
            id: `tm_${crypto.randomUUID()}`,
            eventId,
            teamId: team.id,
            userId: req.user!.id,
            role: 'TEAM_MEMBER',
            joinedAt: now,
          });

          if (!emSnap.exists) {
            tx.set(emRef, {
              id: `em_${crypto.randomUUID()}`,
              eventId,
              userId: req.user!.id,
              role: 'TEAM_MEMBER',
              permissions: {},
              joinedAt: now,
            });
          } else if (emSnap.data()?.role === 'SPECTATOR') {
            tx.update(emRef, { role: 'TEAM_MEMBER' });
          }

          logEventActivityInTx(
            db,
            tx,
            eventId,
            req.user!.id,
            'TEAM_MEMBER',
            'TEAM_JOINED',
            `${req.user!.displayName} joined team "${team.name}".`,
          );
        });
      } catch (err) {
        if (err instanceof Error) {
          if (err.message === 'ALREADY_IN_TEAM') {
            res.status(409).json({ error: 'You are already a member of a team in this event.' });
            return;
          }
          if (err.message === 'TEAM_FULL') {
            res.status(400).json({
              error: `Team "${team.name}" is already full (max ${access.event.config.teamSize} members).`,
            });
            return;
          }
        }
        throw err;
      }

      await publishEventSync(db, eventId, 'TEAM_JOINED', hub);
      res.status(201).json({ ok: true, teamId: team.id, teamName: team.name });
    }),
  );

  router.post(
    '/spectate',
    requirePortalRole('USER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      if (access.event.visibility === 'PRIVATE' && !access.role) {
        res.status(403).json({ error: 'Private events require an invitation or team invite code.' });
        return;
      }

      const emRef = db.collection(COLLECTIONS.eventMembers).doc(`${eventId}_${req.user!.id}`);
      const emSnap = await emRef.get();
      if (!emSnap.exists) {
        await emRef.set({
          id: `em_${crypto.randomUUID()}`,
          eventId,
          userId: req.user!.id,
          role: 'SPECTATOR',
          permissions: {},
          joinedAt: new Date().toISOString(),
        });
        await publishEventSync(db, eventId, 'SPECTATOR_JOINED', hub);
      }

      res.status(201).json({ ok: true, role: (emSnap.data()?.role as string) ?? 'SPECTATOR' });
    }),
  );

  router.patch(
    '/:teamId',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const teamId = String(req.params.teamId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }

      const teamRef = db.collection(COLLECTIONS.teams).doc(teamId);
      const teamSnap = await teamRef.get();
      const team = teamSnap.data();
      if (!teamSnap.exists || !team || team.eventId !== eventId) {
        res.status(404).json({ error: 'Team not found.' });
        return;
      }

      const canManage =
        req.user!.platformRole === 'ORGANIZER' && access.hasPermission('event:manage_teams');
      const isTeamLead = team.captainUserId === req.user!.id;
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

      const nextLogo = parsed.data.logoUrl !== undefined ? parsed.data.logoUrl : (team.logoUrl ?? null);
      const nextAvatar =
        parsed.data.avatarUrl !== undefined ? parsed.data.avatarUrl : (team.avatarUrl ?? null);
      const nextName = parsed.data.name ?? String(team.name ?? '');

      await teamRef.update({
        name: nextName,
        nameLower: nextName.trim().toLowerCase(),
        logoUrl: nextLogo,
        avatarUrl: nextAvatar,
        status: parsed.data.status ?? team.status ?? 'ACTIVE',
      });

      for (const url of [nextLogo, nextAvatar]) {
        if (typeof url === 'string' && url.startsWith('/api/media/')) {
          const medId = url.slice('/api/media/'.length).split('?')[0];
          if (medId) {
            const medRef = db.collection(COLLECTIONS.mediaAssets).doc(medId);
            const medSnap = await medRef.get();
            if (medSnap.exists) {
              await medRef.update({ eventId, teamId });
            }
          }
        }
      }

      await publishEventSync(db, eventId, 'TEAM_UPDATED', hub);
      res.json({ ok: true });
    }),
  );

  router.delete(
    '/:teamId',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const teamId = String(req.params.teamId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      if (!access.hasPermission('event:manage_teams')) {
        res.status(403).json({ error: 'Only authorized event organizers or admins can delete teams.' });
        return;
      }

      try {
        const result = await deleteEventTeam(db, {
          event: access.event,
          teamId,
          actorUserId: req.user!.id,
          actorRole: access.role ?? 'EVENT_ORGANIZER',
          mediaStorage,
        });

        if (!result.found) {
          res.status(404).json({ error: 'Team not found in this event.' });
          return;
        }

        await publishEventSync(db, eventId, 'TEAM_DELETED', hub);
        res.json({
          ok: true,
          deletedTeamId: result.deletedTeamId,
          teamName: result.teamName,
          removedCounts: result.removedCounts,
        });
      } catch (err) {
        if (err instanceof TeamDeletionBlockedError) {
          res.status(409).json({ error: err.message });
          return;
        }
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete team.' });
      }
    }),
  );

  router.post(
    '/:teamId/invite',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const teamId = String(req.params.teamId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }

      const teamSnap = await db.collection(COLLECTIONS.teams).doc(teamId).get();
      const team = teamSnap.data();
      if (!teamSnap.exists || !team || team.eventId !== eventId) {
        res.status(404).json({ error: 'Team not found.' });
        return;
      }

      const canManage =
        req.user!.platformRole === 'ORGANIZER' && access.hasPermission('event:manage_teams');
      if (team.captainUserId !== req.user!.id && !canManage) {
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
      const invId = `inv_${crypto.randomUUID()}`;

      await db.collection(COLLECTIONS.invitations).doc(invId).set({
        id: invId,
        eventId,
        teamId,
        email: parsed.data.email.trim().toLowerCase(),
        role: 'TEAM_MEMBER',
        token,
        status: 'PENDING',
        expiresAt,
        createdAt: now,
      });

      res.status(201).json({ ok: true, teamInviteCode: team.inviteCode });
    }),
  );

  router.delete(
    '/:teamId/members/:userId',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const teamId = String(req.params.teamId);
      const targetUserId = String(req.params.userId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }

      const teamSnap = await db.collection(COLLECTIONS.teams).doc(teamId).get();
      const team = teamSnap.data();
      if (!teamSnap.exists || !team || team.eventId !== eventId) {
        res.status(404).json({ error: 'Team not found.' });
        return;
      }

      const canManage =
        req.user!.platformRole === 'ORGANIZER' && access.hasPermission('event:manage_teams');
      const isTeamLead = team.captainUserId === req.user!.id;
      if (!canManage && !isTeamLead && targetUserId !== req.user!.id) {
        res.status(403).json({ error: 'Not authorized to remove this team member.' });
        return;
      }

      if (targetUserId === team.captainUserId) {
        res.status(400).json({ error: 'Team Lead cannot be removed directly.' });
        return;
      }

      const tmSnap = await db
        .collection(COLLECTIONS.teamMembers)
        .where('teamId', '==', teamId)
        .get();
      await Promise.all(
        tmSnap.docs
          .filter((d) => d.data()?.userId === targetUserId)
          .map((d) => d.ref.delete()),
      );

      res.json({ ok: true });
    }),
  );

  router.get(
    '/my-team',
    requirePortalRole('USER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }

      const myTmSnap = await db
        .collection(COLLECTIONS.teamMembers)
        .doc(`${eventId}_${req.user!.id}`)
        .get();
      if (!myTmSnap.exists || !myTmSnap.data()) {
        res.status(404).json({ error: 'You are not registered in a team for this event.' });
        return;
      }
      const membership = {
        teamId: String(myTmSnap.data()!.teamId),
        role: String(myTmSnap.data()!.role),
      };

      const [teamSnap, rosterSnap, txSnap, bidsSnap, roundsSnap] = await Promise.all([
        db.collection(COLLECTIONS.teams).doc(membership.teamId).get(),
        db.collection(COLLECTIONS.teamMembers).where('teamId', '==', membership.teamId).get(),
        db.collection(COLLECTIONS.transactions).where('teamId', '==', membership.teamId).get(),
        db.collection(COLLECTIONS.bids).where('teamId', '==', membership.teamId).get(),
        db.collection(COLLECTIONS.auctionRounds).where('eventId', '==', eventId).get(),
      ]);

      const t = teamSnap.data()!;
      const team = {
        id: teamSnap.id,
        eventId: t.eventId,
        name: t.name,
        logoUrl: t.logoUrl ?? null,
        avatarUrl: t.avatarUrl ?? null,
        leadUserId: t.captainUserId,
        inviteCode: t.inviteCode,
        balance: t.balance,
        correctAnswers: t.correctAnswers,
        incorrectAnswers: t.incorrectAnswers,
        recoveryUsed: t.recoveryUsed,
        status: t.status,
        createdAt: t.createdAt,
      };

      const userSnaps = await Promise.all(
        rosterSnap.docs.map((d) => db.collection(COLLECTIONS.users).doc(String(d.data()?.userId ?? '')).get()),
      );
      const userById = new Map<string, Record<string, unknown>>();
      for (const u of userSnaps) {
        if (u.exists && u.data()) userById.set(u.id, u.data()!);
      }

      const members = rosterSnap.docs.map((d) => {
        const m = d.data()!;
        const u = userById.get(String(m.userId ?? ''));
        return {
          id: d.id,
          userId: m.userId,
          role: m.role,
          displayName: String(u?.displayName ?? ''),
          email: String(u?.email ?? ''),
          joinedAt: m.joinedAt,
        };
      });

      const transactions = txSnap.docs
        .map((d) => {
          const x = d.data()!;
          return {
            id: d.id,
            idempotencyKey: x.idempotencyKey,
            roundId: x.roundId ?? null,
            previousBalance: x.previousBalance,
            amount: x.amount,
            newBalance: x.newBalance,
            type: x.type,
            reason: x.reason,
            createdAt: x.createdAt,
          };
        })
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

      const roundMap = new Map<string, Record<string, unknown>>();
      for (const r of roundsSnap.docs) {
        if (r.data()) roundMap.set(r.id, r.data()!);
      }

      const bids = bidsSnap.docs
        .map((d) => {
          const b = d.data()!;
          const round = roundMap.get(String(b.roundId ?? ''));
          return {
            id: d.id,
            roundId: b.roundId,
            roundNumber: Number(round?.roundNumber ?? 0),
            category: String(round?.category ?? ''),
            difficulty: String(round?.difficulty ?? ''),
            amount: Number(b.amount ?? 0),
            isPass: Number(b.isPass ?? (b.isPass ? 1 : 0)),
            status: b.status,
            rank: b.rank ?? null,
            createdAt: b.createdAt,
          };
        })
        .sort((a, b) => b.roundNumber - a.roundNumber);

      res.json({
        event: access.event,
        team,
        myTeamRole: membership.role,
        members,
        transactions,
        bids,
      });
    }),
  );

  return router;
}
