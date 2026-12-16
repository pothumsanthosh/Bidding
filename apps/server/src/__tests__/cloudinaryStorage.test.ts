import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { resolveServerConfig } from '../config.js';
import { createDatabase } from '../db/schema.js';
import { seedInitialData } from '../db/seed.js';
import { writeMediaFile } from '../media/mediaService.js';
import {
  createCloudinaryMediaStorageFromClient,
  type CloudinaryClientLike,
} from '../media/mediaStorage.js';
import { migrateLocalMediaToCloudStorage } from '../scripts/migrateMediaToStorage.js';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHklEQVR42mP8z8BQz0BAwMDAwMDIQCRg1DVGAAEAAP//AwCgAwL/yI7hbwAAAABJRU5ErkJggg==',
  'base64',
);

const TINY_SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#43D9C5"/></svg>',
  'utf8',
);

function createInMemoryCloudinaryClient(): {
  client: CloudinaryClientLike;
  stored: Map<string, { buffer: Buffer; format: string }>;
} {
  const stored = new Map<string, { buffer: Buffer; format: string }>();

  const client: CloudinaryClientLike = {
    async uploadBuffer({ buffer, publicId, format }) {
      stored.set(publicId, { buffer: Buffer.from(buffer), format });
      return { publicId, bytes: buffer.length };
    },
    async downloadPrivate({ publicId }) {
      const entry = stored.get(publicId);
      return entry ? Buffer.from(entry.buffer) : null;
    },
    async destroyPrivate(publicId) {
      stored.delete(publicId);
    },
    async inspectResource(publicId) {
      const entry = stored.get(publicId);
      if (!entry) return { exists: false };
      return { exists: true, sizeBytes: entry.buffer.length };
    },
  };

  return { client, stored };
}

