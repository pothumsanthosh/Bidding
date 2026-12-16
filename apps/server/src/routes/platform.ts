import { Router } from 'express';
import { z } from 'zod';
import { COLLECTIONS, type FirestoreDb } from '../db/firestoreTypes.js';
import { asyncHandler, normalizePlatformRole, requirePortalRole, type AuthenticatedRequest } from '../middleware/auth.js';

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

export function createPlatformRouter(db: FirestoreDb) {
  const router = Router();

  router.get(
    '/admin/overview',
    requirePortalRole('CREATOR'),
    asyncHandler(async (_req, res) => {
      const [usersSnap, orgsSnap, eventsSnap, teamsSnap, txSnap, activitiesSnap] = await Promise.all([
        db.collection(COLLECTIONS.users).get(),
        db.collection(COLLECTIONS.organizations).get(),
        db.collection(COLLECTIONS.events).get(),
        db.collection(COLLECTIONS.teams).get(),
        db.collection(COLLECTIONS.transactions).get(),
        db.collection(COLLECTIONS.eventActivities).get(),
      ]);

      const tmSnap = await db.collection(COLLECTIONS.teamMembers).get();

      const orgMap = new Map<string, Record<string, unknown>>();
      for (const doc of orgsSnap.docs) {
        if (doc.data()) orgMap.set(doc.id, doc.data()!);
      }

      const userMap = new Map<string, Record<string, unknown>>();
      let totalOrganizers = 0;
      let totalRegularUsers = 0;
      let activeUsers = 0;

      for (const doc of usersSnap.docs) {
        const u = doc.data();
        if (!u) continue;
        userMap.set(doc.id, u);
        const role = normalizePlatformRole(String(u.platformRole ?? u.platform_role ?? 'USER'));
        if (role === 'ORGANIZER') totalOrganizers += 1;
        if (role === 'USER') totalRegularUsers += 1;
        if (u.status === 'ACTIVE') activeUsers += 1;
      }

      const eventsOwnedCount = new Map<string, number>();
      let activeEvents = 0;
      let liveEvents = 0;
      let completedEvents = 0;
      let upcomingEvents = 0;
      const eventMap = new Map<string, Record<string, unknown>>();

      for (const doc of eventsSnap.docs) {
        const e = doc.data();
        if (!e) continue;
        eventMap.set(doc.id, e);
        const ownerId = String(e.ownerUserId ?? '');
        eventsOwnedCount.set(ownerId, (eventsOwnedCount.get(ownerId) ?? 0) + 1);
        const st = String(e.status ?? '');
        if (st === 'LIVE' || st === 'REGISTRATION_OPEN') activeEvents += 1;
        if (st === 'LIVE') liveEvents += 1;
        if (st === 'COMPLETED') completedEvents += 1;
        if (st === 'DRAFT' || st === 'UPCOMING') upcomingEvents += 1;
      }

      const teamCountByEvent = new Map<string, number>();
      for (const doc of teamsSnap.docs) {
        const eid = String(doc.data()?.eventId ?? '');
        if (eid) teamCountByEvent.set(eid, (teamCountByEvent.get(eid) ?? 0) + 1);
      }

      const participantCountByEvent = new Map<string, number>();
      for (const doc of tmSnap.docs) {
        const eid = String(doc.data()?.eventId ?? '');
        if (eid) participantCountByEvent.set(eid, (participantCountByEvent.get(eid) ?? 0) + 1);
      }

      const users = usersSnap.docs
        .map((d) => {
          const u = d.data()!;
          return {
            id: d.id,
            email: String(u.email ?? ''),
            displayName: String(u.displayName ?? ''),
            platformRole: normalizePlatformRole(String(u.platformRole ?? u.platform_role ?? 'USER')),
            status: String(u.status ?? 'ACTIVE'),
            createdAt: String(u.createdAt ?? ''),
            eventsOwned: eventsOwnedCount.get(d.id) ?? 0,
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      const events = eventsSnap.docs
        .map((d) => {
          const e = d.data()!;
          const org = orgMap.get(String(e.organizationId ?? ''));
          const owner = userMap.get(String(e.ownerUserId ?? ''));
          return {
            id: d.id,
            name: String(e.name ?? ''),
            status: String(e.status ?? ''),
            visibility: String(e.visibility ?? 'PUBLIC'),
            category: String(e.category ?? ''),
            mode: String(e.mode ?? ''),
            startsAt: String(e.startsAt ?? ''),
            createdAt: String(e.createdAt ?? ''),
            organizationName: String(org?.name ?? e.organizationName ?? ''),
            ownerName: String(owner?.displayName ?? ''),
            ownerEmail: String(owner?.email ?? ''),
            teamCount: teamCountByEvent.get(d.id) ?? 0,
            participantCount: participantCountByEvent.get(d.id) ?? 0,
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      const activityLogs = activitiesSnap.docs
        .map((d) => {
          const a = d.data()!;
          const ev = eventMap.get(String(a.eventId ?? ''));
          const owner = ev ? userMap.get(String(ev.ownerUserId ?? '')) : undefined;
          return {
            id: d.id,
            eventId: String(a.eventId ?? ''),
            eventName: String(ev?.name ?? ''),
            organizerName: String(owner?.displayName ?? ''),
            actorRole: String(a.actorRole ?? ''),
            type: String(a.type ?? ''),
            message: String(a.message ?? ''),
            createdAt: String(a.createdAt ?? ''),
          };
        })
        .filter((log) => Boolean(log.eventName))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 40);

      res.json({
        analytics: {
          totalUsers: usersSnap.size,
          totalOrganizers,
          totalRegularUsers,
          activeUsers,
          totalOrganizations: orgsSnap.size,
          totalEvents: eventsSnap.size,
          activeEvents,
          liveEvents,
          completedEvents,
          upcomingEvents,
          totalTeams: teamsSnap.size,
          totalTransactions: txSnap.size,
        },
        users,
        events,
        activityLogs,
      });
    }),
  );

  router.patch(
    '/admin/settings',
    requirePortalRole('CREATOR'),
    asyncHandler(async (req, res) => {
      const parsed = updatePlatformSettingsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid settings payload.' });
        return;
      }

      const ref = db.collection(COLLECTIONS.platformSettings).doc('default');
      const snap = await ref.get();
      const current = snap.data() ?? {};
      const now = new Date().toISOString();
      const d = parsed.data;

      const updated = {
        id: 'default',
        platformName: d.platformName ?? (current.platformName as string) ?? 'AUCTION HUB',
        tagline: d.tagline ?? (current.tagline as string) ?? 'CREATE. COMPETE. CONQUER.',
        logoUrl: d.logoUrl !== undefined ? d.logoUrl : ((current.logoUrl as string | null) ?? null),
        primaryAccent: d.primaryAccent ?? (current.primaryAccent as string) ?? '#43D9C5',
        allowPublicSignup:
          d.allowPublicSignup !== undefined
            ? d.allowPublicSignup
            : current.allowPublicSignup !== undefined
              ? Boolean(current.allowPublicSignup)
              : true,
        updatedAt: now,
      };

      await ref.set(updated);
      res.json({ settings: updated });
    }),
  );

  router.patch(
    '/admin/users/:userId/status',
    requirePortalRole('CREATOR'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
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

      const userRef = db.collection(COLLECTIONS.users).doc(userId);
      const snap = await userRef.get();
      if (!snap.exists) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }

      await userRef.update({
        status: parsed.data.status,
        updatedAt: new Date().toISOString(),
      });

      res.json({ ok: true, userId, status: parsed.data.status });
    }),
  );

  return router;
}
