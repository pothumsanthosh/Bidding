import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from '../app.js';
import { signToken } from '../auth/crypto.js';
import { COLLECTIONS } from '../db/firestoreTypes.js';
import { createMemoryFirestore, type MemoryFirestore } from '../db/memoryFirestore.js';
import { createDatabase } from '../db/schema.js';
import { seedInitialData } from '../db/seed.js';
import { writeMediaFile } from '../media/mediaService.js';
import {
  createFirebaseMediaStorageFromBucket,
  type FirebaseBucketLike,
} from '../media/mediaStorage.js';
import { RealtimeHub } from '../realtime/hub.js';
import { migrateLocalMediaToFirebaseStorage } from '../scripts/migrateMediaToStorage.js';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHklEQVR42mP8z8BQz0BAwMDAwMDIQCRg1DVGAAEAAP//AwCgAwL/yI7hbwAAAABJRU5ErkJggg==',
  'base64',
);

function createInMemoryFirebaseBucket(): {
  bucket: FirebaseBucketLike;
  objects: Map<string, { data: Buffer; contentType?: string }>;
} {
  const objects = new Map<string, { data: Buffer; contentType?: string }>();
  const bucket: FirebaseBucketLike = {
    file(objectPath: string) {
      return {
        async save(data: Buffer, options: Record<string, unknown>) {
          objects.set(objectPath, {
            data: Buffer.from(data),
            contentType: typeof options.contentType === 'string' ? options.contentType : undefined,
          });
        },
        async download() {
          const entry = objects.get(objectPath);
          if (!entry) throw new Error('No such object');
          return [Buffer.from(entry.data)];
        },
        async delete(options?: { ignoreNotFound?: boolean }) {
          if (!objects.has(objectPath) && !options?.ignoreNotFound) {
            throw new Error('No such object');
          }
          objects.delete(objectPath);
        },
        async exists() {
          return [objects.has(objectPath)];
        },
        async getMetadata() {
          const entry = objects.get(objectPath);
          if (!entry) throw new Error('No such object');
          return [{ size: entry.data.length }];
        },
      };
    },
  };
  return { bucket, objects };
}

