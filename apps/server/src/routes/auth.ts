import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { loginSchema, signupSchema } from '@auction-hub/shared';
import { z } from 'zod';
import { hashPassword, signToken, verifyPassword } from '../auth/crypto.js';
import type { FirebaseTokenVerifier } from '../auth/firebaseAdmin.js';
import { queryOne, runInTransaction } from '../db/schema.js';
import {
  createRateLimiter,
  mapUserRow,
  requireAuth,
  type AuthenticatedRequest,
} from '../middleware/auth.js';

const updateProfileSchema = z.object({
  displayName: z.string().trim().min(2).max(60).optional(),
  avatarUrl: z.string().trim().max(500).nullable().optional(),
  preferredTheme: z.enum(['dark', 'light']).optional(),
  reducedMotion: z.boolean().optional(),
  currentPassword: z.string().min(1).optional(),
  newPassword: z.string().min(8).optional(),
});

const firebaseAuthSchema = z.object({
  idToken: z.string().trim().min(10),
  expectedPortal: z.enum(['CREATOR', 'ORGANIZER', 'USER']).optional(),
  portalRole: z.enum(['CREATOR', 'ORGANIZER', 'USER']).optional(),
  displayName: z.string().trim().min(2).max(60).optional(),
  organizationName: z.string().trim().min(2).max(80).optional(),
  organizationType: z
    .enum(['INDIVIDUAL', 'COLLEGE', 'UNIVERSITY', 'CLUB', 'ASSOCIATION', 'COMPANY'])
    .optional(),
});

