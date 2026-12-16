import { Router } from 'express';
import { EVENT_TEMPLATES } from '@auction-hub/shared';
import { COLLECTIONS, type FirestoreDb } from '../db/firestoreTypes.js';
import { asyncHandler } from '../middleware/auth.js';

const STATUS_PRIORITY: Record<string, number> = {
  LIVE: 0,
  REGISTRATION_OPEN: 1,
  UPCOMING: 2,
};

export function createPublicRouter(db: FirestoreDb) {
  const router = Router();

  router.get(
    '/overview',
    asyncHandler(async (_req, res) => {
      const [eventsSnap, teamsSnap, orgsSnap, tmSnap] = await Promise.all([
        db.collection(COLLECTIONS.events).get(),
        db.collection(COLLECTIONS.teams).get(),
        db.collection(COLLECTIONS.organizations).get(),
        db.collection(COLLECTIONS.teamMembers).get(),
      ]);

      const orgNameById = new Map<string, string>();
      for (const doc of orgsSnap.docs) {
        const d = doc.data();
        if (d) orgNameById.set(doc.id, String(d.name ?? ''));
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

      let activeEvents = 0;
      const featuredCandidates: Array<Record<string, unknown>> = [];

      for (const doc of eventsSnap.docs) {
        const e = doc.data();
        if (!e) continue;
        const status = String(e.status ?? 'DRAFT');
        if (status === 'LIVE' || status === 'REGISTRATION_OPEN' || status === 'UPCOMING') {
          activeEvents += 1;
        }
        if (e.visibility === 'PUBLIC' && status !== 'DRAFT') {
          featuredCandidates.push({
            id: doc.id,
            name: e.name,
            subtitle: e.subtitle ?? null,
            tagline: e.tagline ?? null,
            description: e.description ?? '',
            category: e.category ?? '',
            mode: e.mode ?? 'HYBRID',
            venue: e.venue ?? null,
            startsAt: e.startsAt ?? '',
            status,
            inviteCode: e.inviteCode ?? '',
            themeColor: e.themeColor ?? '#43D9C5',
            coverUrl: e.coverUrl ?? null,
            bannerUrl: e.bannerUrl ?? null,
            posterUrl: e.posterUrl ?? null,
            organizationName:
              e.organizationName ?? orgNameById.get(String(e.organizationId ?? '')) ?? '',
            teamCount: teamCountByEvent.get(doc.id) ?? 0,
            participantCount: participantCountByEvent.get(doc.id) ?? 0,
          });
        }
      }

      featuredCandidates.sort((a, b) => {
        const pa = STATUS_PRIORITY[String(a.status)] ?? 3;
        const pb = STATUS_PRIORITY[String(b.status)] ?? 3;
        if (pa !== pb) return pa - pb;
        return String(a.startsAt).localeCompare(String(b.startsAt));
      });

      res.json({
        stats: {
          totalEvents: eventsSnap.size,
          activeEvents,
          totalTeams: teamsSnap.size,
          totalOrganizations: orgsSnap.size,
          totalParticipants: tmSnap.size,
        },
        featuredEvents: featuredCandidates.slice(0, 6),
        templates: EVENT_TEMPLATES,
      });
    }),
  );

  return router;
}
