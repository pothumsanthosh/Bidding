import { Router } from 'express';
import { COLLECTIONS, type FirestoreDb } from '../db/firestoreTypes.js';
import { asyncHandler, requirePortalRole, type AuthenticatedRequest } from '../middleware/auth.js';

export function createDashboardRouter(db: FirestoreDb) {
  const router = Router();

  router.get(
    '/organizer',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const userId = req.user!.id;

      const [eventsSnap, orgsSnap, teamsSnap, tmSnap, roundsSnap, activitiesSnap] = await Promise.all([
        db.collection(COLLECTIONS.events).where('ownerUserId', '==', userId).get(),
        db.collection(COLLECTIONS.organizations).where('ownerUserId', '==', userId).get(),
        db.collection(COLLECTIONS.teams).get(),
        db.collection(COLLECTIONS.teamMembers).get(),
        db.collection(COLLECTIONS.auctionRounds).get(),
        db.collection(COLLECTIONS.eventActivities).get(),
      ]);

      const orgNameById = new Map<string, string>();
      for (const doc of orgsSnap.docs) {
        if (doc.data()) orgNameById.set(doc.id, String(doc.data()!.name ?? ''));
      }

      const teamCountByEvent = new Map<string, number>();
      for (const d of teamsSnap.docs) {
        const eid = String(d.data()?.eventId ?? '');
        if (eid) teamCountByEvent.set(eid, (teamCountByEvent.get(eid) ?? 0) + 1);
      }

      const participantCountByEvent = new Map<string, number>();
      for (const d of tmSnap.docs) {
        const eid = String(d.data()?.eventId ?? '');
        if (eid) participantCountByEvent.set(eid, (participantCountByEvent.get(eid) ?? 0) + 1);
      }

      const roundCountByEvent = new Map<string, number>();
      for (const d of roundsSnap.docs) {
        const eid = String(d.data()?.eventId ?? '');
        if (eid) roundCountByEvent.set(eid, (roundCountByEvent.get(eid) ?? 0) + 1);
      }

      const events = eventsSnap.docs
        .map((doc) => {
          const e = doc.data()!;
          return {
            id: doc.id,
            name: String(e.name ?? ''),
            subtitle: (e.subtitle ?? null) as string | null,
            templateId: String(e.templateId ?? ''),
            category: String(e.category ?? ''),
            mode: String(e.mode ?? ''),
            startsAt: String(e.startsAt ?? ''),
            status: String(e.status ?? ''),
            visibility: String(e.visibility ?? 'PUBLIC'),
            inviteCode: String(e.inviteCode ?? ''),
            themeColor: String(e.themeColor ?? '#43D9C5'),
            coverUrl: (e.coverUrl ?? null) as string | null,
            bannerUrl: (e.bannerUrl ?? null) as string | null,
            posterUrl: (e.posterUrl ?? null) as string | null,
            organizationId: String(e.organizationId ?? ''),
            organizationName: String(
              e.organizationName ?? orgNameById.get(String(e.organizationId ?? '')) ?? '',
            ),
            teamCount: teamCountByEvent.get(doc.id) ?? 0,
            participantCount: participantCountByEvent.get(doc.id) ?? 0,
            roundCount: roundCountByEvent.get(doc.id) ?? 0,
            createdAt: String(e.createdAt ?? ''),
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      const eventNameById = new Map(events.map((e) => [e.id, e.name]));

      const totalEvents = events.length;
      const activeEvents = events.filter(
        (e) => e.status === 'LIVE' || e.status === 'REGISTRATION_OPEN',
      ).length;
      const completedEvents = events.filter((e) => e.status === 'COMPLETED').length;
      const upcomingEvents = events.filter((e) => e.status === 'UPCOMING' || e.status === 'DRAFT').length;
      const totalTeams = events.reduce((acc, e) => acc + (e.teamCount ?? 0), 0);
      const totalParticipants = events.reduce((acc, e) => acc + (e.participantCount ?? 0), 0);

      const recentActivities = activitiesSnap.docs
        .map((doc) => {
          const a = doc.data()!;
          const eid = String(a.eventId ?? '');
          const eventName = eventNameById.get(eid);
          if (!eventName) return null;
          return {
            id: doc.id,
            eventId: eid,
            eventName,
            actorRole: String(a.actorRole ?? ''),
            type: String(a.type ?? ''),
            message: String(a.message ?? ''),
            createdAt: String(a.createdAt ?? ''),
          };
        })
        .filter((a): a is NonNullable<typeof a> => Boolean(a))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 15);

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
    }),
  );

  router.get(
    '/user',
    requirePortalRole('USER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const userId = req.user!.id;
      const userEmailLower = req.user!.email.trim().toLowerCase();

      const [emSnap, eventsSnap, teamsSnap, tmSnap, invSnap] = await Promise.all([
        db.collection(COLLECTIONS.eventMembers).where('userId', '==', userId).get(),
        db.collection(COLLECTIONS.events).get(),
        db.collection(COLLECTIONS.teams).get(),
        db.collection(COLLECTIONS.teamMembers).get(),
        db.collection(COLLECTIONS.invitations).where('email', '==', userEmailLower).get(),
      ]);

      const eventById = new Map<string, Record<string, unknown>>();
      for (const doc of eventsSnap.docs) {
        if (doc.data()) eventById.set(doc.id, doc.data()!);
      }

      const orgIdsToLoad = Array.from(
        new Set(
          eventsSnap.docs
            .map((d) => String(d.data()?.organizationId ?? ''))
            .filter(Boolean),
        ),
      );
      const orgSnaps = await Promise.all(
        orgIdsToLoad.map((id) => db.collection(COLLECTIONS.organizations).doc(id).get()),
      );
      const orgNameById = new Map<string, string>();
      for (const os of orgSnaps) {
        if (os.exists && os.data()) orgNameById.set(os.id, String(os.data()!.name ?? ''));
      }

      const teamCountByEvent = new Map<string, number>();
      const teamById = new Map<string, Record<string, unknown>>();
      for (const d of teamsSnap.docs) {
        const data = d.data();
        if (!data) continue;
        teamById.set(d.id, data);
        const eid = String(data.eventId ?? '');
        if (eid) teamCountByEvent.set(eid, (teamCountByEvent.get(eid) ?? 0) + 1);
      }

      const participantCountByEvent = new Map<string, number>();
      const myTeamMemberships: Array<Record<string, unknown>> = [];
      for (const d of tmSnap.docs) {
        const data = d.data();
        if (!data) continue;
        const eid = String(data.eventId ?? '');
        if (eid) participantCountByEvent.set(eid, (participantCountByEvent.get(eid) ?? 0) + 1);
        if (data.userId === userId) {
          myTeamMemberships.push(data);
        }
      }

      const PARTICIPANT_ROLES = new Set(['TEAM_LEAD', 'TEAM_MEMBER', 'SPECTATOR']);
      const myEvents = emSnap.docs
        .map((d) => {
          const em = d.data()!;
          const role = String(em.role ?? '');
          if (!PARTICIPANT_ROLES.has(role)) return null;
          const eid = String(em.eventId ?? '');
          const e = eventById.get(eid);
          if (!e) return null;
          return {
            id: eid,
            name: e.name,
            subtitle: e.subtitle ?? null,
            category: e.category,
            mode: e.mode,
            startsAt: String(e.startsAt ?? ''),
            status: e.status,
            visibility: e.visibility,
            inviteCode: e.inviteCode,
            themeColor: e.themeColor,
            coverUrl: e.coverUrl ?? null,
            bannerUrl: e.bannerUrl ?? null,
            organizationName: String(
              e.organizationName ?? orgNameById.get(String(e.organizationId ?? '')) ?? '',
            ),
            myRole: role,
            teamCount: teamCountByEvent.get(eid) ?? 0,
            participantCount: participantCountByEvent.get(eid) ?? 0,
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x))
        .sort((a, b) => b.startsAt.localeCompare(a.startsAt));

      const DISCOVER_STATUSES = new Set(['REGISTRATION_OPEN', 'LIVE', 'UPCOMING']);
      const discoverEvents = eventsSnap.docs
        .map((d) => {
          const e = d.data()!;
          if (e.visibility !== 'PUBLIC' || !DISCOVER_STATUSES.has(String(e.status ?? ''))) {
            return null;
          }
          return {
            id: d.id,
            name: e.name,
            subtitle: e.subtitle ?? null,
            category: e.category,
            mode: e.mode,
            startsAt: String(e.startsAt ?? ''),
            status: e.status,
            inviteCode: e.inviteCode,
            coverUrl: e.coverUrl ?? null,
            bannerUrl: e.bannerUrl ?? null,
            organizationName: String(
              e.organizationName ?? orgNameById.get(String(e.organizationId ?? '')) ?? '',
            ),
            teamCount: teamCountByEvent.get(d.id) ?? 0,
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x))
        .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
        .slice(0, 12);

      const myTeams = myTeamMemberships
        .map((tm) => {
          const tid = String(tm.teamId ?? '');
          const t = teamById.get(tid);
          if (!t) return null;
          const ev = eventById.get(String(t.eventId ?? ''));
          return {
            id: tid,
            eventId: t.eventId,
            name: t.name,
            logoUrl: t.logoUrl ?? null,
            avatarUrl: t.avatarUrl ?? null,
            balance: Number(t.balance ?? 0),
            inviteCode: t.inviteCode,
            correctAnswers: Number(t.correctAnswers ?? 0),
            teamRole: tm.role,
            eventName: String(ev?.name ?? ''),
            eventStatus: String(ev?.status ?? ''),
            createdAt: String(t.createdAt ?? ''),
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      const pendingInvitations = invSnap.docs
        .filter((d) => d.data()?.status === 'PENDING')
        .map((d) => {
          const i = d.data()!;
          const ev = eventById.get(String(i.eventId ?? ''));
          return {
            id: d.id,
            eventId: i.eventId,
            teamId: i.teamId ?? null,
            role: i.role,
            token: i.token,
            expiresAt: i.expiresAt,
            eventName: String(ev?.name ?? ''),
            createdAt: String(i.createdAt ?? ''),
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      res.json({
        myEvents,
        discoverEvents,
        myTeams,
        pendingInvitations,
        teamMembershipCount: myTeamMemberships.length,
      });
    }),
  );

  return router;
}