describe('Cloudinary Media Storage Integration, Security & Migration', () => {
  const servers: http.Server[] = [];
  const dbs: Array<ReturnType<typeof createDatabase>> = [];
  const tmpDirs: string[] = [];

  afterAll(async () => {
    for (const server of servers) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    for (const db of dbs) db.close();
    for (const dir of tmpDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('requires Cloudinary credentials in config without exposing secrets in errors', () => {
    expect(() =>
      resolveServerConfig({
        NODE_ENV: 'production',
        JWT_SECRET: 'a-strong-production-secret-at-least-32-chars',
        MEDIA_STORAGE_PROVIDER: 'cloudinary',
      }),
    ).toThrow(/CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET/);

    const cfg = resolveServerConfig({
      NODE_ENV: 'production',
      JWT_SECRET: 'a-strong-production-secret-at-least-32-chars',
      MEDIA_STORAGE_PROVIDER: 'cloudinary',
      CLOUDINARY_CLOUD_NAME: 'demo-cloud',
      CLOUDINARY_API_KEY: 'demo-key',
      CLOUDINARY_API_SECRET: 'super-secret-value-never-logged',
      CLOUDINARY_FOLDER: 'auction-hub-prod',
    });

    expect(cfg.mediaStorageProvider).toBe('cloudinary');
    expect(cfg.cloudinaryCloudName).toBe('demo-cloud');
    expect(cfg.cloudinaryFolder).toBe('auction-hub-prod');
  });

  it('uploads, enforces RBAC retrieval, preserves local fallback, migrates local PNG/SVG assets, and deletes cleanly via Cloudinary', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-cloudinary-'));
    tmpDirs.push(tmpDir);

    const db = createDatabase(':memory:');
    dbs.push(db);
    seedInitialData(db, tmpDir);

    const { client, stored } = createInMemoryCloudinaryClient();
    const cloudinaryStorage = createCloudinaryMediaStorageFromClient(
      client,
      tmpDir,
      'auction-hub',
    );

    const app = createApp({
      db,
      jwtSecret: 'cloudinary-test-secret-32-chars-min!!',
      mediaDir: tmpDir,
      mediaStorage: cloudinaryStorage,
    });
    const server = http.createServer(app);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${port}`;

    // Health endpoint reports cloudinary provider
    const healthRes = await fetch(`${baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toMatchObject({
      ok: true,
      db: 'ok',
      mediaProvider: 'cloudinary',
    });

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

    // 1. Upload QUESTION_IMAGE via Cloudinary adapter
    const uploadRes = await fetch(
      `${baseUrl}/api/media/upload?kind=QUESTION_IMAGE&eventId=evt_iete_electronic_auction&fileName=opamp.png`,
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

    const row = db
      .prepare(`SELECT storage_provider, storage_path FROM media_assets WHERE id = ?`)
      .get(asset.id) as { storage_provider: string; storage_path: string };
    expect(row.storage_provider).toBe('cloudinary');
    expect(row.storage_path).toBe(
      `auction-hub/events/evt_iete_electronic_auction/QUESTION_IMAGE/${asset.id}.png`,
    );
    expect(stored.has(`auction-hub/events/evt_iete_electronic_auction/QUESTION_IMAGE/${asset.id}`)).toBe(
      true,
    );

    // 2. Organizer retrieves uploaded image; User blocked from unreleased QUESTION_IMAGE (403)
    const orgGet = await fetch(`${baseUrl}${asset.url}`, {
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    expect(orgGet.status).toBe(200);
    expect(Buffer.from(await orgGet.arrayBuffer())).toEqual(TINY_PNG);

    const userGet = await fetch(`${baseUrl}${asset.url}`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    expect(userGet.status).toBe(403);

    // 3. Local fallback serves unmigrated local assets cleanly
    const legacyKey = 'med_legacy_cover.png';
    writeMediaFile(tmpDir, legacyKey, TINY_PNG);
    db.prepare(
      `INSERT INTO media_assets (id, owner_user_id, event_id, kind, mime_type, original_name, size_bytes, width, height, focal_x, focal_y, storage_key, storage_provider, created_at)
       VALUES ('med_legacy_cover', 'usr_iete_organizer', 'evt_iete_electronic_auction', 'EVENT_COVER', 'image/png', 'legacy.png', ?, 16, 16, 50, 50, ?, 'local', '2026-01-01')`,
    ).run(TINY_PNG.length, legacyKey);

    const fallbackGet = await fetch(`${baseUrl}/api/media/med_legacy_cover`);
    expect(fallbackGet.status).toBe(200);
    expect(Buffer.from(await fallbackGet.arrayBuffer())).toEqual(TINY_PNG);

    // 4. Delete removes Cloudinary object + SQLite row
    const delRes = await fetch(`${baseUrl}${asset.url}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${orgToken}` },
    });
    expect(delRes.status).toBe(200);
    expect(stored.has(`auction-hub/events/evt_iete_electronic_auction/QUESTION_IMAGE/${asset.id}`)).toBe(
      false,
    );
    expect(db.prepare(`SELECT id FROM media_assets WHERE id = ?`).get(asset.id)).toBeUndefined();

    // 5. Migrate remaining local PNG + SVG assets into Cloudinary preserving local rollback copies
    const legacySvgKey = 'med_legacy_svg.svg';
    writeMediaFile(tmpDir, legacySvgKey, TINY_SVG);
    db.prepare(
      `INSERT INTO media_assets (id, owner_user_id, event_id, kind, mime_type, original_name, size_bytes, width, height, focal_x, focal_y, storage_key, storage_provider, created_at)
       VALUES ('med_legacy_svg', 'usr_iete_organizer', 'evt_iete_electronic_auction', 'QUESTION_IMAGE', 'image/svg+xml', 'diag.svg', ?, 64, 64, 50, 50, ?, 'local', '2026-01-01')`,
    ).run(TINY_SVG.length, legacySvgKey);

    const migration = await migrateLocalMediaToCloudStorage(db, tmpDir, cloudinaryStorage);
    expect(migration.targetProvider).toBe('cloudinary');
    expect(migration.migrated).toBe(migration.totalLocalAssets);
    expect(migration.failedIds).toEqual([]);
    expect(fs.existsSync(path.join(tmpDir, legacyKey))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, legacySvgKey))).toBe(true);

    const migratedCover = db
      .prepare(`SELECT storage_provider, storage_path FROM media_assets WHERE id = 'med_legacy_cover'`)
      .get() as { storage_provider: string; storage_path: string };
    expect(migratedCover.storage_provider).toBe('cloudinary');
    expect(migratedCover.storage_path).toBe(
      'auction-hub/events/evt_iete_electronic_auction/EVENT_COVER/med_legacy_cover.png',
    );
  });
});
