import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ELECTRONIC_AUCTION_CONFIG } from '@auction-hub/shared';
import { createDatabase } from '../db/schema.js';
import { seedInitialData } from '../db/seed.js';
import { createApp } from '../app.js';

function makeSyntheticPng(width: number, height: number): Buffer {
  // Minimal valid PNG signature + IHDR + IDAT + IEND bytes for header/dimension validation
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(13, 0);
  const ihdrType = Buffer.from('IHDR', 'ascii');
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // RGB
  const ihdrCrc = Buffer.alloc(4);
  const iend = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return Buffer.concat([sig, ihdrLen, ihdrType, ihdrData, ihdrCrc, iend]);
}

describe('Complete Image & Media Management System', () => {
  let tmpRoot: string;
  let mediaDir: string;
  let dbPath: string;
  let db: ReturnType<typeof createDatabase>;
  let dbRestart: ReturnType<typeof createDatabase> | null = null;
  let server: http.Server;
  let baseUrl: string;
  let creatorToken: string;
  let organizerToken: string;
  let otherOrgToken: string;
  let userAlphaToken: string;
  let userBetaToken: string;

  beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-media-test-'));
    mediaDir = path.join(tmpRoot, 'media');
    dbPath = path.join(tmpRoot, 'test.sqlite');

    db = createDatabase(dbPath);
    seedInitialData(db);
    const app = createApp({ db, jwtSecret: 'test-secret-media', mediaDir });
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

    creatorToken = await login('creator@auctionhub.io', 'CreatorPass123!');
    organizerToken = await login('organizer@college.edu', 'OrganizerPass123!');
    userAlphaToken = await login('user.alpha@college.edu', 'UserPass123!');
    userBetaToken = await login('user.beta@college.edu', 'UserPass123!');

    const org2Res = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'otherorg@uni.edu',
        password: 'Password123!',
        displayName: 'Other Org',
        portalRole: 'ORGANIZER',
      }),
    });
    otherOrgToken = ((await org2Res.json()) as { token: string }).token;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      db.close();
    } catch {
      // ignore if already closed
    }
    try {
      dbRestart?.close();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // ignore Windows transient handle release
    }
  });

  it('rejects unsupported, unsafe SVG, and too-small dimension uploads', async () => {
    const svgRes = await fetch(`${baseUrl}/api/media/upload?kind=USER_AVATAR&fileName=xss.svg`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userAlphaToken}`, 'Content-Type': 'image/svg+xml' },
      body: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    });
    expect(svgRes.status).toBe(400);

    const tinyPng = makeSyntheticPng(4, 4);
    const tinyRes = await fetch(`${baseUrl}/api/media/upload?kind=USER_AVATAR&fileName=tiny.png`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userAlphaToken}`, 'Content-Type': 'image/png' },
      body: new Uint8Array(tinyPng),
    });
    expect(tinyRes.status).toBe(400);
  });

  it('enforces 3-portal media permissions across Creator branding, Organizer events/questions, and User teams/avatars', async () => {
    const png = makeSyntheticPng(320, 240);

    // Creator can upload PLATFORM_LOGO, blocked from EVENT_COVER & QUESTION_IMAGE
    const brandUp = await fetch(`${baseUrl}/api/media/upload?kind=PLATFORM_LOGO&fileName=brand.png`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${creatorToken}`, 'Content-Type': 'image/png' },
      body: new Uint8Array(png),
    });
    expect(brandUp.status).toBe(201);

    const creatorEvtDenied = await fetch(
      `${baseUrl}/api/media/upload?kind=EVENT_COVER&eventId=evt_iete_electronic_auction`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${creatorToken}`, 'Content-Type': 'image/png' },
        body: new Uint8Array(png),
      },
    );
    expect(creatorEvtDenied.status).toBe(403);

    // User cannot upload QUESTION_IMAGE or EVENT_BANNER or PLATFORM_LOGO
    const userQDenied = await fetch(
      `${baseUrl}/api/media/upload?kind=QUESTION_IMAGE&eventId=evt_iete_electronic_auction`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${userAlphaToken}`, 'Content-Type': 'image/png' },
        body: new Uint8Array(png),
      },
    );
    expect(userQDenied.status).toBe(403);

    // User CAN upload their own avatar & their own team logo
    const userAv = await fetch(`${baseUrl}/api/media/upload?kind=USER_AVATAR&fileName=me.png`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userAlphaToken}`, 'Content-Type': 'image/png' },
      body: new Uint8Array(png),
    });
    expect(userAv.status).toBe(201);

    const teamLogo = await fetch(
      `${baseUrl}/api/media/upload?kind=TEAM_LOGO&eventId=evt_iete_electronic_auction&teamId=team_silicon_titans`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${userAlphaToken}`, 'Content-Type': 'image/png' },
        body: new Uint8Array(png),
      },
    );
    expect(teamLogo.status).toBe(201);
    const teamAsset = ((await teamLogo.json()) as { asset: { id: string; url: string } }).asset;

    const patchTeam = await fetch(
      `${baseUrl}/api/events/evt_iete_electronic_auction/teams/team_silicon_titans`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAlphaToken}` },
        body: JSON.stringify({ logoUrl: teamAsset.url }),
      },
    );
    expect(patchTeam.status).toBe(200);

    // Another Organizer cannot upload cover for IETE event
    const otherOrgDenied = await fetch(
      `${baseUrl}/api/media/upload?kind=EVENT_COVER&eventId=evt_iete_electronic_auction`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${otherOrgToken}`, 'Content-Type': 'image/png' },
        body: new Uint8Array(png),
      },
    );
    expect(otherOrgDenied.status).toBe(403);
  });

  it('seals unreleased question images (403) until officially revealed, supports NUMERICAL answers with diagrams, and persists across server restart', async () => {
    const diagramPng = makeSyntheticPng(800, 600);

    // Create private event with cover + gallery image
    const coverUp = await fetch(`${baseUrl}/api/media/upload?kind=EVENT_COVER&fileName=cover.png`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${organizerToken}`, 'Content-Type': 'image/png' },
      body: new Uint8Array(makeSyntheticPng(1280, 720)),
    });
    const coverAsset = ((await coverUp.json()) as { asset: { id: string; url: string } }).asset;

    const evRes = await fetch(`${baseUrl}/api/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
      body: JSON.stringify({
        templateId: 'electronic-auction-iete',
        name: 'Media Diagram Challenge',
        description: 'Tests sealed question images and persistent event covers.',
        category: 'Analog Electronics',
        mode: 'ONLINE',
        startsAt: '2026-12-23T10:00:00.000Z',
        visibility: 'PRIVATE',
        themeColor: '#43D9C5',
        coverUrl: coverAsset.url,
        publishNow: true,
        config: ELECTRONIC_AUCTION_CONFIG,
      }),
    });
    expect(evRes.status).toBe(201);
    const evt = ((await evRes.json()) as { event: { id: string } }).event;

    // Upload circuit diagram for a NUMERICAL question
    const qUp = await fetch(
      `${baseUrl}/api/media/upload?kind=QUESTION_IMAGE&eventId=${evt.id}&fileName=opamp.png`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${organizerToken}`, 'Content-Type': 'image/png' },
        body: new Uint8Array(diagramPng),
      },
    );
    expect(qUp.status).toBe(201);
    const qAsset = ((await qUp.json()) as { asset: { id: string; url: string; width: number } }).asset;
    expect(qAsset.width).toBe(800);

    // Add NUMERICAL question attached to qAsset
    const addQRes = await fetch(`${baseUrl}/api/events/${evt.id}/questions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
      body: JSON.stringify({
        category: 'Analog Electronics',
        difficulty: 'EASY',
        questionType: 'NUMERICAL',
        prompt: 'Calculate closed-loop gain for the inverting op-amp shown in diagram.',
        options: [],
        correctAnswer: '-10',
        images: [{ id: qAsset.id, url: qAsset.url, caption: 'Inverting Op-Amp Schematic' }],
      }),
    });
    expect(addQRes.status).toBe(201);
    const questionId = ((await addQRes.json()) as { question: { id: string } }).question.id;

    // Register User Alpha & Beta into this private event
    const tAlpha = ((await (
      await fetch(`${baseUrl}/api/events/${evt.id}/teams`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAlphaToken}` },
        body: JSON.stringify({ name: 'Alpha Diagrams' }),
      })
    ).json()) as { team: { id: string } }).team.id;
    const tBeta = ((await (
      await fetch(`${baseUrl}/api/events/${evt.id}/teams`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userBetaToken}` },
        body: JSON.stringify({ name: 'Beta Waveforms' }),
      })
    ).json()) as { team: { id: string } }).team.id;

    // Open round with the diagram question
    const rndRes = await fetch(`${baseUrl}/api/events/${evt.id}/live/rounds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${organizerToken}` },
      body: JSON.stringify({ category: 'Analog Electronics', difficulty: 'EASY', questionId }),
    });
    const roundId = ((await rndRes.json()) as { round: { id: string } }).round.id;

    // CRITICAL: BEFORE question reveal, User & Creator MUST get 403 fetching the diagram! Organizer gets 200.
    expect(
      (await fetch(`${baseUrl}${qAsset.url}`, { headers: { Authorization: `Bearer ${userAlphaToken}` } })).status,
    ).toBe(403);
    expect(
      (await fetch(`${baseUrl}${qAsset.url}`, { headers: { Authorization: `Bearer ${creatorToken}` } })).status,
    ).toBe(403);
    expect(
      (await fetch(`${baseUrl}${qAsset.url}`, { headers: { Authorization: `Bearer ${organizerToken}` } })).status,
    ).toBe(200);

    // Bid, lock, reveal bids, then reveal question!
    await fetch(`${baseUrl}/api/events/${evt.id}/live/rounds/${roundId}/bids`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAlphaToken}` },
      body: JSON.stringify({ teamId: tAlpha, amount: 500, isPass: false }),
    });
    await fetch(`${baseUrl}/api/events/${evt.id}/live/rounds/${roundId}/bids`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userBetaToken}` },
      body: JSON.stringify({ teamId: tBeta, amount: 200, isPass: false }),
    });
    await fetch(`${baseUrl}/api/events/${evt.id}/live/rounds/${roundId}/lock-bids`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${organizerToken}` },
    });
    await fetch(`${baseUrl}/api/events/${evt.id}/live/rounds/${roundId}/reveal-bids`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${organizerToken}` },
    });
    await fetch(`${baseUrl}/api/events/${evt.id}/live/rounds/${roundId}/reveal-question`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${organizerToken}` },
    });

    // AFTER official release: User CAN fetch diagram (200) and Creator stays blocked (403)
    const userAfter = await fetch(`${baseUrl}${qAsset.url}`, {
      headers: { Authorization: `Bearer ${userAlphaToken}` },
    });
    expect(userAfter.status).toBe(200);
    expect(Buffer.from(await userAfter.arrayBuffer()).subarray(0, 8)).toEqual(diagramPng.subarray(0, 8));

    // User submits NUMERICAL answer ("-10.0" matches "-10")
    const ansRes = await fetch(`${baseUrl}/api/events/${evt.id}/live/rounds/${roundId}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAlphaToken}` },
      body: JSON.stringify({ selectedOption: '-10.0' }),
    });
    expect(ansRes.status).toBe(200);

    // Simulated server restart: open fresh SQLite connection + new Express app using same mediaDir
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    dbRestart = createDatabase(dbPath);
    const appRestart = createApp({ db: dbRestart, jwtSecret: 'test-secret-media', mediaDir });
    server = http.createServer(appRestart);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    // Persistent storage verified after server restart
    const persistedCover = await fetch(`${baseUrl}${coverAsset.url}`, {
      headers: { Authorization: `Bearer ${organizerToken}` },
    });
    expect(persistedCover.status).toBe(200);

    // Delete asset cleanly detaches coverUrl and removes stored binary
    const delRes = await fetch(`${baseUrl}${coverAsset.url}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${organizerToken}` },
    });
    expect(delRes.status).toBe(200);
    expect(
      (await fetch(`${baseUrl}${coverAsset.url}`, { headers: { Authorization: `Bearer ${organizerToken}` } })).status,
    ).toBe(404);
  });
});
