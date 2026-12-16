import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMemoryFirestore } from '../db/memoryFirestore.js';
import { seedInitialData } from '../db/seed.js';
import { createApp } from '../app.js';

describe('Phase 3 — Multi-Tenant Isolation & Creator Portal Governance', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    const db = createMemoryFirestore();
    await seedInitialData(db);
    const app = createApp({ db, jwtSecret: 'test-secret-tenancy' });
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

  it('isolates organizer dashboards so Organizer B never sees Organizer A assigned events', async () => {
    const ieteLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'organizer@college.edu', password: 'OrganizerPass123!' }),
    });
    const { token: ieteToken } = (await ieteLogin.json()) as { token: string };

    const orgB = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'orgb@college.edu',
        password: 'Password123!',
        displayName: 'Org B Lead',
        portalRole: 'ORGANIZER',
        organizationName: 'ACM Chapter',
      }),
    });
    const { token: orgBToken } = (await orgB.json()) as { token: string };

    const ieteDash = await fetch(`${baseUrl}/api/dashboard/organizer`, {
      headers: { Authorization: `Bearer ${ieteToken}` },
    });
    const ieteData = (await ieteDash.json()) as { events: Array<{ name: string }> };
    expect(ieteData.events.length).toBe(1);
    expect(ieteData.events[0].name).toBe('ELECTRONIC AUCTION');

    const orgBDash = await fetch(`${baseUrl}/api/dashboard/organizer`, {
      headers: { Authorization: `Bearer ${orgBToken}` },
    });
    const orgBData = (await orgBDash.json()) as { events: Array<{ name: string }> };
    expect(orgBData.events.length).toBe(0);
  });

  it('enforces Creator role for branding updates and user suspension', async () => {
    const userSignup = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'suspendme@college.edu',
        password: 'Password123!',
        displayName: 'Test Account',
        portalRole: 'USER',
      }),
    });
    const { token: userToken, user } = (await userSignup.json()) as {
      token: string;
      user: { id: string };
    };

    const forbiddenSettings = await fetch(`${baseUrl}/api/platform/admin/settings`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userToken}`,
      },
      body: JSON.stringify({ platformName: 'HACKED HUB' }),
    });
    expect(forbiddenSettings.status).toBe(403);

    const creatorLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'creator@auctionhub.io', password: 'CreatorPass123!' }),
    });
    const { token: creatorToken } = (await creatorLogin.json()) as { token: string };

    const overviewRes = await fetch(`${baseUrl}/api/platform/admin/overview`, {
      headers: { Authorization: `Bearer ${creatorToken}` },
    });
    expect(overviewRes.status).toBe(200);
    const overviewData = (await overviewRes.json()) as {
      analytics: { totalOrganizers: number; totalEvents: number };
      activityLogs: unknown[];
    };
    expect(overviewData.analytics.totalOrganizers).toBeGreaterThanOrEqual(2);
    expect(overviewData.analytics.totalEvents).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(overviewData.activityLogs)).toBe(true);

    const updateBranding = await fetch(`${baseUrl}/api/platform/admin/settings`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${creatorToken}`,
      },
      body: JSON.stringify({ platformName: 'AUCTION HUB PRO' }),
    });
    expect(updateBranding.status).toBe(200);
    const brandingRes = (await updateBranding.json()) as {
      settings: { platformName: string };
    };
    expect(brandingRes.settings.platformName).toBe('AUCTION HUB PRO');

    const suspendRes = await fetch(`${baseUrl}/api/platform/admin/users/${user.id}/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${creatorToken}`,
      },
      body: JSON.stringify({ status: 'SUSPENDED' }),
    });
    expect(suspendRes.status).toBe(200);

    const suspendedAccess = await fetch(`${baseUrl}/api/dashboard/user`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    expect(suspendedAccess.status).toBe(403);
  });
});
