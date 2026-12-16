import crypto from 'node:crypto';
import express, { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { queryOne, runInTransaction } from '../db/schema.js';
import { requireAuth, type AuthenticatedRequest } from '../middleware/auth.js';
import { getEventAccess } from '../middleware/eventAccess.js';
import {
  canUserViewMediaAsset,
  validateAndInspectImage,
  type DbMediaAssetRow,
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
  db: DatabaseSync,
  mediaDir: string,
  mediaStorage: MediaStorageBackend = createLocalMediaStorage(mediaDir),
) {
  const router = Router();

  router.post(
    '/upload',
    requireAuth,
    express.raw({ type: () => true, limit: '6mb' }),
    async (req: AuthenticatedRequest, res) => {
      const parsedQuery = uploadQuerySchema.safeParse(req.query);
      if (!parsedQuery.success) {
        res.status(400).json({
          error: parsedQuery.error.issues[0]?.message ?? 'Invalid media upload metadata.',
        });
        return;
      }

      const { kind, eventId, questionId, teamId, fileName, focalX, focalY } = parsedQuery.data;
      const user = req.user!;

      // Strict portal & ownership RBAC
      if (kind === 'PLATFORM_LOGO') {
        if (user.platformRole !== 'CREATOR') {
          res.status(403).json({ error: 'Only the Creator (Platform Owner) can upload platform branding images.' });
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
          const access = getEventAccess(db, eventId, user);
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
          const access = getEventAccess(db, eventId, user);
          const isOrganizerOwner = Boolean(user.platformRole === 'ORGANIZER' && access?.isOwner);
          const isTeamLead = team.captain_user_id === user.id;
          if (!isOrganizerOwner && !isTeamLead) {
            res.status(403).json({ error: 'Only the team lead or event organizer can update team images.' });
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

      try {
        db.prepare(
          `INSERT INTO media_assets (
            id, owner_user_id, event_id, question_id, team_id, kind,
            mime_type, original_name, size_bytes, width, height, focal_x, focal_y, storage_key, storage_provider, storage_path, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          user.id,
          eventId ?? null,
          questionId ?? null,
          teamId ?? null,
          kind,
          inspected.mimeType,
          safeName,
          inspected.sizeBytes,
          inspected.width,
          inspected.height,
          focalX,
          focalY,
          storageKey,
          mediaStorage.provider,
          storagePath,
          now,
        );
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
    },
  );

  router.get('/:mediaId', async (req: AuthenticatedRequest, res) => {
    const mediaId = String(req.params.mediaId);
    const asset = queryOne<DbMediaAssetRow>(
      db,
      `SELECT * FROM media_assets WHERE id = ?`,
      mediaId,
    );
    if (!asset) {
      res.status(404).json({ error: 'Media asset not found.' });
      return;
    }

    const accessCheck = canUserViewMediaAsset(db, asset, req.user);
    if (!accessCheck.allowed) {
      res.status(403).json({ error: accessCheck.reason ?? 'Access denied to this image.' });
      return;
    }

    const targetPath =
      (asset.storage_provider === 'cloudinary' || asset.storage_provider === 'firebase') &&
      asset.storage_path
        ? asset.storage_path
        : asset.storage_key;
    const bytes = await mediaStorage.read(targetPath, asset.storage_key);
    if (!bytes) {
      res.status(404).json({ error: 'Stored image binary is missing.' });
      return;
    }

    res.setHeader('Content-Type', asset.mime_type);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Cache-Control',
      asset.kind === 'QUESTION_IMAGE' ? 'private, no-store' : 'private, max-age=300',
    );
    res.send(bytes);
  });

  router.patch('/:mediaId', requireAuth, (req: AuthenticatedRequest, res) => {
    const mediaId = String(req.params.mediaId);
    const asset = queryOne<DbMediaAssetRow>(
      db,
      `SELECT * FROM media_assets WHERE id = ?`,
      mediaId,
    );
    if (!asset) {
      res.status(404).json({ error: 'Media asset not found.' });
      return;
    }
    if (asset.owner_user_id !== req.user!.id) {
      res.status(403).json({ error: 'You do not own this image asset.' });
      return;
    }

    const parsed = patchMediaSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid focal point coordinates.' });
      return;
    }

    db.prepare(`UPDATE media_assets SET focal_x = ?, focal_y = ? WHERE id = ?`).run(
      parsed.data.focalX,
      parsed.data.focalY,
      mediaId,
    );

    res.json({ ok: true, id: mediaId, focalX: parsed.data.focalX, focalY: parsed.data.focalY });
  });

  router.delete('/:mediaId', requireAuth, async (req: AuthenticatedRequest, res) => {
    const mediaId = String(req.params.mediaId);
    const asset = queryOne<DbMediaAssetRow>(
      db,
      `SELECT * FROM media_assets WHERE id = ?`,
      mediaId,
    );
    if (!asset) {
      res.status(404).json({ error: 'Media asset not found.' });
      return;
    }

    // Ownership / Organizer event ownership check
    let authorized = asset.owner_user_id === req.user!.id;
    if (!authorized && asset.event_id && req.user!.platformRole === 'ORGANIZER') {
      const access = getEventAccess(db, asset.event_id, req.user);
      authorized = Boolean(access?.isOwner);
    }
    if (!authorized) {
      res.status(403).json({ error: 'Unauthorized to delete this image.' });
      return;
    }

    const targetStoragePath =
      (asset.storage_provider === 'cloudinary' || asset.storage_provider === 'firebase') &&
      asset.storage_path
        ? asset.storage_path
        : asset.storage_key;

    try {
      await mediaStorage.delete(targetStoragePath, asset.storage_key);
    } catch (err) {
      console.error('[AUCTION HUB][media/delete] Storage delete failed', {
        provider: mediaStorage.provider,
        mediaId,
        reason: err instanceof Error ? err.message : 'unknown',
      });
      res.status(500).json({ error: 'Failed to delete image binary from storage.' });
      return;
    }

    const targetUrl = `/api/media/${mediaId}`;

    // Atomically detach references and remove asset record after storage deletion succeeds
    runInTransaction(db, () => {
      db.prepare(`UPDATE platform_settings SET logo_url = NULL WHERE logo_url = ?`).run(targetUrl);
      db.prepare(`UPDATE users SET avatar_url = NULL WHERE avatar_url = ?`).run(targetUrl);
      db.prepare(`UPDATE events SET banner_url = NULL WHERE banner_url = ?`).run(targetUrl);
      db.prepare(`UPDATE events SET cover_url = NULL WHERE cover_url = ?`).run(targetUrl);
      db.prepare(`UPDATE events SET poster_url = NULL WHERE poster_url = ?`).run(targetUrl);
      db.prepare(`UPDATE events SET logo_url = NULL WHERE logo_url = ?`).run(targetUrl);
      db.prepare(`UPDATE teams SET logo_url = NULL WHERE logo_url = ?`).run(targetUrl);
      db.prepare(`UPDATE teams SET avatar_url = NULL WHERE avatar_url = ?`).run(targetUrl);

      if (asset.event_id) {
        const evRow = queryOne<{ id: string; gallery_json: string }>(
          db,
          `SELECT id, gallery_json FROM events WHERE id = ?`,
          asset.event_id,
        );
        if (evRow?.gallery_json) {
          const filtered = (JSON.parse(evRow.gallery_json) as Array<{ id: string }>).filter(
            (g) => g.id !== mediaId,
          );
          db.prepare(`UPDATE events SET gallery_json = ? WHERE id = ?`).run(
            JSON.stringify(filtered),
            evRow.id,
          );
        }

        const qRows = db
          .prepare(`SELECT id, images_json FROM questions WHERE event_id = ? AND images_json LIKE ?`)
          .all(asset.event_id, `%${mediaId}%`) as Array<{ id: string; images_json: string }>;
        for (const qr of qRows) {
          const filteredImgs = (JSON.parse(qr.images_json) as Array<{ id: string }>).filter(
            (img) => img.id !== mediaId,
          );
          db.prepare(`UPDATE questions SET images_json = ? WHERE id = ?`).run(
            JSON.stringify(filteredImgs),
            qr.id,
          );
        }
      }

      db.prepare(`DELETE FROM media_assets WHERE id = ?`).run(mediaId);
    });

    res.json({ ok: true, deletedId: mediaId });
  });

  return router;
}