function createDefaultWorkspaceForUser(
  db: DatabaseSync,
  input: {
    userId: string;
    displayName: string;
    organizationName?: string;
    organizationType?: string;
    now: string;
  },
) {
  const orgLabel = input.organizationName ?? `${input.displayName}'s Workspace`;
  const slugBase = orgLabel
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 40);
  const slug = `${slugBase || 'org'}-${crypto.randomBytes(3).toString('hex')}`;

  db.prepare(
    `INSERT INTO organizations (id, name, slug, type, owner_user_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    `org_${crypto.randomUUID()}`,
    orgLabel,
    slug,
    input.organizationType ?? 'INDIVIDUAL',
    input.userId,
    input.now,
  );
}

export function createAuthRouter(
  db: DatabaseSync,
  jwtSecret: string,
  verifyFirebaseToken?: FirebaseTokenVerifier,
) {
  const router = Router();
  const authLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 30 });

  router.post('/signup', authLimiter, (req, res) => {
    const settings = db
      .prepare(`SELECT allow_public_signup FROM platform_settings WHERE id = 'default'`)
      .get() as { allow_public_signup: number } | undefined;
    if (settings && !settings.allow_public_signup) {
      res.status(403).json({ error: 'Public registration is currently disabled by the platform owner.' });
      return;
    }

    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid signup input.' });
      return;
    }

    const { email, password, displayName, portalRole, organizationName, organizationType } =
      parsed.data;

    if (portalRole === 'CREATOR') {
      res.status(403).json({
        error: 'The Creator (Platform Owner) account is restricted and cannot be self-registered.',
      });
      return;
    }

    const normalizedEmail = email.toLowerCase();

    const existing = db.prepare(`SELECT id FROM users WHERE email = ?`).get(normalizedEmail);
    if (existing) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    const userId = `usr_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    runInTransaction(db, () => {
      db.prepare(
        `INSERT INTO users (id, email, password_hash, display_name, platform_role, status, preferred_theme, reduced_motion, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'ACTIVE', 'dark', 0, ?, ?)`,
      ).run(userId, normalizedEmail, hashPassword(password), displayName, portalRole, now, now);

      if (portalRole === 'ORGANIZER' || organizationName) {
        createDefaultWorkspaceForUser(db, {
          userId,
          displayName,
          organizationName,
          organizationType,
          now,
        });
      }
    });

    const userRow = queryOne<Parameters<typeof mapUserRow>[0]>(
      db,
      `SELECT * FROM users WHERE id = ?`,
      userId,
    )!;
    const user = mapUserRow(userRow);
    const token = signToken(
      { sub: user.id, email: user.email, platformRole: user.platformRole },
      jwtSecret,
    );

    res.status(201).json({ token, user });
  });

  router.post('/login', authLimiter, (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid email and password are required.' });
      return;
    }

    const normalizedEmail = parsed.data.email.toLowerCase();
    const row = db.prepare(`SELECT * FROM users WHERE email = ?`).get(normalizedEmail) as
      | (Parameters<typeof mapUserRow>[0] & { password_hash: string })
      | undefined;

    if (!row || !verifyPassword(parsed.data.password, row.password_hash)) {
      console.warn('[AUCTION HUB][auth/login] rejected invalid credentials', {
        expectedPortal: parsed.data.expectedPortal ?? 'ANY',
        hasUserRow: Boolean(row),
      });
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    if (row.status === 'SUSPENDED') {
      res.status(403).json({ error: 'Account is suspended. Please contact a Creator administrator.' });
      return;
    }

    const user = mapUserRow(row);
    if (parsed.data.expectedPortal && user.platformRole !== parsed.data.expectedPortal) {
      res.status(403).json({
        error: `This account is registered for the ${user.platformRole} portal. Please sign in via the ${user.platformRole} portal.`,
      });
      return;
    }

    const token = signToken(
      { sub: user.id, email: user.email, platformRole: user.platformRole },
      jwtSecret,
    );

    res.json({ token, user });
  });

  router.post('/firebase', authLimiter, async (req, res) => {
    if (!verifyFirebaseToken) {
      res.status(503).json({ error: 'Firebase Authentication is not configured on this server.' });
      return;
    }

    const parsed = firebaseAuthSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Valid Firebase ID token is required.' });
      return;
    }

    let claims;
    try {
      claims = await verifyFirebaseToken(parsed.data.idToken);
    } catch (err) {
      console.warn('[AUCTION HUB][auth/firebase] Firebase ID token verification failed', {
        expectedPortal: parsed.data.expectedPortal ?? 'ANY',
        reason: err instanceof Error ? err.message : 'unknown',
      });
      res.status(401).json({ error: 'Invalid or expired Firebase authentication token.' });
      return;
    }

    const normalizedEmail = claims.email.trim().toLowerCase();
    const now = new Date().toISOString();

    type UserDbRow = Parameters<typeof mapUserRow>[0] & { firebase_uid?: string | null };
    let row = queryOne<UserDbRow>(db, `SELECT * FROM users WHERE firebase_uid = ?`, claims.uid);

    if (!row) {
      const byEmail = queryOne<UserDbRow>(db, `SELECT * FROM users WHERE LOWER(email) = ?`, normalizedEmail);
      if (byEmail) {
        if (byEmail.platform_role === 'CREATOR' && byEmail.firebase_uid !== claims.uid) {
          res.status(403).json({
            error: 'Creator account must be linked using the backend Creator initializer.',
          });
          return;
        }
        if (byEmail.firebase_uid && byEmail.firebase_uid !== claims.uid) {
          res.status(409).json({
            error: 'This email is already linked to a different Firebase credential.',
          });
          return;
        }
        if (!claims.emailVerified) {
          res.status(403).json({
            error: 'Verify your email in Firebase before linking to an existing AUCTION HUB account.',
          });
          return;
        }
        db.prepare(`UPDATE users SET firebase_uid = ?, updated_at = ? WHERE id = ?`).run(
          claims.uid,
          now,
          byEmail.id,
        );
        row = queryOne<UserDbRow>(db, `SELECT * FROM users WHERE id = ?`, byEmail.id);
      } else {
        const settings = db
          .prepare(`SELECT allow_public_signup FROM platform_settings WHERE id = 'default'`)
          .get() as { allow_public_signup: number } | undefined;
        if (settings && !settings.allow_public_signup) {
          res.status(403).json({
            error: 'Public registration is currently disabled by the platform owner.',
          });
          return;
        }

        const requestedRole = parsed.data.portalRole ?? parsed.data.expectedPortal ?? 'USER';
        if (requestedRole === 'CREATOR') {
          res.status(403).json({
            error: 'The Creator (Platform Owner) account is restricted and cannot be self-registered.',
          });
          return;
        }

        const newUserId = `usr_${crypto.randomUUID()}`;
        const displayName =
          parsed.data.displayName || claims.displayName || normalizedEmail.split('@')[0] || 'Participant';
        // Store a non-loginable random scrypt hash so password auth remains closed unless configured
        const unreachableHash = hashPassword(crypto.randomBytes(32).toString('hex'));

        runInTransaction(db, () => {
          db.prepare(
            `INSERT INTO users (id, email, password_hash, firebase_uid, display_name, avatar_url, platform_role, status, preferred_theme, reduced_motion, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 'dark', 0, ?, ?)`,
          ).run(
            newUserId,
            normalizedEmail,
            unreachableHash,
            claims.uid,
            displayName,
            claims.picture ?? null,
            requestedRole,
            now,
            now,
          );

          if (requestedRole === 'ORGANIZER' || parsed.data.organizationName) {
            createDefaultWorkspaceForUser(db, {
              userId: newUserId,
              displayName,
              organizationName: parsed.data.organizationName,
              organizationType: parsed.data.organizationType,
              now,
            });
          }
        });

        row = queryOne<UserDbRow>(db, `SELECT * FROM users WHERE id = ?`, newUserId);
      }
    }

    if (!row) {
      res.status(500).json({ error: 'Unable to load authenticated user profile.' });
      return;
    }

    if (row.status === 'SUSPENDED') {
      res.status(403).json({ error: 'Account is suspended. Please contact a Creator administrator.' });
      return;
    }

    const user = mapUserRow(row);
    if (
      user.platformRole === 'CREATOR' &&
      claims.signInProvider &&
      claims.signInProvider !== 'password'
    ) {
      res.status(403).json({
        error:
          'Creator accounts cannot sign in with Google or third-party providers. Use email and password on /creator/login.',
      });
      return;
    }

    if (parsed.data.expectedPortal && user.platformRole !== parsed.data.expectedPortal) {
      res.status(403).json({
        error: `This account is registered for the ${user.platformRole} portal. Please sign in via the ${user.platformRole} portal.`,
      });
      return;
    }

    const token = signToken(
      { sub: user.id, email: user.email, platformRole: user.platformRole },
      jwtSecret,
    );
    res.json({ token, user });
  });

  router.get('/me', requireAuth, (req: AuthenticatedRequest, res) => {
    const orgs = db
      .prepare(
        `SELECT id, name, slug, type, owner_user_id as ownerUserId, logo_url as logoUrl, description, created_at as createdAt
         FROM organizations WHERE owner_user_id = ? ORDER BY created_at DESC`,
      )
      .all(req.user!.id);

    res.json({ user: req.user, organizations: orgs });
  });

  router.patch('/profile', requireAuth, (req: AuthenticatedRequest, res) => {
    const parsed = updateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid profile update.' });
      return;
    }

    const data = parsed.data;
    const now = new Date().toISOString();

    const currentRow = queryOne<Parameters<typeof mapUserRow>[0] & { password_hash: string }>(
      db,
      `SELECT * FROM users WHERE id = ?`,
      req.user!.id,
    )!;

    let nextPasswordHash = currentRow.password_hash;
    if (data.newPassword) {
      if (!data.currentPassword || !verifyPassword(data.currentPassword, currentRow.password_hash)) {
        res.status(400).json({ error: 'Current password is incorrect.' });
        return;
      }
      nextPasswordHash = hashPassword(data.newPassword);
    }

    db.prepare(
      `UPDATE users
       SET display_name = ?, avatar_url = ?, preferred_theme = ?, reduced_motion = ?, password_hash = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      data.displayName ?? currentRow.display_name,
      data.avatarUrl !== undefined ? data.avatarUrl : currentRow.avatar_url,
      data.preferredTheme ?? currentRow.preferred_theme,
      data.reducedMotion !== undefined ? (data.reducedMotion ? 1 : 0) : currentRow.reduced_motion,
      nextPasswordHash,
      now,
      req.user!.id,
    );

    const updated = queryOne<Parameters<typeof mapUserRow>[0]>(
      db,
      `SELECT * FROM users WHERE id = ?`,
      req.user!.id,
    )!;
    res.json({ user: mapUserRow(updated) });
  });

  return router;
}
