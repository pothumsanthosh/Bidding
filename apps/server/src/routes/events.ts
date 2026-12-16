import crypto from 'node:crypto';
import { Router } from 'express';
import {
  createEventSchema,
  eventConfigSchema,
  mediaImageRefSchema,
  type EventStatus,
} from '@auction-hub/shared';
import { z } from 'zod';
import { generateInviteCode } from '../auth/crypto.js';
import {
  COLLECTIONS,
  commitChunkedBatch,
  encodeLockPart,
  type FirestoreDb,
  type FirestoreDocRef,
  type FirestoreTransaction,
} from '../db/firestoreTypes.js';
import { insertElectronicAuction40Pack } from '../data/electronicAuction40.js';
import { pauseLiveEvent, restartEvent, resumeLiveEvent } from '../engine/auctionService.js';
import { asyncHandler, requirePortalRole, type AuthenticatedRequest } from '../middleware/auth.js';
import { getEventAccess, mapEventDoc } from '../middleware/eventAccess.js';
import { publishEventSync } from '../realtime/eventSync.js';
import type { RealtimeHub } from '../realtime/hub.js';

const createEventPayloadSchema = createEventSchema.extend({
  preloadTemplatePack: z.boolean().optional(),
});

const updateEventSchema = z.object({
  name: z.string().trim().min(3).max(120).optional(),
  subtitle: z.string().trim().max(160).nullable().optional(),
  tagline: z.string().trim().max(160).nullable().optional(),
  description: z.string().trim().min(10).max(4000).optional(),
  category: z.string().trim().min(2).max(80).optional(),
  mode: z.enum(['ONLINE', 'OFFLINE_VENUE', 'HYBRID']).optional(),
  venue: z.string().trim().max(200).nullable().optional(),
  startsAt: z.string().min(1).optional(),
  endsAt: z.string().nullable().optional(),
  registrationDeadline: z.string().nullable().optional(),
  visibility: z.enum(['PUBLIC', 'PRIVATE']).optional(),
  themeColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  logoUrl: z.string().max(500).nullable().optional(),
  bannerUrl: z.string().max(500).nullable().optional(),
  coverUrl: z.string().max(500).nullable().optional(),
  posterUrl: z.string().max(500).nullable().optional(),
  galleryImages: z.array(mediaImageRefSchema).max(12).optional(),
  config: eventConfigSchema.optional(),
});

const statusUpdateSchema = z.object({
  status: z.enum([
    'DRAFT',
    'UPCOMING',
    'REGISTRATION_OPEN',
    'LIVE',
    'PAUSED',
    'COMPLETED',
    'CANCELLED',
  ]),
});

