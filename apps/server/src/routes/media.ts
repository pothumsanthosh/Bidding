import crypto from 'node:crypto';
import express, { Router } from 'express';
import { z } from 'zod';
import { COLLECTIONS, type FirestoreDb } from '../db/firestoreTypes.js';
import { asyncHandler, requireAuth, type AuthenticatedRequest } from '../middleware/auth.js';
import { getEventAccess } from '../middleware/eventAccess.js';
import {
  canUserViewMediaAsset,
  mapMediaAssetDoc,
  validateAndInspectImage,
  type MediaAssetDoc,
} from '../media/mediaService.js';
import {
  createLocalMediaStorage,
  type MediaStorageBackend,
} from '../media/mediaStorage.js';

const KIND_VALUES = [
  'EVENT_COVER',
  'EVENT_POSTER',
  'EVENT_BANNER',
  'EVENT_GALLERY',
  'QUESTION_IMAGE',
  'TEAM_AVATAR',
  'TEAM_LOGO',
  'USER_AVATAR',
  'PLATFORM_LOGO',
] as const;

const uploadQuerySchema = z.object({
  kind: z.enum(KIND_VALUES),
  eventId: z.string().min(1).optional(),
  questionId: z.string().min(1).optional(),
  teamId: z.string().min(1).optional(),
  fileName: z.string().trim().max(180).optional(),
  focalX: z.coerce.number().min(0).max(100).default(50),
  focalY: z.coerce.number().min(0).max(100).default(50),
});

const patchMediaSchema = z.object({
  focalX: z.number().min(0).max(100),
  focalY: z.number().min(0).max(100),
});

