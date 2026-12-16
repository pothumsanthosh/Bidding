import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createMemoryFirestore, type MemoryFirestore } from '../db/memoryFirestore.js';
import { seedInitialData } from '../db/seed.js';
import type { FirebaseTokenVerifier } from '../auth/firebaseAdmin.js';

async function startTestServer(app: ReturnType<typeof createApp>) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as { port: number };
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

describe('Firebase Auth Integration & RBAC Enforcement', () => {
  let server: http.Server;
  let baseUrl: string;
  let unconfiguredServer: http.Server;
  let unconfiguredUrl: string;
  const dbs: MemoryFirestore[] = [];

  beforeAll(async () => {
    const db = createMemoryFirestore();
    dbs.push(db);
    await seedInitialData(db);

    const mockVerifier: FirebaseTokenVerifier = async (idToken: string) => {
      if (idToken === 'valid-new-user-token') {
        return {
          uid: 'fb_uid_new_user',
          email: 'fb.student@college.edu',
          emailVerified: true,
          displayName: 'Firebase Student',
        };
      }
      if (idToken === 'valid-new-organizer-token') {
        return {
          uid: 'fb_uid_new_org',
          email: 'fb.organizer@college.edu',
          emailVerified: true,
          displayName: 'Firebase Organizer',
        };
      }
      if (idToken === 'valid-creator-attempt-token') {
        return {
          uid: 'fb_uid_attacker',
          email: 'attacker@example.com',
          emailVerified: true,
          displayName: 'Attacker',
        };
      }
      if (idToken === 'unverified-existing-organizer-email') {
        return {
          uid: 'fb_uid_spoof_org',
          email: 'organizer@college.edu',
          emailVerified: false,
          displayName: 'Unverified Spoof',
        };
      }
      if (idToken === 'verified-existing-organizer-email') {
        return {
          uid: 'fb_uid_real_org',
          email: 'organizer@college.edu',
          emailVerified: true,
          displayName: 'IETE Event Organizer',
        };
      }
      throw new Error('Invalid token');
    };

    const started = await startTestServer(
      createApp({
        db,
        jwtSecret: 'test-firebase-auth-secret-32-chars-min',
        verifyFirebaseToken: mockVerifier,
      }),
    );
    server = started.server;
    baseUrl = started.baseUrl;

    const db2 = createMemoryFirestore();
    dbs.push(db2);
    await seedInitialData(db2);
    const startedUnconfigured = await startTestServer(
      createApp({
        db: db2,
        jwtSecret: 'test-firebase-auth-secret-32-chars-min',
      }),
    );
    unconfiguredServer = startedUnconfigured.server;
    unconfiguredUrl = startedUnconfigured.baseUrl;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => unconfiguredServer.close(() => resolve()));
    dbs.length = 0;
  });

  it('verifies Firebase ID token, registers USER/ORGANIZER cleanly, blocks CREATOR self-signup, and enforces portal isolation', async () => {
    // 1. Invalid token -> 401
    const badRes = await fetch(`${baseUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: 'expired-or-tampered-token' }),
    });
    expect(badRes.status).toBe(401);

    // 2. CREATOR role self-registration via Firebase is strictly blocked -> 403
    const creatorEsc = await fetch(`${baseUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idToken: 'valid-creator-attempt-token',
        portalRole: 'CREATOR',
      }),
    });
    expect(creatorEsc.status).toBe(403);

    // 3. Unverified Firebase email cannot hijack an existing SQLite Organizer account -> 403
    const spoofRes = await fetch(`${baseUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idToken: 'unverified-existing-organizer-email',
        expectedPortal: 'ORGANIZER',
      }),
    });
    expect(spoofRes.status).toBe(403);

    // 4. Verified Firebase USER registration creates SQLite USER & works on USER endpoints
    const newUserRes = await fetch(`${baseUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idToken: 'valid-new-user-token',
        expectedPortal: 'USER',
      }),
    });
    expect(newUserRes.status).toBe(200);
    const newUserBody = (await newUserRes.json()) as {
      token: string;
      user: { platformRole: string };
    };
    expect(newUserBody.user.platformRole).toBe('USER');
    expect(newUserBody.token).toBeTruthy();

    // Verify RBAC isolation: USER token cannot hit organizer endpoints
    const orgCreateAttempt = await fetch(`${baseUrl}/api/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${newUserBody.token}`,
      },
      body: JSON.stringify({ name: 'Unauthorized' }),
    });
    expect(orgCreateAttempt.status).toBe(403);

    // 5. Verified Firebase ORGANIZER signup provisions organization workspace cleanly
    const newOrgRes = await fetch(`${baseUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idToken: 'valid-new-organizer-token',
        portalRole: 'ORGANIZER',
        organizationName: 'ECE IEEE Chapter',
        organizationType: 'CLUB',
      }),
    });
    expect(newOrgRes.status).toBe(200);
    const newOrgBody = (await newOrgRes.json()) as {
      token: string;
      user: { platformRole: string };
    };
    expect(newOrgBody.user.platformRole).toBe('ORGANIZER');

    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${newOrgBody.token}` },
    });
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as { organizations: Array<{ name: string }> };
    expect(meBody.organizations[0]?.name).toBe('ECE IEEE Chapter');

    // 6. Verified email links cleanly to existing Organizer without elevating/changing role
    const linkedOrgRes = await fetch(`${baseUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idToken: 'verified-existing-organizer-email',
        expectedPortal: 'ORGANIZER',
      }),
    });
    expect(linkedOrgRes.status).toBe(200);
    const linkedBody = (await linkedOrgRes.json()) as { user: { email: string } };
    expect(linkedBody.user.email).toBe('organizer@college.edu');

    // Portal mismatch still blocked
    const wrongPortalRes = await fetch(`${baseUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idToken: 'verified-existing-organizer-email',
        expectedPortal: 'USER',
      }),
    });
    expect(wrongPortalRes.status).toBe(403);
  });

  it('returns 503 cleanly when Firebase verifier is not configured on the server', async () => {
    const res = await fetch(`${unconfiguredUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: 'some-valid-length-token' }),
    });
    expect(res.status).toBe(503);
  });
});