const restartEventSchema = z.object({
  confirmAction: z.literal(true, {
    errorMap: () => ({ message: 'Explicit organizer confirmation is required to restart an event.' }),
  }),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

async function bindEventMediaAssets(
  db: FirestoreDb,
  ownerUserId: string,
  eventId: string,
  urls: Array<string | null | undefined>,
  galleryIds: string[] = [],
) {
  const ids = new Set<string>(galleryIds);
  for (const u of urls) {
    if (u && u.startsWith('/api/media/')) {
      const id = u.slice('/api/media/'.length).split('?')[0];
      if (id) ids.add(id);
    }
  }
  await Promise.all(
    Array.from(ids).map(async (id) => {
      const ref = db.collection(COLLECTIONS.mediaAssets).doc(id);
      const snap = await ref.get();
      const d = snap.data();
      if (snap.exists && d && d.ownerUserId === ownerUserId && (!d.eventId || d.eventId === eventId)) {
        await ref.update({ eventId });
      }
    }),
  );
}

export function buildEventActivityDoc(
  eventId: string,
  actorUserId: string | null,
  actorRole: string,
  type: string,
  message: string,
  metadata: Record<string, unknown> = {},
) {
  const id = `act_${crypto.randomUUID()}`;
  return {
    id,
    eventId,
    actorUserId,
    actorRole,
    type,
    message,
    metadata,
    createdAt: new Date().toISOString(),
  };
}

export function logEventActivityInTx(
  db: FirestoreDb,
  tx: FirestoreTransaction,
  eventId: string,
  actorUserId: string | null,
  actorRole: string,
  type: string,
  message: string,
  metadata: Record<string, unknown> = {},
) {
  const doc = buildEventActivityDoc(eventId, actorUserId, actorRole, type, message, metadata);
  tx.set(db.collection(COLLECTIONS.eventActivities).doc(doc.id), doc);
}

export async function logEventActivity(
  db: FirestoreDb,
  eventId: string,
  actorUserId: string | null,
  actorRole: string,
  type: string,
  message: string,
  metadata: Record<string, unknown> = {},
) {
  const doc = buildEventActivityDoc(eventId, actorUserId, actorRole, type, message, metadata);
  await db.collection(COLLECTIONS.eventActivities).doc(doc.id).set(doc);
}

export function createEventsRouter(db: FirestoreDb, mediaDir?: string, hub?: RealtimeHub) {
  const router = Router();

  router.get(
    '/lookup/:inviteCode',
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const code = String(req.params.inviteCode).trim().toUpperCase();
      let snap = await db
        .collection(COLLECTIONS.events)
        .where('inviteCodeUpper', '==', code)
        .limit(1)
        .get();
      if (snap.empty) {
        snap = await db
          .collection(COLLECTIONS.events)
          .where('inviteCode', '==', code)
          .limit(1)
          .get();
      }
      if (snap.empty || !snap.docs[0]?.data()) {
        res.status(404).json({ error: 'No event found for that invite code.' });
        return;
      }

      const raw = snap.docs[0].data()!;
      let orgName = raw.organizationName as string | undefined;
      if (!orgName && typeof raw.organizationId === 'string') {
        const orgSnap = await db.collection(COLLECTIONS.organizations).doc(raw.organizationId).get();
        orgName = orgSnap.data()?.name as string | undefined;
      }
      const event = mapEventDoc(raw, orgName);
      const teamsSnap = await db
        .collection(COLLECTIONS.teams)
        .where('eventId', '==', event.id)
        .get();

      res.json({
        event: {
          id: event.id,
          name: event.name,
          subtitle: event.subtitle,
          tagline: event.tagline,
          description: event.description,
          category: event.category,
          mode: event.mode,
          venue: event.venue,
          startsAt: event.startsAt,
          status: event.status,
          visibility: event.visibility,
          inviteCode: event.inviteCode,
          organizationName: event.organizationName,
          themeColor: event.themeColor,
          logoUrl: event.logoUrl,
          bannerUrl: event.bannerUrl,
          coverUrl: event.coverUrl ?? null,
          posterUrl: event.posterUrl ?? null,
          galleryImages: event.galleryImages ?? [],
          config: event.config,
          teamCount: teamsSnap.size,
        },
      });
    }),
  );

  router.post(
    '/',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const parsed = createEventPayloadSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid event configuration.' });
        return;
      }

      const d = parsed.data;
      const userId = req.user!.id;
      const now = new Date().toISOString();
      const eventId = `evt_${crypto.randomUUID()}`;
      const inviteCode = generateInviteCode('AH');
      const initialStatus: EventStatus = d.publishNow ? 'REGISTRATION_OPEN' : 'DRAFT';

      let orgId = d.organizationId;
      let orgName = '';
      if (orgId) {
        const orgSnap = await db.collection(COLLECTIONS.organizations).doc(orgId).get();
        if (!orgSnap.exists || orgSnap.data()?.ownerUserId !== userId) {
          res.status(403).json({ error: 'You do not own the selected organization workspace.' });
          return;
        }
        orgName = String(orgSnap.data()!.name ?? '');
      } else {
        const orgsSnap = await db
          .collection(COLLECTIONS.organizations)
          .where('ownerUserId', '==', userId)
          .get();
        const sortedOrgs = orgsSnap.docs
          .map((doc) => ({ id: doc.id, data: doc.data()! }))
          .sort((a, b) => String(a.data.createdAt ?? '').localeCompare(String(b.data.createdAt ?? '')));

        if (sortedOrgs[0] && !d.organizationName) {
          orgId = sortedOrgs[0].id;
          orgName = String(sortedOrgs[0].data.name ?? '');
        } else {
          const label = d.organizationName ?? `${req.user!.displayName}'s Workspace`;
          const slugBase = label
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/(^-|-$)/g, '')
            .slice(0, 40);
          orgId = `org_${crypto.randomUUID()}`;
          orgName = label;
          await db.collection(COLLECTIONS.organizations).doc(orgId).set({
            id: orgId,
            name: label,
            slug: `${slugBase || 'org'}-${crypto.randomBytes(3).toString('hex')}`,
            type: 'CLUB',
            ownerUserId: userId,
            logoUrl: null,
            description: null,
            createdAt: now,
          });
        }
      }

      await db.runTransaction(async (tx) => {
        const inviteLockRef = db
          .collection(COLLECTIONS.uniqueLocks)
          .doc(`event_invite_${encodeLockPart(inviteCode.toUpperCase())}`);
        await tx.get(inviteLockRef);

        tx.set(inviteLockRef, { eventId, inviteCode: inviteCode.toUpperCase(), createdAt: now });
        tx.set(db.collection(COLLECTIONS.events).doc(eventId), {
          id: eventId,
          organizationId: orgId!,
          organizationName: orgName,
          ownerUserId: userId,
          templateId: d.templateId,
          name: d.name,
          subtitle: d.subtitle ?? null,
          tagline: d.tagline ?? null,
          description: d.description,
          category: d.category,
          mode: d.mode,
          venue: d.venue ?? null,
          startsAt: d.startsAt,
          endsAt: d.endsAt ?? null,
          registrationDeadline: d.registrationDeadline ?? null,
          status: initialStatus,
          visibility: d.visibility,
          inviteCode,
          inviteCodeUpper: inviteCode.toUpperCase(),
          themeColor: d.themeColor,
          logoUrl: d.logoUrl ?? null,
          bannerUrl: d.bannerUrl ?? null,
          coverUrl: d.coverUrl ?? null,
          posterUrl: d.posterUrl ?? null,
          galleryImages: d.galleryImages ?? [],
          activeStageRound: 1,
          offlineModeActive: false,
          config: d.config,
          createdAt: now,
          updatedAt: now,
        });

        tx.set(db.collection(COLLECTIONS.eventMembers).doc(`${eventId}_${userId}`), {
          id: `em_${crypto.randomUUID()}`,
          eventId,
          userId,
          role: 'EVENT_ORGANIZER',
          permissions: {},
          joinedAt: now,
        });

        logEventActivityInTx(
          db,
          tx,
          eventId,
          userId,
          'EVENT_ORGANIZER',
          'EVENT_CREATED',
          `Created event "${d.name}" (${initialStatus}).`,
        );
      });

      await bindEventMediaAssets(
        db,
        userId,
        eventId,
        [d.logoUrl, d.bannerUrl, d.coverUrl, d.posterUrl],
        (d.galleryImages ?? []).map((g) => g.id),
      );

      if (d.preloadTemplatePack && d.templateId === 'electronic-auction-iete') {
        await insertElectronicAuction40Pack(db, {
          eventId,
          ownerUserId: userId,
          mediaDir,
          useFixedQuestionIds: false,
          includeRecoveryPool: true,
        });
      }

      await publishEventSync(db, eventId, 'EVENT_CREATED', hub);

      const access = await getEventAccess(db, eventId, req.user);
      res.status(201).json({ event: access!.event });
    }),
  );

  router.get(
    '/:eventId',
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const access = await getEventAccess(db, String(req.params.eventId), req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      if (!access.canView) {
        res.status(403).json({ error: 'You do not have access to this private event.' });
        return;
      }

      const teamsSnap = await db
        .collection(COLLECTIONS.teams)
        .where('eventId', '==', access.event.id)
        .get();

      res.json({
        event: access.event,
        myRole: access.role,
        myPermissions: access.permissions,
        teamCount: teamsSnap.size,
      });
    }),
  );

  router.patch(
    '/:eventId',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const access = await getEventAccess(db, String(req.params.eventId), req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      if (!access.hasPermission('event:configure')) {
        res.status(403).json({ error: 'Only the owning organizer can configure event settings.' });
        return;
      }

      const parsed = updateEventSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid update payload.' });
        return;
      }

      const d = parsed.data;
      const e = access.event;
      const now = new Date().toISOString();

      await db.collection(COLLECTIONS.events).doc(e.id).update({
        name: d.name ?? e.name,
        subtitle: d.subtitle !== undefined ? d.subtitle : e.subtitle,
        tagline: d.tagline !== undefined ? d.tagline : e.tagline,
        description: d.description ?? e.description,
        category: d.category ?? e.category,
        mode: d.mode ?? e.mode,
        venue: d.venue !== undefined ? d.venue : e.venue,
        startsAt: d.startsAt ?? e.startsAt,
        endsAt: d.endsAt !== undefined ? d.endsAt : e.endsAt,
        registrationDeadline:
          d.registrationDeadline !== undefined ? d.registrationDeadline : e.registrationDeadline,
        visibility: d.visibility ?? e.visibility,
        themeColor: d.themeColor ?? e.themeColor,
        logoUrl: d.logoUrl !== undefined ? d.logoUrl : e.logoUrl,
        bannerUrl: d.bannerUrl !== undefined ? d.bannerUrl : e.bannerUrl,
        coverUrl: d.coverUrl !== undefined ? d.coverUrl : (e.coverUrl ?? null),
        posterUrl: d.posterUrl !== undefined ? d.posterUrl : (e.posterUrl ?? null),
        galleryImages: d.galleryImages !== undefined ? d.galleryImages : (e.galleryImages ?? []),
        config: d.config ?? e.config,
        updatedAt: now,
      });

      await bindEventMediaAssets(
        db,
        req.user!.id,
        e.id,
        [
          d.logoUrl ?? e.logoUrl,
          d.bannerUrl ?? e.bannerUrl,
          d.coverUrl ?? e.coverUrl,
          d.posterUrl ?? e.posterUrl,
        ],
        (d.galleryImages ?? e.galleryImages ?? []).map((g) => g.id),
      );

      await logEventActivity(
        db,
        e.id,
        req.user!.id,
        access.role ?? 'EVENT_ORGANIZER',
        'EVENT_UPDATED',
        `Updated configuration for "${d.name ?? e.name}".`,
      );
      await publishEventSync(db, e.id, 'EVENT_UPDATED', hub);

      const updated = await getEventAccess(db, e.id, req.user);
      res.json({ event: updated!.event });
    }),
  );

  router.patch(
    '/:eventId/status',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const access = await getEventAccess(db, String(req.params.eventId), req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      if (!access.hasPermission('event:lifecycle')) {
        res.status(403).json({ error: 'Only the owning organizer can change event status.' });
        return;
      }

      const parsed = statusUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid event status.' });
        return;
      }

      if (access.event.restartingAt) {
        res.status(409).json({ error: 'Event restart is currently in progress.' });
        return;
      }

      if (
        (access.event.status === 'COMPLETED' || access.event.status === 'CANCELLED') &&
        parsed.data.status === 'LIVE'
      ) {
        res.status(400).json({
          error: `Cannot transition a ${access.event.status} event back to LIVE.`,
        });
        return;
      }

      if (parsed.data.status === 'PAUSED') {
        try {
          const paused = await pauseLiveEvent(db, {
            event: access.event,
            actorUserId: req.user!.id,
            actorRole: access.role ?? 'EVENT_ORGANIZER',
          });
          await publishEventSync(db, access.event.id, 'EVENT_PAUSED', hub);
          res.json({ status: paused.eventStatus, round: paused.round });
        } catch (err) {
          res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to pause event.' });
        }
        return;
      }

      if (access.event.status === 'PAUSED' && parsed.data.status === 'LIVE') {
        try {
          const resumed = await resumeLiveEvent(db, {
            event: access.event,
            actorUserId: req.user!.id,
            actorRole: access.role ?? 'EVENT_ORGANIZER',
          });
          await publishEventSync(db, access.event.id, 'EVENT_RESUMED', hub);
          res.json({ status: resumed.eventStatus, round: resumed.round });
        } catch (err) {
          res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to resume event.' });
        }
        return;
      }

      const now = new Date().toISOString();
      await db.collection(COLLECTIONS.events).doc(access.event.id).update({
        status: parsed.data.status,
        updatedAt: now,
      });

      await logEventActivity(
        db,
        access.event.id,
        req.user!.id,
        access.role ?? 'EVENT_ORGANIZER',
        'STATUS_CHANGED',
        `Event status changed to ${parsed.data.status}.`,
      );
      await publishEventSync(db, access.event.id, 'STATUS_CHANGED', hub);

      res.json({ status: parsed.data.status });
    }),
  );

  router.post(
    '/:eventId/restart',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const access = await getEventAccess(db, String(req.params.eventId), req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      if (!access.hasPermission('event:lifecycle')) {
        res.status(403).json({ error: 'Only the owning organizer can restart this event.' });
        return;
      }

      const parsed = restartEventSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Confirmation required.' });
        return;
      }

      try {
        const result = await restartEvent(db, {
          event: access.event,
          idempotencyKey: parsed.data.idempotencyKey,
          actorUserId: req.user!.id,
          actorRole: access.role ?? 'EVENT_ORGANIZER',
        });

        if (result.duplicate) {
          res.status(409).json({
            error: 'Duplicate restart request blocked.',
            archivedRunId: result.archivedRunId,
          });
          return;
        }

        await publishEventSync(db, access.event.id, 'EVENT_RESTARTED', hub);
        const refreshed = await getEventAccess(db, access.event.id, req.user);
        res.json({
          ok: true,
          ...result,
          event: refreshed?.event ?? access.event,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to restart event.';
        const statusCode = msg.toLowerCase().includes('in progress') ? 409 : 400;
        res.status(statusCode).json({ error: msg });
      }
    }),
  );

  router.delete(
    '/:eventId',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const access = await getEventAccess(db, String(req.params.eventId), req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      if (!access.hasPermission('event:delete')) {
        res.status(403).json({ error: 'Only the owning organizer can delete this event.' });
        return;
      }

      const eventId = access.event.id;
      const childCollections = [
        COLLECTIONS.eventMembers,
        COLLECTIONS.teams,
        COLLECTIONS.teamMembers,
        COLLECTIONS.questions,
        COLLECTIONS.auctionRounds,
        COLLECTIONS.recoverySessions,
        COLLECTIONS.bids,
        COLLECTIONS.transactions,
        COLLECTIONS.leaderboardSnapshots,
        COLLECTIONS.eventActivities,
        COLLECTIONS.invitations,
        COLLECTIONS.offlineReconciliations,
        COLLECTIONS.mediaAssets,
        COLLECTIONS.eventRunArchives,
      ];

      const snaps = await Promise.all(
        childCollections.map((col) => db.collection(col).where('eventId', '==', eventId).get()),
      );

      const deleteOps: Array<{ kind: 'delete'; ref: FirestoreDocRef }> = [
        { kind: 'delete', ref: db.collection(COLLECTIONS.events).doc(eventId) },
        { kind: 'delete', ref: db.collection(COLLECTIONS.eventSync).doc(eventId) },
        {
          kind: 'delete',
          ref: db
            .collection(COLLECTIONS.uniqueLocks)
            .doc(`event_invite_${encodeLockPart(access.event.inviteCode.toUpperCase())}`),
        },
      ];
      for (const snap of snaps) {
        for (const d of snap.docs) {
          deleteOps.push({ kind: 'delete', ref: d.ref });
        }
      }
      await commitChunkedBatch(db, deleteOps);

      res.json({ ok: true, deletedEventId: eventId });
    }),
  );

  return router;
}
