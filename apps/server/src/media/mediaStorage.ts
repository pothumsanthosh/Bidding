import { getStorage } from 'firebase-admin/storage';
import type { MediaAssetKind } from '@auction-hub/shared';
import { getOrInitFirebaseAdminApp } from '../auth/firebaseAdmin.js';
import { deleteMediaFile, readMediaFile, writeMediaFile } from './mediaService.js';

export interface MediaObjectInput {
  id: string;
  ext: string;
  kind: MediaAssetKind;
  ownerUserId: string;
  eventId?: string | null;
}

export interface MediaStorageBackend {
  readonly provider: 'local' | 'firebase';
  buildStorageLocation(input: MediaObjectInput): {
    storageKey: string;
    storagePath: string;
  };
  write(storagePathOrKey: string, buffer: Buffer, contentType: string): Promise<void>;
  read(storagePathOrKey: string, fallbackLocalKey?: string): Promise<Buffer | null>;
  delete(storagePathOrKey: string, fallbackLocalKey?: string): Promise<void>;
  verifyObject?(storagePath: string): Promise<{ exists: boolean; sizeBytes?: number }>;
}

export function buildFirebaseObjectPath(input: MediaObjectInput): string {
  const fileName = `${input.id}.${input.ext}`;
  if (input.kind === 'PLATFORM_LOGO') {
    return `auction-hub/platform/${fileName}`;
  }
  if (input.kind === 'USER_AVATAR') {
    return `auction-hub/users/${input.ownerUserId}/USER_AVATAR/${fileName}`;
  }
  const eventSegment = input.eventId || 'staged';
  return `auction-hub/events/${eventSegment}/${input.kind}/${fileName}`;
}

export function createLocalMediaStorage(mediaDir: string): MediaStorageBackend {
  return {
    provider: 'local',
    buildStorageLocation(input) {
      const storageKey = `${input.id}.${input.ext}`;
      return { storageKey, storagePath: storageKey };
    },
    async write(storagePathOrKey, buffer) {
      writeMediaFile(mediaDir, storagePathOrKey, buffer);
    },
    async read(storagePathOrKey, fallbackLocalKey) {
      return readMediaFile(mediaDir, fallbackLocalKey || storagePathOrKey);
    },
    async delete(storagePathOrKey, fallbackLocalKey) {
      deleteMediaFile(mediaDir, fallbackLocalKey || storagePathOrKey);
    },
  };
}

export interface FirebaseBucketFileLike {
  save(data: Buffer, options: Record<string, unknown>): Promise<void>;
  download(): Promise<[Buffer]>;
  delete(options?: { ignoreNotFound?: boolean }): Promise<unknown>;
  exists(): Promise<[boolean]>;
  getMetadata(): Promise<[{ size?: string | number }]>;
}

export interface FirebaseBucketLike {
  file(objectPath: string): FirebaseBucketFileLike;
}

export function createFirebaseMediaStorageFromBucket(
  bucket: FirebaseBucketLike,
  fallbackMediaDir?: string,
): MediaStorageBackend {
  return {
    provider: 'firebase',
    buildStorageLocation(input) {
      return {
        storageKey: `${input.id}.${input.ext}`,
        storagePath: buildFirebaseObjectPath(input),
      };
    },
    async write(storagePath, buffer, contentType) {
      const file = bucket.file(storagePath);
      await file.save(buffer, {
        resumable: false,
        contentType,
        metadata: {
          cacheControl: 'private, no-store',
        },
      });
    },
    async read(storagePath, fallbackLocalKey) {
      try {
        const [bytes] = await bucket.file(storagePath).download();
        return bytes;
      } catch {
        // Fallback cleanly to local disk if existing seeded/pre-migration media hasn't moved yet
        if (fallbackMediaDir && fallbackLocalKey) {
          return readMediaFile(fallbackMediaDir, fallbackLocalKey);
        }
        return null;
      }
    },
    async delete(storagePath, fallbackLocalKey) {
      await bucket.file(storagePath).delete({ ignoreNotFound: true });
      if (fallbackMediaDir && fallbackLocalKey) {
        deleteMediaFile(fallbackMediaDir, fallbackLocalKey);
      }
    },
    async verifyObject(storagePath) {
      const file = bucket.file(storagePath);
      const [exists] = await file.exists();
      if (!exists) return { exists: false };
      const [metadata] = await file.getMetadata();
      const sizeBytes = metadata.size !== undefined ? Number(metadata.size) : undefined;
      return { exists: true, sizeBytes };
    },
  };
}

export function createFirebaseMediaStorage(options: {
  bucketName: string;
  mediaDir?: string;
  projectId?: string;
  serviceAccountJson?: string;
  useApplicationDefault?: boolean;
}): MediaStorageBackend {
  const { app } = getOrInitFirebaseAdminApp({
    projectId: options.projectId,
    serviceAccountJson: options.serviceAccountJson,
    storageBucket: options.bucketName,
    useApplicationDefault: options.useApplicationDefault ?? true,
  });
  const bucket = getStorage(app).bucket(options.bucketName);
  return createFirebaseMediaStorageFromBucket(
    bucket as unknown as FirebaseBucketLike,
    options.mediaDir,
  );
}
