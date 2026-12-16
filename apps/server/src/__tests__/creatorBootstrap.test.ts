import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import {
  assertCreatorBootstrapPreconditions,
  initializeCreatorAccount,
} from '../auth/creatorBootstrap.js';
import { verifyPassword } from '../auth/crypto.js';
import type {
  FirebaseAdminUserSummary,
  FirebaseCreatorAdminClient,
  FirebaseTokenVerifier,
} from '../auth/firebaseAdmin.js';
import {
  parseCreatorCliOptions,
  sanitizeTerminalPasswordChunk,
  verifyFirebasePasswordSignIn,
} from '../scripts/initCreator.js';
import { COLLECTIONS } from '../db/firestoreTypes.js';
import { createMemoryFirestore, type MemoryFirestore } from '../db/memoryFirestore.js';
import { createDatabase } from '../db/schema.js';
import { seedInitialData } from '../db/seed.js';
import { migrateSqliteToFirestore } from '../scripts/migrateSqliteToFirestore.js';

function createInMemoryAdminClient(): {
  client: FirebaseCreatorAdminClient;
  usersByEmail: Map<string, FirebaseAdminUserSummary>;
} {
  const usersByEmail = new Map<string, FirebaseAdminUserSummary>();
  let seq = 1;

  const client: FirebaseCreatorAdminClient = {
    async getUserByEmail(email) {
      return usersByEmail.get(email.toLowerCase()) ?? null;
    },
    async createUser(input) {
      const uid = `fb_creator_uid_${seq++}`;
      const record: FirebaseAdminUserSummary = {
        uid,
        email: input.email.toLowerCase(),
        emailVerified: true,
        disabled: false,
        providerIds: ['password'],
      };
      usersByEmail.set(input.email.toLowerCase(), record);
      return record;
    },
    async updateUser(uid, input) {
      for (const entry of usersByEmail.values()) {
        if (entry.uid === uid) {
          entry.emailVerified = input.emailVerified;
          entry.disabled = input.disabled ?? false;
          if (!entry.providerIds.includes('password')) {
            entry.providerIds.push('password');
          }
          return entry;
        }
      }
      throw new Error('User not found');
    },
    async setCustomUserClaims(uid, claims) {
      for (const entry of usersByEmail.values()) {
        if (entry.uid === uid) {
          entry.customClaims = { ...claims };
        }
      }
    },
  };

  return { client, usersByEmail };
}

