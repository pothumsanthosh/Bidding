import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ELECTRONIC_AUCTION_CONFIG, IETE_RECOVERY_TOPICS } from '@auction-hub/shared';
import { createMemoryFirestore } from '../db/memoryFirestore.js';
import { seedInitialData } from '../db/seed.js';
import { createApp } from '../app.js';

describe('Electronic Auction 40-Question Bank, Reveal Flow & Bug Regression Guards', () => {
  let server: http.Server;
  let baseUrl: string;
  let organizerToken: string;
  let userAlphaToken: string;

  beforeAll(async () => {
    const mediaDir = path.join(os.tmpdir(), `auction-hub-test-ea40-${Date.now()}`);
    const db = createMemoryFirestore(mediaDir);
    await seedInitialData(db, mediaDir);
    const app = createApp({ db, jwtSecret: 'test-secret-ea40', mediaDir });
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
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('seeds exactly 40 main questions (16 Easy, 16 Medium, 8 Hard), all 8 topics per round, 4 MCQ options, and fixed Q1 Voltage Follower diagram', async () => {
    const res = await fetch(`${baseUrl}/api/events/evt_iete_electronic_auction/questions`, {
      headers: { Authorization: `Bearer ${organizerToken}` },
    });
    expect(res.status).toBe(200);
    const { questions } = (await res.json()) as {
      questions: Array<{
        id: string;
        category: string;
        difficulty: string;
        questionType: string;
        prompt: string;
        options: string[];
        correctAnswer: string;
        explanation: string | null;
        images: Array<{ id: string; url: string }>;
        isRecoveryPool: boolean;
      }>;
    };

    const main = questions.filter((q) => !q.isRecoveryPool);
    const rec = questions.filter((q) => q.isRecoveryPool);
    expect(main.length).toBe(40);
    expect(rec.length).toBe(8);

    const easy = main.filter((q) => q.difficulty === 'EASY');
    const med = main.filter((q) => q.difficulty === 'MEDIUM');
    const hard = main.filter((q) => q.difficulty === 'HARD');
    expect(easy.length).toBe(16);
    expect(med.length).toBe(16);
    expect(hard.length).toBe(8);

    // All 8 topics represented equally in every round (2 each in Easy/Med, 1 each in Hard)
    for (const topic of IETE_RECOVERY_TOPICS) {
      expect(easy.filter((q) => q.category === topic).length).toBe(2);
      expect(med.filter((q) => q.category === topic).length).toBe(2);
      expect(hard.filter((q) => q.category === topic).length).toBe(1);
    }

    // No numerical calculation questions; every main question has 4 options and answer in options
    for (const q of main) {
      expect(q.questionType).toBe('MCQ');
      expect(q.options.length).toBe(4);
      expect(q.options).toContain(q.correctAnswer);
      expect(q.explanation).toBeTruthy();
    }

    // Verify Q1 is Voltage Follower (C) with Voltage Follower SVG (not Inverting Amplifier)
    const q1 = main.find((q) => q.id === 'ea40_q01');
    expect(q1).toBeTruthy();
    expect(q1?.correctAnswer).toBe('Voltage follower');
    expect(q1?.images.length).toBe(1);

    // Media asset for Q1 must be blocked from user before reveal, allowed for organizer
    const userImgBefore = await fetch(`${baseUrl}${q1!.images[0].url}`, {
      headers: { Authorization: `Bearer ${userAlphaToken}` },
    });
    expect(userImgBefore.status).toBe(403);

    const orgImg = await fetch(`${baseUrl}${q1!.images[0].url}`, {
      headers: { Authorization: `Bearer ${organizerToken}` },
    });
    expect(orgImg.status).toBe(200);
    const svgText = await orgImg.text();
    expect(svgText).toContain('Direct Unity Feedback');
  });

  it('auto-imports 40-Q pack on template creation with preloadTemplatePack, hides answers until REVEAL ANSWER, and blocks phantom empty auto-pick rounds', async () => {
    const createRes = await fetch(`${baseUrl}/api/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
      body: JSON.stringify({
        templateId: 'electronic-auction-iete',
        name: 'Fresh 40-Q Electronic Auction',
        description: 'End-to-end 40-question template event verification.',
        category: 'Engineering & Electronics',
        mode: 'HYBRID',
        startsAt: '2026-12-28T10:00:00.000Z',
        visibility: 'PUBLIC',
        themeColor: '#43D9C5',
        publishNow: true,
        preloadTemplatePack: true,
        config: ELECTRONIC_AUCTION_CONFIG,
      }),
    });
    expect(createRes.status).toBe(201);
    const { event } = (await createRes.json()) as { event: { id: string } };

    // Register a team as User Alpha
    const teamRes = await fetch(`${baseUrl}/api/events/${event.id}/teams`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAlphaToken}` },
      body: JSON.stringify({ name: 'Diode Dynamos' }),
    });
    const teamId = ((await teamRes.json()) as { team: { id: string } }).team.id;

    // Auto-pick across 'ALL' categories in Round 1 Easy
    const openRes = await fetch(`${baseUrl}/api/events/${event.id}/live/rounds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
      body: JSON.stringify({
        category: 'ALL',
        difficulty: 'EASY',
        selectionMode: 'AUTO',
        stageRound: 1,
      }),
    });
    expect(openRes.status).toBe(201);
    const { round } = (await openRes.json()) as { round: { id: string; category: string; questionId: string } };
    expect(round.questionId).toBeTruthy();
    expect(round.category).not.toBe('ALL');

    await fetch(`${baseUrl}/api/events/${event.id}/live/rounds/${round.id}/bids`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAlphaToken}` },
      body: JSON.stringify({ teamId, amount: 200, isPass: false }),
    });
    await fetch(`${baseUrl}/api/events/${event.id}/live/rounds/${round.id}/lock-bids`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${organizerToken}` },
    });
    await fetch(`${baseUrl}/api/events/${event.id}/live/rounds/${round.id}/reveal-bids`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${organizerToken}` },
    });
    await fetch(`${baseUrl}/api/events/${event.id}/live/rounds/${round.id}/reveal-question`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${organizerToken}` },
    });

    // User answers Q1 correctly
    await fetch(`${baseUrl}/api/events/${event.id}/live/rounds/${round.id}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAlphaToken}` },
      body: JSON.stringify({ selectedOption: 'Voltage follower' }),
    });

    // Immediately after answering (AUCTION_COMPLETED), official answer is STILL hidden from User until REVEAL ANSWER
    const userStateBeforeReveal = await fetch(`${baseUrl}/api/events/${event.id}/live/state`, {
      headers: { Authorization: `Bearer ${userAlphaToken}` },
    });
    const beforeJson = (await userStateBeforeReveal.json()) as {
      currentRound: { answerRevealed: boolean; question: { correctAnswer?: string; questionNumber?: number; totalQuestions?: number } };
    };
    expect(beforeJson.currentRound.answerRevealed).toBe(false);
    expect(beforeJson.currentRound.question.correctAnswer).toBeUndefined();
    expect(beforeJson.currentRound.question.totalQuestions).toBe(40);

    // Organizer clicks REVEAL ANSWER
    const revealAnsRes = await fetch(
      `${baseUrl}/api/events/${event.id}/live/rounds/${round.id}/reveal-answer`,
      { method: 'POST', headers: { Authorization: `Bearer ${organizerToken}` } },
    );
    expect(revealAnsRes.status).toBe(200);

    const userStateAfterReveal = await fetch(`${baseUrl}/api/events/${event.id}/live/state`, {
      headers: { Authorization: `Bearer ${userAlphaToken}` },
    });
    const afterJson = (await userStateAfterReveal.json()) as {
      currentRound: { answerRevealed: boolean; question: { correctAnswer?: string; explanation?: string } };
    };
    expect(afterJson.currentRound.answerRevealed).toBe(true);
    expect(afterJson.currentRound.question.correctAnswer).toBe('Voltage follower');
    expect(afterJson.currentRound.question.explanation).toBeTruthy();

    // Complete turn, then create a 0-question custom event and confirm Auto-pick refuses phantom empty round
    await fetch(`${baseUrl}/api/events/${event.id}/live/rounds/${round.id}/complete-round`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${organizerToken}` },
    });

    const emptyEvtRes = await fetch(`${baseUrl}/api/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
      body: JSON.stringify({
        templateId: 'custom-auction',
        name: 'Empty Bank Auto-Pick Guard Test',
        description: 'Ensures auto-pick rejects 0 unused questions.',
        category: 'Custom',
        mode: 'ONLINE',
        startsAt: '2026-12-28T10:00:00.000Z',
        visibility: 'PUBLIC',
        themeColor: '#43D9C5',
        publishNow: true,
        config: ELECTRONIC_AUCTION_CONFIG,
      }),
    });
    const emptyEvtId = ((await emptyEvtRes.json()) as { event: { id: string } }).event.id;

    const phantomAuto = await fetch(`${baseUrl}/api/events/${emptyEvtId}/live/rounds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
      body: JSON.stringify({
        category: 'ALL',
        difficulty: 'EASY',
        selectionMode: 'AUTO',
        stageRound: 1,
      }),
    });
    expect(phantomAuto.status).toBe(400);
  });
});
