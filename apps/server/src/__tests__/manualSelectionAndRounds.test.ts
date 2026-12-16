import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ELECTRONIC_AUCTION_CONFIG } from '@auction-hub/shared';
import { createMemoryFirestore } from '../db/memoryFirestore.js';
import { seedInitialData } from '../db/seed.js';
import { createApp } from '../app.js';

describe('Manual Question Selection & Round Navigation Controls', () => {
  let server: http.Server;
  let baseUrl: string;
  let organizerToken: string;
  let userAlphaToken: string;
  let userBetaToken: string;
  let eventId: string;
  let teamAlphaId: string;
  let teamBetaId: string;
  const easyIds: string[] = [];
  const mediumIds: string[] = [];
  const hardIds: string[] = [];

  beforeAll(async () => {
    const db = createMemoryFirestore();
    await seedInitialData(db);
    const app = createApp({ db, jwtSecret: 'test-secret-rounds-nav' });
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
    userAlphaToken = await login('user.alpha@college.edu', 'UserPass123!');
    userBetaToken = await login('user.beta@college.edu', 'UserPass123!');

    const evRes = await fetch(`${baseUrl}/api/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
      body: JSON.stringify({
        templateId: 'electronic-auction-iete',
        name: '16-Question Round Stage Test',
        description: 'Tests manual question selection and skipping across Rounds 1-3.',
        category: 'Analog Electronics',
        mode: 'ONLINE',
        startsAt: '2026-12-28T10:00:00.000Z',
        visibility: 'PUBLIC',
        themeColor: '#43D9C5',
        publishNow: true,
        config: ELECTRONIC_AUCTION_CONFIG,
      }),
    });
    eventId = ((await evRes.json()) as { event: { id: string } }).event.id;

    // Seed 16 EASY (Round 1), 4 MEDIUM (Round 2), 4 HARD (Round 3) questions
    for (let i = 1; i <= 16; i++) {
      const qRes = await fetch(`${baseUrl}/api/events/${eventId}/questions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
        body: JSON.stringify({
          category: 'Analog Electronics',
          difficulty: 'EASY',
          questionType: 'MCQ',
          prompt: `Easy Question #${i}: Compute gain stage ${i}.`,
          options: [`Ans-${i}`, 'Wrong-1', 'Wrong-2', 'Wrong-3'],
          correctAnswer: `Ans-${i}`,
        }),
      });
      easyIds.push(((await qRes.json()) as { question: { id: string } }).question.id);
    }

    for (let i = 1; i <= 4; i++) {
      const mRes = await fetch(`${baseUrl}/api/events/${eventId}/questions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
        body: JSON.stringify({
          category: 'Digital Electronics',
          difficulty: 'MEDIUM',
          questionType: 'MCQ',
          prompt: `Medium Question #${i}: Logic gate delay ${i}.`,
          options: [`Med-${i}`, 'M-Wrong'],
          correctAnswer: `Med-${i}`,
        }),
      });
      mediumIds.push(((await mRes.json()) as { question: { id: string } }).question.id);

      const hRes = await fetch(`${baseUrl}/api/events/${eventId}/questions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
        body: JSON.stringify({
          category: 'VLSI Technology',
          difficulty: 'HARD',
          questionType: 'MCQ',
          prompt: `Hard Question #${i}: Subthreshold slope ${i}.`,
          options: [`Hard-${i}`, 'H-Wrong'],
          correctAnswer: `Hard-${i}`,
        }),
      });
      hardIds.push(((await hRes.json()) as { question: { id: string } }).question.id);
    }

    teamAlphaId = ((await (
      await fetch(`${baseUrl}/api/events/${eventId}/teams`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAlphaToken}` },
        body: JSON.stringify({ name: 'Alpha Stage Team' }),
      })
    ).json()) as { team: { id: string } }).team.id;

    teamBetaId = ((await (
      await fetch(`${baseUrl}/api/events/${eventId}/teams`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userBetaToken}` },
        body: JSON.stringify({ name: 'Beta Stage Team' }),
      })
    ).json()) as { team: { id: string } }).team.id;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('9 & 10. isolates organizer question console from teams and blocks unauthorized stage/skip actions', async () => {
    const orgState = await (
      await fetch(`${baseUrl}/api/events/${eventId}/live/state`, {
        headers: { Authorization: `Bearer ${organizerToken}` },
      })
    ).json() as { organizerQuestionConsole?: { stages: unknown[]; questions: unknown[] } };
    expect(orgState.organizerQuestionConsole).toBeDefined();
    expect(orgState.organizerQuestionConsole!.questions.length).toBe(24);

    const teamState = await (
      await fetch(`${baseUrl}/api/events/${eventId}/live/state`, {
        headers: { Authorization: `Bearer ${userAlphaToken}` },
      })
    ).json() as { organizerQuestionConsole?: unknown };
    expect(teamState.organizerQuestionConsole).toBeUndefined();

    // Unauthorized team lead cannot skip questions, change stage rounds, or end event
    expect(
      (
        await fetch(`${baseUrl}/api/events/${eventId}/live/questions/${easyIds[0]}/skip`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAlphaToken}` },
          body: JSON.stringify({ confirmAction: true }),
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await fetch(`${baseUrl}/api/events/${eventId}/live/stage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAlphaToken}` },
          body: JSON.stringify({ targetStageRound: 2, skipRemaining: true, confirmAction: true }),
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await fetch(`${baseUrl}/api/events/${eventId}/live/end-event`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAlphaToken}` },
          body: JSON.stringify({ confirmAction: true }),
        })
      ).status,
    ).toBe(403);
  });

  it('1, 2, 3, 4, 5, 6, 7, 8. runs manual & auto-pick selection, skips Q9-Q16 into Round 2 & Round 3 preserving credits and preventing accidental reuse', async () => {
    // Helper to execute a full question turn quickly
    const runTurn = async (payload: Record<string, unknown>, answer: string) => {
      const openRes = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
        body: JSON.stringify(payload),
      });
      expect(openRes.status).toBe(201);
      const { round } = (await openRes.json()) as { round: { id: string; questionId: string } };

      await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/bids`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAlphaToken}` },
        body: JSON.stringify({ teamId: teamAlphaId, amount: 500, isPass: false }),
      });
      await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/bids`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userBetaToken}` },
        body: JSON.stringify({ teamId: teamBetaId, amount: 0, isPass: true }),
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
        body: JSON.stringify({ selectedOption: answer }),
      });
      await fetch(`${baseUrl}/api/events/${eventId}/live/rounds/${round.id}/complete-round`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${organizerToken}` },
      });
      return round;
    };

    // Complete Q1..Q8 in Round 1 (EASY): Q5 manually first, then Q1..Q7 via auto-pick & manual
    const q5Round = await runTurn(
      {
        category: 'Analog Electronics',
        difficulty: 'EASY',
        questionId: easyIds[4],
        selectionMode: 'MANUAL',
        stageRound: 1,
      },
      'Ans-5',
    );
    expect(q5Round.questionId).toBe(easyIds[4]);

    // Attempting to reuse already-used Q5 accidentally must be blocked (400)
    const reuseAttempt = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
      body: JSON.stringify({
        category: 'Analog Electronics',
        difficulty: 'EASY',
        questionId: easyIds[4],
        selectionMode: 'MANUAL',
        stageRound: 1,
      }),
    });
    expect(reuseAttempt.status).toBe(400);

    // Run 7 more Round 1 turns via Auto-pick -> fills Q1, Q2, Q3, Q4, Q6, Q7, Q8 cleanly
    const autoExpectOrder = [0, 1, 2, 3, 5, 6, 7];
    for (const idx of autoExpectOrder) {
      const r = await runTurn(
        {
          category: 'Analog Electronics',
          difficulty: 'EASY',
          selectionMode: 'AUTO',
          stageRound: 1,
        },
        `Ans-${idx + 1}`,
      );
      expect(r.questionId).toBe(easyIds[idx]);
    }

    // Record Alpha's balance after 8 completed Round 1 wins (+250 net +100 bonus per turn = 5000 + 8*350 = 7800)
    const beforeMove = await (
      await fetch(`${baseUrl}/api/events/${eventId}/live/state`, {
        headers: { Authorization: `Bearer ${organizerToken}` },
      })
    ).json() as { teams: Array<{ id: string; balance: number }> };
    const alphaBalBefore = beforeMove.teams.find((t) => t.id === teamAlphaId)!.balance;
    expect(alphaBalBefore).toBe(7800);

    // Skipping a single question (Q9) does NOT automatically advance to Round 2
    const singleSkip = await fetch(
      `${baseUrl}/api/events/${eventId}/live/questions/${easyIds[8]}/skip`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
        body: JSON.stringify({ stageRound: 1, confirmAction: true }),
      },
    );
    expect(singleSkip.status).toBe(200);
    const stateAfterSingleSkip = await (
      await fetch(`${baseUrl}/api/events/${eventId}/live/state`, {
        headers: { Authorization: `Bearer ${organizerToken}` },
      })
    ).json() as { organizerQuestionConsole: { activeStageRound: number } };
    expect(stateAfterSingleSkip.organizerQuestionConsole.activeStageRound).toBe(1);

    // Move directly from Round 1 -> Round 2 (skipping remaining Q10..Q16 without completing all 16)
    const moveR2 = await fetch(`${baseUrl}/api/events/${eventId}/live/stage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
      body: JSON.stringify({ targetStageRound: 2, skipRemaining: true, confirmAction: true }),
    });
    expect(moveR2.status).toBe(200);
    const moveR2Json = (await moveR2.json()) as {
      activeStageRound: number;
      skippedRemainingCount: number;
    };
    expect(moveR2Json.activeStageRound).toBe(2);
    expect(moveR2Json.skippedRemainingCount).toBe(7); // Q10..Q16 marked skipped; Q9 already skipped

    // Verify Q9-Q16 are SKIPPED (NOT COMPLETED), and Alpha balance is untouched (7800)
    const r2State = await (
      await fetch(`${baseUrl}/api/events/${eventId}/live/state`, {
        headers: { Authorization: `Bearer ${organizerToken}` },
      })
    ).json() as {
      teams: Array<{ id: string; balance: number }>;
      organizerQuestionConsole: {
        activeStageRound: number;
        stages: Array<{ stageNumber: number; completedCount: number; skippedCount: number; remainingCount: number }>;
      };
    };
    expect(r2State.teams.find((t) => t.id === teamAlphaId)?.balance).toBe(7800);
    expect(r2State.organizerQuestionConsole.stages[0].completedCount).toBe(8);
    expect(r2State.organizerQuestionConsole.stages[0].skippedCount).toBe(8);
    expect(r2State.organizerQuestionConsole.stages[0].remainingCount).toBe(0);

    // Starting a Round 1 (EASY) question while in Round 2 is blocked by stage mismatch validation
    const crossStage = await fetch(`${baseUrl}/api/events/${eventId}/live/rounds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
      body: JSON.stringify({
        category: 'Analog Electronics',
        difficulty: 'EASY',
        questionId: easyIds[8],
        selectionMode: 'MANUAL',
        stageRound: 2,
      }),
    });
    expect(crossStage.status).toBe(400);

    // Manually select Round 2 (MEDIUM) Q2 and complete it
    const r2Turn = await runTurn(
      {
        category: 'Digital Electronics',
        difficulty: 'MEDIUM',
        questionId: mediumIds[1],
        selectionMode: 'MANUAL',
        stageRound: 2,
      },
      'Med-2',
    );
    expect(r2Turn.questionId).toBe(mediumIds[1]);

    // Move directly from Round 2 -> Round 3 (skipping remaining Medium questions)
    const moveR3 = await fetch(`${baseUrl}/api/events/${eventId}/live/stage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
      body: JSON.stringify({ targetStageRound: 3, skipRemaining: true, confirmAction: true }),
    });
    expect(moveR3.status).toBe(200);

    // Manually select Round 3 (HARD) Q3 and complete it
    const r3Turn = await runTurn(
      {
        category: 'VLSI Technology',
        difficulty: 'HARD',
        questionId: hardIds[2],
        selectionMode: 'MANUAL',
        stageRound: 3,
      },
      'Hard-3',
    );
    expect(r3Turn.questionId).toBe(hardIds[2]);

    // End Event manually cleanly -> transitions to COMPLETED
    const endEvt = await fetch(`${baseUrl}/api/events/${eventId}/live/end-event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
      body: JSON.stringify({ confirmAction: true }),
    });
    expect(endEvt.status).toBe(200);
    const endJson = (await endEvt.json()) as { status: string };
    expect(endJson.status).toBe('COMPLETED');
  });
});
