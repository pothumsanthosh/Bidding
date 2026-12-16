import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ELECTRONIC_AUCTION_CONFIG, IETE_RECOVERY_TOPICS } from '@auction-hub/shared';
import { COLLECTIONS } from '../db/firestoreTypes.js';
import { createMemoryFirestore, type MemoryFirestore } from '../db/memoryFirestore.js';
import { seedInitialData } from '../db/seed.js';
import { createApp } from '../app.js';

describe('Bug Fixes 1–5 & 7 — Server Regression Suite', () => {
  let db: MemoryFirestore;
  let server: http.Server;
  let baseUrl: string;
  let orgToken: string;
  let leadAlphaToken: string;
  let leadBetaToken: string;
  let leadGammaToken: string;
  const eventId = 'evt_iete_electronic_auction';
  const alphaId = 'team_silicon_titans';
  const betaId = 'team_pulse_pioneers';
  let gammaId: string;

  beforeAll(async () => {
    db = createMemoryFirestore();
    await seedInitialData(db);
    const app = createApp({ db, jwtSecret: 'test-secret-bugfix' });
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    const orgRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'organizer@college.edu', password: 'OrganizerPass123!' }),
    });
    orgToken = ((await orgRes.json()) as { token: string }).token;

    const aRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'user.alpha@college.edu', password: 'UserPass123!' }),
    });
    leadAlphaToken = ((await aRes.json()) as { token: string }).token;

    const bRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'user.beta@college.edu', password: 'UserPass123!' }),
    });
    leadBetaToken = ((await bRes.json()) as { token: string }).token;

    const gSignup = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'gamma.reg@college.edu',
        password: 'Password123!',
        displayName: 'Gamma Team Lead',
        portalRole: 'USER',
      }),
    });
    leadGammaToken = ((await gSignup.json()) as { token: string }).token;

    const gTeam = await fetch(`${baseUrl}/api/events/${eventId}/teams`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${leadGammaToken}` },
      body: JSON.stringify({ name: 'Gamma Resistors' }),
    });
    gammaId = ((await gTeam.json()) as { team: { id: string } }).team.id;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('1 & 2. pauses and resumes a round cleanly while preserving remaining answer time and blocking unauthorized resume', async () => {
    const openRes = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ category: 'Analog Electronics', difficulty: 'EASY' }),
    });
    const { round } = (await openRes.json()) as { round: { id: string } };

    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/bids`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${leadAlphaToken}` },
      body: JSON.stringify({ teamId: alphaId, amount: 500, isPass: false }),
    });
    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/bids`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${leadBetaToken}` },
      body: JSON.stringify({ teamId: betaId, amount: 300, isPass: false }),
    });
    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/bids`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${leadGammaToken}` },
      body: JSON.stringify({ teamId: gammaId, amount: 100, isPass: false }),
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

    // Set exact remaining deadline = +12s from now to verify preservation across pause/resume
    const twelveSecAhead = new Date(Date.now() + 12_000).toISOString();
    await db
      .collection(COLLECTIONS.auctionRounds)
      .doc(round.id)
      .update({ attemptDeadlineAt: twelveSecAhead });

    const pauseRes = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/pause`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    expect(pauseRes.status).toBe(200);
    const pausedJson = (await pauseRes.json()) as {
      round: { status: string; pausedFromStatus: string; remainingMsOnPause: number };
    };
    expect(pausedJson.round.status).toBe('PAUSED');
    expect(pausedJson.round.pausedFromStatus).toBe('FIRST_BIDDER_ANSWERING');
    expect(pausedJson.round.remainingMsOnPause).toBeGreaterThan(9_000);
    expect(pausedJson.round.remainingMsOnPause).toBeLessThanOrEqual(12_000);

    // Unauthorized team lead cannot resume
    const unauthResume = await fetch(
      `${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/resume`,
      { method: 'POST', headers: { Authorization: `Bearer ${leadAlphaToken}` } },
    );
    expect(unauthResume.status).toBe(403);

    // Organizer resumes -> restores FIRST_BIDDER_ANSWERING with ~12s preserved (NOT full 30s!)
    const resumeRes = await fetch(
      `${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/resume`,
      { method: 'POST', headers: { Authorization: `Bearer ${orgToken}` } },
    );
    expect(resumeRes.status).toBe(200);
    const resumedJson = (await resumeRes.json()) as {
      round: { status: string; attemptDeadlineAt: string };
    };
    expect(resumedJson.round.status).toBe('FIRST_BIDDER_ANSWERING');
    const restoredRemaining =
      new Date(resumedJson.round.attemptDeadlineAt).getTime() - Date.now();
    expect(restoredRemaining).toBeGreaterThan(8_000);
    expect(restoredRemaining).toBeLessThanOrEqual(12_500);

    // 3, 4, 5, 6. Expire 1st bidder's deadline on server -> late answer rejected (400) AND auto-moves to 2nd bidder!
    const pastIso = new Date(Date.now() - 2_000).toISOString();
    await db
      .collection(COLLECTIONS.auctionRounds)
      .doc(round.id)
      .update({ attemptDeadlineAt: pastIso });

    const lateAlpha = await fetch(
      `${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/answer`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${leadAlphaToken}` },
        body: JSON.stringify({ selectedOption: '-5' }),
      },
    );
    expect(lateAlpha.status).toBe(400);

    // State must now be SECOND_BIDDER_ANSWERING for Beta, with Alpha penalized (-500 -> 4500)
    const stateAfterFirstTimeout = await fetch(`${baseUrl}/api/events/${eventId}/live/state`, {
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    const state1 = (await stateAfterFirstTimeout.json()) as {
      currentRound: { status: string; activeAttemptIndex: number };
      teams: Array<{ id: string; balance: number }>;
    };
    expect(state1.currentRound.status).toBe('SECOND_BIDDER_ANSWERING');
    expect(state1.currentRound.activeAttemptIndex).toBe(1);
    expect(state1.teams.find((t) => t.id === alphaId)?.balance).toBe(4500);

    // Expire 2nd bidder's deadline -> automatic timeout completes auction (NO 3rd opportunity for Gamma!)
    await db
      .collection(COLLECTIONS.auctionRounds)
      .doc(round.id)
      .update({ attemptDeadlineAt: pastIso });

    const stateAfterSecondTimeout = await fetch(`${baseUrl}/api/events/${eventId}/live/state`, {
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    const state2 = (await stateAfterSecondTimeout.json()) as {
      currentRound: { status: string };
      teams: Array<{ id: string; balance: number }>;
    };
    expect(state2.currentRound.status).toBe('AUCTION_COMPLETED');
    expect(state2.teams.find((t) => t.id === betaId)?.balance).toBe(4700);
    expect(state2.teams.find((t) => t.id === gammaId)?.balance).toBe(5000);

    // Complete round so Alpha & Beta become eligible for Recovery (< 5000)
    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/complete-round`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
  });

  it('9, 10, 11. persists unfinished recovery session, validates genuine ECE answers, and blocks duplicate recovery', async () => {
    // Check all 8 seeded ECE recovery questions are genuine (not "Option A")
    const qRes = await fetch(`${baseUrl}/api/events/${eventId}/questions`, {
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    const { questions } = (await qRes.json()) as {
      questions: Array<{ category: string; correctAnswer: string; isRecoveryPool: boolean }>;
    };
    const recPool = questions.filter((q) => q.isRecoveryPool);
    expect(recPool.length).toBeGreaterThanOrEqual(8);
    for (const topic of IETE_RECOVERY_TOPICS) {
      const q = recPool.find((item) => item.category === topic);
      expect(q).toBeDefined();
      expect(q?.correctAnswer).not.toBe('Option A');
    }

    // Alpha spins recovery wheel -> session stays PENDING_ANSWER
    const spin1 = await fetch(`${baseUrl}/api/events/${eventId}/live/recovery/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${leadAlphaToken}` },
      body: JSON.stringify({ teamId: alphaId }),
    });
    expect(spin1.status).toBe(200);
    const s1Json = (await spin1.json()) as {
      chosenTopic: string;
      resumed: boolean;
      question: { id: string; prompt: string; options: string[] };
    };
    expect(s1Json.resumed).toBe(false);
    expect(s1Json.question).toBeTruthy();

    // Closing modal and reopening (calling live/state and spin again) restores the exact unfinished session!
    const liveWithPending = await fetch(`${baseUrl}/api/events/${eventId}/live/state`, {
      headers: { Authorization: `Bearer ${leadAlphaToken}` },
    });
    const liveJson = (await liveWithPending.json()) as {
      activeRecoverySession: { chosenTopic: string; question: { id: string } } | null;
    };
    expect(liveJson.activeRecoverySession?.chosenTopic).toBe(s1Json.chosenTopic);
    expect(liveJson.activeRecoverySession?.question.id).toBe(s1Json.question.id);

    const spinReopen = await fetch(`${baseUrl}/api/events/${eventId}/live/recovery/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${leadAlphaToken}` },
      body: JSON.stringify({ teamId: alphaId }),
    });
    expect(spinReopen.status).toBe(200);
    const reopenedJson = (await spinReopen.json()) as {
      resumed: boolean;
      question: { id: string };
    };
    expect(reopenedJson.resumed).toBe(true);
    expect(reopenedJson.question.id).toBe(s1Json.question.id);

    // Look up the genuine correct answer for that question and submit before deadline -> +500 credits
    const fullQ = questions.find((q) => (q as unknown as { id: string }).id === s1Json.question.id)!;
    const ansRes = await fetch(`${baseUrl}/api/events/${eventId}/live/recovery/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${leadAlphaToken}` },
      body: JSON.stringify({
        teamId: alphaId,
        questionId: s1Json.question.id,
        selectedOption: fullQ.correctAnswer,
      }),
    });
    expect(ansRes.status).toBe(200);
    const ansJson = (await ansRes.json()) as { isCorrect: boolean; rewardAwarded: number };
    expect(ansJson.isCorrect).toBe(true);
    expect(ansJson.rewardAwarded).toBe(500);

    // Duplicate recovery spin is rejected
    const dupSpin = await fetch(`${baseUrl}/api/events/${eventId}/live/recovery/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${leadAlphaToken}` },
      body: JSON.stringify({ teamId: alphaId }),
    });
    expect(dupSpin.status).toBe(400);

    // Beta spins recovery and lets 30s deadline expire -> rejected late & marked used
    const betaSpin = await fetch(`${baseUrl}/api/events/${eventId}/live/recovery/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${leadBetaToken}` },
      body: JSON.stringify({ teamId: betaId }),
    });
    expect(betaSpin.status).toBe(200);
    await db
      .collection(COLLECTIONS.recoverySessions)
      .doc(`${eventId}_${betaId}`)
      .update({ deadlineAt: new Date(Date.now() - 1000).toISOString() });
    const lateRec = await fetch(`${baseUrl}/api/events/${eventId}/live/recovery/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${leadBetaToken}` },
      body: JSON.stringify({ teamId: betaId, questionId: null, selectedOption: 'X' }),
    });
    expect(lateRec.status).toBe(400);
  });

  it('12. enforces negative deduction for OFFLINE_BID_LOSS and rejects positive loss amounts', async () => {
    const badLoss = await fetch(`${baseUrl}/api/events/${eventId}/credits/offline-reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({
        batchReference: 'OFF-SIGN-CHECK',
        entries: [
          {
            id: 's1',
            teamId: gammaId,
            roundNumber: 1,
            actionType: 'OFFLINE_BID_LOSS',
            amount: 200,
            reason: 'Wrong positive sign',
            externalSlipRef: 'SLIP-SIGN-1',
          },
        ],
        confirmCommit: true,
      }),
    });
    expect(badLoss.status).toBe(400);

    const goodLoss = await fetch(`${baseUrl}/api/events/${eventId}/credits/offline-reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({
        batchReference: 'OFF-SIGN-OK',
        entries: [
          {
            id: 's2',
            teamId: gammaId,
            roundNumber: 1,
            actionType: 'OFFLINE_BID_LOSS',
            amount: -200,
            reason: 'Verified paper bid loss',
            externalSlipRef: 'SLIP-SIGN-2',
          },
        ],
        confirmCommit: true,
      }),
    });
    expect(goodLoss.status).toBe(201);
    const gJson = (await goodLoss.json()) as {
      preview: Array<{ currentBalance: number; delta: number; projectedBalance: number }>;
    };
    expect(gJson.preview[0].delta).toBe(-200);
    expect(gJson.preview[0].projectedBalance).toBe(gJson.preview[0].currentBalance - 200);
  });

  it('7 & 8. rejects rounds and prevents returning COMPLETED or CANCELLED events to LIVE', async () => {
    // Organizer marks main event COMPLETED -> cannot open new round or revert to LIVE
    await fetch(`${baseUrl}/api/events/${eventId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ status: 'COMPLETED' }),
    });

    const roundOnCompleted = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ category: 'Analog Electronics', difficulty: 'EASY' }),
    });
    expect(roundOnCompleted.status).toBe(400);

    const revertLive = await fetch(`${baseUrl}/api/events/${eventId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ status: 'LIVE' }),
    });
    expect(revertLive.status).toBe(400);

    // Organizer creates a second event, cancels it, and verifies rounds are rejected
    const cRes = await fetch(`${baseUrl}/api/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({
        templateId: 'electronic-auction-iete',
        name: 'Cancelled Event Test',
        description: 'Testing cancelled event auction guardrails.',
        category: 'Electronics',
        mode: 'ONLINE',
        startsAt: '2026-12-25T10:00:00.000Z',
        visibility: 'PUBLIC',
        themeColor: '#43D9C5',
        publishNow: true,
        config: ELECTRONIC_AUCTION_CONFIG,
      }),
    });
    const cancelledId = ((await cRes.json()) as { event: { id: string } }).event.id;

    await fetch(`${baseUrl}/api/events/${cancelledId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ status: 'CANCELLED' }),
    });

    const roundOnCancelled = await fetch(`${baseUrl}/api/events/${cancelledId}/live/rounds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ category: 'Analog Electronics', difficulty: 'EASY' }),
    });
    expect(roundOnCancelled.status).toBe(400);
  });
});
