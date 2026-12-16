import fs from 'node:fs';
import path from 'node:path';
import type { MediaAssetKind, User } from '@auction-hub/shared';
import { COLLECTIONS, type FirestoreDb } from '../db/firestoreTypes.js';
import { getEventAccess } from '../middleware/eventAccess.js';

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MIN_IMAGE_DIM = 16;
export const MAX_IMAGE_DIM = 6000;

export interface ValidatedImageInfo {
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  ext: 'png' | 'jpg' | 'webp';
  width: number;
  height: number;
  sizeBytes: number;
}

export interface MediaAssetDoc {
  id: string;
  ownerUserId: string;
  eventId: string | null;
  questionId: string | null;
  teamId: string | null;
  kind: MediaAssetKind;
  mimeType: string;
  originalName: string;
  sizeBytes: number;
  width: number;
  height: number;
  focalX: number;
  focalY: number;
  storageKey: string;
  storageProvider?: string;
  storagePath?: string | null;
  inlineSvg?: string | null;
  createdAt: string;
}

// Keep DbMediaAssetRow alias normalized via getter helper for backward compatibility
export type DbMediaAssetRow = MediaAssetDoc;

export function mapMediaAssetDoc(doc: Record<string, unknown>, idFallback?: string): MediaAssetDoc {
  return {
    id: String(doc.id ?? idFallback ?? ''),
    ownerUserId: String(doc.ownerUserId ?? doc.owner_user_id ?? ''),
    eventId: (doc.eventId ?? doc.event_id ?? null) as string | null,
    questionId: (doc.questionId ?? doc.question_id ?? null) as string | null,
    teamId: (doc.teamId ?? doc.team_id ?? null) as string | null,
    kind: (doc.kind ?? 'EVENT_COVER') as MediaAssetKind,
    mimeType: String(doc.mimeType ?? doc.mime_type ?? 'image/png'),
    originalName: String(doc.originalName ?? doc.original_name ?? 'image.png'),
    sizeBytes: Number(doc.sizeBytes ?? doc.size_bytes ?? 0),
    width: Number(doc.width ?? 0),
    height: Number(doc.height ?? 0),
    focalX: Number(doc.focalX ?? doc.focal_x ?? 50),
    focalY: Number(doc.focalY ?? doc.focal_y ?? 50),
    storageKey: String(doc.storageKey ?? doc.storage_key ?? ''),
    storageProvider: (doc.storageProvider ?? doc.storage_provider) as string | undefined,
    storagePath: (doc.storagePath ?? doc.storage_path ?? null) as string | null,
    inlineSvg: (doc.inlineSvg ?? doc.inline_svg ?? null) as string | null,
    createdAt: String(doc.createdAt ?? doc.created_at ?? ''),
  };
}

function parsePngDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24) return null;
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return { width, height };
}

function parseJpegDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 4) return null;
  let offset = 2;
  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buf[offset + 1];
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    if (offset + 4 > buf.length) break;
    const len = buf.readUInt16BE(offset + 2);
    if (len < 2 || offset + 2 + len > buf.length) break;
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (offset + 9 > buf.length) break;
      const height = buf.readUInt16BE(offset + 5);
      const width = buf.readUInt16BE(offset + 7);
      return { width, height };
    }
    offset += 2 + len;
  }
  return null;
}

function parseWebpDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 30) return null;
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8X' && buf.length >= 30) {
    const width = 1 + buf.readUIntLE(24, 3);
    const height = 1 + buf.readUIntLE(27, 3);
    return { width, height };
  }
  if (chunk === 'VP8 ' && buf.length >= 30) {
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return { width, height };
  }
  if (chunk === 'VP8L' && buf.length >= 25) {
    const bits = buf.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return { width, height };
  }
  return null;
}

export function validateAndInspectImage(
  buffer: Buffer,
  declaredMime?: string,
): ValidatedImageInfo {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('Uploaded file is empty.');
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new Error('Image exceeds the 5 MB file size limit.');
  }

  const headText = buffer.subarray(0, Math.min(256, buffer.length)).toString('utf8').trimStart();
  if (
    declaredMime?.includes('svg') ||
    headText.startsWith('<svg') ||
    headText.startsWith('<?xml') ||
    headText.startsWith('<html') ||
    headText.startsWith('<!DOCTYPE')
  ) {
    throw new Error('Unsupported or unsafe image format. Only JPG, JPEG, PNG, and WebP are permitted.');
  }

  let mimeType: ValidatedImageInfo['mimeType'] | null = null;
  let ext: ValidatedImageInfo['ext'] | null = null;
  let dims: { width: number; height: number } | null = null;

  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    mimeType = 'image/png';
    ext = 'png';
    dims = parsePngDimensions(buffer);
  } else if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    mimeType = 'image/jpeg';
    ext = 'jpg';
    dims = parseJpegDimensions(buffer);
  } else if (
    buffer.length >= 16 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    mimeType = 'image/webp';
    ext = 'webp';
    dims = parseWebpDimensions(buffer);
  }

  if (!mimeType || !ext) {
    throw new Error('Unsupported image format. Please upload a valid JPG, JPEG, PNG, or WebP file.');
  }

  if (
    declaredMime &&
    declaredMime !== 'application/octet-stream' &&
    !declaredMime.startsWith(mimeType) &&
    !(mimeType === 'image/jpeg' && declaredMime === 'image/jpg')
  ) {
    throw new Error('File content does not match declared image MIME type.');
  }

  if (!dims || !Number.isFinite(dims.width) || !Number.isFinite(dims.height)) {
    throw new Error('Unable to verify image dimensions. File may be corrupted.');
  }

  if (
    dims.width < MIN_IMAGE_DIM ||
    dims.height < MIN_IMAGE_DIM ||
    dims.width > MAX_IMAGE_DIM ||
    dims.height > MAX_IMAGE_DIM
  ) {
    throw new Error(
      `Image dimensions (${dims.width}x${dims.height}) must be between ${MIN_IMAGE_DIM}px and ${MAX_IMAGE_DIM}px.`,
    );
  }

  return {
    mimeType,
    ext,
    width: dims.width,
    height: dims.height,
    sizeBytes: buffer.length,
  };
}

