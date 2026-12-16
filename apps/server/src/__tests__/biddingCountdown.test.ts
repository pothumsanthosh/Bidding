import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../db/schema.js';
import { seedInitialData } from '../db/seed.js';
import { createApp } from '../app.js';
import { RealtimeHub } from '../realtime/hub.js';
import { processAllExpiredDeadlines } from '../engine/auctionService.js';

describe('Server-Authoritative Automatic Bidding Countdown', () => {
  const dbPath = path.join(os.tmpdir(), `auction-hub-bid-timer-${Date.now()}.sqlite`);
  let server: http.Server;
  let baseUrl: string;
  let orgToken: string;
  let alphaToken: string;
  let betaToken: string;
  const eventId = 'evt_iete_electronic_auction';
  const alphaId = 'team_silicon_titans';
  const betaId = 'team_pulse_pioneers';
  let db = createDatabase(dbPath);

  beforeAll(async () => {
    seedInitialData(db);
    const hub = new RealtimeHub();
    const app = createApp({ db, jwtSecret: 'test-secret-bid-timer', hub });
    server = http.createServer(app);
    hub.attach(server);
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
    alphaToken = await login('user.alpha@college.edu', 'UserPass123!');
    betaToken = await login('user.beta@college.edu', 'UserPass123!');
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
    if (fs.existsSync(`${dbPath}-wal`)) fs.unlinkSync(`${dbPath}-wal`);
    if (fs.existsSync(`${dbPath}-shm`)) fs.unlinkSync(`${dbPath}-shm`);
  });

  it('auto-locks expired bidding once across concurrent clients, rejects late bids, and keeps bids/question private', async () => {
    // Open Q1 with custom 20s bidding window
    const openRes = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({
        category: 'Analog Electronics',
        difficulty: 'EASY',
        questionId: 'ea40_q01',
        selectionMode: 'MANUAL',
        biddingTimeSeconds: 20,
      }),
    });
    expect(openRes.status).toBe(201);
    const { round } = (await openRes.json()) as {
      round: { id: string; biddingTimeSeconds: number; biddingDeadlineAt: string };
    };
    expect(round.biddingTimeSeconds).toBe(20);
    expect(round.biddingDeadlineAt).toBeTruthy();

    // Team Alpha submits a valid bid before deadline
    const bidRes = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/bids`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${alphaToken}` },
      body: JSON.stringify({ teamId: alphaId, amount: 400, isPass: false }),
    });
    expect(bidRes.status).toBe(201);

    // Expire bidding_deadline_at on server clock
    db.prepare(`UPDATE auction_rounds SET bidding_deadline_at = ? WHERE id = ?`).run(
      new Date(Date.now() - 2000).toISOString(),
      round.id,
    );

    // Team Beta tries submitting a LATE bid -> MUST be rejected (400) AND auto-lock the round!
    const lateBidRes = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/bids`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${betaToken}` },
      body: JSON.stringify({ teamId: betaId, amount: 900, isPass: false }),
    });
    expect(lateBidRes.status).toBe(400);

    // Simulate 5 concurrent clients firing /check-timeout simultaneously -> zero duplicates
    const checks = await Promise.all(
      [1, 2, 3, 4, 5].map(() =>
        fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/check-timeout`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${betaToken}` },
        }).then((r) => r.json() as Promise<{ processed: boolean }>),
      ),
    );
    expect(checks.filter((c) => c.processed).length).toBe(0);

    // Exactly ONE BIDS_LOCKED activity logged for this round
    const lockLogs = db
      .prepare(`SELECT COUNT(*) as cnt FROM event_activities WHERE event_id = ? AND type = 'BIDS_LOCKED'`)
      .get(eventId) as { cnt: number };
    expect(lockLogs.cnt).toBe(1);

    // Question & private bids still NOT revealed to Beta while BIDS_LOCKED
    const betaState = await fetch(`${baseUrl}/api/events/${eventId}/live/state`, {
      headers: { Authorization: `Bearer ${betaToken}` },
    });
    const betaJson = (await betaState.json()) as {
      currentRound: { status: string; question: unknown; rankedBidders: unknown[] };
    };
    expect(betaJson.currentRound.status).toBe('BIDS_LOCKED');
    expect(betaJson.currentRound.question).toBeNull();
    expect(betaJson.currentRound.rankedBidders).toEqual([]);

    // Finish round normally: reveal-bids -> reveal-question -> answer -> complete-round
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
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${alphaToken}` },
      body: JSON.stringify({ selectedOption: 'Voltage follower' }),
    });
    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/complete-round`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
  });

  it('supports early manual lock cancelling deadline, pause/resume preservation, and server restart recovery', async () => {
    // Open Q2 with 40s bidding window
    const r2Res = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({
        category: 'Analog Electronics',
        difficulty: 'EASY',
        questionId: 'ea40_q02',
        selectionMode: 'MANUAL',
        biddingTimeSeconds: 40,
      }),
    });
    const r2 = ((await r2Res.json()) as { round: { id: string } }).round;

    // Preserve remaining bidding time across Pause & Resume
    db.prepare(`UPDATE auction_rounds SET bidding_deadline_at = ? WHERE id = ?`).run(
      new Date(Date.now() + 14_000).toISOString(),
      r2.id,
    );
    const pausedRes = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${r2.id}/pause`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    const pausedJson = (await pausedRes.json()) as {
      round: { pausedFromStatus: string; remainingMsOnPause: number; biddingDeadlineAt: string | null };
    };
    expect(pausedJson.round.pausedFromStatus).toBe('BIDDING_OPEN');
    expect(pausedJson.round.biddingDeadlineAt).toBeNull();
    expect(pausedJson.round.remainingMsOnPause).toBeGreaterThan(10_000);
    expect(pausedJson.round.remainingMsOnPause).toBeLessThanOrEqual(14_000);

    const resumedRes = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${r2.id}/resume`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    const resumedJson = (await resumedRes.json()) as {
      round: { status: string; biddingDeadlineAt: string };
    };
    expect(resumedJson.round.status).toBe('BIDDING_OPEN');
    const remAfterResume = new Date(resumedJson.round.biddingDeadlineAt).getTime() - Date.now();
    expect(remAfterResume).toBeGreaterThan(9_000);
    expect(remAfterResume).toBeLessThanOrEqual(14_500);

    // Manual early lock clears biddingDeadlineAt safely
    const manualLock = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${r2.id}/lock-bids`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    expect(manualLock.status).toBe(200);
    const lockedJson = (await manualLock.json()) as {
      round: { status: string; biddingDeadlineAt: string | null };
    };
    expect(lockedJson.round.status).toBe('BIDS_LOCKED');
    expect(lockedJson.round.biddingDeadlineAt).toBeNull();

    await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${r2.id}/end-turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ confirmAction: true }),
    });

    // Server restart recovery test: open Q3 with 30s, close HTTP server + DB handle, reopen fresh DB + App!
    const r3Res = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({
        category: 'Digital Electronics',
        difficulty: 'EASY',
        questionId: 'ea40_q03',
        selectionMode: 'MANUAL',
        biddingTimeSeconds: 30,
      }),
    });
    const r3 = ((await r3Res.json()) as { round: { id: string; biddingDeadlineAt: string } }).round;
    const savedDeadline = r3.biddingDeadlineAt;

    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();

    // Simulate server restarting from disk SQLite
    db = createDatabase(dbPath);
    const restartedHub = new RealtimeHub();
    const restartedApp = createApp({ db, jwtSecret: 'test-secret-bid-timer', hub: restartedHub });
    server = http.createServer(restartedApp);
    restartedHub.attach(server);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    // State retains original authoritative biddingDeadlineAt (not reset!)
    const restartedState = await fetch(`${baseUrl}/api/events/${eventId}/live/state`, {
      headers: { Authorization: `Bearer ${alphaToken}` },
    });
    const restartedJson = (await restartedState.json()) as {
      currentRound: { id: string; status: string; biddingDeadlineAt: string };
    };
    expect(restartedJson.currentRound.id).toBe(r3.id);
    expect(restartedJson.currentRound.status).toBe('BIDDING_OPEN');
    expect(restartedJson.currentRound.biddingDeadlineAt).toBe(savedDeadline);

    // If deadline passed while server was down, sweep immediately auto-locks cleanly
    db.prepare(`UPDATE auction_rounds SET bidding_deadline_at = ? WHERE id = ?`).run(
      new Date(Date.now() - 1500).toISOString(),
      r3.id,
    );
    const swept: string[] = [];
    processAllExpiredDeadlines(db, (eid) => swept.push(eid));
    expect(swept).toEqual([eventId]);

    const afterSweep = await fetch(`${baseUrl}/api/events/${eventId}/live/state`, {
      headers: { Authorization: `Bearer ${alphaToken}` },
    });
    expect(((await afterSweep.json()) as { currentRound: { status: string } }).currentRound.status).toBe(
      'BIDS_LOCKED',
    );
  });
});
