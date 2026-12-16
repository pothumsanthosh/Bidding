import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { queryAll } from '../db/schema.js';
import { requirePortalRole, type AuthenticatedRequest } from '../middleware/auth.js';

const createOrgSchema = z.object({
  name: z.string().trim().min(2).max(100),
  type: z.enum(['COLLEGE', 'UNIVERSITY', 'CLUB', 'COMPANY', 'INDIVIDUAL', 'ASSOCIATION']),
  description: z.string().trim().max(500).optional(),
});

export function createOrganizationsRouter(db: DatabaseSync) {
  const router = Router();

  router.get('/', requirePortalRole('ORGANIZER'), (req: AuthenticatedRequest, res) => {
    const orgs = queryAll(
      db,
      `SELECT id, name, slug, type, owner_user_id as ownerUserId, logo_url as logoUrl, description, created_at as createdAt
       FROM organizations WHERE owner_user_id = ? ORDER BY created_at DESC`,
      req.user!.id,
    );
    res.json({ organizations: orgs });
  });

  router.post('/', requirePortalRole('ORGANIZER'), (req: AuthenticatedRequest, res) => {
    const parsed = createOrgSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid organization details.' });
      return;
    }

    const id = `org_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    const slugBase = parsed.data.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '')
      .slice(0, 40);
    const slug = `${slugBase || 'org'}-${crypto.randomBytes(3).toString('hex')}`;

    db.prepare(
      `INSERT INTO organizations (id, name, slug, type, owner_user_id, description, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, parsed.data.name, slug, parsed.data.type, req.user!.id, parsed.data.description ?? null, now);

    res.status(201).json({
      organization: {
        id,
        name: parsed.data.name,
        slug,
        type: parsed.data.type,
        ownerUserId: req.user!.id,
        logoUrl: null,
        description: parsed.data.description ?? null,
        createdAt: now,
      },
    });
  });

  return router;
}
