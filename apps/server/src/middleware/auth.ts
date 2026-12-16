import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { AccountStatus, PlatformRole, User } from '@auction-hub/shared';
import { verifyToken } from '../auth/crypto.js';
import { COLLECTIONS, type FirestoreDb } from '../db/firestoreTypes.js';

export interface AuthenticatedRequest extends Request {
  user?: User;
}

export interface UserDoc {
  id: string;
  email: string;
  emailLower?: string;
  passwordHash?: string;
  firebaseUid?: string | null;
  displayName: string;
  avatarUrl?: string | null;
  platformRole: string;
  status: AccountStatus;
  preferredTheme: 'dark' | 'light';
  reducedMotion: boolean;
  createdAt: string;
  updatedAt: string;
}

export function normalizePlatformRole(raw: string): PlatformRole {
  if (raw === 'CREATOR' || raw === 'PLATFORM_OWNER') return 'CREATOR';
  if (raw === 'ORGANIZER') return 'ORGANIZER';
  return 'USER';
}

export function mapUserDoc(doc: Record<string, unknown>, idFallback?: string): User {
  return {
    id: String(doc.id ?? idFallback ?? ''),
    email: String(doc.email ?? ''),
    displayName: String(doc.displayName ?? doc.display_name ?? ''),
    avatarUrl: (doc.avatarUrl ?? doc.avatar_url ?? null) as string | null,
    platformRole: normalizePlatformRole(String(doc.platformRole ?? doc.platform_role ?? 'USER')),
    status: (doc.status ?? 'ACTIVE') as AccountStatus,
    preferredTheme: ((doc.preferredTheme ?? doc.preferred_theme ?? 'dark') as 'dark' | 'light'),
    reducedMotion: Boolean(doc.reducedMotion ?? doc.reduced_motion ?? false),
    createdAt: String(doc.createdAt ?? doc.created_at ?? ''),
    updatedAt: String(doc.updatedAt ?? doc.updated_at ?? ''),
  };
}

// Keep alias for compatibility where tests/modules import mapUserRow
export const mapUserRow = mapUserDoc;

export function asyncHandler(
  fn: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void> | void,
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req as AuthenticatedRequest, res, next)).catch(next);
  };
}

export function attachUser(db: FirestoreDb, jwtSecret: string) {
  return (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    if (!token) {
      next();
      return;
    }

    const payload = verifyToken(token, jwtSecret);
    if (!payload) {
      next();
      return;
    }

    db.collection(COLLECTIONS.users)
      .doc(payload.sub)
      .get()
      .then((snap) => {
        if (snap.exists && snap.data()) {
          req.user = mapUserDoc(snap.data()!, snap.id);
        }
        next();
      })
      .catch(next);
  };
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.user.status === 'SUSPENDED') {
    res.status(403).json({ error: 'Your account has been suspended. Contact a Creator administrator.' });
    return;
  }
  next();
}

export function requirePortalRole(...allowedRoles: PlatformRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (req.user.status === 'SUSPENDED') {
      res.status(403).json({ error: 'Your account has been suspended.' });
      return;
    }
    if (!allowedRoles.includes(req.user.platformRole)) {
      res.status(403).json({
        error: `Forbidden: requires ${allowedRoles.join(' or ')} portal access.`,
      });
      return;
    }
    next();
  };
}

export function createRateLimiter(options: { windowMs: number; maxRequests: number }) {
  const buckets = new Map<string, { count: number; resetAt: number }>();

  return (req: Request, res: Response, next: NextFunction) => {
    const key = `${req.ip ?? 'local'}:${req.path}`;
    const now = Date.now();
    const existing = buckets.get(key);

    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }

    if (existing.count >= options.maxRequests) {
      res.status(429).json({ error: 'Too many requests. Please slow down and try again shortly.' });
      return;
    }

    existing.count += 1;
    next();
  };
}
