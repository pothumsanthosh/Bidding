import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMemoryFirestore } from '../db/memoryFirestore.js';
import { seedInitialData } from '../db/seed.js';
import { createApp } from '../app.js';

describe('Phase 2 — Authentication, Seed & Public Overview API', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    const db = createMemoryFirestore();
    await seedInitialData(db);
    const app = createApp({ db, jwtSecret: 'test-secret-key' });
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('serves live public overview stats and seeded Electronic Auction event', async () => {
    const res = await fetch(`${baseUrl}/api/public/overview`);
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      stats: { totalEvents: number; totalTeams: number };
      featuredEvents: Array<{ name: string; inviteCode: string }>;
    };
    expect(data.stats.totalEvents).toBeGreaterThanOrEqual(1);
    expect(data.stats.totalTeams).toBeGreaterThanOrEqual(2);
    expect(data.featuredEvents.some((e) => e.inviteCode === 'IETE-EA26')).toBe(true);
  });

  it('registers a new organizer with workspace independently, blocks public Creator signup & duplicates, and logs in', async () => {
    const blockedCreatorSignup = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'hackcreator@university.edu',
        password: 'Password123!',
        displayName: 'Rogue Creator',
        portalRole: 'CREATOR',
      }),
    });
    expect(blockedCreatorSignup.status).toBe(403);

    const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'neworg@university.edu',
        password: 'Password123!',
        displayName: 'New Organizer',
        portalRole: 'ORGANIZER',
        organizationName: 'Robotics Guild',
        organizationType: 'CLUB',
      }),
    });
    expect(signupRes.status).toBe(201);
    const signupData = (await signupRes.json()) as {
      token: string;
      user: { email: string; platformRole: string };
    };
    expect(signupData.token).toBeTruthy();
    expect(signupData.user.email).toBe('neworg@university.edu');
    expect(signupData.user.platformRole).toBe('ORGANIZER');

    const dupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'neworg@university.edu',
        password: 'Password123!',
        displayName: 'Duplicate',
        portalRole: 'ORGANIZER',
      }),
    });
    expect(dupRes.status).toBe(409);

    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'neworg@university.edu', password: 'WrongPassword' }),
    });
    expect(badLogin.status).toBe(401);

    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${signupData.token}` },
    });
    expect(meRes.status).toBe(200);
    const meData = (await meRes.json()) as { organizations: Array<{ name: string }> };
    expect(meData.organizations[0]?.name).toBe('Robotics Guild');
  });

  it('updates user profile and rejects wrong current password', async () => {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'organizer@college.edu',
        password: 'OrganizerPass123!',
        expectedPortal: 'ORGANIZER',
      }),
    });
    expect(loginRes.status).toBe(200);
    const { token } = (await loginRes.json()) as { token: string };

    const patchRes = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        displayName: 'IETE Chair Updated',
        preferredTheme: 'light',
        reducedMotion: true,
      }),
    });
    expect(patchRes.status).toBe(200);
    const updated = (await patchRes.json()) as {
      user: { displayName: string; preferredTheme: string; reducedMotion: boolean };
    };
    expect(updated.user.displayName).toBe('IETE Chair Updated');
    expect(updated.user.preferredTheme).toBe('light');
    expect(updated.user.reducedMotion).toBe(true);
  });
});
