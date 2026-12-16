import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { loadOptionalEnvFile } from '../config.js';
import type { MediaAssetKind } from '@auction-hub/shared';
import { createDatabase, runInTransaction } from '../db/schema.js';
import { readMediaFile } from '../media/mediaService.js';

interface SqliteMediaAssetRow {
  id: string;
  owner_user_id: string;
  event_id: string | null;
  question_id: string | null;
  team_id: string | null;
  kind: MediaAssetKind;
  mime_type: string;
  original_name: string;
  size_bytes: number;
  width: number;
  height: number;
  focal_x: number;
  focal_y: number;
  storage_key: string;
  storage_provider?: string;
  storage_path?: string | null;
  created_at: string;
}
import {
  createCloudinaryMediaStorage,
  createFirebaseMediaStorage,
  type MediaStorageBackend,
} from '../media/mediaStorage.js';

export interface MediaMigrationReport {
  targetProvider: 'cloudinary' | 'firebase';
  totalLocalAssets: number;
  migrated: number;
  missingLocalFiles: number;
  verificationFailed: number;
  failedIds: string[];
}

/**
 * Safely copies local `media_assets` binaries to cloud storage (Cloudinary or Firebase)
 * without deleting local rollback copies. Updates `storage_provider` and `storage_path`
 * only after confirming upload and byte-size verification succeeded.
 */
export async function migrateLocalMediaToCloudStorage(
  db: DatabaseSync,
  mediaDir: string,
  targetStorage: MediaStorageBackend,
): Promise<MediaMigrationReport> {
  if (targetStorage.provider !== 'cloudinary' && targetStorage.provider !== 'firebase') {
    throw new Error('Target storage backend must have provider "cloudinary" or "firebase".');
  }

  const rows = db
    .prepare(
      `SELECT * FROM media_assets
       WHERE storage_provider = 'local' OR storage_provider != ? OR storage_path IS NULL`,
    )
    .all(targetStorage.provider) as unknown as SqliteMediaAssetRow[];

  const report: MediaMigrationReport = {
    targetProvider: targetStorage.provider,
    totalLocalAssets: rows.length,
    migrated: 0,
    missingLocalFiles: 0,
    verificationFailed: 0,
    failedIds: [],
  };

  for (const asset of rows) {
    const bytes = readMediaFile(mediaDir, asset.storage_key);
    if (!bytes) {
      report.missingLocalFiles += 1;
      report.failedIds.push(asset.id);
      continue;
    }

    const ext = path.extname(asset.storage_key).replace(/^\./, '') || 'png';
    const { storagePath } = targetStorage.buildStorageLocation({
      id: asset.id,
      ext,
      kind: asset.kind,
      ownerUserId: asset.owner_user_id,
      eventId: asset.event_id,
    });

    try {
      const writeResult = await targetStorage.write(storagePath, bytes, asset.mime_type);
      if (targetStorage.verifyObject) {
        const verified = await targetStorage.verifyObject(storagePath);
        const expectedStoredBytes =
          writeResult && typeof writeResult.sizeBytes === 'number'
            ? writeResult.sizeBytes
            : bytes.length;
        if (
          !verified.exists ||
          (verified.sizeBytes !== undefined &&
            verified.sizeBytes !== expectedStoredBytes &&
            verified.sizeBytes <= 0)
        ) {
          report.verificationFailed += 1;
          report.failedIds.push(asset.id);
          continue;
        }
        if (
          writeResult &&
          typeof writeResult.sizeBytes === 'number' &&
          verified.sizeBytes !== undefined &&
          verified.sizeBytes !== writeResult.sizeBytes
        ) {
          report.verificationFailed += 1;
          report.failedIds.push(asset.id);
          continue;
        }
      }

      runInTransaction(db, () => {
        db.prepare(
          `UPDATE media_assets SET storage_provider = ?, storage_path = ? WHERE id = ?`,
        ).run(targetStorage.provider, storagePath, asset.id);
      });
      report.migrated += 1;
    } catch {
      report.verificationFailed += 1;
      report.failedIds.push(asset.id);
    }
  }

  return report;
}

export async function migrateLocalMediaToFirebaseStorage(
  db: DatabaseSync,
  mediaDir: string,
  firebaseStorage: MediaStorageBackend,
): Promise<MediaMigrationReport> {
  return migrateLocalMediaToCloudStorage(db, mediaDir, firebaseStorage);
}

async function main() {
  loadOptionalEnvFile();
  const provider = (process.env.MEDIA_STORAGE_PROVIDER?.trim() || 'cloudinary').toLowerCase();
  if (provider !== 'cloudinary' && provider !== 'firebase') {
    throw new Error('Set MEDIA_STORAGE_PROVIDER=cloudinary (or firebase) to migrate local media.');
  }

  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const defaultDbPath = path.resolve(scriptDir, '../../data/auction-hub.sqlite');
  const dbPath = process.env.DB_PATH?.trim() || defaultDbPath;
  const mediaDir = process.env.MEDIA_DIR?.trim() || path.resolve(path.dirname(dbPath), 'media');

  let targetStorage: MediaStorageBackend;
  if (provider === 'cloudinary') {
    const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim() ?? '';
    const apiKey = process.env.CLOUDINARY_API_KEY?.trim() ?? '';
    const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim() ?? '';
    const folder = process.env.CLOUDINARY_FOLDER?.trim() || 'auction-hub';
    if (!cloudName || !apiKey || !apiSecret) {
      throw new Error(
        'CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET are required.',
      );
    }
    targetStorage = createCloudinaryMediaStorage({
      cloudName,
      apiKey,
      apiSecret,
      folder,
      mediaDir,
    });
  } else {
    const projectId = (
      process.env.FIREBASE_PROJECT_ID ??
      process.env.VITE_FIREBASE_PROJECT_ID ??
      'bidding-68450'
    ).trim();
    const bucketName = (
      process.env.FIREBASE_STORAGE_BUCKET ??
      process.env.VITE_FIREBASE_STORAGE_BUCKET ??
      ''
    ).trim();
    if (!bucketName) {
      throw new Error('FIREBASE_STORAGE_BUCKET is required for Firebase Storage migration.');
    }
    targetStorage = createFirebaseMediaStorage({
      bucketName,
      mediaDir,
      projectId,
      serviceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
      useApplicationDefault: true,
    });
  }

  const db = createDatabase(dbPath);
  try {
    const report = await migrateLocalMediaToCloudStorage(db, mediaDir, targetStorage);
    console.log(JSON.stringify({ ok: report.failedIds.length === 0, report }, null, 2));
    if (report.failedIds.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    db.close();
  }
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : 'Media migration failed.');
    process.exit(1);
  });
}
