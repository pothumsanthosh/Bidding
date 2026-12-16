import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import {
  createEventSchema,
  eventConfigSchema,
  mediaImageRefSchema,
  type EventStatus,
} from '@auction-hub/shared';
import { z } from 'zod';
import { generateInviteCode } from '../auth/crypto.js';
import { queryOne, runInTransaction } from '../db/schema.js';
import { insertElectronicAuction40Pack } from '../data/electronicAuction40.js';
import { requirePortalRole, type AuthenticatedRequest } from '../middleware/auth.js';
import { getEventAccess, mapEventRow } from '../middleware/eventAccess.js';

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

function bindEventMediaAssets(
  db: DatabaseSync,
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
  for (const id of ids) {
    db.prepare(
      `UPDATE media_assets SET event_id = ? WHERE id = ? AND owner_user_id = ? AND (event_id IS NULL OR event_id = ?)`,
    ).run(eventId, id, ownerUserId, eventId);
  }
}

export function logEventActivity(
  db: DatabaseSync,
  eventId: string,
  actorUserId: string | null,
  actorRole: string,
  type: string,
  message: string,
  metadata: Record<string, unknown> = {},
) {
  db.prepare(
    `INSERT INTO event_activities (id, event_id, actor_user_id, actor_role, type, message, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    `act_${crypto.randomUUID()}`,
    eventId,
    actorUserId,
    actorRole,
    type,
    message,
    JSON.stringify(metadata),
    new Date().toISOString(),
  );
}

export function createEventsRouter(db: DatabaseSync, mediaDir?: string) {
  const router = Router();

  router.get('/lookup/:inviteCode', (req: AuthenticatedRequest, res) => {
    const code = String(req.params.inviteCode).trim().toUpperCase();
    const row = queryOne<Parameters<typeof mapEventRow>[0]>(
      db,
      `SELECT e.*, o.name as organization_name
       FROM events e
       JOIN organizations o ON o.id = e.organization_id
       WHERE UPPER(e.invite_code) = ?`,
      code,
    );
    if (!row) {
      res.status(404).json({ error: 'No event found for that invite code.' });
      return;
    }

    const event = mapEventRow(row);
    const teamCount =
      queryOne<{ cnt: number }>(db, `SELECT COUNT(*) as cnt FROM teams WHERE event_id = ?`, event.id)
        ?.cnt ?? 0;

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
        teamCount,
      },
    });
  });

  router.post('/', requirePortalRole('ORGANIZER'), (req: AuthenticatedRequest, res) => {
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
    if (orgId) {
      const ownedOrg = queryOne<{ id: string }>(
        db,
        `SELECT id FROM organizations WHERE id = ? AND owner_user_id = ?`,
        orgId,
        userId,
      );
      if (!ownedOrg) {
        res.status(403).json({ error: 'You do not own the selected organization workspace.' });
        return;
      }
    } else {
      const existingOrg = queryOne<{ id: string }>(
        db,
        `SELECT id FROM organizations WHERE owner_user_id = ? ORDER BY created_at ASC LIMIT 1`,
        userId,
      );
      if (existingOrg && !d.organizationName) {
        orgId = existingOrg.id;
      } else {
        const label = d.organizationName ?? `${req.user!.displayName}'s Workspace`;
        const slugBase = label
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/(^-|-$)/g, '')
          .slice(0, 40);
        orgId = `org_${crypto.randomUUID()}`;
        db.prepare(
          `INSERT INTO organizations (id, name, slug, type, owner_user_id, created_at)
           VALUES (?, ?, ?, 'CLUB', ?, ?)`,
        ).run(orgId, label, `${slugBase || 'org'}-${crypto.randomBytes(3).toString('hex')}`, userId, now);
      }
    }

    runInTransaction(db, () => {
      db.prepare(
        `INSERT INTO events (
          id, organization_id, owner_user_id, template_id, name, subtitle, tagline, description,
          category, mode, venue, starts_at, ends_at, registration_deadline, status, visibility,
          invite_code, theme_color, logo_url, banner_url, cover_url, poster_url, gallery_json,
          offline_mode_active, config_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      ).run(
        eventId,
        orgId!,
        userId,
        d.templateId,
        d.name,
        d.subtitle ?? null,
        d.tagline ?? null,
        d.description,
        d.category,
        d.mode,
        d.venue ?? null,
        d.startsAt,
        d.endsAt ?? null,
        d.registrationDeadline ?? null,
        initialStatus,
        d.visibility,
        inviteCode,
        d.themeColor,
        d.logoUrl ?? null,
        d.bannerUrl ?? null,
        d.coverUrl ?? null,
        d.posterUrl ?? null,
        JSON.stringify(d.galleryImages ?? []),
        JSON.stringify(d.config),
        now,
        now,
      );

      bindEventMediaAssets(
        db,
        userId,
        eventId,
        [d.logoUrl, d.bannerUrl, d.coverUrl, d.posterUrl],
        (d.galleryImages ?? []).map((g) => g.id),
      );

      db.prepare(
        `INSERT INTO event_members (id, event_id, user_id, role, permissions_json, joined_at)
         VALUES (?, ?, ?, 'EVENT_ORGANIZER', '{}', ?)`,
      ).run(`em_${crypto.randomUUID()}`, eventId, userId, now);

      logEventActivity(
        db,
        eventId,
        userId,
        'EVENT_ORGANIZER',
        'EVENT_CREATED',
        `Created event "${d.name}" (${initialStatus}).`,
      );

      if (d.preloadTemplatePack && d.templateId === 'electronic-auction-iete') {
        insertElectronicAuction40Pack(db, {
          eventId,
          ownerUserId: userId,
          mediaDir,
          useFixedQuestionIds: false,
          includeRecoveryPool: true,
        });
      }
    });

    const access = getEventAccess(db, eventId, req.user);
    res.status(201).json({ event: access!.event });
  });

  router.get('/:eventId', (req: AuthenticatedRequest, res) => {
    const access = getEventAccess(db, String(req.params.eventId), req.user);
    if (!access) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }
    if (!access.canView) {
      res.status(403).json({ error: 'You do not have access to this private event.' });
      return;
    }

    const teamCount =
      queryOne<{ cnt: number }>(
        db,
        `SELECT COUNT(*) as cnt FROM teams WHERE event_id = ?`,
        access.event.id,
      )?.cnt ?? 0;

    res.json({
      event: access.event,
      myRole: access.role,
      myPermissions: access.permissions,
      teamCount,
    });
  });

  router.patch('/:eventId', requirePortalRole('ORGANIZER'), (req: AuthenticatedRequest, res) => {
    const access = getEventAccess(db, String(req.params.eventId), req.user);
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

    db.prepare(
      `UPDATE events
       SET name = ?, subtitle = ?, tagline = ?, description = ?, category = ?, mode = ?, venue = ?,
           starts_at = ?, ends_at = ?, registration_deadline = ?, visibility = ?, theme_color = ?,
           logo_url = ?, banner_url = ?, cover_url = ?, poster_url = ?, gallery_json = ?,
           config_json = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      d.name ?? e.name,
      d.subtitle !== undefined ? d.subtitle : e.subtitle,
      d.tagline !== undefined ? d.tagline : e.tagline,
      d.description ?? e.description,
      d.category ?? e.category,
      d.mode ?? e.mode,
      d.venue !== undefined ? d.venue : e.venue,
      d.startsAt ?? e.startsAt,
      d.endsAt !== undefined ? d.endsAt : e.endsAt,
      d.registrationDeadline !== undefined ? d.registrationDeadline : e.registrationDeadline,
      d.visibility ?? e.visibility,
      d.themeColor ?? e.themeColor,
      d.logoUrl !== undefined ? d.logoUrl : e.logoUrl,
      d.bannerUrl !== undefined ? d.bannerUrl : e.bannerUrl,
      d.coverUrl !== undefined ? d.coverUrl : (e.coverUrl ?? null),
      d.posterUrl !== undefined ? d.posterUrl : (e.posterUrl ?? null),
      d.galleryImages !== undefined
        ? JSON.stringify(d.galleryImages)
        : JSON.stringify(e.galleryImages ?? []),
      JSON.stringify(d.config ?? e.config),
      now,
      e.id,
    );

    bindEventMediaAssets(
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

    logEventActivity(
      db,
      e.id,
      req.user!.id,
      access.role ?? 'EVENT_ORGANIZER',
      'EVENT_UPDATED',
      `Updated configuration for "${d.name ?? e.name}".`,
    );

    const updated = getEventAccess(db, e.id, req.user);
    res.json({ event: updated!.event });
  });

  router.patch('/:eventId/status', requirePortalRole('ORGANIZER'), (req: AuthenticatedRequest, res) => {
    const access = getEventAccess(db, String(req.params.eventId), req.user);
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

    if (
      (access.event.status === 'COMPLETED' || access.event.status === 'CANCELLED') &&
      parsed.data.status === 'LIVE'
    ) {
      res.status(400).json({
        error: `Cannot transition a ${access.event.status} event back to LIVE.`,
      });
      return;
    }

    const now = new Date().toISOString();
    db.prepare(`UPDATE events SET status = ?, updated_at = ? WHERE id = ?`).run(
      parsed.data.status,
      now,
      access.event.id,
    );

    logEventActivity(
      db,
      access.event.id,
      req.user!.id,
      access.role ?? 'EVENT_ORGANIZER',
      'STATUS_CHANGED',
      `Event status changed to ${parsed.data.status}.`,
    );

    res.json({ status: parsed.data.status });
  });

  router.delete('/:eventId', requirePortalRole('ORGANIZER'), (req: AuthenticatedRequest, res) => {
    const access = getEventAccess(db, String(req.params.eventId), req.user);
    if (!access) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }
    if (!access.hasPermission('event:delete')) {
      res.status(403).json({ error: 'Only the owning organizer can delete this event.' });
      return;
    }

    db.prepare(`DELETE FROM events WHERE id = ?`).run(access.event.id);
    res.json({ ok: true, deletedEventId: access.event.id });
  });

  return router;
}
