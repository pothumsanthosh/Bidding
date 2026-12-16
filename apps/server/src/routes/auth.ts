import crypto from 'node:crypto';
import { Router } from 'express';
import { loginSchema, signupSchema } from '@auction-hub/shared';
import { z } from 'zod';
import { hashPassword, signToken, verifyPassword } from '../auth/crypto.js';
import type { FirebaseCustomTokenCreator, FirebaseTokenVerifier } from '../auth/firebaseAdmin.js';
import { COLLECTIONS, encodeLockPart, type FirestoreDb } from '../db/firestoreTypes.js';
import {
  asyncHandler,
  createRateLimiter,
  mapUserDoc,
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

function buildDefaultOrganizationDoc(input: {
  userId: string;
  displayName: string;
  organizationName?: string;
  organizationType?: string;
  now: string;
}) {
  const orgLabel = input.organizationName ?? `${input.displayName}'s Workspace`;
  const slugBase = orgLabel
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 40);
  const slug = `${slugBase || 'org'}-${crypto.randomBytes(3).toString('hex')}`;
  const id = `org_${crypto.randomUUID()}`;
  return {
    id,
    name: orgLabel,
    slug,
    type: input.organizationType ?? 'INDIVIDUAL',
    ownerUserId: input.userId,
    logoUrl: null,
    description: null,
    createdAt: input.now,
  };
}

async function findUserByEmail(db: FirestoreDb, normalizedEmail: string) {
  const byLower = await db
    .collection(COLLECTIONS.users)
    .where('emailLower', '==', normalizedEmail)
    .limit(1)
    .get();
  if (!byLower.empty && byLower.docs[0]?.data()) {
    return { id: byLower.docs[0].id, data: byLower.docs[0].data()! };
  }
  const byExact = await db
    .collection(COLLECTIONS.users)
    .where('email', '==', normalizedEmail)
    .limit(1)
    .get();
  if (!byExact.empty && byExact.docs[0]?.data()) {
    return { id: byExact.docs[0].id, data: byExact.docs[0].data()! };
  }
  return null;
}