export function createMediaRouter(
  db: FirestoreDb,
  mediaDir: string,
  mediaStorage: MediaStorageBackend = createLocalMediaStorage(mediaDir),
) {
  const router = Router();

  router.post(
    '/upload',
    requireAuth,
    express.raw({ type: () => true, limit: '6mb' }),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const parsedQuery = uploadQuerySchema.safeParse(req.query);
      if (!parsedQuery.success) {
        res.status(400).json({
          error: parsedQuery.error.issues[0]?.message ?? 'Invalid media upload metadata.',
        });
        return;
      }

      const { kind, eventId, questionId, teamId, fileName, focalX, focalY } = parsedQuery.data;
      const user = req.user!;

      if (kind === 'PLATFORM_LOGO') {
        if (user.platformRole !== 'CREATOR') {
          res.status(403).json({
            error: 'Only the Creator (Platform Owner) can upload platform branding images.',
          });
          return;
        }
      } else if (
        kind === 'EVENT_COVER' ||
        kind === 'EVENT_POSTER' ||
        kind === 'EVENT_BANNER' ||
        kind === 'EVENT_GALLERY' ||
        kind === 'QUESTION_IMAGE'
      ) {
        if (user.platformRole !== 'ORGANIZER') {
          res.status(403).json({ error: 'Only Organizers can upload event or question images.' });
          return;
        }
        if (eventId) {
          const access = await getEventAccess(db, eventId, user);
          if (!access) {
            res.status(404).json({ error: 'Event not found.' });
            return;
          }
          if (!access.isOwner) {
            res.status(403).json({ error: 'You can manage images only for your own events.' });
            return;
          }
        }
      } else if (kind === 'TEAM_AVATAR' || kind === 'TEAM_LOGO') {
        if (user.platformRole === 'CREATOR') {
          res.status(403).json({ error: 'Creator accounts cannot modify team media.' });
          return;
        }
        if (teamId && eventId) {
          const teamSnap = await db.collection(COLLECTIONS.teams).doc(teamId).get();
          const teamData = teamSnap.data();
          if (!teamSnap.exists || !teamData || teamData.eventId !== eventId) {
            res.status(404).json({ error: 'Team not found.' });
            return;
          }
          const access = await getEventAccess(db, eventId, user);
          const isOrganizerOwner = Boolean(user.platformRole === 'ORGANIZER' && access?.isOwner);
          const isTeamLead = (teamData.captainUserId ?? teamData.captain_user_id) === user.id;
          if (!isOrganizerOwner && !isTeamLead) {
            res.status(403).json({
              error: 'Only the team lead or event organizer can update team images.',
            });
            return;
          }
        }
      }

      if (!Buffer.isBuffer(req.body)) {
        res.status(400).json({ error: 'Binary image body is required.' });
        return;
      }

      let inspected;
      try {
        const declared =
          typeof req.headers['content-type'] === 'string'
            ? req.headers['content-type'].split(';')[0]?.trim().toLowerCase()
            : undefined;
        inspected = validateAndInspectImage(req.body, declared);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Invalid image upload.',
        });
        return;
      }

      const id = `med_${crypto.randomUUID()}`;
      const { storageKey, storagePath } = mediaStorage.buildStorageLocation({
        id,
        ext: inspected.ext,
        kind,
        ownerUserId: user.id,
        eventId: eventId ?? null,
      });
      const now = new Date().toISOString();
      const safeName = (fileName || `upload.${inspected.ext}`).slice(0, 180);

      try {
        await mediaStorage.write(storagePath, req.body, inspected.mimeType);
      } catch (err) {
        console.error('[AUCTION HUB][media/upload] Storage write failed', {
          provider: mediaStorage.provider,
          kind,
          reason: err instanceof Error ? err.message : 'unknown',
        });
        res.status(500).json({ error: 'Failed to persist image file on storage.' });
        return;
      }

      const assetDoc: MediaAssetDoc = {
        id,
        ownerUserId: user.id,
        eventId: eventId ?? null,
        questionId: questionId ?? null,
        teamId: teamId ?? null,
        kind,
        mimeType: inspected.mimeType,
        originalName: safeName,
        sizeBytes: inspected.sizeBytes,
        width: inspected.width,
        height: inspected.height,
        focalX,
        focalY,
        storageKey,
        storageProvider: mediaStorage.provider,
        storagePath,
        createdAt: now,
      };

      try {
        await db
          .collection(COLLECTIONS.mediaAssets)
          .doc(id)
          .set(assetDoc as unknown as Record<string, unknown>);
      } catch {
        await mediaStorage.delete(storagePath, storageKey).catch(() => {});
        res.status(500).json({ error: 'Failed to record uploaded media metadata.' });
        return;
      }

      res.status(201).json({
        asset: {
          id,
          ownerUserId: user.id,
          eventId: eventId ?? null,
          questionId: questionId ?? null,
          teamId: teamId ?? null,
          kind,
          mimeType: inspected.mimeType,
          originalName: safeName,
          sizeBytes: inspected.sizeBytes,
          width: inspected.width,
          height: inspected.height,
          focalX,
          focalY,
          url: `/api/media/${id}`,
          createdAt: now,
        },
      });
    }),
  );

  router.get(
    '/:mediaId',
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const mediaId = String(req.params.mediaId);
      const snap = await db.collection(COLLECTIONS.mediaAssets).doc(mediaId).get();
      if (!snap.exists || !snap.data()) {
        res.status(404).json({ error: 'Media asset not found.' });
        return;
      }

      const asset = mapMediaAssetDoc(snap.data()!, snap.id);
      const accessCheck = await canUserViewMediaAsset(db, asset, req.user);
      if (!accessCheck.allowed) {
        res.status(403).json({ error: accessCheck.reason ?? 'Access denied to this image.' });
        return;
      }

      const targetPath =
        (asset.storageProvider === 'cloudinary' || asset.storageProvider === 'firebase') &&
        asset.storagePath
          ? asset.storagePath
          : asset.storageKey;
      let bytes = await mediaStorage.read(targetPath, asset.storageKey);
      if (!bytes && asset.inlineSvg) {
        bytes = Buffer.from(asset.inlineSvg, 'utf8');
      }
      if (!bytes) {
        res.status(404).json({ error: 'Stored image binary is missing.' });
        return;
      }

      res.setHeader('Content-Type', asset.mimeType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader(
        'Cache-Control',
        asset.kind === 'QUESTION_IMAGE' ? 'private, no-store' : 'private, max-age=300',
      );
      res.send(bytes);
    }),
  );

  router.patch(
    '/:mediaId',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const mediaId = String(req.params.mediaId);
      const docRef = db.collection(COLLECTIONS.mediaAssets).doc(mediaId);
      const snap = await docRef.get();
      if (!snap.exists || !snap.data()) {
        res.status(404).json({ error: 'Media asset not found.' });
        return;
      }
      const asset = mapMediaAssetDoc(snap.data()!, snap.id);
      if (asset.ownerUserId !== req.user!.id) {
        res.status(403).json({ error: 'You do not own this image asset.' });
        return;
      }

      const parsed = patchMediaSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid focal point coordinates.' });
        return;
      }

      await docRef.update({
        focalX: parsed.data.focalX,
        focalY: parsed.data.focalY,
      });

      res.json({ ok: true, id: mediaId, focalX: parsed.data.focalX, focalY: parsed.data.focalY });
    }),
  );

  router.delete(
    '/:mediaId',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const mediaId = String(req.params.mediaId);
      const docRef = db.collection(COLLECTIONS.mediaAssets).doc(mediaId);
      const snap = await docRef.get();
      if (!snap.exists || !snap.data()) {
        res.status(404).json({ error: 'Media asset not found.' });
        return;
      }
      const asset = mapMediaAssetDoc(snap.data()!, snap.id);

      let authorized = asset.ownerUserId === req.user!.id;
      if (!authorized && asset.eventId && req.user!.platformRole === 'ORGANIZER') {
        const access = await getEventAccess(db, asset.eventId, req.user);
        authorized = Boolean(access?.isOwner);
      }
      if (!authorized) {
        res.status(403).json({ error: 'Unauthorized to delete this image.' });
        return;
      }

      const targetStoragePath =
        (asset.storageProvider === 'cloudinary' || asset.storageProvider === 'firebase') &&
        asset.storagePath
          ? asset.storagePath
          : asset.storageKey;

      if (asset.storageProvider !== 'inline_svg') {
        try {
          await mediaStorage.delete(targetStoragePath, asset.storageKey);
        } catch (err) {
          console.error('[AUCTION HUB][media/delete] Storage delete failed', {
            provider: mediaStorage.provider,
            mediaId,
            reason: err instanceof Error ? err.message : 'unknown',
          });
          res.status(500).json({ error: 'Failed to delete image binary from storage.' });
          return;
        }
      }

      const targetUrl = `/api/media/${mediaId}`;

      await db.runTransaction(async (tx) => {
        const psRef = db.collection(COLLECTIONS.platformSettings).doc('default');
        const psSnap = await tx.get(psRef);

        const usersSnap = await tx.get(
          db.collection(COLLECTIONS.users).where('avatarUrl', '==', targetUrl),
        );

        let evSnap = null;
        let questionsSnap = null;
        let teamsSnap = null;
        if (asset.eventId) {
          const evRef = db.collection(COLLECTIONS.events).doc(asset.eventId);
          evSnap = await tx.get(evRef);
          questionsSnap = await tx.get(
            db.collection(COLLECTIONS.questions).where('eventId', '==', asset.eventId),
          );
          teamsSnap = await tx.get(
            db.collection(COLLECTIONS.teams).where('eventId', '==', asset.eventId),
          );
        } else if (asset.teamId) {
          const tRef = db.collection(COLLECTIONS.teams).doc(asset.teamId);
          const singleTeamSnap = await tx.get(tRef);
          teamsSnap = { docs: singleTeamSnap.exists ? [singleTeamSnap] : [] };
        }

        if (psSnap.exists && psSnap.data()?.logoUrl === targetUrl) {
          tx.update(psRef, { logoUrl: null });
        }
        for (const uDoc of usersSnap.docs) {
          tx.update(uDoc.ref, { avatarUrl: null });
        }
        if (evSnap?.exists && evSnap.data()) {
          const ev = evSnap.data()!;
          const evPatch: Record<string, unknown> = {};
          if (ev.bannerUrl === targetUrl) evPatch.bannerUrl = null;
          if (ev.coverUrl === targetUrl) evPatch.coverUrl = null;
          if (ev.posterUrl === targetUrl) evPatch.posterUrl = null;
          if (ev.logoUrl === targetUrl) evPatch.logoUrl = null;
          if (Array.isArray(ev.galleryImages)) {
            const filtered = (ev.galleryImages as Array<{ id?: string }>).filter(
              (g) => g.id !== mediaId,
            );
            if (filtered.length !== ev.galleryImages.length) {
              evPatch.galleryImages = filtered;
            }
          }
          if (Object.keys(evPatch).length > 0) {
            tx.update(evSnap.ref, evPatch);
          }
        }
        if (teamsSnap) {
          for (const tDoc of teamsSnap.docs) {
            const td = tDoc.data();
            if (!td) continue;
            const tPatch: Record<string, unknown> = {};
            if (td.logoUrl === targetUrl) tPatch.logoUrl = null;
            if (td.avatarUrl === targetUrl) tPatch.avatarUrl = null;
            if (Object.keys(tPatch).length > 0) {
              tx.update(tDoc.ref, tPatch);
            }
          }
        }
        if (questionsSnap) {
          for (const qDoc of questionsSnap.docs) {
            const qd = qDoc.data();
            if (!qd || !Array.isArray(qd.images)) continue;
            const filteredImgs = (qd.images as Array<{ id?: string }>).filter(
              (img) => img.id !== mediaId,
            );
            if (filteredImgs.length !== qd.images.length) {
              tx.update(qDoc.ref, { images: filteredImgs });
            }
          }
        }
        tx.delete(docRef);
      });

      res.json({ ok: true, deletedId: mediaId });
    }),
  );

  return router;
}
