import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ELECTRONIC_AUCTION_CONFIG } from '@auction-hub/shared';
import { createMemoryFirestore } from '../db/memoryFirestore.js';
import { seedInitialData } from '../db/seed.js';
import { createApp } from '../app.js';

describe('Final Three-Portal Architecture — Oversight Creator, Independent Organizer & User', () => {
  let server: http.Server;
  let baseUrl: string;
  let creatorToken: string;
  let organizerToken: string;
  let userToken: string;

  beforeAll(async () => {
    const db = createMemoryFirestore();
    await seedInitialData(db);
    const app = createApp({ db, jwtSecret: 'test-secret-portals' });
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    const crRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'creator@auctionhub.io',
        password: 'CreatorPass123!',
        expectedPortal: 'CREATOR',
      }),
    });
    expect(crRes.status).toBe(200);
    creatorToken = ((await crRes.json()) as { token: string }).token;

    const orgRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'organizer@college.edu',
        password: 'OrganizerPass123!',
        expectedPortal: 'ORGANIZER',
      }),
    });
    expect(orgRes.status).toBe(200);
    organizerToken = ((await orgRes.json()) as { token: string }).token;

    const usrRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'user.alpha@college.edu',
        password: 'UserPass123!',
        expectedPortal: 'USER',
      }),
    });
    expect(usrRes.status).toBe(200);
    userToken = ((await usrRes.json()) as { token: string }).token;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('rejects Captain logins, public Creator signup, and mismatched portal logins', async () => {
    const oldCaptain = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'captain.alpha@college.edu', password: 'TeamPass123!' }),
    });
    expect(oldCaptain.status).toBe(401);

    const creatorSignup = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'rogue@auctionhub.io',
        password: 'Password123!',
        displayName: 'Rogue',
        portalRole: 'CREATOR',
      }),
    });
    expect(creatorSignup.status).toBe(403);

    const wrongPortal = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'user.alpha@college.edu',
        password: 'UserPass123!',
        expectedPortal: 'ORGANIZER',
      }),
    });
    expect(wrongPortal.status).toBe(403);
  });

  it('1 & 7. Creator monitors platform metadata & logs but cannot create events, view private questions/bids/credits, or operate rounds', async () => {
    const overview = await fetch(`${baseUrl}/api/platform/admin/overview`, {
      headers: { Authorization: `Bearer ${creatorToken}` },
    });
    expect(overview.status).toBe(200);
    const data = (await overview.json()) as {
      analytics: { totalOrganizers: number; totalRegularUsers: number; totalEvents: number };
      events: Array<{ name: string; ownerEmail: string; ownerName: string }>;
      activityLogs: Array<{ eventName: string; message: string }>;
    };
    expect(data.analytics.totalOrganizers).toBeGreaterThanOrEqual(1);
    expect(data.analytics.totalRegularUsers).toBeGreaterThanOrEqual(2);
    expect(data.analytics.totalEvents).toBeGreaterThanOrEqual(1);
    expect(data.events[0].ownerEmail).toBe('organizer@college.edu');
    expect(Array.isArray(data.activityLogs)).toBe(true);

    // Creator cannot create or operate events, read questions, read live bids/answers, or read credit ledger
    expect(
      (
        await fetch(`${baseUrl}/api/events`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${creatorToken}` },
          body: JSON.stringify({
            templateId: 'electronic-auction-iete',
            name: 'Blocked Creator Event',
            description: 'Creator must not create events.',
            category: 'Electronics',
            mode: 'ONLINE',
            startsAt: '2026-12-20T10:00:00.000Z',
            visibility: 'PUBLIC',
            themeColor: '#43D9C5',
            publishNow: true,
            config: ELECTRONIC_AUCTION_CONFIG,
          }),
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await fetch(`${baseUrl}/api/events/evt_iete_electronic_auction/questions`, {
          headers: { Authorization: `Bearer ${creatorToken}` },
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await fetch(`${baseUrl}/api/events/evt_iete_electronic_auction/live/state`, {
          headers: { Authorization: `Bearer ${creatorToken}` },
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await fetch(`${baseUrl}/api/events/evt_iete_electronic_auction/credits`, {
          headers: { Authorization: `Bearer ${creatorToken}` },
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await fetch(`${baseUrl}/api/dashboard/organizer`, {
          headers: { Authorization: `Bearer ${creatorToken}` },
        })
      ).status,
    ).toBe(403);
  });

  it('2, 3, 4, 5, 6. Organizer registers independently, creates/publishes/runs own event without Creator assignment, isolated from other Organizers, and User joins via invite code', async () => {
    // Independent Organizer registration (no Creator approval required)
    const indOrgSignup = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'ind.organizer@uni.edu',
        password: 'Password123!',
        displayName: 'Independent Organizer',
        portalRole: 'ORGANIZER',
        organizationName: 'IEEE Student Branch',
      }),
    });
    expect(indOrgSignup.status).toBe(201);
    const { token: indOrgToken } = (await indOrgSignup.json()) as { token: string };

    // Immediately creates & publishes an event without Creator approval or assignment
    const createRes = await fetch(`${baseUrl}/api/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${indOrgToken}` },
      body: JSON.stringify({
        templateId: 'electronic-auction-iete',
        name: 'IEEE Independent Bid Fest',
        description: 'Created and published directly by an independent Organizer.',
        category: 'Circuits',
        mode: 'ONLINE',
        startsAt: '2026-12-22T10:00:00.000Z',
        visibility: 'PRIVATE',
        themeColor: '#43D9C5',
        publishNow: true,
        config: ELECTRONIC_AUCTION_CONFIG,
      }),
    });
    expect(createRes.status).toBe(201);
    const { event } = (await createRes.json()) as { event: { id: string; inviteCode: string } };

    // Event assignment endpoint is completely removed
    expect(
      (
        await fetch(`${baseUrl}/api/events/${event.id}/admins`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${creatorToken}` },
          body: JSON.stringify({ email: 'organizer@college.edu' }),
        })
      ).status,
    ).toBe(404);

    // Another Organizer cannot view or modify this private event
    expect(
      (await fetch(`${baseUrl}/api/events/${event.id}`, { headers: { Authorization: `Bearer ${organizerToken}` } }))
        .status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/events/${event.id}/live/rounds`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
          body: JSON.stringify({ category: 'Analog Electronics', difficulty: 'EASY' }),
        })
      ).status,
    ).toBe(403);

    // Owning Organizer opens Round 1 directly
    const roundRes = await fetch(`${baseUrl}/api/events/${event.id}/live/rounds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${indOrgToken}` },
      body: JSON.stringify({ category: 'Analog Electronics', difficulty: 'EASY' }),
    });
    expect(roundRes.status).toBe(201);

    // Creator now sees this new organizer event in platform oversight metadata without seeing private data
    const oversight = await fetch(`${baseUrl}/api/platform/admin/overview`, {
      headers: { Authorization: `Bearer ${creatorToken}` },
    });
    const oversightJson = (await oversight.json()) as {
      events: Array<{ id: string; ownerEmail: string }>;
    };
    expect(oversightJson.events.some((e) => e.id === event.id && e.ownerEmail === 'ind.organizer@uni.edu')).toBe(
      true,
    );

    // User looks up the event via invite code/QR link and joins cleanly as TEAM_LEAD
    const lookup = await fetch(`${baseUrl}/api/events/lookup/${event.inviteCode}`);
    expect(lookup.status).toBe(200);

    const joinRes = await fetch(`${baseUrl}/api/events/${event.id}/teams`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({ name: 'User Squad One' }),
    });
    expect(joinRes.status).toBe(201);
    const joinJson = (await joinRes.json()) as { team: { leadUserId: string } };
    expect(joinJson.team.leadUserId).toBeTruthy();

    // User cannot access organizer or creator endpoints
    expect(
      (
        await fetch(`${baseUrl}/api/platform/admin/overview`, {
          headers: { Authorization: `Bearer ${userToken}` },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/events/${event.id}/credits/adjust`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userToken}` },
          body: JSON.stringify({
            teamId: 'team_any',
            direction: 'CREDIT',
            amount: 500,
            reason: 'Unauthorized',
            idempotencyKey: 'usr-block-1',
          }),
        })
      ).status,
    ).toBe(403);
  });
});
