import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ELECTRONIC_AUCTION_CONFIG } from '@auction-hub/shared';
import { createMemoryFirestore } from '../db/memoryFirestore.js';
import { seedInitialData } from '../db/seed.js';
import { createApp } from '../app.js';

describe('Phase 4 — Independent Organizer Event Creation, Ownership & Isolation', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    const db = createMemoryFirestore();
    await seedInitialData(db);
    const app = createApp({ db, jwtSecret: 'test-secret-events' });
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

  it('allows Organizer to create private event independently without Creator approval, while isolating from other Organizers & Creator', async () => {
    const orgA = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'orga@uni.edu',
        password: 'Password123!',
        displayName: 'Org A',
        portalRole: 'ORGANIZER',
        organizationName: 'Org A Club',
      }),
    });
    const { token: tokenA } = (await orgA.json()) as { token: string };

    const orgB = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'orgb2@uni.edu',
        password: 'Password123!',
        displayName: 'Org B',
        portalRole: 'ORGANIZER',
        organizationName: 'Org B Club',
      }),
    });
    const { token: tokenB } = (await orgB.json()) as { token: string };

    const creatorRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'creator@auctionhub.io', password: 'CreatorPass123!' }),
    });
    const { token: creatorToken } = (await creatorRes.json()) as { token: string };

    // Organizer A independently creates an event (no Creator assignment/approval required)
    const createRes = await fetch(`${baseUrl}/api/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({
        templateId: 'knowledge-auction',
        name: 'Private Physics Auction',
        description: 'Closed inter-department physics blind bidding competition.',
        category: 'Physics',
        mode: 'ONLINE',
        startsAt: '2026-12-20T10:00:00.000Z',
        visibility: 'PRIVATE',
        themeColor: '#43D9C5',
        publishNow: false,
        config: ELECTRONIC_AUCTION_CONFIG,
      }),
    });
    expect(createRes.status).toBe(201);
    const { event } = (await createRes.json()) as {
      event: { id: string; status: string; inviteCode: string };
    };
    expect(event.status).toBe('DRAFT');
    expect(event.inviteCode).toMatch(/^AH-/);

    // Org B and Creator both get 403 accessing/modifying Org A's private event
    expect(
      (await fetch(`${baseUrl}/api/events/${event.id}`, { headers: { Authorization: `Bearer ${tokenB}` } }))
        .status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/events/${event.id}`, {
          headers: { Authorization: `Bearer ${creatorToken}` },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/events/${event.id}/status`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` },
          body: JSON.stringify({ status: 'LIVE' }),
        })
      ).status,
    ).toBe(403);

    // Org A independently publishes to REGISTRATION_OPEN and then deletes
    const statusRes = await fetch(`${baseUrl}/api/events/${event.id}/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({ status: 'REGISTRATION_OPEN' }),
    });
    expect(statusRes.status).toBe(200);

    const delRes = await fetch(`${baseUrl}/api/events/${event.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    expect(delRes.status).toBe(200);
  });
});
