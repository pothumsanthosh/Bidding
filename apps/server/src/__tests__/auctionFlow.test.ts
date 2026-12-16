import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMemoryFirestore } from '../db/memoryFirestore.js';
import { seedInitialData } from '../db/seed.js';
import { createApp } from '../app.js';

describe('Phase 6 & 7 — Configurable Auction Engine & Electronic Auction Template', () => {
  let server: http.Server;
  let baseUrl: string;
  let orgToken: string;
  let capAlphaToken: string;
  let capBetaToken: string;
  let capGammaToken: string;
  const eventId = 'evt_iete_electronic_auction';
  const alphaId = 'team_silicon_titans';
  const betaId = 'team_pulse_pioneers';
  let gammaId: string;

  beforeAll(async () => {
    const db = createMemoryFirestore();
    await seedInitialData(db);
    const app = createApp({ db, jwtSecret: 'test-secret-auction' });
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
    capAlphaToken = ((await aRes.json()) as { token: string }).token;

    const bRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'user.beta@college.edu', password: 'UserPass123!' }),
    });
    capBetaToken = ((await bRes.json()) as { token: string }).token;

    const gSignup = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'leadgamma3@college.edu',
        password: 'Password123!',
        displayName: 'Gamma Lead',
        portalRole: 'USER',
      }),
    });
    capGammaToken = ((await gSignup.json()) as { token: string }).token;

    const gTeam = await fetch(`${baseUrl}/api/events/${eventId}/teams`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${capGammaToken}`,
      },
      body: JSON.stringify({ name: 'Gamma Sparks' }),
    });
    gammaId = ((await gTeam.json()) as { team: { id: string } }).team.id;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('runs a full Electronic Auction round with blind secrecy, 3x win, untouched 2nd bidder, and +100 bonus', async () => {
    // Open Round 1 (VLSI Technology • HARD 3x, opening 300 -> Q39)
    const openRes = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ category: 'VLSI Technology', difficulty: 'HARD' }),
    });
    expect(openRes.status).toBe(201);
    const { round } = (await openRes.json()) as { round: { id: string } };

    // Invalid bid (not multiple of 100) rejected
    const badBid = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/bids`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${capAlphaToken}` },
      body: JSON.stringify({ teamId: alphaId, amount: 350, isPass: false }),
    });
    expect(badBid.status).toBe(400);

    // Alpha bids 1000, Beta bids 800, Gamma passes
    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/bids`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${capAlphaToken}` },
      body: JSON.stringify({ teamId: alphaId, amount: 1000, isPass: false }),
    });
    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/bids`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${capBetaToken}` },
      body: JSON.stringify({ teamId: betaId, amount: 800, isPass: false }),
    });
    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/bids`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${capGammaToken}` },
      body: JSON.stringify({ teamId: gammaId, amount: 0, isPass: true }),
    });

    // While BIDDING_OPEN, Beta must NOT see question or Alpha's bid amount
    const betaStateBefore = await fetch(`${baseUrl}/api/events/${eventId}/live/state`, {
      headers: { Authorization: `Bearer ${capBetaToken}` },
    });
    const betaJsonBefore = (await betaStateBefore.json()) as {
      currentRound: { question: unknown; rankedBidders: unknown[] };
    };
    expect(betaJsonBefore.currentRound.question).toBeNull();
    expect(betaJsonBefore.currentRound.rankedBidders).toEqual([]);

    // Lock, reveal bids, reveal question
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

    // Alpha answers Q39 correctly (3x on 1000 = 3000 total payout = +2000 net profit -> 7000)
    const ansRes = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${capAlphaToken}` },
      body: JSON.stringify({
        selectedOption: 'NOR',
      }),
    });
    expect(ansRes.status).toBe(200);

    // Complete round -> +100 bonus to Alpha, Beta, and Gamma
    const completeRes = await fetch(
      `${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/complete-round`,
      { method: 'POST', headers: { Authorization: `Bearer ${orgToken}` } },
    );
    expect(completeRes.status).toBe(200);

    const stateAfter = await fetch(`${baseUrl}/api/events/${eventId}/live/state`, {
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    const { teams } = (await stateAfter.json()) as {
      teams: Array<{ id: string; balance: number }>;
    };
    expect(teams.find((t) => t.id === alphaId)?.balance).toBe(7100);
    expect(teams.find((t) => t.id === betaId)?.balance).toBe(5100);
    expect(teams.find((t) => t.id === gammaId)?.balance).toBe(5100);
  });

  it('enforces 2-opportunity limit and recovery wheel eligibility & payout', async () => {
    // Round 2: Analog Electronics EASY (1.5x)
    const openRes = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ category: 'Analog Electronics', difficulty: 'EASY' }),
    });
    const { round } = (await openRes.json()) as { round: { id: string } };

    // Beta bids 1000, Gamma bids 700, Alpha bids 400
    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/bids`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${capBetaToken}` },
      body: JSON.stringify({ teamId: betaId, amount: 1000, isPass: false }),
    });
    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/bids`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${capGammaToken}` },
      body: JSON.stringify({ teamId: gammaId, amount: 700, isPass: false }),
    });
    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/bids`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${capAlphaToken}` },
      body: JSON.stringify({ teamId: alphaId, amount: 400, isPass: false }),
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

    // Beta (1st) answers WRONG -> loses 1000, escalates to Gamma (2nd)
    const miss1 = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ isCorrect: false }),
    });
    const m1Json = (await miss1.json()) as { round: { status: string } };
    expect(m1Json.round.status).toBe('SECOND_BIDDER_ANSWERING');

    // Gamma (2nd) times out -> loses 700, round ends (NO 3rd opportunity for Alpha)
    const miss2 = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ timedOut: true }),
    });
    const m2Json = (await miss2.json()) as { round: { status: string } };
    expect(m2Json.round.status).toBe('AUCTION_COMPLETED');

    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/complete-round`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${orgToken}` },
    });

    // Beta: 5100 - 1000 + 100 = 4200 (< 5000 -> eligible for Recovery!)
    // Gamma: 5100 - 700 + 100 = 4500 (< 5000 -> eligible for Recovery!)
    // Alpha: 7100 + 100 = 7200 (>= 5000 -> NOT eligible for Recovery!)
    const alphaSpinDenied = await fetch(`${baseUrl}/api/events/${eventId}/live/recovery/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${capAlphaToken}` },
      body: JSON.stringify({ teamId: alphaId }),
    });
    expect(alphaSpinDenied.status).toBe(400);

    const betaSpin = await fetch(`${baseUrl}/api/events/${eventId}/live/recovery/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${capBetaToken}` },
      body: JSON.stringify({ teamId: betaId }),
    });
    expect(betaSpin.status).toBe(200);
    const spinPayload = (await betaSpin.json()) as {
      chosenTopic: string;
      question: { id: string } | null;
    };
    expect(spinPayload.chosenTopic).toBeTruthy();

    // Look up the genuine seeded answer for the drawn ECE recovery question
    const qBankRes = await fetch(`${baseUrl}/api/events/${eventId}/questions`, {
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    const { questions } = (await qBankRes.json()) as {
      questions: Array<{ id: string; correctAnswer: string }>;
    };
    const drawnQ = questions.find((q) => q.id === spinPayload.question?.id);

    // Beta answers recovery correctly -> +500 -> 4700
    const recAns = await fetch(`${baseUrl}/api/events/${eventId}/live/recovery/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${capBetaToken}` },
      body: JSON.stringify({
        teamId: betaId,
        questionId: spinPayload.question?.id ?? null,
        selectedOption: drawnQ?.correctAnswer,
      }),
    });
    expect(recAns.status).toBe(200);
    const recResult = (await recAns.json()) as { isCorrect: boolean; rewardAwarded: number };
    expect(recResult.isCorrect).toBe(true);
    expect(recResult.rewardAwarded).toBe(500);

    // Second spin attempt for Beta rejected
    const secondSpin = await fetch(`${baseUrl}/api/events/${eventId}/live/recovery/spin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${capBetaToken}` },
      body: JSON.stringify({ teamId: betaId }),
    });
    expect(secondSpin.status).toBe(400);
  });
});
