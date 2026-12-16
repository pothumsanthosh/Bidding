import { afterEach, describe, expect, it } from 'vitest';
import { resolveServerConfig } from '../config.js';
import { createDatabase } from '../db/schema.js';
import { seedInitialData } from '../db/seed.js';

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;

afterEach(() => {
  process.env.NODE_ENV = ORIGINAL_NODE_ENV;
});

describe('Production Security Configuration & Demo Seed Guards', () => {
  it('fails safely in production when JWT_SECRET is missing, short, or a placeholder', () => {
    expect(() => resolveServerConfig({ NODE_ENV: 'production' })).toThrow(/JWT_SECRET.*required/i);
    expect(() =>
      resolveServerConfig({ NODE_ENV: 'production', JWT_SECRET: 'too-short-secret' }),
    ).toThrow(/at least 32 characters/i);
    expect(() =>
      resolveServerConfig({
        NODE_ENV: 'production',
        JWT_SECRET: 'auction-hub-dev-secret-change-in-prod',
      }),
    ).toThrow(/placeholder|example secret/i);
  });

  it('disables demo seeding in production even when SEED_DEMO_DATA=true', () => {
    const cfg = resolveServerConfig({
      NODE_ENV: 'production',
      JWT_SECRET: 'a-very-strong-random-production-secret-key-9876543210',
      SEED_DEMO_DATA: 'true',
    });

    expect(cfg.isProduction).toBe(true);
    expect(cfg.seedDemoData).toBe(false);
    expect(cfg.usedEphemeralJwtSecret).toBe(false);
  });

  it('uses an ephemeral JWT secret and enables demo seeding in development when unset', () => {
    const cfg = resolveServerConfig({ NODE_ENV: 'development' });

    expect(cfg.isProduction).toBe(false);
    expect(cfg.usedEphemeralJwtSecret).toBe(true);
    expect(cfg.jwtSecret.length).toBeGreaterThanOrEqual(64);
    expect(cfg.jwtSecret).not.toBe('auction-hub-dev-secret-change-in-prod');
    expect(cfg.seedDemoData).toBe(true);
  });

  it('never inserts demo credentials in production and supports explicit bootstrap creator', () => {
    process.env.NODE_ENV = 'production';
    const db = createDatabase(':memory:');

    seedInitialData(db, undefined, {
      includeDemoData: true,
      bootstrapCreator: {
        email: 'owner-prod@college.edu',
        password: 'StrongProdPassword!2026',
        displayName: 'Production Owner',
      },
    });

    const users = db
      .prepare(`SELECT email, platform_role FROM users`)
      .all() as Array<{ email: string; platform_role: string }>;

    expect(users).toEqual([{ email: 'owner-prod@college.edu', platform_role: 'CREATOR' }]);

    const settings = db
      .prepare(`SELECT id FROM platform_settings WHERE id = 'default'`)
      .get() as { id: string } | undefined;
    expect(settings?.id).toBe('default');

    db.close();
  });
});
