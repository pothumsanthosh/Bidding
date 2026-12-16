import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ELECTRONIC_AUCTION_CONFIG, EVENT_TEMPLATES } from '@auction-hub/shared';
import { createMemoryFirestore } from '../db/memoryFirestore.js';
import { seedInitialData } from '../db/seed.js';
import { createApp } from '../app.js';

describe('Phase 8, 9, 10 & 11 — Credits, Offline Mode, Leaderboard, Analytics & Simultaneous Events', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    const db = createMemoryFirestore();
    await seedInitialData(db);
    const app = createApp({ db, jwtSecret: 'test-secret-credits-offline' });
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

  it('enforces manual credit RBAC, idempotency keys, CSV export, and offline reconciliation', async () => {
    const orgRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'organizer@college.edu', password: 'OrganizerPass123!' }),
    });
    const { token: orgToken } = (await orgRes.json()) as { token: string };

    const userRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'user.alpha@college.edu', password: 'UserPass123!' }),
    });
    const { token: userToken } = (await userRes.json()) as { token: string };

    const eventId = 'evt_iete_electronic_auction';
    const teamId = 'team_silicon_titans';

    // User / Team Lead must be blocked from manual credit adjustments
    const forbidden = await fetch(`${baseUrl}/api/events/${eventId}/credits/adjust`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({
        teamId,
        direction: 'CREDIT',
        amount: 1000,
        reason: 'Self grant attempt',
        idempotencyKey: 'user-hack-attempt-1',
      }),
    });
    expect(forbidden.status).toBe(403);

    // Organizer issues +250 credit with unique idempotencyKey
    const adj1 = await fetch(`${baseUrl}/api/events/${eventId}/credits/adjust`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({
        teamId,
        direction: 'CREDIT',
        amount: 250,
        reason: 'Stage bonus verified',
        idempotencyKey: 'idem-stage-bonus-001',
      }),
    });
    expect(adj1.status).toBe(201);
    const adj1Json = (await adj1.json()) as { newBalance: number };
    expect(adj1Json.newBalance).toBe(5250);

    // Replaying same idempotencyKey must be rejected with 409
    const dupAdj = await fetch(`${baseUrl}/api/events/${eventId}/credits/adjust`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({
        teamId,
        direction: 'CREDIT',
        amount: 250,
        reason: 'Stage bonus verified',
        idempotencyKey: 'idem-stage-bonus-001',
      }),
    });
    expect(dupAdj.status).toBe(409);

    // Activate Manual Offline Mode -> prevents starting online rounds
    const offOn = await fetch(`${baseUrl}/api/events/${eventId}/credits/offline-mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ offlineModeActive: true }),
    });
    expect(offOn.status).toBe(200);

    const blockedRound = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ category: 'Analog Electronics', difficulty: 'EASY' }),
    });
    expect(blockedRound.status).toBe(400);

    // Preview offline reconciliation without committing
    const entries = [
      {
        id: 'e1',
        teamId,
        roundNumber: 1,
        actionType: 'OFFLINE_BID_WIN',
        amount: 400,
        reason: 'Paper slip #12',
        externalSlipRef: 'PAPER-12',
      },
    ];
    const previewRes = await fetch(`${baseUrl}/api/events/${eventId}/credits/offline-reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ batchReference: 'OFF-BATCH-1', entries, confirmCommit: false }),
    });
    expect(previewRes.status).toBe(200);
    const previewData = (await previewRes.json()) as {
      preview: Array<{ currentBalance: number; projectedBalance: number }>;
    };
    expect(previewData.preview[0].currentBalance).toBe(5250);
    expect(previewData.preview[0].projectedBalance).toBe(5650);

    // Commit offline batch
    const commitRes = await fetch(`${baseUrl}/api/events/${eventId}/credits/offline-reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ batchReference: 'OFF-BATCH-1', entries, confirmCommit: true }),
    });
    expect(commitRes.status).toBe(201);

    // Duplicate slip reference in a new batch must be blocked (409)
    const dupSlip = await fetch(`${baseUrl}/api/events/${eventId}/credits/offline-reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ batchReference: 'OFF-BATCH-2', entries, confirmCommit: true }),
    });
    expect(dupSlip.status).toBe(409);

    // Resume online & Organizer completes their event -> Final winner & CSV export
    await fetch(`${baseUrl}/api/events/${eventId}/credits/offline-mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ offlineModeActive: false, resumeEventLive: true }),
    });
    await fetch(`${baseUrl}/api/events/${eventId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ status: 'COMPLETED' }),
    });

    const lbRes = await fetch(`${baseUrl}/api/events/${eventId}/leaderboard`);
    const lbData = (await lbRes.json()) as { winner: { teamId: string; balance: number } };
    expect(lbData.winner.teamId).toBe(teamId);
    expect(lbData.winner.balance).toBe(5650);

    const csvRes = await fetch(`${baseUrl}/api/events/${eventId}/credits/export.csv`, {
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    expect(csvRes.status).toBe(200);
    const csvText = await csvRes.text();
    expect(csvText).toContain('PAPER-12');

    const analyticsRes = await fetch(`${baseUrl}/api/events/${eventId}/analytics`, {
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    expect(analyticsRes.status).toBe(200);
    const analytics = (await analyticsRes.json()) as {
      summary: { totalCreditsDistributed: number };
    };
    expect(analytics.summary.totalCreditsDistributed).toBeGreaterThanOrEqual(650);
  });

  it('operates two independent events simultaneously with strict tenant isolation', async () => {
    const org1 = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'sim1@uni.edu',
        password: 'Password123!',
        displayName: 'Sim Org 1',
        portalRole: 'ORGANIZER',
      }),
    });
    const { token: tok1 } = (await org1.json()) as { token: string };

    const org2 = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'sim2@uni.edu',
        password: 'Password123!',
        displayName: 'Sim Org 2',
        portalRole: 'ORGANIZER',
      }),
    });
    const { token: tok2 } = (await org2.json()) as { token: string };

    const quizConfig = EVENT_TEMPLATES[2].defaultConfig;

    const ev1Res = await fetch(`${baseUrl}/api/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok1}` },
      body: JSON.stringify({
        templateId: 'electronic-auction-iete',
        name: 'Simultaneous Event One',
        description: 'Concurrent event one testing independent rounds.',
        category: 'Electronics',
        mode: 'ONLINE',
        startsAt: '2026-12-20T12:00:00.000Z',
        visibility: 'PRIVATE',
        themeColor: '#43D9C5',
        publishNow: true,
        config: ELECTRONIC_AUCTION_CONFIG,
      }),
    });
    const ev1 = ((await ev1Res.json()) as { event: { id: string } }).event;

    const ev2Res = await fetch(`${baseUrl}/api/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok2}` },
      body: JSON.stringify({
        templateId: 'general-quiz-auction',
        name: 'Simultaneous Event Two',
        description: 'Concurrent event two with different template rules.',
        category: 'Trivia',
        mode: 'ONLINE',
        startsAt: '2026-12-20T12:00:00.000Z',
        visibility: 'PRIVATE',
        themeColor: '#5A8CFF',
        publishNow: true,
        config: quizConfig,
      }),
    });
    const ev2 = ((await ev2Res.json()) as { event: { id: string } }).event;

    // Cross-organizer access blocked
    const crossRead = await fetch(`${baseUrl}/api/events/${ev1.id}/analytics`, {
      headers: { Authorization: `Bearer ${tok2}` },
    });
    expect(crossRead.status).toBe(403);

    // Open round simultaneously in both events
    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/api/events/${ev1.id}/live/rounds`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok1}` },
        body: JSON.stringify({ category: 'Analog Electronics', difficulty: 'EASY' }),
      }),
      fetch(`${baseUrl}/api/events/${ev2.id}/live/rounds`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok2}` },
        body: JSON.stringify({ category: 'Science', difficulty: 'HARD' }),
      }),
    ]);
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    const r1Json = (await r1.json()) as { round: { openingBid: number } };
    const r2Json = (await r2.json()) as { round: { openingBid: number } };
    expect(r1Json.round.openingBid).toBe(100);
    expect(r2Json.round.openingBid).toBe(300);
  });
});
