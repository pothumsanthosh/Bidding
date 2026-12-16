import http from 'node:http';
import { ALL_TEAMS_BONUS_TARGET } from '@auction-hub/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMemoryFirestore } from '../db/memoryFirestore.js';
import { seedInitialData } from '../db/seed.js';
import { createApp } from '../app.js';

describe('Manual Bonus Management (Organizer-Only, Idempotent & Concurrent)', () => {
  let server: http.Server;
  let baseUrl: string;
  let organizerToken: string;
  let otherOrganizerToken: string;
  let creatorToken: string;
  let userAlphaToken: string;
  let userBetaToken: string;

  const eventId = 'evt_iete_electronic_auction';
  const alphaId = 'team_silicon_titans';
  const betaId = 'team_pulse_pioneers';

  beforeAll(async () => {
    const db = createMemoryFirestore();
    await seedInitialData(db);
    const app = createApp({ db, jwtSecret: 'test-secret-manual-bonus' });
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    const login = async (email: string, password: string) => {
      const r = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      return ((await r.json()) as { token: string }).token;
    };

    organizerToken = await login('organizer@college.edu', 'OrganizerPass123!');
    creatorToken = await login('creator@auctionhub.io', 'CreatorPass123!');
    userAlphaToken = await login('user.alpha@college.edu', 'UserPass123!');
    userBetaToken = await login('user.beta@college.edu', 'UserPass123!');

    // Sign up a second independent organizer
    const regOther = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'other.org@college.edu',
        password: 'Password123!',
        displayName: 'Other Organizer',
        portalRole: 'ORGANIZER',
      }),
    });
    otherOrganizerToken = ((await regOther.json()) as { token: string }).token;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('1-8. awards manual bonus with validation, RBAC, duplicate idempotency, concurrency safety, and multi-portal sync', async () => {
    // 4. Unauthorized requests rejected (User, Creator, Other Organizer)
    for (const token of [userAlphaToken, creatorToken, otherOrganizerToken]) {
      const denied = await fetch(`${baseUrl}/api/events/${eventId}/credits/manual-bonus`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          teamId: alphaId,
          amount: 500,
          reason: 'Unauthorized bonus',
          idempotencyKey: 'mb-unauth-123456',
        }),
      });
      expect(denied.status).toBe(403);
    }

    // 5. Invalid amounts & empty reasons rejected
    for (const payload of [
      { teamId: alphaId, amount: 0, reason: 'Zero', idempotencyKey: 'mb-bad-0000001' },
      { teamId: alphaId, amount: -250, reason: 'Negative', idempotencyKey: 'mb-bad-0000002' },
      { teamId: alphaId, amount: 12.5, reason: 'Float', idempotencyKey: 'mb-bad-0000003' },
      { teamId: alphaId, amount: 500, reason: '   ', idempotencyKey: 'mb-bad-0000004' },
      { teamId: 'non_existent_team', amount: 500, reason: 'Wrong event team', idempotencyKey: 'mb-bad-0000005' },
    ]) {
      const bad = await fetch(`${baseUrl}/api/events/${eventId}/credits/manual-bonus`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
        body: JSON.stringify(payload),
      });
      expect(bad.status).toBe(400);
    }

    // 1, 2, 3. Organizer awards +500 manual bonus to Alpha (5000 -> 5500)
    const awardRes = await fetch(`${baseUrl}/api/events/${eventId}/credits/manual-bonus`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
      body: JSON.stringify({
        teamId: alphaId,
        amount: 500,
        reason: 'Outstanding performance',
        idempotencyKey: 'mb-alpha-500-unique',
      }),
    });
    expect(awardRes.status).toBe(201);
    const awardJson = (await awardRes.json()) as {
      type: string;
      previousBalance: number;
      amount: number;
      newBalance: number;
      reason: string;
    };
    expect(awardJson.type).toBe('MANUAL_BONUS');
    expect(awardJson.previousBalance).toBe(5000);
    expect(awardJson.amount).toBe(500);
    expect(awardJson.newBalance).toBe(5500);

    // 6. Duplicate submission with same idempotencyKey must be rejected (409) and balance unchanged
    const dupRes = await fetch(`${baseUrl}/api/events/${eventId}/credits/manual-bonus`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
      body: JSON.stringify({
        teamId: alphaId,
        amount: 500,
        reason: 'Outstanding performance',
        idempotencyKey: 'mb-alpha-500-unique',
      }),
    });
    expect(dupRes.status).toBe(409);

    // 7. Concurrent bonus requests preserve exact sum (5500 + 250 + 350 = 6100)
    const [c1, c2] = await Promise.all([
      fetch(`${baseUrl}/api/events/${eventId}/credits/manual-bonus`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
        body: JSON.stringify({
          teamId: alphaId,
          amount: 250,
          reason: 'Teamwork award',
          idempotencyKey: 'mb-concurrent-1111',
        }),
      }),
      fetch(`${baseUrl}/api/events/${eventId}/credits/manual-bonus`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
        body: JSON.stringify({
          teamId: alphaId,
          amount: 350,
          reason: 'Speed bonus',
          idempotencyKey: 'mb-concurrent-2222',
        }),
      }),
    ]);
    expect(c1.status).toBe(201);
    expect(c2.status).toBe(201);

    // Organizer ledger shows permanent MANUAL_BONUS records with Awarded By & date filtering
    const today = new Date().toISOString().slice(0, 10);
    const ledgerRes = await fetch(
      `${baseUrl}/api/events/${eventId}/credits?type=MANUAL_BONUS&from=${today}&to=${today}`,
      { headers: { Authorization: `Bearer ${organizerToken}` } },
    );
    expect(ledgerRes.status).toBe(200);
    const ledgerJson = (await ledgerRes.json()) as {
      teams: Array<{ id: string; balance: number }>;
      transactions: Array<{
        type: string;
        amount: number;
        reason: string;
        adminName: string | null;
      }>;
    };
    expect(ledgerJson.teams.find((t) => t.id === alphaId)?.balance).toBe(6100);
    expect(ledgerJson.transactions.length).toBe(3);
    expect(ledgerJson.transactions[0]?.adminName).toBe('IETE Event Organizer');

    // 8. Updated balance & MANUAL_BONUS visible in Team Alpha's portal, Live state, and Leaderboard
    const myTeamRes = await fetch(`${baseUrl}/api/events/${eventId}/teams/my-team`, {
      headers: { Authorization: `Bearer ${userAlphaToken}` },
    });
    const myTeamJson = (await myTeamRes.json()) as {
      team: { balance: number };
      transactions: Array<{ type: string; amount: number; reason: string }>;
    };
    expect(myTeamJson.team.balance).toBe(6100);
    expect(myTeamJson.transactions.some((tx) => tx.type === 'MANUAL_BONUS' && tx.amount === 500)).toBe(true);

    const lbRes = await fetch(`${baseUrl}/api/events/${eventId}/leaderboard`);
    const lbJson = (await lbRes.json()) as {
      leaderboard: Array<{ teamId: string; balance: number }>;
    };
    expect(lbJson.leaderboard.find((t) => t.teamId === alphaId)?.balance).toBe(6100);

    // Other team (Beta) cannot inspect Alpha's private MANUAL_BONUS transactions via /credits
    const betaCreditsRes = await fetch(`${baseUrl}/api/events/${eventId}/credits?teamId=${alphaId}`, {
      headers: { Authorization: `Bearer ${userBetaToken}` },
    });
    const betaCreditsJson = (await betaCreditsRes.json()) as {
      transactions: Array<{ teamId: string }>;
    };
    expect(betaCreditsJson.transactions.filter((t) => t.teamId === alphaId)).toEqual([]);
  });

  it('9. keeps automatic auction payouts, penalties & participation bonuses intact alongside manual bonuses', async () => {
    // Award a manual bonus to non-bidding Team Beta (5000 -> 5400)
    await fetch(`${baseUrl}/api/events/${eventId}/credits/manual-bonus`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
      body: JSON.stringify({
        teamId: betaId,
        amount: 400,
        reason: 'Judges sportsmanship award',
        idempotencyKey: 'mb-beta-nonbidder',
      }),
    });

    // Run standard automatic auction round (EASY 1.5x, Alpha bids 1000 and answers right -> +500 net + 100 bonus = 6100 + 500 + 100 = 6700; Beta didn't bid -> stays 5400)
    const openRes = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
      body: JSON.stringify({ category: 'Analog Electronics', difficulty: 'EASY', questionId: 'ea40_q01', selectionMode: 'MANUAL' }),
    });
    const { round } = (await openRes.json()) as { round: { id: string } };

    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/bids`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAlphaToken}` },
      body: JSON.stringify({ teamId: alphaId, amount: 1000, isPass: false }),
    });
    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/lock-bids`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${organizerToken}` },
    });
    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/reveal-bids`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${organizerToken}` },
    });
    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/reveal-question`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${organizerToken}` },
    });
    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAlphaToken}` },
      body: JSON.stringify({ selectedOption: 'Voltage follower' }),
    });
    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/complete-round`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${organizerToken}` },
    });

    const stateRes = await fetch(`${baseUrl}/api/events/${eventId}/live/state`, {
      headers: { Authorization: `Bearer ${organizerToken}` },
    });
    const stateJson = (await stateRes.json()) as {
      teams: Array<{ id: string; balance: number }>;
    };
    expect(stateJson.teams.find((t) => t.id === alphaId)?.balance).toBe(6700);
    expect(stateJson.teams.find((t) => t.id === betaId)?.balance).toBe(5400);
  });

  it('10. awards manual bonus to all active teams atomically via ALL_TEAMS_BONUS_TARGET with idempotency and skips disqualified teams', async () => {
    const res = await fetch(`${baseUrl}/api/events/${eventId}/credits/manual-bonus`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
      body: JSON.stringify({
        teamId: ALL_TEAMS_BONUS_TARGET,
        amount: 300,
        reason: 'Post-round bonus for all teams',
        idempotencyKey: 'mb-all-teams-round1',
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      allTeams: boolean;
      teamCount: number;
      totalDistributed: number;
      awards: Array<{ teamId: string; previousBalance: number; newBalance: number }>;
    };
    expect(body.allTeams).toBe(true);
    expect(body.teamCount).toBe(2);
    expect(body.totalDistributed).toBe(600);
    expect(body.awards.find((a) => a.teamId === alphaId)).toMatchObject({
      previousBalance: 6700,
      newBalance: 7000,
    });
    expect(body.awards.find((a) => a.teamId === betaId)).toMatchObject({
      previousBalance: 5400,
      newBalance: 5700,
    });

    // Duplicate batch idempotency key is blocked cleanly with 409
    const dupRes = await fetch(`${baseUrl}/api/events/${eventId}/credits/manual-bonus`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
      body: JSON.stringify({
        teamId: ALL_TEAMS_BONUS_TARGET,
        amount: 300,
        reason: 'Post-round bonus for all teams',
        idempotencyKey: 'mb-all-teams-round1',
      }),
    });
    expect(dupRes.status).toBe(409);

    // Ledger holds separate MANUAL_BONUS entries for each team
    const creditsRes = await fetch(`${baseUrl}/api/events/${eventId}/credits?type=MANUAL_BONUS`, {
      headers: { Authorization: `Bearer ${organizerToken}` },
    });
    const creditsJson = (await creditsRes.json()) as {
      transactions: Array<{ teamId: string; amount: number; reason: string }>;
    };
    expect(
      creditsJson.transactions.filter((t) => t.reason === 'Post-round bonus for all teams' && t.amount === 300),
    ).toHaveLength(2);

    // Disqualified team is excluded while active teams receive all-teams bonus
    await fetch(`${baseUrl}/api/events/${eventId}/teams/${betaId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
      body: JSON.stringify({ status: 'DISQUALIFIED' }),
    });

    const activeOnlyRes = await fetch(`${baseUrl}/api/events/${eventId}/credits/manual-bonus`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
      body: JSON.stringify({
        teamId: ALL_TEAMS_BONUS_TARGET,
        amount: 200,
        reason: 'Round 2 active teams bonus',
        idempotencyKey: 'mb-all-teams-round2',
      }),
    });
    expect(activeOnlyRes.status).toBe(201);
    const activeBody = (await activeOnlyRes.json()) as { teamCount: number; awards: Array<{ teamId: string; newBalance: number }> };
    expect(activeBody.teamCount).toBe(1);
    expect(activeBody.awards).toHaveLength(1);
    expect(activeBody.awards[0]).toMatchObject({ teamId: alphaId, newBalance: 7200 });
  });
});
