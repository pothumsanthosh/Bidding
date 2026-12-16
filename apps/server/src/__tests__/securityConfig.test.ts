import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { parseTrustProxy, resolveServerConfig } from '../config.js';
import { COLLECTIONS } from '../db/firestoreTypes.js';
import { createMemoryFirestore, type MemoryFirestore } from '../db/memoryFirestore.js';
import { seedInitialData } from '../db/seed.js';

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;
const dbs: MemoryFirestore[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  process.env.NODE_ENV = ORIGINAL_NODE_ENV;
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  dbs.splice(0);
});

describe('Production Security Configuration, Trust Proxy & Demo Seed Guards', () => {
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
    expect(cfg.trustProxy).toBe(1);
  });

  it('parses TRUST_PROXY securely and rejects blind trust (TRUST_PROXY=true)', () => {
    expect(parseTrustProxy(undefined, false)).toBe(false);
    expect(parseTrustProxy(undefined, true)).toBe(1);
    expect(parseTrustProxy('2', true)).toBe(2);
    expect(parseTrustProxy('false', true)).toBe(false);
    expect(parseTrustProxy('loopback, 10.0.0.0/8', true)).toEqual(['loopback', '10.0.0.0/8']);
    expect(() => parseTrustProxy('true', true)).toThrow(/TRUST_PROXY=true/i);
    expect(() => parseTrustProxy('99', true)).toThrow(/hop count/i);
  });

  it('uses an ephemeral JWT secret and enables demo seeding in development when unset', () => {
    const cfg = resolveServerConfig({ NODE_ENV: 'development' });

    expect(cfg.isProduction).toBe(false);
    expect(cfg.usedEphemeralJwtSecret).toBe(true);
    expect(cfg.jwtSecret.length).toBeGreaterThanOrEqual(64);
    expect(cfg.jwtSecret).not.toBe('auction-hub-dev-secret-change-in-prod');
    expect(cfg.seedDemoData).toBe(true);
    expect(cfg.trustProxy).toBe(false);
  });

  it('never inserts demo credentials in production and supports explicit bootstrap creator', async () => {
    process.env.NODE_ENV = 'production';
    const db = createMemoryFirestore();
    dbs.push(db);

    await seedInitialData(db, undefined, {
      includeDemoData: true,
      bootstrapCreator: {
        email: 'owner-prod@college.edu',
        password: 'StrongProdPassword!2026',
        displayName: 'Production Owner',
      },
    });

    const usersSnap = await db.collection(COLLECTIONS.users).get();
    const users = usersSnap.docs.map((d) => ({
      email: d.data()?.email,
      platformRole: d.data()?.platformRole,
    }));

    expect(users).toEqual([{ email: 'owner-prod@college.edu', platformRole: 'CREATOR' }]);

    const settingsSnap = await db.collection(COLLECTIONS.platformSettings).doc('default').get();
    expect(settingsSnap.exists).toBe(true);
    expect(settingsSnap.id).toBe('default');
  });

  it('enforces per-client rate limiting via rightmost trusted proxy hop without trusting spoofed headers', async () => {
    const db = createMemoryFirestore();
    dbs.push(db);
    await seedInitialData(db);

    const app = createApp({
      db,
      jwtSecret: 'proxy-rate-limit-test-secret-32-chars',
      trustProxy: 1,
    });
    const server = http.createServer(app);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${port}`;

    // Exhaust the 30-request rate limit window for client IP 203.0.113.10
    for (let i = 0; i < 30; i++) {
      const r = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '203.0.113.10',
        },
        body: JSON.stringify({ email: 'missing@college.edu', password: 'wrong' }),
      });
      expect(r.status).toBe(401);
    }

    // 31st request from 203.0.113.10 is rate-limited (429)
    const blocked = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '203.0.113.10',
      },
      body: JSON.stringify({ email: 'missing@college.edu', password: 'wrong' }),
    });
    expect(blocked.status).toBe(429);

    // Spoofing a left-side client IP in X-Forwarded-For still resolves to rightmost hop 203.0.113.10 (429)
    const spoofed = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '198.51.100.99, 203.0.113.10',
      },
      body: JSON.stringify({ email: 'missing@college.edu', password: 'wrong' }),
    });
    expect(spoofed.status).toBe(429);

    // A genuinely different client IP 203.0.113.20 behind the same proxy gets its own bucket (401, not 429)
    const otherClient = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '203.0.113.20',
      },
      body: JSON.stringify({ email: 'missing@college.edu', password: 'wrong' }),
    });
    expect(otherClient.status).toBe(401);
  });
});
