import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { ELECTRONIC_AUCTION_CONFIG } from '@auction-hub/shared';
import { createApp } from '../app.js';
import { hashPassword } from '../auth/crypto.js';
import { COLLECTIONS } from '../db/firestoreTypes.js';
import { createMemoryFirestore } from '../db/memoryFirestore.js';
import { createDatabase } from '../db/schema.js';
import { seedInitialData } from '../db/seed.js';
import { migrateSqliteToFirestore } from '../scripts/migrateSqliteToFirestore.js';

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../',
);

describe('Phase B Migration, Cloud Firestore Transaction Invariants, Security Rules & EventSync', () => {
  it('enforces Firestore read-before-write transaction discipline inside MemoryFirestore', async () => {
    const db = createMemoryFirestore();
    await db.collection(COLLECTIONS.teams).doc('t1').set({ balance: 1000 });

    await expect(
      db.runTransaction(async (tx) => {
        tx.set(db.collection(COLLECTIONS.transactions).doc('tx1'), { amount: 100 });
        await tx.get(db.collection(COLLECTIONS.teams).doc('t1'));
      }),
    ).rejects.toThrow(/all reads to be executed before all writes/i);
  });

  it('migrates SQLite records non-destructively into Firestore (preserving Creator UID, teams, questions & idempotency)', async () => {
    const sqlite = createDatabase(':memory:');
    const now = '2026-12-16T00:00:00.000Z';
    try {
      // Populate representative production-like SQLite dataset including linked Creator
      sqlite
        .prepare(
          `INSERT INTO platform_settings (id, platform_name, tagline, primary_accent, allow_public_signup, updated_at)
           VALUES ('default', 'AUCTION HUB', 'CREATE. COMPETE. CONQUER.', '#43D9C5', 1, ?)`,
        )
        .run(now);
      sqlite
        .prepare(
          `INSERT INTO users (id, email, password_hash, firebase_uid, display_name, platform_role, status, preferred_theme, reduced_motion, created_at, updated_at)
           VALUES
             ('usr_1df24791-20fc-4a7d-b265-3ee8de975ab3', 'pothumsanthosh@gmail.com', ?, 'Rdg6naRjzcWeORTBJerfrX3AMlR2', 'Platform Owner', 'CREATOR', 'ACTIVE', 'dark', 0, ?, ?),
             ('usr_org_1', 'org@college.edu', ?, NULL, 'IETE Organizer', 'ORGANIZER', 'ACTIVE', 'dark', 0, ?, ?),
             ('usr_lead_1', 'lead@college.edu', ?, NULL, 'Arjun', 'USER', 'ACTIVE', 'dark', 0, ?, ?)`,
        )
        .run(
          hashPassword('CreatorStrongPass!2026'),
          now,
          now,
          hashPassword('OrgPass!2026'),
          now,
          now,
          hashPassword('UserPass!2026'),
          now,
          now,
        );
      sqlite
        .prepare(
          `INSERT INTO organizations (id, name, slug, type, owner_user_id, created_at)
           VALUES ('org_1', 'IETE Student Forum', 'iete-1', 'CLUB', 'usr_org_1', ?)`,
        )
        .run(now);
      sqlite
        .prepare(
          `INSERT INTO events (id, organization_id, owner_user_id, template_id, name, description, category, mode, starts_at, status, visibility, invite_code, theme_color, offline_mode_active, config_json, created_at, updated_at)
           VALUES ('evt_1', 'org_1', 'usr_org_1', 'electronic-auction-iete', 'ELECTRONIC AUCTION', 'Technical competition', 'ECE', 'HYBRID', ?, 'LIVE', 'PRIVATE', 'EA-2026', '#43D9C5', 0, ?, ?, ?)`,
        )
        .run(now, JSON.stringify(ELECTRONIC_AUCTION_CONFIG), now, now);
      sqlite
        .prepare(
          `INSERT INTO event_members (id, event_id, user_id, role, permissions_json, joined_at)
           VALUES ('em_1', 'evt_1', 'usr_org_1', 'EVENT_ORGANIZER', '{}', ?), ('em_2', 'evt_1', 'usr_lead_1', 'TEAM_LEAD', '{}', ?)`,
        )
        .run(now, now);
      sqlite
        .prepare(
          `INSERT INTO teams (id, event_id, name, captain_user_id, invite_code, balance, status, created_at)
           VALUES ('tm_1', 'evt_1', 'Circuit Breakers', 'usr_lead_1', 'TM-CB1', 5500, 'ACTIVE', ?)`,
        )
        .run(now);
      sqlite
        .prepare(
          `INSERT INTO team_members (id, event_id, team_id, user_id, role, joined_at)
           VALUES ('tmem_1', 'evt_1', 'tm_1', 'usr_lead_1', 'TEAM_LEAD', ?)`,
        )
        .run(now);

      const firestore = createMemoryFirestore();
      const report1 = await migrateSqliteToFirestore({ sqliteDb: sqlite, firestore });

      expect(report1.creatorPreserved).toEqual({
        userId: 'usr_1df24791-20fc-4a7d-b265-3ee8de975ab3',
        email: 'pothumsanthosh@gmail.com',
        firebaseUid: 'Rdg6naRjzcWeORTBJerfrX3AMlR2',
      });
      expect(firestore.getCollectionCount(COLLECTIONS.users)).toBe(3);
      expect(firestore.getCollectionCount(COLLECTIONS.events)).toBe(1);
      expect(firestore.getCollectionCount(COLLECTIONS.teams)).toBe(1);

      // Re-running migration must remain 100% idempotent with zero duplicate records
      await migrateSqliteToFirestore({ sqliteDb: sqlite, firestore });
      expect(firestore.getCollectionCount(COLLECTIONS.users)).toBe(3);
      expect(firestore.getCollectionCount(COLLECTIONS.events)).toBe(1);

      // Migrated organizer, user, and Creator all log in cleanly on Express backed by Firestore
      const app = createApp({ db: firestore, jwtSecret: 'migration-verify-secret-32-chars!' });
      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      try {
        const { port } = server.address() as { port: number };
        const baseUrl = `http://127.0.0.1:${port}`;

        const healthRes = await fetch(`${baseUrl}/api/health`);
        const health = (await healthRes.json()) as { ok: boolean; db: string };
        expect(health.ok).toBe(true);
        expect(health.db).toBe('firestore');

        const orgLogin = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'org@college.edu', password: 'OrgPass!2026' }),
        });
        expect(orgLogin.status).toBe(200);
        const { token: orgToken } = (await orgLogin.json()) as { token: string };

        const creatorLogin = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: 'pothumsanthosh@gmail.com',
            password: 'CreatorStrongPass!2026',
            expectedPortal: 'CREATOR',
          }),
        });
        expect(creatorLogin.status).toBe(200);
        const { token: creatorToken } = (await creatorLogin.json()) as { token: string };

        // Private event isolated from Creator on /api/events/:id & /api/events/:id/live/state
        const creatorLive = await fetch(`${baseUrl}/api/events/evt_1/live/state`, {
          headers: { Authorization: `Bearer ${creatorToken}` },
        });
        expect(creatorLive.status).toBe(403);

        // Authorized organizer can view private event & eventSync contains authorizedUids without Creator
        const syncSnap = await firestore.collection(COLLECTIONS.eventSync).doc('evt_1').get();
        const syncData = syncSnap.data() as {
          visibility: string;
          authorizedUids: string[];
        };
        expect(syncData.visibility).toBe('PRIVATE');
        expect(syncData.authorizedUids).toContain('usr_org_1');
        expect(syncData.authorizedUids).toContain('usr_lead_1');
        expect(syncData.authorizedUids).not.toContain('Rdg6naRjzcWeORTBJerfrX3AMlR2');

        const orgEvent = await fetch(`${baseUrl}/api/events/evt_1`, {
          headers: { Authorization: `Bearer ${orgToken}` },
        });
        expect(orgEvent.status).toBe(200);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    } finally {
      sqlite.close();
    }
  });

  it('dry-runs migration safely against real backup/local SQLite database if present without mutating SQLite', async () => {
    const realSqlitePath = path.join(REPO_ROOT, 'apps/server/data/auction-hub.sqlite');
    if (!fs.existsSync(realSqlitePath)) {
      return;
    }

    const beforeStat = fs.statSync(realSqlitePath);
    const readOnlySqlite = new DatabaseSync(realSqlitePath, { readOnly: true });
    try {
      const firestore = createMemoryFirestore();
      const report = await migrateSqliteToFirestore({
        sqliteDb: readOnlySqlite,
        firestore,
        mediaDir: path.join(REPO_ROOT, 'apps/server/data/media'),
        dryRun: false,
      });

      expect(report.sourceCounts.users).toBeGreaterThanOrEqual(4);
      expect(report.sourceCounts.events).toBeGreaterThanOrEqual(1);
      expect(report.sourceCounts.questions).toBeGreaterThanOrEqual(40);
      expect(report.creatorPreserved?.email).toBe('pothumsanthosh@gmail.com');
      expect(report.creatorPreserved?.firebaseUid).toBe('Rdg6naRjzcWeORTBJerfrX3AMlR2');
      expect(firestore.getCollectionCount(COLLECTIONS.users)).toBe(report.sourceCounts.users);
      expect(firestore.getCollectionCount(COLLECTIONS.events)).toBe(report.sourceCounts.events);
      expect(firestore.getCollectionCount(COLLECTIONS.questions)).toBe(report.sourceCounts.questions);

      const afterStat = fs.statSync(realSqlitePath);
      expect(afterStat.size).toBe(beforeStat.size);
      expect(afterStat.mtimeMs).toBe(beforeStat.mtimeMs);
    } finally {
      readOnlySqlite.close();
    }
  });

  it('publishes sanitized eventSync revisions on live auction mutations without leaking sealed bids or answers', async () => {
    const db = createMemoryFirestore();
    await seedInitialData(db);
    const app = createApp({ db, jwtSecret: 'event-sync-verify-secret-32-chars!' });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

    try {
      const { port } = server.address() as { port: number };
      const baseUrl = `http://127.0.0.1:${port}`;
      const orgRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'organizer@college.edu', password: 'OrganizerPass123!' }),
      });
      const { token: orgToken } = (await orgRes.json()) as { token: string };

      const leadRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'user.alpha@college.edu', password: 'UserPass123!' }),
      });
      const { token: alphaToken } = (await leadRes.json()) as { token: string };

      const rev0 = Number(
        (await db.collection(COLLECTIONS.eventSync).doc('evt_iete_electronic_auction').get()).data()
          ?.revision ?? 0,
      );

      const openRes = await fetch(`${baseUrl}/api/events/evt_iete_electronic_auction/live/rounds`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` },
        body: JSON.stringify({
          category: 'Analog Electronics',
          difficulty: 'EASY',
          questionId: 'ea40_q01',
          selectionMode: 'MANUAL',
        }),
      });
      expect(openRes.status).toBe(201);
      const { round } = (await openRes.json()) as { round: { id: string } };

      const rev1Snap = (
        await db.collection(COLLECTIONS.eventSync).doc('evt_iete_electronic_auction').get()
      ).data()!;
      expect(Number(rev1Snap.revision)).toBe(rev0 + 1);
      expect(rev1Snap.roundStatus).toBe('BIDDING_OPEN');

      const bidRes = await fetch(
        `${baseUrl}/api/events/evt_iete_electronic_auction/live/rounds/${round.id}/bids`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${alphaToken}` },
          body: JSON.stringify({ teamId: 'team_silicon_titans', amount: 500, isPass: false }),
        },
      );
      expect(bidRes.status).toBe(201);

      const rev2Snap = (
        await db.collection(COLLECTIONS.eventSync).doc('evt_iete_electronic_auction').get()
      ).data()!;
      expect(Number(rev2Snap.revision)).toBe(rev0 + 2);
      // Verify sealed bid amounts and question stems never leak into client-readable eventSync doc
      const serialized = JSON.stringify(rev2Snap);
      expect(serialized).not.toContain('500');
      expect(serialized).not.toContain('Voltage follower');
      expect(serialized).not.toContain('correctAnswer');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('configures root firebase.json rewrites, strict Firestore Security Rules, and composite indexes', () => {
    const firebaseJson = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'firebase.json'), 'utf8'),
    ) as {
      firestore: { rules: string; indexes: string };
      functions: Array<{ source: string; runtime: string }>;
      hosting: { rewrites: Array<{ source: string; function?: { functionId: string }; destination?: string }> };
    };
    expect(firebaseJson.firestore.rules).toBe('firebase/firestore.rules');
    expect(firebaseJson.functions[0]?.source).toBe('firebase/functions');
    expect(
      firebaseJson.hosting.rewrites.some(
        (r) => r.source === '/api/**' && r.function?.functionId === 'api',
      ),
    ).toBe(true);

    const rules = fs.readFileSync(path.join(REPO_ROOT, 'firebase/firestore.rules'), 'utf8');
    expect(rules).toContain('match /users/{userId}');
    expect(rules).toContain('match /bids/{bidId}');
    expect(rules).toContain('match /questions/{questionId}');
    expect(rules).toContain('match /eventSync/{eventId}');
    expect(rules).toContain('allow read, write: if false;');
    expect(rules).toContain('request.auth.uid in resource.data.authorizedUids');
  });
});