describe('Phase 3–5 Firebase Storage Adapter, Migration & WebSocket Hardening', () => {
  const servers: http.Server[] = [];
  const dbs: MemoryFirestore[] = [];
  const sqliteDbs: Array<ReturnType<typeof createDatabase>> = [];
  const tmpDirs: string[] = [];

  afterAll(async () => {
    for (const server of servers) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    for (const db of sqliteDbs) db.close();
    dbs.length = 0;
    for (const dir of tmpDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stores, authorizes, serves, migrates, and deletes media cleanly using Firebase Storage backend', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-fb-storage-'));
    tmpDirs.push(tmpDir);

    const db = createMemoryFirestore(tmpDir);
    dbs.push(db);
    await seedInitialData(db, tmpDir);

    const { bucket, objects } = createInMemoryFirebaseBucket();
    const fbStorage = createFirebaseMediaStorageFromBucket(bucket, tmpDir);
    const jwtSecret = 'storage-test-jwt-secret-min-32-chars!!';

    const app = createApp({
      db,
      jwtSecret,
      mediaDir: tmpDir,
      mediaStorage: fbStorage,
    });
    const server = http.createServer(app);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${port}`;

    // Health check includes DB + mediaProvider
    const healthRes = await fetch(`${baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { ok: boolean; db: string; mediaProvider: string };
    expect(health).toMatchObject({ ok: true, db: 'firestore', mediaProvider: 'firebase' });

    const orgLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'organizer@college.edu', password: 'OrganizerPass123!' }),
    });
    const orgToken = ((await orgLogin.json()) as { token: string }).token;

    const userLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'user.alpha@college.edu', password: 'UserPass123!' }),
    });
    const userToken = ((await userLogin.json()) as { token: string }).token;

    // Upload a QUESTION_IMAGE via Firebase Storage backend
    const uploadRes = await fetch(
      `${baseUrl}/api/media/upload?kind=QUESTION_IMAGE&eventId=evt_iete_electronic_auction&fileName=circuit.png`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${orgToken}`,
          'Content-Type': 'image/png',
        },
        body: TINY_PNG,
      },
    );
    expect(uploadRes.status).toBe(201);
    const { asset } = (await uploadRes.json()) as { asset: { id: string; url: string } };

    // Stored in Firebase bucket with structured path and metadata in Firestore
    const dbSnap = await db.collection(COLLECTIONS.mediaAssets).doc(asset.id).get();
    const dbRow = dbSnap.data() as { storageProvider: string; storagePath: string };
    expect(dbRow.storageProvider).toBe('firebase');
    expect(dbRow.storagePath).toBe(
      `auction-hub/events/evt_iete_electronic_auction/QUESTION_IMAGE/${asset.id}.png`,
    );
    expect(objects.has(dbRow.storagePath)).toBe(true);

    // Owning Organizer can retrieve it; User cannot view unreleased question image (403)
    const orgGet = await fetch(`${baseUrl}${asset.url}`, {
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    expect(orgGet.status).toBe(200);
    expect(Buffer.from(await orgGet.arrayBuffer())).toEqual(TINY_PNG);

    const userGet = await fetch(`${baseUrl}${asset.url}`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    expect(userGet.status).toBe(403);

    // Delete cleanly removes both Firebase object and DB record
    const delRes = await fetch(`${baseUrl}${asset.url}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    expect(delRes.status).toBe(200);
    expect(objects.has(dbRow.storagePath)).toBe(false);
    expect((await db.collection(COLLECTIONS.mediaAssets).doc(asset.id).get()).exists).toBe(false);

    // Migrate existing local SQLite media assets to Firebase Storage preserving local rollback files
    const sqliteDb = createDatabase(':memory:');
    sqliteDbs.push(sqliteDb);
    sqliteDb.exec('PRAGMA foreign_keys = OFF;');
    const localKey = 'med_local_test_asset.png';
    writeMediaFile(tmpDir, localKey, TINY_PNG);
    sqliteDb.prepare(
      `INSERT INTO media_assets (id, owner_user_id, event_id, kind, mime_type, original_name, size_bytes, width, height, focal_x, focal_y, storage_key, storage_provider, created_at)
       VALUES ('med_local_test_asset', 'usr_iete_organizer', 'evt_iete_electronic_auction', 'EVENT_COVER', 'image/png', 'cover.png', ?, 16, 16, 50, 50, ?, 'local', '2026-01-01')`,
    ).run(TINY_PNG.length, localKey);

    const migrationReport = await migrateLocalMediaToFirebaseStorage(sqliteDb, tmpDir, fbStorage);
    expect(migrationReport.totalLocalAssets).toBeGreaterThanOrEqual(1);
    expect(migrationReport.migrated).toBe(migrationReport.totalLocalAssets);
    expect(migrationReport.failedIds).toEqual([]);
    // Rollback copy on local disk is intentionally preserved
    expect(fs.existsSync(path.join(tmpDir, localKey))).toBe(true);
    const migratedRow = sqliteDb
      .prepare(`SELECT storage_provider, storage_path FROM media_assets WHERE id = 'med_local_test_asset'`)
      .get() as { storage_provider: string; storage_path: string };
    expect(migratedRow.storage_provider).toBe('firebase');
    expect(objects.has(migratedRow.storage_path)).toBe(true);
  });

  it('enforces WebSocket Origin allowlist, PRIVATE event authorization, and graceful hub close', async () => {
    const db = createMemoryFirestore();
    dbs.push(db);
    await seedInitialData(db);

    const jwtSecret = 'ws-auth-test-jwt-secret-min-32-chars!!';
    const orgSnap = await db.collection(COLLECTIONS.users).doc('usr_iete_organizer').get();
    const orgRow = orgSnap.data() as { id: string; email: string; platformRole: 'ORGANIZER' };
    const orgToken = signToken(
      { sub: orgRow.id, email: orgRow.email, platformRole: orgRow.platformRole },
      jwtSecret,
    );

    await db.collection(COLLECTIONS.events).doc('evt_private_ws').set({
      id: 'evt_private_ws',
      organizationId: 'org_iete_forum',
      ownerUserId: orgRow.id,
      templateId: 'custom',
      name: 'Private WS Event',
      description: 'Private',
      category: 'Tech',
      mode: 'ONLINE',
      startsAt: '2026-12-20T00:00:00Z',
      status: 'LIVE',
      visibility: 'PRIVATE',
      inviteCode: 'PRIV-WS',
      themeColor: '#43D9C5',
      offlineModeActive: false,
      config: {},
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    });

    const hub = new RealtimeHub();
    const app = createApp({
      db,
      jwtSecret,
      hub,
      corsOrigins: ['https://bidding-68450.web.app'],
    });
    const server = http.createServer(app);
    servers.push(server);
    hub.attach(server, {
      db,
      jwtSecret,
      corsOrigins: ['https://bidding-68450.web.app'],
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as { port: number };
    const wsBase = `ws://127.0.0.1:${port}/ws`;

    // 1. Disallowed Origin rejected at upgrade (403)
    const badOriginStatus = await new Promise<number | undefined>((resolve) => {
      const ws = new WebSocket(`${wsBase}?eventId=evt_iete_electronic_auction`, {
        headers: { Origin: 'https://evil.example.com' },
      });
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode));
      ws.on('open', () => resolve(200));
      ws.on('error', () => {});
    });
    expect(badOriginStatus).toBe(403);

    // 2. Anonymous client on PRIVATE event closed with 1008 Unauthorized
    const unauthPrivateClose = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`${wsBase}?eventId=evt_private_ws`, {
        headers: { Origin: 'https://bidding-68450.web.app' },
      });
      ws.on('close', (code) => resolve(code));
      ws.on('error', () => {});
    });
    expect(unauthPrivateClose).toBe(1008);

    // 3. Authorized organizer on PRIVATE event connects & receives CONNECTED
    const connectedMsg = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(
        `${wsBase}?eventId=evt_private_ws&token=${encodeURIComponent(orgToken)}`,
        { headers: { Origin: 'https://bidding-68450.web.app' } },
      );
      ws.on('message', (raw) => {
        ws.close();
        resolve(raw.toString());
      });
      ws.on('error', reject);
    });
    expect(JSON.parse(connectedMsg)).toMatchObject({ type: 'CONNECTED', eventId: 'evt_private_ws' });

    await hub.close();
  });
});