describe('Platform Owner (CREATOR) Initialization, RBAC & Duplicate Prevention', () => {
  const servers: http.Server[] = [];
  const dbs: MemoryFirestore[] = [];

  afterAll(async () => {
    for (const s of servers) {
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    dbs.length = 0;
  });

  it('links Firebase Admin UID to existing Creator, prevents duplicates, enforces CREATOR login rules, and blocks Organizer/User access', async () => {
    const db = createMemoryFirestore();
    dbs.push(db);
    await seedInitialData(db);

    const { client: adminClient, usersByEmail } = createInMemoryAdminClient();
    const creatorEmail = 'pothumsanthosh@gmail.com';
    const creatorSecret = 'StrongCreatorInitPass!2026';

    const res = await initializeCreatorAccount(db, adminClient, {
      email: creatorEmail,
      password: creatorSecret,
      displayName: 'Santhosh Pothum',
    });

    expect(res.action).toBe('linked');
    expect(res.email).toBe(creatorEmail);
    expect(res.platformRole).toBe('CREATOR');
    expect(res.firebaseUid).toBe('fb_creator_uid_1');
    expect(JSON.stringify(res)).not.toContain(creatorSecret);

    // Backend Firebase custom claim assigned exclusively
    expect(usersByEmail.get(creatorEmail)?.customClaims?.role).toBe('CREATOR');

    // Duplicate initialization / duplicate second email blocked
    await expect(
      initializeCreatorAccount(db, adminClient, {
        email: creatorEmail,
        password: creatorSecret,
      }),
    ).rejects.toThrow(/already initialized/i);

    await expect(
      initializeCreatorAccount(db, adminClient, {
        email: 'second.creator@example.com',
        password: creatorSecret,
      }),
    ).rejects.toThrow(/already initialized/i);

    // Re-running seedInitialData must preserve the linked Creator and never create a second one
    await seedInitialData(db);
    const creatorsSnap = await db
      .collection(COLLECTIONS.users)
      .where('platformRole', '==', 'CREATOR')
      .get();
    expect(creatorsSnap.size).toBe(1);

    // Singleton lock prevents registering another CREATOR
    const singletonSnap = await db.collection(COLLECTIONS.uniqueLocks).doc('creator_singleton').get();
    expect(singletonSnap.exists).toBe(true);
    expect(singletonSnap.data()?.firebaseUid).toBe('fb_creator_uid_1');

    // Verify API logins & route permissions
    const mockVerifier: FirebaseTokenVerifier = async (idToken) => {
      if (idToken === 'creator-password-id-token') {
        return {
          uid: res.firebaseUid,
          email: creatorEmail,
          emailVerified: true,
          signInProvider: 'password',
          displayName: 'Santhosh Pothum',
        };
      }
      if (idToken === 'creator-google-id-token') {
        return {
          uid: res.firebaseUid,
          email: creatorEmail,
          emailVerified: true,
          signInProvider: 'google.com',
          displayName: 'Santhosh Pothum',
        };
      }
      throw new Error('Bad token');
    };

    const app = createApp({
      db,
      jwtSecret: 'creator-bootstrap-test-secret-32chars',
      verifyFirebaseToken: mockVerifier,
    });
    const server = http.createServer(app);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Creator login via /creator/login API (/api/auth/login + expectedPortal: 'CREATOR') succeeds
    const pwLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: creatorEmail,
        password: creatorSecret,
        expectedPortal: 'CREATOR',
      }),
    });
    expect(pwLoginRes.status).toBe(200);
    const creatorJwt = ((await pwLoginRes.json()) as { token: string }).token;

    // 2. Creator login via Firebase password ID token succeeds
    const fbPwRes = await fetch(`${baseUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idToken: 'creator-password-id-token',
        expectedPortal: 'CREATOR',
      }),
    });
    expect(fbPwRes.status).toBe(200);

    // 3. Google Sign-In for Creator is strictly blocked (403)
    const fbGoogleRes = await fetch(`${baseUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idToken: 'creator-google-id-token',
      }),
    });
    expect(fbGoogleRes.status).toBe(403);

    // 4. Public signup as CREATOR is strictly blocked (403)
    const signupCreator = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'public.creator@example.com',
        password: 'SomePassword123!',
        displayName: 'Unauthorized Creator',
        portalRole: 'CREATOR',
      }),
    });
    expect(signupCreator.status).toBe(403);

    // 5. Creator can access /api/platform/admin/overview; Organizer and User/Team are blocked (403)
    const creatorOverview = await fetch(`${baseUrl}/api/platform/admin/overview`, {
      headers: { Authorization: `Bearer ${creatorJwt}` },
    });
    expect(creatorOverview.status).toBe(200);

    const orgLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'organizer@college.edu',
        password: 'OrganizerPass123!',
        expectedPortal: 'ORGANIZER',
      }),
    });
    const orgJwt = ((await orgLogin.json()) as { token: string }).token;

    const teamLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'user.alpha@college.edu',
        password: 'UserPass123!',
        expectedPortal: 'USER',
      }),
    });
    const teamJwt = ((await teamLogin.json()) as { token: string }).token;

    for (const token of [orgJwt, teamJwt]) {
      const r1 = await fetch(`${baseUrl}/api/platform/admin/overview`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const r2 = await fetch(`${baseUrl}/api/platform/admin/settings`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ platformName: 'Hijacked' }),
      });
      expect(r1.status).toBe(403);
      expect(r2.status).toBe(403);
    }
  });

  it('creates exactly one new CREATOR when none exists and prevents duplicates afterward', async () => {
    const db = createMemoryFirestore();
    dbs.push(db);
    const { client: adminClient } = createInMemoryAdminClient();

    const created = await initializeCreatorAccount(db, adminClient, {
      email: 'pothumsanthosh@gmail.com',
      password: 'BrandNewCreatorPass!2026',
      displayName: 'Santhosh Pothum',
    });

    expect(created.action).toBe('created');
    expect(created.platformRole).toBe('CREATOR');
    expect(created.firebaseUid).toBe('fb_creator_uid_1');

    // Calling seedInitialData afterward must not fail or insert a second CREATOR
    await seedInitialData(db);
    const creatorsSnap = await db
      .collection(COLLECTIONS.users)
      .where('platformRole', '==', 'CREATOR')
      .get();
    const creators = creatorsSnap.docs.map((d) => ({
      email: d.data()?.email,
      firebaseUid: d.data()?.firebaseUid,
    }));
    expect(creators).toEqual([
      { email: 'pothumsanthosh@gmail.com', firebaseUid: 'fb_creator_uid_1' },
    ]);

    // Second initialization call must fail cleanly
    await expect(
      initializeCreatorAccount(db, adminClient, {
        email: 'pothumsanthosh@gmail.com',
        password: 'BrandNewCreatorPass!2026',
      }),
    ).rejects.toThrow(/already initialized/i);
  });

  it('non-destructively reconciles legacy duplicate CREATOR rows on existing SQLite DBs, migrates to Firestore, and links target email without deleting users', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-creator-legacy-'));
    const tmpDbPath = path.join(tmpDir, 'legacy.sqlite');

    try {
      // Simulate a pre-index legacy DB with duplicate CREATOR rows + target email already registered as USER
      const setupDb = createDatabase(tmpDbPath);
      setupDb.exec(`DROP INDEX IF EXISTS idx_single_creator_account;`);
      setupDb.exec(`
        INSERT INTO users (id, email, password_hash, display_name, platform_role, status, preferred_theme, reduced_motion, created_at, updated_at)
        VALUES
          ('usr_platform_owner', 'creator@auctionhub.io', 'x', 'Platform Owner', 'CREATOR', 'ACTIVE', 'dark', 0, '2026-01-01', '2026-01-01'),
          ('usr_legacy_dup', 'swa@mbu.asia', 'x', 'Swa', 'CREATOR', 'ACTIVE', 'dark', 0, '2026-01-02', '2026-01-02'),
          ('usr_target_user', 'pothumsanthosh@gmail.com', 'x', 'Santhosh', 'USER', 'ACTIVE', 'dark', 0, '2026-01-03', '2026-01-03');
        INSERT INTO organizations (id, name, slug, type, owner_user_id, created_at)
        VALUES ('org_swa', 'IETE', 'iete-1', 'CLUB', 'usr_legacy_dup', '2026-01-02');
      `);
      setupDb.close();

      // Re-opening via createDatabase must NOT throw UNIQUE constraint failed: users.platform_role
      const migratedDb = createDatabase(tmpDbPath);

      const allUsersAfterMigration = migratedDb
        .prepare(`SELECT id, email, platform_role FROM users ORDER BY created_at ASC`)
        .all() as Array<{ id: string; email: string; platform_role: string }>;
      expect(allUsersAfterMigration).toHaveLength(3); // zero users deleted
      expect(allUsersAfterMigration.find((u) => u.id === 'usr_legacy_dup')?.platform_role).toBe(
        'ORGANIZER',
      );

      // Migrate into Firestore cleanly
      const firestore = createMemoryFirestore();
      await migrateSqliteToFirestore({ sqliteDb: migratedDb, firestore });
      migratedDb.close();

      const { client: adminClient } = createInMemoryAdminClient();
      const result = await initializeCreatorAccount(firestore, adminClient, {
        email: 'pothumsanthosh@gmail.com',
        password: 'SanthoshCreatorPass!2026',
        displayName: 'Santhosh Pothum',
      });

      expect(result.action).toBe('linked');
      expect(result.userId).toBe('usr_target_user');
      expect(result.email).toBe('pothumsanthosh@gmail.com');
      expect(result.platformRole).toBe('CREATOR');

      const finalSnap = await firestore.collection(COLLECTIONS.users).get();
      const finalUsers = finalSnap.docs.map((d) => d.data()!);
      expect(finalUsers).toHaveLength(3); // zero users deleted
      expect(finalUsers.filter((u) => u.platformRole === 'CREATOR')).toHaveLength(1);
      expect(
        finalUsers.find((u) => u.email === 'pothumsanthosh@gmail.com')?.firebaseUid,
      ).toBe('fb_creator_uid_1');
      expect(finalUsers.find((u) => u.id === 'usr_platform_owner')?.platformRole).toBe('USER');
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
        // Windows SQLite WAL handle may release asynchronously after test exits
      }
    }
  });

  it('strips terminal bracketed paste/ANSI sequences and cleanly updates existing linked Creator password with --reset-password', async () => {
    expect(sanitizeTerminalPasswordChunk('\x1b[200~Creator@2026!\x1b[201~')).toBe('Creator@2026!');
    expect(sanitizeTerminalPasswordChunk('Abc\x1b[A\x1b[D1234567')).toBe('Abc1234567');

    const db = createMemoryFirestore();
    dbs.push(db);
    const { client: adminClient, usersByEmail } = createInMemoryAdminClient();
    usersByEmail.set('pothumsanthosh@gmail.com', {
      uid: 'existing_google_uid',
      email: 'pothumsanthosh@gmail.com',
      emailVerified: true,
      disabled: true,
      providerIds: ['google.com'],
    });

    const firstLink = await initializeCreatorAccount(db, adminClient, {
      email: 'pothumsanthosh@gmail.com',
      password: 'InitialPassword!2026',
    });
    expect(firstLink.firebaseProviderIds).toContain('password');
    expect(firstLink.firebaseDisabled).toBe(false);

    const rotated = await initializeCreatorAccount(db, adminClient, {
      email: 'pothumsanthosh@gmail.com',
      password: 'RotatedPassword!2026',
      resetPassword: true,
    });
    expect(rotated.action).toBe('updated');
    expect(rotated.firebaseUid).toBe('existing_google_uid');
    expect(rotated.firebaseProviderIds).toEqual(['google.com', 'password']);
  });

  it('detects --reset-password across CLI/npm flags, blocks pre-prompt without flag, and updates existing linked Creator preserving UID and ID', async () => {
    expect(parseCreatorCliOptions(['--reset-password'], {}).resetPassword).toBe(true);
    expect(parseCreatorCliOptions([], { npm_config_reset_password: 'true' }).resetPassword).toBe(
      true,
    );
    expect(parseCreatorCliOptions([], { CREATOR_RESET_PASSWORD: 'true' }).resetPassword).toBe(true);
    expect(parseCreatorCliOptions([], {}).resetPassword).toBe(false);

    const db = createMemoryFirestore();
    dbs.push(db);

    const existingUserId = 'usr_1df24791-20fc-4a7d-b265-3ee8de975ab3';
    const existingFirebaseUid = 'Rdg6naRjzcWeORTBJerfrX3AMlR2';
    await db.collection(COLLECTIONS.users).doc(existingUserId).set({
      id: existingUserId,
      email: 'pothumsanthosh@gmail.com',
      emailLower: 'pothumsanthosh@gmail.com',
      passwordHash: 'old_salt:old_hash',
      firebaseUid: existingFirebaseUid,
      displayName: 'Platform Owner',
      avatarUrl: null,
      platformRole: 'CREATOR',
      status: 'ACTIVE',
      preferredTheme: 'dark',
      reducedMotion: false,
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    });
    await db.collection(COLLECTIONS.users).doc('usr_keep_org').set({
      id: 'usr_keep_org',
      email: 'org@college.edu',
      emailLower: 'org@college.edu',
      passwordHash: 'x',
      firebaseUid: null,
      displayName: 'Org',
      avatarUrl: null,
      platformRole: 'ORGANIZER',
      status: 'ACTIVE',
      preferredTheme: 'dark',
      reducedMotion: false,
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    });

    // Without --reset-password, precondition guard fails BEFORE password prompt
    await expect(
      assertCreatorBootstrapPreconditions(db, 'pothumsanthosh@gmail.com', false),
    ).rejects.toThrow(/already initialized/i);

    // With --reset-password, precondition check allows reset
    await expect(
      assertCreatorBootstrapPreconditions(db, 'pothumsanthosh@gmail.com', true),
    ).resolves.toBeDefined();

    const { client: adminClient, usersByEmail } = createInMemoryAdminClient();
    usersByEmail.set('pothumsanthosh@gmail.com', {
      uid: existingFirebaseUid,
      email: 'pothumsanthosh@gmail.com',
      emailVerified: true,
      disabled: false,
      providerIds: ['password'],
    });
    const updateSpy = { updatedPassword: '' };
    const origUpdate = adminClient.updateUser.bind(adminClient);
    adminClient.updateUser = async (uid, input) => {
      updateSpy.updatedPassword = input.password;
      return origUpdate(uid, input);
    };

    const newSecret = 'FreshCreatorReset!2026';
    const resetResult = await initializeCreatorAccount(db, adminClient, {
      email: 'pothumsanthosh@gmail.com',
      password: newSecret,
      resetPassword: true,
    });

    expect(resetResult.action).toBe('updated');
    expect(resetResult.userId).toBe(existingUserId);
    expect(resetResult.firebaseUid).toBe(existingFirebaseUid);
    expect(updateSpy.updatedPassword).toBe(newSecret);

    const userSnap = await db.collection(COLLECTIONS.users).doc(existingUserId).get();
    const row = userSnap.data() as {
      id: string;
      firebaseUid: string;
      passwordHash: string;
      platformRole: string;
    };
    expect(row.firebaseUid).toBe(existingFirebaseUid);
    expect(row.platformRole).toBe('CREATOR');
    expect(verifyPassword(newSecret, row.passwordHash)).toBe(true);
    expect((await db.collection(COLLECTIONS.users).get()).size).toBe(2);

    // Verify REST password verification helper only reports verified: true on HTTP 200
    const okRest = await verifyFirebasePasswordSignIn(
      'fake-key',
      'pothumsanthosh@gmail.com',
      newSecret,
      async () =>
        ({
          ok: true,
          status: 200,
          json: async () => ({}),
        }) as Response,
    );
    expect(okRest).toEqual({ verified: true });

    const failRest = await verifyFirebasePasswordSignIn(
      'fake-key',
      'pothumsanthosh@gmail.com',
      'wrong',
      async () =>
        ({
          ok: false,
          status: 400,
          json: async () => ({ error: { message: 'INVALID_LOGIN_CREDENTIALS' } }),
        }) as Response,
    );
    expect(failRest).toEqual({ verified: false, code: 'INVALID_LOGIN_CREDENTIALS' });
  });
});
