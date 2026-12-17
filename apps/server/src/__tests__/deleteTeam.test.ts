import http from 'node:http';
import { ELECTRONIC_AUCTION_CONFIG } from '@auction-hub/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COLLECTIONS } from '../db/firestoreTypes.js';
import { createMemoryFirestore, type MemoryFirestore } from '../db/memoryFirestore.js';
import { seedInitialData } from '../db/seed.js';
import { createApp } from '../app.js';

describe('Delete Team Feature — RBAC, Live Auction Safety, Cleanup & Leaderboard Integrity', () => {
  let db: MemoryFirestore;
  let server: http.Server;
  let baseUrl: string;
  let orgToken: string;
  let otherOrgToken: string;
  let creatorToken: string;
  let userAlphaToken: string;
  let userGammaToken: string;
  let gammaMemberToken: string;

  const eventId = 'evt_iete_electronic_auction';
  const alphaId = 'team_silicon_titans';
  const betaId = 'team_pulse_pioneers';
  let gammaId: string;
  let deltaId: string;
  let isolatedEventId: string;

  beforeAll(async () => {
    db = createMemoryFirestore();
    await seedInitialData(db);
    const app = createApp({ db, jwtSecret: 'test-secret-delete-team' });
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

    orgToken = await login('organizer@college.edu', 'OrganizerPass123!');
    creatorToken = await login('creator@auctionhub.io', 'CreatorPass123!');
    userAlphaToken = await login('user.alpha@college.edu', 'UserPass123!');

    const signupUser = async (email: string, displayName: string) => {
      const r = await fetch(`${baseUrl}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: 'Password123!', displayName, portalRole: 'USER' }),
      });
      return ((await r.json()) as { token: string }).token;
    };

    userGammaToken = await signupUser('gamma.del.lead@college.edu', 'Gamma Lead');
    gammaMemberToken = await signupUser('gamma.del.mem@college.edu', 'Gamma Member');
    const userDeltaToken = await signupUser('delta.del.lead@college.edu', 'Delta Lead');

    const regOther = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'other.del.org@college.edu',
        password: 'Password123!',
        displayName: 'Other Organizer',
        portalRole: 'ORGANIZER',
      }),
    });
    otherOrgToken = ((await regOther.json()) as { token: string }).token;

    // Create another event owned by orgToken to verify cross-event team deletion protection
    const isoEvRes = await fetch(`${baseUrl}/api/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({
        templateId: 'electronic-auction-iete',
        name: 'Other Isolation Event',
        description: 'Secondary event to verify cross-event team IDs are rejected.',
        category: 'Engineering',
        mode: 'ONLINE',
        startsAt: new Date(Date.now() + 3600_000).toISOString(),
        visibility: 'PUBLIC',
        themeColor: '#43D9C5',
        publishNow: true,
        config: ELECTRONIC_AUCTION_CONFIG,
      }),
    });
    isolatedEventId = ((await isoEvRes.json()) as { event: { id: string } }).event.id;

    // Register Gamma (+ teammate) and Delta in IETE Electronic Auction
    const gCreate = await fetch(`${baseUrl}/api/events/${eventId}/teams`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userGammaToken}` },
      body: JSON.stringify({ name: 'Gamma Breakers' }),
    });
    const gJson = (await gCreate.json()) as { team: { id: string; inviteCode: string } };
    gammaId = gJson.team.id;

    await fetch(`${baseUrl}/api/events/${eventId}/teams/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gammaMemberToken}` },
      body: JSON.stringify({ teamInviteCode: gJson.team.inviteCode }),
    });

    const dCreate = await fetch(`${baseUrl}/api/events/${eventId}/teams`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userDeltaToken}` },
      body: JSON.stringify({ name: 'Delta Sparks' }),
    });
    deltaId = ((await dCreate.json()) as { team: { id: string } }).team.id;
  }, 30000);

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('enforces RBAC, wrong-event protection, and live auction safety guards before deleting teams', async () => {
    // 1. Unauthorized accounts cannot delete any team
    for (const token of [userAlphaToken, userGammaToken, gammaMemberToken, creatorToken, otherOrgToken]) {
      const denyRes = await fetch(`${baseUrl}/api/events/${eventId}/teams/${gammaId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(denyRes.status).toBe(403);
    }

    // 2. Organizer cannot delete a team using the wrong eventId
    const wrongEvRes = await fetch(`${baseUrl}/api/events/${isolatedEventId}/teams/${gammaId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    expect(wrongEvRes.status).toBe(404);
    expect((await db.collection(COLLECTIONS.teams).doc(gammaId).get()).exists).toBe(true);

    // 3. Open live Round 1 -> deleting teams while round is LIVE is blocked (409)
    const openRes = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({
        category: 'Analog Electronics',
        difficulty: 'EASY',
        questionId: 'ea40_q01',
        selectionMode: 'MANUAL',
        stageRound: 1,
      }),
    });
    expect(openRes.status).toBe(201);
    const { round } = (await openRes.json()) as { round: { id: string } };

    // Alpha & Gamma submit bids
    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/bids`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAlphaToken}` },
      body: JSON.stringify({ teamId: alphaId, amount: 400, isPass: false }),
    });
    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/bids`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userGammaToken}` },
      body: JSON.stringify({ teamId: gammaId, amount: 200, isPass: false }),
    });

    const liveBlockGamma = await fetch(`${baseUrl}/api/events/${eventId}/teams/${gammaId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    expect(liveBlockGamma.status).toBe(409);

    const liveBlockDelta = await fetch(`${baseUrl}/api/events/${eventId}/teams/${deltaId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    expect(liveBlockDelta.status).toBe(409);

    // Pause auction -> Gamma STILL has an active bid in unfinished round so blocked (409),
    // while non-participating Delta CAN be safely deleted (200)!
    const pauseRes = await fetch(`${baseUrl}/api/events/${eventId}/live/pause`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    expect(pauseRes.status).toBe(200);

    const pausedBlockBidder = await fetch(`${baseUrl}/api/events/${eventId}/teams/${gammaId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    expect(pausedBlockBidder.status).toBe(409);

    const pausedDeleteNonBidder = await fetch(`${baseUrl}/api/events/${eventId}/teams/${deltaId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    expect(pausedDeleteNonBidder.status).toBe(200);
    expect((await db.collection(COLLECTIONS.teams).doc(deltaId).get()).exists).toBe(false);

    // Resume and finish Round 1 (Alpha wins 400 * 1.5 - 400 = +200 -> 5200; Gamma gets +100 participation bonus -> 5100)
    await fetch(`${baseUrl}/api/events/${eventId}/live/resume`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/lock-bids`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/reveal-bids`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/reveal-question`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAlphaToken}` },
      body: JSON.stringify({ selectedOption: 'Voltage follower' }),
    });
    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/complete-round`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
  });

  it('deletes completed team cleanly, scrubs its records, updates leaderboard & sync, and keeps other teams unaffected', async () => {
    const pngHeader = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
      0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x20, 0x00, 0x00, 0x00, 0x20,
      0x08, 0x02, 0x00, 0x00, 0x00, 0xfc, 0x18, 0xed, 0xa3, 0x00, 0x00, 0x00,
      0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ]);
    const medRes = await fetch(
      `${baseUrl}/api/media/upload?kind=TEAM_LOGO&eventId=${eventId}&teamId=${gammaId}&fileName=gamma.png`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'image/png', Authorization: `Bearer ${orgToken}` },
        body: pngHeader,
      },
    );
    expect(medRes.status).toBe(201);
    const { asset } = (await medRes.json()) as { asset: { id: string } };

    // Snapshot Alpha & Beta pre-delete balances and transactions
    const preAlphaDoc = (await db.collection(COLLECTIONS.teams).doc(alphaId).get()).data()!;
    const preBetaDoc = (await db.collection(COLLECTIONS.teams).doc(betaId).get()).data()!;
    const preAlphaTx = await db.collection(COLLECTIONS.transactions).where('teamId', '==', alphaId).get();

    // Organizer deletes Gamma after round completion
    const delRes = await fetch(`${baseUrl}/api/events/${eventId}/teams/${gammaId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    expect(delRes.status).toBe(200);
    const delJson = (await delRes.json()) as {
      ok: boolean;
      deletedTeamId: string;
      teamName: string;
      removedCounts: { members: number; bids: number; transactions: number };
    };
    expect(delJson.ok).toBe(true);
    expect(delJson.deletedTeamId).toBe(gammaId);
    expect(delJson.teamName).toBe('Gamma Breakers');
    expect(delJson.removedCounts.members).toBe(2);
    expect(delJson.removedCounts.bids).toBe(1);
    expect(delJson.removedCounts.transactions).toBeGreaterThanOrEqual(2);

    // 1. Deleted team & all associated DB records are gone and do NOT reappear on re-fetch
    expect((await db.collection(COLLECTIONS.teams).doc(gammaId).get()).exists).toBe(false);
    expect((await db.collection(COLLECTIONS.teamMembers).where('teamId', '==', gammaId).get()).size).toBe(0);
    expect((await db.collection(COLLECTIONS.bids).where('teamId', '==', gammaId).get()).size).toBe(0);
    expect((await db.collection(COLLECTIONS.transactions).where('teamId', '==', gammaId).get()).size).toBe(0);
    expect((await db.collection(COLLECTIONS.mediaAssets).doc(asset.id).get()).exists).toBe(false);

    // Removed Team Lead gets 404 on /teams/my-team
    const gammaMyTeam = await fetch(`${baseUrl}/api/events/${eventId}/teams/my-team`, {
      headers: { Authorization: `Bearer ${userGammaToken}` },
    });
    expect(gammaMyTeam.status).toBe(404);

    // 2. Teams list, leaderboard & projector live state no longer contain Gamma; Alpha & Beta remain intact
    const teamsRes = await fetch(`${baseUrl}/api/events/${eventId}/teams`, {
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    const teamsJson = (await teamsRes.json()) as { teams: Array<{ id: string }> };
    expect(teamsJson.teams.map((t) => t.id)).not.toContain(gammaId);
    expect(teamsJson.teams.map((t) => t.id)).toEqual(expect.arrayContaining([alphaId, betaId]));

    const lbRes = await fetch(`${baseUrl}/api/events/${eventId}/leaderboard`, {
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    const lbJson = (await lbRes.json()) as {
      leaderboard: Array<{ rank: number; teamId: string; balance: number }>;
    };
    expect(lbJson.leaderboard.map((r) => r.teamId)).toEqual([alphaId, betaId]);
    expect(lbJson.leaderboard[0]).toMatchObject({ rank: 1, teamId: alphaId, balance: preAlphaDoc.balance });
    expect(lbJson.leaderboard[1]).toMatchObject({ rank: 2, teamId: betaId, balance: preBetaDoc.balance });

    // 3. Other teams' transactions & completed round outcomes remain preserved cleanly
    const postAlphaTx = await db.collection(COLLECTIONS.transactions).where('teamId', '==', alphaId).get();
    expect(postAlphaTx.size).toBe(preAlphaTx.size);

    const historyRes = await fetch(`${baseUrl}/api/events/${eventId}/history`, {
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    const historyJson = (await historyRes.json()) as {
      rounds: Array<{ rankedBidders: Array<{ teamId: string }> }>;
      activities: Array<{ type: string }>;
    };
    expect(historyJson.rounds[0]?.rankedBidders.some((rb) => rb.teamId === alphaId)).toBe(true);
    expect(historyJson.rounds[0]?.rankedBidders.some((rb) => rb.teamId === gammaId)).toBe(false);
    expect(historyJson.activities.some((a) => a.type === 'TEAM_DELETED')).toBe(true);

    // 4. EventSync broadcast fired TEAM_DELETED
    const syncDoc = (await db.collection(COLLECTIONS.eventSync).doc(eventId).get()).data();
    expect(syncDoc?.lastReason).toBe('TEAM_DELETED');

    // 5. Team name lock was freed so "Gamma Breakers" can register again cleanly
    const reReg = await fetch(`${baseUrl}/api/events/${eventId}/teams`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userGammaToken}` },
      body: JSON.stringify({ name: 'Gamma Breakers' }),
    });
    expect(reReg.status).toBe(201);
  });
});
