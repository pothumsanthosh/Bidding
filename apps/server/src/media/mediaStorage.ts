import { v2 as cloudinary } from 'cloudinary';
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

export type MediaStorageProviderName = 'local' | 'cloudinary' | 'firebase';

export interface MediaStorageBackend {
  readonly provider: MediaStorageProviderName;
  buildStorageLocation(input: MediaObjectInput): {
    storageKey: string;
    storagePath: string;
  };
  write(storagePathOrKey: string, buffer: Buffer, contentType: string): Promise<{ sizeBytes?: number } | void>;
  read(storagePathOrKey: string, fallbackLocalKey?: string): Promise<Buffer | null>;
  delete(storagePathOrKey: string, fallbackLocalKey?: string): Promise<void>;
  verifyObject?(storagePath: string): Promise<{ exists: boolean; sizeBytes?: number }>;
}

export function buildStructuredMediaPath(rootPrefix: string, input: MediaObjectInput): string {
  const cleanPrefix = rootPrefix.replace(/^\/+|\/+$/g, '') || 'auction-hub';
  const fileName = `${input.id}.${input.ext}`;
  if (input.kind === 'PLATFORM_LOGO') {
    return `${cleanPrefix}/platform/${fileName}`;
  }
  if (input.kind === 'USER_AVATAR') {
    return `${cleanPrefix}/users/${input.ownerUserId}/USER_AVATAR/${fileName}`;
  }
  const eventSegment = input.eventId || 'staged';
  return `${cleanPrefix}/events/${eventSegment}/${input.kind}/${fileName}`;
}

export function buildFirebaseObjectPath(input: MediaObjectInput): string {
  return buildStructuredMediaPath('auction-hub', input);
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

function splitPublicIdAndFormat(storagePath: string): { publicId: string; format: string } {
  const lastDot = storagePath.lastIndexOf('.');
  if (lastDot <= 0) {
    return { publicId: storagePath, format: 'png' };
  }
  return {
    publicId: storagePath.slice(0, lastDot),
    format: storagePath.slice(lastDot + 1).toLowerCase() || 'png',
  };
}

export interface CloudinaryClientLike {
  uploadBuffer(input: {
    buffer: Buffer;
    publicId: string;
    format: string;
  }): Promise<{ publicId: string; bytes: number }>;
  downloadPrivate(input: { publicId: string; format: string }): Promise<Buffer | null>;
  destroyPrivate(publicId: string): Promise<void>;
  inspectResource(publicId: string): Promise<{ exists: boolean; sizeBytes?: number }>;
}

export function createCloudinaryMediaStorageFromClient(
  client: CloudinaryClientLike,
  fallbackMediaDir?: string,
  folderPrefix = 'auction-hub',
): MediaStorageBackend {
  return {
    provider: 'cloudinary',
    buildStorageLocation(input) {
      return {
        storageKey: `${input.id}.${input.ext}`,
        storagePath: buildStructuredMediaPath(folderPrefix, input),
      };
    },
    async write(storagePath, buffer) {
      const { publicId, format } = splitPublicIdAndFormat(storagePath);
      const uploaded = await client.uploadBuffer({ buffer, publicId, format });
      return { sizeBytes: uploaded.bytes };
    },
    async read(storagePath, fallbackLocalKey) {
      const { publicId, format } = splitPublicIdAndFormat(storagePath);
      try {
        const downloaded = await client.downloadPrivate({ publicId, format });
        if (downloaded) return downloaded;
      } catch {
        // Fallback cleanly to local disk if unmigrated local asset exists
      }
      if (fallbackMediaDir && fallbackLocalKey) {
        return readMediaFile(fallbackMediaDir, fallbackLocalKey);
      }
      return null;
    },
    async delete(storagePath, fallbackLocalKey) {
      const { publicId } = splitPublicIdAndFormat(storagePath);
      await client.destroyPrivate(publicId);
      if (fallbackMediaDir && fallbackLocalKey) {
        deleteMediaFile(fallbackMediaDir, fallbackLocalKey);
      }
    },
    async verifyObject(storagePath) {
      const { publicId } = splitPublicIdAndFormat(storagePath);
      return client.inspectResource(publicId);
    },
  };
}

export function createCloudinaryMediaStorage(options: {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
  folder?: string;
  mediaDir?: string;
}): MediaStorageBackend {
  const credentials = {
    cloud_name: options.cloudName,
    api_key: options.apiKey,
    api_secret: options.apiSecret,
    secure: true,
  };
  cloudinary.config(credentials);

  const client: CloudinaryClientLike = {
    uploadBuffer({ buffer, publicId, format }) {
      return new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
          {
            ...credentials,
            public_id: publicId,
            resource_type: 'image',
            type: 'private',
            format,
            overwrite: true,
            invalidate: true,
          },
          (error, result) => {
            if (error || !result) {
              reject(error ?? new Error('Cloudinary upload failed.'));
              return;
            }
            resolve({
              publicId: result.public_id,
              bytes: result.bytes,
            });
          },
        );
        stream.end(buffer);
      });
    },
    async downloadPrivate({ publicId, format }) {
      const signedUrl = cloudinary.utils.private_download_url(publicId, format, {
        ...credentials,
        resource_type: 'image',
        type: 'private',
        expires_at: Math.floor(Date.now() / 1000) + 120,
      });
      const response = await fetch(signedUrl);
      if (!response.ok) {
        return null;
      }
      return Buffer.from(await response.arrayBuffer());
    },
    async destroyPrivate(publicId) {
      const res = (await cloudinary.uploader.destroy(publicId, {
        ...credentials,
        resource_type: 'image',
        type: 'private',
        invalidate: true,
      })) as { result?: string };
      if (res?.result && res.result !== 'ok' && res.result !== 'not found') {
        throw new Error(`Cloudinary delete returned unexpected status: ${res.result}`);
      }
    },
    async inspectResource(publicId) {
      try {
        const resource = (await cloudinary.api.resource(publicId, {
          ...credentials,
          resource_type: 'image',
          type: 'private',
        })) as { bytes?: number };
        return {
          exists: true,
          sizeBytes: typeof resource.bytes === 'number' ? resource.bytes : undefined,
        };
      } catch {
        return { exists: false };
      }
    },
  };

  return createCloudinaryMediaStorageFromClient(
    client,
    options.mediaDir,
    options.folder || 'auction-hub',
  );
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
