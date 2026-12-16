import type { NextFunction, Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { AccountStatus, PlatformRole, User } from '@auction-hub/shared';
import { verifyToken } from '../auth/crypto.js';

export interface AuthenticatedRequest extends Request {
  user?: User;
}

interface DbUserRow {
  id: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
  platform_role: string;
  status: AccountStatus;
  preferred_theme: 'dark' | 'light';
  reduced_motion: number;
  created_at: string;
  updated_at: string;
}

function normalizePlatformRole(raw: string): PlatformRole {
  if (raw === 'CREATOR' || raw === 'PLATFORM_OWNER') return 'CREATOR';
  if (raw === 'ORGANIZER') return 'ORGANIZER';
  return 'USER';
}

export function mapUserRow(row: DbUserRow): User {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    platformRole: normalizePlatformRole(row.platform_role),
    status: row.status,
    preferredTheme: row.preferred_theme,
    reducedMotion: Boolean(row.reduced_motion),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function attachUser(db: DatabaseSync, jwtSecret: string) {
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

    const row = db
      .prepare(
        `SELECT id, email, display_name, avatar_url, platform_role, status, preferred_theme, reduced_motion, created_at, updated_at
         FROM users WHERE id = ?`,
      )
      .get(payload.sub) as DbUserRow | undefined;

    if (row) {
      req.user = mapUserRow(row);
    }
    next();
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
