import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { COLLECTIONS, type FirestoreDb } from '../db/firestoreTypes.js';
import { asyncHandler, requirePortalRole, type AuthenticatedRequest } from '../middleware/auth.js';

const createOrgSchema = z.object({
  name: z.string().trim().min(2).max(100),
  type: z.enum(['COLLEGE', 'UNIVERSITY', 'CLUB', 'COMPANY', 'INDIVIDUAL', 'ASSOCIATION']),
  description: z.string().trim().max(500).optional(),
});

export function createOrganizationsRouter(db: FirestoreDb) {
  const router = Router();

  router.get(
    '/',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const snap = await db
        .collection(COLLECTIONS.organizations)
        .where('ownerUserId', '==', req.user!.id)
        .get();

      const orgs = snap.docs
        .map((d) => {
          const row = d.data()!;
          return {
            id: String(row.id ?? d.id),
            name: String(row.name ?? ''),
            slug: String(row.slug ?? ''),
            type: row.type,
            ownerUserId: String(row.ownerUserId ?? ''),
            logoUrl: (row.logoUrl ?? null) as string | null,
            description: (row.description ?? null) as string | null,
            createdAt: String(row.createdAt ?? ''),
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      res.json({ organizations: orgs });
    }),
  );

  router.post(
    '/',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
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

      const orgDoc = {
        id,
        name: parsed.data.name,
        slug,
        type: parsed.data.type,
        ownerUserId: req.user!.id,
        logoUrl: null,
        description: parsed.data.description ?? null,
        createdAt: now,
      };

      await db.collection(COLLECTIONS.organizations).doc(id).set(orgDoc);
      res.status(201).json({ organization: orgDoc });
    }),
  );

  return router;
}