export function ensureMediaDir(mediaDir: string) {
  fs.mkdirSync(mediaDir, { recursive: true });
}

export function writeMediaFile(mediaDir: string, storageKey: string, buffer: Buffer) {
  ensureMediaDir(mediaDir);
  const safeKey = path.basename(storageKey);
  fs.writeFileSync(path.join(mediaDir, safeKey), buffer);
}

export function readMediaFile(mediaDir: string, storageKey: string): Buffer | null {
  const safeKey = path.basename(storageKey);
  const target = path.join(mediaDir, safeKey);
  if (!fs.existsSync(target)) return null;
  return fs.readFileSync(target);
}

export function deleteMediaFile(mediaDir: string, storageKey: string) {
  const safeKey = path.basename(storageKey);
  const target = path.join(mediaDir, safeKey);
  if (fs.existsSync(target)) {
    fs.unlinkSync(target);
  }
}

const RELEASED_ROUND_STATUSES = new Set([
  'QUESTION_REVEALED',
  'FIRST_BIDDER_ANSWERING',
  'SECOND_BIDDER_ANSWERING',
  'AUCTION_COMPLETED',
  'ROUND_COMPLETED',
]);

export async function canUserViewMediaAsset(
  db: FirestoreDb,
  asset: MediaAssetDoc,
  user: User | undefined,
): Promise<{ allowed: boolean; reason?: string }> {
  if (asset.kind === 'PLATFORM_LOGO' || asset.kind === 'USER_AVATAR') {
    return { allowed: true };
  }

  if (asset.kind === 'QUESTION_IMAGE') {
    if (user?.platformRole === 'CREATOR') {
      return {
        allowed: false,
        reason: 'Platform oversight accounts cannot view private or unreleased question media.',
      };
    }

    if (asset.eventId) {
      const access = await getEventAccess(db, asset.eventId, user);
      if (!access) {
        return { allowed: false, reason: 'Associated event no longer exists.' };
      }
      if (user?.platformRole === 'ORGANIZER' && access.isOwner) {
        return { allowed: true };
      }

      let questionId = asset.questionId;
      if (!questionId) {
        const qSnap = await db
          .collection(COLLECTIONS.questions)
          .where('eventId', '==', asset.eventId)
          .get();
        for (const doc of qSnap.docs) {
          const imgs = (doc.data()?.images ?? []) as Array<{ id?: string }>;
          if (imgs.some((img) => img.id === asset.id)) {
            questionId = doc.id;
            break;
          }
        }
      }

      if (!questionId) {
        return {
          allowed: false,
          reason: 'Question media is restricted until the question is officially released.',
        };
      }

      if (!access.canView) {
        return { allowed: false, reason: 'Access denied for this private event.' };
      }

      const roundsSnap = await db
        .collection(COLLECTIONS.auctionRounds)
        .where('eventId', '==', asset.eventId)
        .get();
      const releasedRound = roundsSnap.docs.find((doc) => {
        const d = doc.data()!;
        const qMatch = d.questionId === questionId;
        const st = String(d.status ?? '');
        const pausedFrom = String(d.pausedFromStatus ?? '');
        return (
          qMatch &&
          (RELEASED_ROUND_STATUSES.has(st) ||
            (st === 'PAUSED' && RELEASED_ROUND_STATUSES.has(pausedFrom)))
        );
      });

      if (releasedRound) {
        return { allowed: true };
      }

      if (user) {
        const [recSnap, tmSnap] = await Promise.all([
          db.collection(COLLECTIONS.recoverySessions).where('eventId', '==', asset.eventId).get(),
          db.collection(COLLECTIONS.teamMembers).where('eventId', '==', asset.eventId).get(),
        ]);
        const myTeamIds = new Set(
          tmSnap.docs.filter((d) => d.data()?.userId === user.id).map((d) => String(d.data()?.teamId ?? '')),
        );
        const recoveryMatch = recSnap.docs.some((d) => {
          const data = d.data()!;
          return data.questionId === questionId && myTeamIds.has(String(data.teamId ?? ''));
        });
        if (recoveryMatch) {
          return { allowed: true };
        }
      }

      return {
        allowed: false,
        reason: 'Question diagram is sealed until officially revealed in the live round.',
      };
    }

    if (user && asset.ownerUserId === user.id) {
      return { allowed: true };
    }
    return { allowed: false, reason: 'Unauthorized access to staged question image.' };
  }

  if (!asset.eventId) {
    if (user && asset.ownerUserId === user.id) return { allowed: true };
    if (asset.kind === 'TEAM_LOGO' || asset.kind === 'TEAM_AVATAR') return { allowed: true };
    return { allowed: false, reason: 'Event media is not yet published.' };
  }

  const access = await getEventAccess(db, asset.eventId, user);
  if (!access) {
    return { allowed: false, reason: 'Event not found.' };
  }
  if (access.canView) {
    return { allowed: true };
  }
  return { allowed: false, reason: 'Private event media requires event authorization.' };
}
