import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMemoryFirestore } from '../db/memoryFirestore.js';
import { seedInitialData } from '../db/seed.js';
import { createApp } from '../app.js';

describe('Phase 5 — Teams, Participant Limits & Confidential Question Bank', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    const db = createMemoryFirestore();
    await seedInitialData(db);
    const app = createApp({ db, jwtSecret: 'test-secret-teams' });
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

  it('registers a new team with starting credits, lets teammate join, and hides question bank from users', async () => {
    const leadRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'leadgamma@college.edu',
        password: 'Password123!',
        displayName: 'Gamma Lead',
        portalRole: 'USER',
      }),
    });
    const { token: leadToken } = (await leadRes.json()) as { token: string };

    const memRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'memgamma@college.edu',
        password: 'Password123!',
        displayName: 'Gamma Member',
        portalRole: 'USER',
      }),
    });
    const { token: memToken } = (await memRes.json()) as { token: string };

    const lookup = await fetch(`${baseUrl}/api/events/lookup/IETE-EA26`);
    expect(lookup.status).toBe(200);
    const { event } = (await lookup.json()) as { event: { id: string } };

    const createTeam = await fetch(`${baseUrl}/api/events/${event.id}/teams`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${leadToken}`,
      },
      body: JSON.stringify({ name: 'Gamma Circuits' }),
    });
    expect(createTeam.status).toBe(201);
    const { team } = (await createTeam.json()) as {
      team: { id: string; balance: number; inviteCode: string };
    };
    expect(team.balance).toBe(5000);

    const joinTeam = await fetch(`${baseUrl}/api/events/${event.id}/teams/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${memToken}`,
      },
      body: JSON.stringify({ teamInviteCode: team.inviteCode }),
    });
    expect(joinTeam.status).toBe(201);

    // Team member & lead must be denied access to organizer/creator unreleased question bank
    const leadQ = await fetch(`${baseUrl}/api/events/${event.id}/questions`, {
      headers: { Authorization: `Bearer ${leadToken}` },
    });
    expect(leadQ.status).toBe(403);

    // Organizer can access and add questions
    const orgLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'organizer@college.edu', password: 'OrganizerPass123!' }),
    });
    const { token: orgToken } = (await orgLogin.json()) as { token: string };

    const orgQ = await fetch(`${baseUrl}/api/events/${event.id}/questions`, {
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    expect(orgQ.status).toBe(200);
    const { questions } = (await orgQ.json()) as { questions: unknown[] };
    expect(questions.length).toBeGreaterThanOrEqual(4);
  });
});
