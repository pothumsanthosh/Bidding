import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COLLECTIONS } from '../db/firestoreTypes.js';
import { createMemoryFirestore, type MemoryFirestore } from '../db/memoryFirestore.js';
import { seedInitialData } from '../db/seed.js';
import { createApp } from '../app.js';

describe('Pause/Resume Live Auction & Restart Event (End-to-End)', () => {
  let db: MemoryFirestore;
  let server: http.Server;
  let baseUrl: string;
  let orgToken: string;
  let otherOrgToken: string;
  let creatorToken: string;
  let userAlphaToken: string;
  let userBetaToken: string;

  const eventId = 'evt_iete_electronic_auction';
  const alphaId = 'team_silicon_titans';
  const betaId = 'team_pulse_pioneers';

  beforeAll(async () => {
    db = createMemoryFirestore();
    await seedInitialData(db);
    const app = createApp({ db, jwtSecret: 'test-secret-pause-restart' });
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
    userBetaToken = await login('user.beta@college.edu', 'UserPass123!');

    const regOther = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'other.pause.org@college.edu',
        password: 'Password123!',
        displayName: 'Other Organizer',
        portalRole: 'ORGANIZER',
      }),
    });
    otherOrgToken = ((await regOther.json()) as { token: string }).token;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('1-5 & 10. enforces Pause/Resume across event, active bidding timer, RBAC, and eventSync', async () => {
    // Open Round 1 Q1 with 40s bidding countdown
    const openRes = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({
        category: 'Analog Electronics',
        difficulty: 'EASY',
        questionId: 'ea40_q01',
        selectionMode: 'MANUAL',
        stageRound: 1,
        biddingTimeSeconds: 40,
      }),
    });
    expect(openRes.status).toBe(201);
    const { round } = (await openRes.json()) as { round: { id: string } };

    // Alpha submits first blind bid
    const firstBid = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/bids`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAlphaToken}` },
      body: JSON.stringify({ teamId: alphaId, amount: 400, isPass: false }),
    });
    expect(firstBid.status).toBe(201);

    // Pin exact 18s remaining on biddingDeadlineAt to assert accurate freeze & restore
    const eighteenSecAhead = new Date(Date.now() + 18_000).toISOString();
    await db
      .collection(COLLECTIONS.auctionRounds)
      .doc(round.id)
      .update({ biddingDeadlineAt: eighteenSecAhead });

    // Unauthorized accounts cannot pause, resume, or restart
    for (const token of [userAlphaToken, creatorToken, otherOrgToken]) {
      const pDeny = await fetch(`${baseUrl}/api/events/${eventId}/live/pause`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(pDeny.status).toBe(403);

      const rDeny = await fetch(`${baseUrl}/api/events/${eventId}/live/resume`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(rDeny.status).toBe(403);

      const rstDeny = await fetch(`${baseUrl}/api/events/${eventId}/restart`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ confirmAction: true, idempotencyKey: `unauth-rst-${Math.random()}` }),
      });
      expect(rstDeny.status).toBe(403);
    }

    // Organizer pauses live auction
    const pauseRes = await fetch(`${baseUrl}/api/events/${eventId}/live/pause`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    expect(pauseRes.status).toBe(200);
    const pauseJson = (await pauseRes.json()) as {
      eventStatus: string;
      round: { status: string; pausedFromStatus: string; remainingMsOnPause: number; biddingDeadlineAt: string | null };
    };
    expect(pauseJson.eventStatus).toBe('PAUSED');
    expect(pauseJson.round.status).toBe('PAUSED');
    expect(pauseJson.round.pausedFromStatus).toBe('BIDDING_OPEN');
    expect(pauseJson.round.biddingDeadlineAt).toBeNull();
    expect(pauseJson.round.remainingMsOnPause).toBeGreaterThan(15_000);
    expect(pauseJson.round.remainingMsOnPause).toBeLessThanOrEqual(18_000);

    // EventSync doc updated with PAUSED status for Organizer, Team & Projector subscribers
    const syncPaused = (await db.collection(COLLECTIONS.eventSync).doc(eventId).get()).data();
    expect(syncPaused?.eventStatus).toBe('PAUSED');
    expect(syncPaused?.roundStatus).toBe('PAUSED');
    expect(syncPaused?.lastReason).toBe('EVENT_PAUSED');

    // Public/Projector & User views see PAUSED status clearly
    const projPaused = await fetch(`${baseUrl}/api/events/${eventId}/live/state`);
    const projPausedJson = (await projPaused.json()) as {
      event: { status: string };
      currentRound: { status: string; pausedFromStatus: string; remainingMsOnPause: number };
    };
    expect(projPausedJson.event.status).toBe('PAUSED');
    expect(projPausedJson.currentRound.status).toBe('PAUSED');

    // Beta bidding is blocked by backend while paused
    const pausedBid = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/bids`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userBetaToken}` },
      body: JSON.stringify({ teamId: betaId, amount: 300, isPass: false }),
    });
    expect(pausedBid.status).toBe(400);

    // Round progression / timeout auto-advance does NOT fire while paused
    const lockPaused = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/lock-bids`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    expect(lockPaused.status).toBe(400);

    const checkTimeoutPaused = await fetch(
      `${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/check-timeout`,
      { method: 'POST', headers: { Authorization: `Bearer ${orgToken}` } },
    );
    const timeoutJson = (await checkTimeoutPaused.json()) as { processed: boolean };
    expect(timeoutJson.processed).toBe(false);

    // Resume live auction -> restores LIVE status & remaining ~18s countdown (not full 40s!)
    const resumeRes = await fetch(`${baseUrl}/api/events/${eventId}/live/resume`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    expect(resumeRes.status).toBe(200);
    const resumeJson = (await resumeRes.json()) as {
      eventStatus: string;
      round: { status: string; biddingDeadlineAt: string; remainingMsOnPause: number | null };
    };
    expect(resumeJson.eventStatus).toBe('LIVE');
    expect(resumeJson.round.status).toBe('BIDDING_OPEN');
    expect(resumeJson.round.remainingMsOnPause).toBeNull();
    const restoredRemaining = new Date(resumeJson.round.biddingDeadlineAt).getTime() - Date.now();
    expect(restoredRemaining).toBeGreaterThan(14_000);
    expect(restoredRemaining).toBeLessThanOrEqual(18_500);

    const syncResumed = (await db.collection(COLLECTIONS.eventSync).doc(eventId).get()).data();
    expect(syncResumed?.eventStatus).toBe('LIVE');
    expect(syncResumed?.lastReason).toBe('EVENT_RESUMED');

    // Beta can now bid cleanly and round completes normally (Alpha wins +500 net + 100 bonus -> 5600; Beta -> 5100)
    const betaBid = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/bids`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userBetaToken}` },
      body: JSON.stringify({ teamId: betaId, amount: 300, isPass: false }),
    });
    expect(betaBid.status).toBe(201);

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

    // Wait: Alpha bid 400 (1st) but wait — in first test run Beta bid 300. Let's submit Alpha answer!
    const ansRes = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAlphaToken}` },
      body: JSON.stringify({ selectedOption: 'Voltage follower' }),
    });
    expect(ansRes.status).toBe(200);
    const compRes = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/complete-round`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    expect(compRes.status).toBe(200);
  });

  it('6-9, 11, 12. restarts event atomically, preserves questions/teams/history archive, blocks stale bids & allows fresh run', async () => {
    // Move to Stage 2 & open a second active unfinished round + skip a question to confirm full reset
    await fetch(`${baseUrl}/api/events/${eventId}/live/stage-round`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ targetStageRound: 2, skipRemaining: true, confirmAction: true }),
    });

    const round2Res = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({
        category: 'Analog Electronics',
        difficulty: 'MEDIUM',
        selectionMode: 'AUTO',
        stageRound: 2,
      }),
    });
    expect(round2Res.status).toBe(201);
    const { round: staleRound2 } = (await round2Res.json()) as { round: { id: string } };

    // Snapshot question count & team count before restart
    const preQuestions = await db.collection(COLLECTIONS.questions).where('eventId', '==', eventId).get();
    const preTeams = await db.collection(COLLECTIONS.teams).where('eventId', '==', eventId).get();
    const preTeamMembers = await db.collection(COLLECTIONS.teamMembers).where('eventId', '==', eventId).get();

    // Restart event cleanly with idempotencyKey
    const restartKey = 'restart-qa-run1-0001';
    const restartRes = await fetch(`${baseUrl}/api/events/${eventId}/restart`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ confirmAction: true, idempotencyKey: restartKey }),
    });
    expect(restartRes.status).toBe(200);
    const restartJson = (await restartRes.json()) as {
      ok: boolean;
      archivedRunId: string;
      runNumber: number;
      archivedCounts: { rounds: number; bids: number; transactions: number };
      event: { status: string; activeStageRound: number; runNumber: number; inviteCode: string };
    };
    expect(restartJson.ok).toBe(true);
    expect(restartJson.runNumber).toBe(2);
    expect(restartJson.archivedCounts.rounds).toBeGreaterThanOrEqual(2);
    expect(restartJson.archivedCounts.bids).toBeGreaterThanOrEqual(2);
    expect(restartJson.archivedCounts.transactions).toBeGreaterThanOrEqual(2);
    expect(restartJson.event.status).toBe('REGISTRATION_OPEN');
    expect(restartJson.event.activeStageRound).toBe(1);
    expect(restartJson.event.inviteCode).toBe('IETE-EA26');

    // Duplicate restart request blocked with 409
    const dupRestart = await fetch(`${baseUrl}/api/events/${eventId}/restart`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ confirmAction: true, idempotencyKey: restartKey }),
    });
    expect(dupRestart.status).toBe(409);

    // EventSync notified connected clients of reset
    const syncRestart = (await db.collection(COLLECTIONS.eventSync).doc(eventId).get()).data();
    expect(syncRestart?.lastReason).toBe('EVENT_RESTARTED');
    expect(syncRestart?.runNumber).toBe(2);
    expect(syncRestart?.currentRoundId).toBeNull();

    // Preserved questions, diagrams, teams & memberships intact, with used/skipped cleared & balances reset to 5000
    const postQuestions = await db.collection(COLLECTIONS.questions).where('eventId', '==', eventId).get();
    const postTeams = await db.collection(COLLECTIONS.teams).where('eventId', '==', eventId).get();
    const postTeamMembers = await db.collection(COLLECTIONS.teamMembers).where('eventId', '==', eventId).get();
    expect(postQuestions.size).toBe(preQuestions.size);
    expect(postTeams.size).toBe(preTeams.size);
    expect(postTeamMembers.size).toBe(preTeamMembers.size);
    for (const qDoc of postQuestions.docs) {
      expect(qDoc.data()?.usedInRoundId).toBeNull();
      expect(qDoc.data()?.skippedAt).toBeNull();
    }
    for (const tDoc of postTeams.docs) {
      expect(tDoc.data()?.balance).toBe(5000);
      expect(tDoc.data()?.correctAnswers).toBe(0);
      expect(tDoc.data()?.incorrectAnswers).toBe(0);
      expect(tDoc.data()?.recoveryUsed).toBe(0);
    }

    // Active runtime collections cleared for fresh run
    const postRounds = await db.collection(COLLECTIONS.auctionRounds).where('eventId', '==', eventId).get();
    const postBids = await db.collection(COLLECTIONS.bids).where('eventId', '==', eventId).get();
    const postTx = await db.collection(COLLECTIONS.transactions).where('eventId', '==', eventId).get();
    expect(postRounds.size).toBe(0);
    expect(postBids.size).toBe(0);
    expect(postTx.size).toBe(0);

    // Previous-run history archived & exposed via /history
    const historyRes = await fetch(`${baseUrl}/api/events/${eventId}/history`, {
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    expect(historyRes.status).toBe(200);
    const historyJson = (await historyRes.json()) as {
      runArchives: Array<{ id: string; runNumber: number; roundsCount: number; finalStandings: Array<{ teamId: string }> }>;
      activities: Array<{ type: string }>;
    };
    expect(historyJson.runArchives).toHaveLength(1);
    expect(historyJson.runArchives[0]?.id).toBe(restartJson.archivedRunId);
    expect(historyJson.runArchives[0]?.runNumber).toBe(1);
    expect(historyJson.runArchives[0]?.finalStandings.length).toBeGreaterThanOrEqual(2);
    expect(historyJson.activities.some((a) => a.type === 'EVENT_RESTARTED')).toBe(true);

    // Stale client cannot submit bid using pre-restart roundId
    const staleBid = await fetch(
      `${baseUrl}/api/events/${eventId}/live/rounds/${staleRound2.id}/bids`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAlphaToken}` },
        body: JSON.stringify({ teamId: alphaId, amount: 500, isPass: false }),
      },
    );
    expect(staleBid.status).toBe(400);

    // Fresh run from the beginning works smoothly!
    const freshOpen = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds`, {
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
    expect(freshOpen.status).toBe(201);
    const { round: freshRound } = (await freshOpen.json()) as {
      round: { id: string; roundNumber: number };
    };
    expect(freshRound.roundNumber).toBe(1);

    const freshBid = await fetch(
      `${baseUrl}/api/events/${eventId}/live/rounds/${freshRound.id}/bids`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAlphaToken}` },
        body: JSON.stringify({ teamId: alphaId, amount: 200, isPass: false }),
      },
    );
    expect(freshBid.status).toBe(201);
  });
});