export function createAuthRouter(
  db: FirestoreDb,
  jwtSecret: string,
  verifyFirebaseToken?: FirebaseTokenVerifier,
  createCustomToken?: FirebaseCustomTokenCreator,
) {
  const router = Router();
  const authLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 30 });

  router.post(
    '/signup',
    authLimiter,
    asyncHandler(async (req, res) => {
      const settingsSnap = await db.collection(COLLECTIONS.platformSettings).doc('default').get();
      if (settingsSnap.exists && settingsSnap.data()?.allowPublicSignup === false) {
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

      const normalizedEmail = email.trim().toLowerCase();
      const existing = await findUserByEmail(db, normalizedEmail);
      if (existing) {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
      }

      const userId = `usr_${crypto.randomUUID()}`;
      const now = new Date().toISOString();
      const passwordHash = hashPassword(password);

      const emailLockRef = db
        .collection(COLLECTIONS.uniqueLocks)
        .doc(`user_email_${encodeLockPart(normalizedEmail)}`);
      const userDoc: Record<string, unknown> = {
        id: userId,
        email: normalizedEmail,
        emailLower: normalizedEmail,
        passwordHash,
        firebaseUid: null,
        displayName,
        avatarUrl: null,
        platformRole: portalRole,
        status: 'ACTIVE',
        preferredTheme: 'dark',
        reducedMotion: false,
        createdAt: now,
        updatedAt: now,
      };

      try {
        await db.runTransaction(async (tx) => {
          const lockSnap = await tx.get(emailLockRef);
          if (lockSnap.exists) {
            throw new Error('EMAIL_EXISTS');
          }
          tx.set(emailLockRef, { userId, email: normalizedEmail, createdAt: now });
          tx.set(db.collection(COLLECTIONS.users).doc(userId), userDoc);
          if (portalRole === 'ORGANIZER' || organizationName) {
            const orgDoc = buildDefaultOrganizationDoc({
              userId,
              displayName,
              organizationName,
              organizationType,
              now,
            });
            tx.set(db.collection(COLLECTIONS.organizations).doc(orgDoc.id), orgDoc);
          }
        });
      } catch (err) {
        if (err instanceof Error && err.message === 'EMAIL_EXISTS') {
          res.status(409).json({ error: 'An account with this email already exists.' });
          return;
        }
        throw err;
      }

      const user = mapUserDoc(userDoc, userId);
      const token = signToken(
        { sub: user.id, email: user.email, platformRole: user.platformRole },
        jwtSecret,
      );
      const firebaseCustomToken = createCustomToken
        ? await createCustomToken(user.id, { platformRole: user.platformRole })
        : null;

      res.status(201).json({
        token,
        user,
        ...(firebaseCustomToken ? { firebaseCustomToken } : {}),
      });
    }),
  );

  router.post(
    '/login',
    authLimiter,
    asyncHandler(async (req, res) => {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Valid email and password are required.' });
        return;
      }

      const normalizedEmail = parsed.data.email.trim().toLowerCase();
      const found = await findUserByEmail(db, normalizedEmail);
      const row = found?.data;
      const storedHash = String(row?.passwordHash ?? row?.password_hash ?? '');

      if (!row || !storedHash || !verifyPassword(parsed.data.password, storedHash)) {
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

      const user = mapUserDoc(row, found!.id);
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
      const firebaseUid = String(row.firebaseUid ?? row.firebase_uid ?? '') || user.id;
      const firebaseCustomToken = createCustomToken
        ? await createCustomToken(firebaseUid, {
            platformRole: user.platformRole,
            appUserId: user.id,
          })
        : null;

      res.json({
        token,
        user,
        ...(firebaseCustomToken ? { firebaseCustomToken } : {}),
      });
    }),
  );

  router.post(
    '/firebase',
    authLimiter,
    asyncHandler(async (req, res) => {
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

      let userRecord: { id: string; data: Record<string, unknown> } | null = null;
      const byUidSnap = await db
        .collection(COLLECTIONS.users)
        .where('firebaseUid', '==', claims.uid)
        .limit(1)
        .get();
      if (!byUidSnap.empty && byUidSnap.docs[0]?.data()) {
        userRecord = { id: byUidSnap.docs[0].id, data: byUidSnap.docs[0].data()! };
      }

      if (!userRecord) {
        const byEmail = await findUserByEmail(db, normalizedEmail);
        if (byEmail) {
          const role = String(byEmail.data.platformRole ?? byEmail.data.platform_role ?? 'USER');
          const existingFbUid = (byEmail.data.firebaseUid ?? byEmail.data.firebase_uid ?? null) as string | null;
          if (role === 'CREATOR' && existingFbUid !== claims.uid) {
            res.status(403).json({
              error: 'Creator account must be linked using the backend Creator initializer.',
            });
            return;
          }
          if (existingFbUid && existingFbUid !== claims.uid) {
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
          await db.collection(COLLECTIONS.users).doc(byEmail.id).update({
            firebaseUid: claims.uid,
            updatedAt: now,
          });
          const refreshed = await db.collection(COLLECTIONS.users).doc(byEmail.id).get();
          if (refreshed.exists && refreshed.data()) {
            userRecord = { id: refreshed.id, data: refreshed.data()! };
          }
        } else {
          const settingsSnap = await db.collection(COLLECTIONS.platformSettings).doc('default').get();
          if (settingsSnap.exists && settingsSnap.data()?.allowPublicSignup === false) {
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
          const unreachableHash = hashPassword(crypto.randomBytes(32).toString('hex'));

          const newUserDoc: Record<string, unknown> = {
            id: newUserId,
            email: normalizedEmail,
            emailLower: normalizedEmail,
            passwordHash: unreachableHash,
            firebaseUid: claims.uid,
            displayName,
            avatarUrl: claims.picture ?? null,
            platformRole: requestedRole,
            status: 'ACTIVE',
            preferredTheme: 'dark',
            reducedMotion: false,
            createdAt: now,
            updatedAt: now,
          };

          const emailLockRef = db
            .collection(COLLECTIONS.uniqueLocks)
            .doc(`user_email_${encodeLockPart(normalizedEmail)}`);
          await db.runTransaction(async (tx) => {
            const lockSnap = await tx.get(emailLockRef);
            if (!lockSnap.exists) {
              tx.set(emailLockRef, { userId: newUserId, email: normalizedEmail, createdAt: now });
            }
            tx.set(db.collection(COLLECTIONS.users).doc(newUserId), newUserDoc);
            if (requestedRole === 'ORGANIZER' || parsed.data.organizationName) {
              const orgDoc = buildDefaultOrganizationDoc({
                userId: newUserId,
                displayName,
                organizationName: parsed.data.organizationName,
                organizationType: parsed.data.organizationType,
                now,
              });
              tx.set(db.collection(COLLECTIONS.organizations).doc(orgDoc.id), orgDoc);
            }
          });

          userRecord = { id: newUserId, data: newUserDoc };
        }
      }

      if (!userRecord) {
        res.status(500).json({ error: 'Unable to load authenticated user profile.' });
        return;
      }

      if (userRecord.data.status === 'SUSPENDED') {
        res.status(403).json({ error: 'Account is suspended. Please contact a Creator administrator.' });
        return;
      }

      const user = mapUserDoc(userRecord.data, userRecord.id);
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
    }),
  );

  router.get(
    '/me',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const orgSnap = await db
        .collection(COLLECTIONS.organizations)
        .where('ownerUserId', '==', req.user!.id)
        .get();

      const orgs = orgSnap.docs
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

      res.json({ user: req.user, organizations: orgs });
    }),
  );

  router.patch(
    '/profile',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const parsed = updateProfileSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid profile update.' });
        return;
      }

      const data = parsed.data;
      const now = new Date().toISOString();
      const userRef = db.collection(COLLECTIONS.users).doc(req.user!.id);
      const snap = await userRef.get();
      if (!snap.exists || !snap.data()) {
        res.status(404).json({ error: 'User profile not found.' });
        return;
      }

      const current = snap.data()!;
      const currentHash = String(current.passwordHash ?? current.password_hash ?? '');
      let nextPasswordHash = currentHash;
      if (data.newPassword) {
        if (!data.currentPassword || !verifyPassword(data.currentPassword, currentHash)) {
          res.status(400).json({ error: 'Current password is incorrect.' });
          return;
        }
        nextPasswordHash = hashPassword(data.newPassword);
      }

      await userRef.update({
        displayName: data.displayName ?? current.displayName,
        avatarUrl: data.avatarUrl !== undefined ? data.avatarUrl : (current.avatarUrl ?? null),
        preferredTheme: data.preferredTheme ?? current.preferredTheme ?? 'dark',
        reducedMotion:
          data.reducedMotion !== undefined ? data.reducedMotion : Boolean(current.reducedMotion),
        passwordHash: nextPasswordHash,
        updatedAt: now,
      });

      const updated = await userRef.get();
      res.json({ user: mapUserDoc(updated.data()!, updated.id) });
    }),
  );

  return router;
}
