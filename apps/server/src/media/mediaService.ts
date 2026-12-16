import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { MediaAssetKind, User } from '@auction-hub/shared';
import { queryOne } from '../db/schema.js';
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

export interface DbMediaAssetRow {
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

function parsePngDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24) return null;
  // IHDR chunk starts at byte 12 ('IHDR'), width at 16, height at 20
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
    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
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

  // Reject HTML/SVG/text scripts disguised as images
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

  // PNG: 89 50 4E 47 0D 0A 1A 0A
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

export function canUserViewMediaAsset(
  db: DatabaseSync,
  asset: DbMediaAssetRow,
  user: User | undefined,
): { allowed: boolean; reason?: string } {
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

    // Owning Organizer can always preview their own question images
    if (asset.event_id) {
      const access = getEventAccess(db, asset.event_id, user);
      if (!access) {
        return { allowed: false, reason: 'Associated event no longer exists.' };
      }
      if (user?.platformRole === 'ORGANIZER' && access.isOwner) {
        return { allowed: true };
      }

      // Resolve associated question ID either directly or via images_json match
      let questionId = asset.question_id;
      if (!questionId) {
        const linkedQ = queryOne<{ id: string }>(
          db,
          `SELECT id FROM questions WHERE event_id = ? AND images_json LIKE ? LIMIT 1`,
          asset.event_id,
          `%${asset.id}%`,
        );
        questionId = linkedQ?.id ?? null;
      }

      if (!questionId) {
        return {
          allowed: false,
          reason: 'Question media is restricted until the question is officially released.',
        };
      }

      // Public/Private event check
      if (!access.canView) {
        return { allowed: false, reason: 'Access denied for this private event.' };
      }

      // Check if officially released in an auction round
      const releasedRound = queryOne<{ id: string }>(
        db,
        `SELECT id FROM auction_rounds
         WHERE event_id = ? AND question_id = ?
           AND status IN ('QUESTION_REVEALED', 'FIRST_BIDDER_ANSWERING', 'SECOND_BIDDER_ANSWERING', 'AUCTION_COMPLETED', 'ROUND_COMPLETED')
         LIMIT 1`,
        asset.event_id,
        questionId,
      );
      if (releasedRound) {
        return { allowed: true };
      }

      // Or officially drawn in an active/completed recovery session for the user's team
      if (user) {
        const recoveryMatch = queryOne<{ id: string }>(
          db,
          `SELECT rs.id FROM recovery_sessions rs
           JOIN team_members tm ON tm.team_id = rs.team_id AND tm.event_id = rs.event_id
           WHERE rs.event_id = ? AND rs.question_id = ? AND tm.user_id = ?
           LIMIT 1`,
          asset.event_id,
          questionId,
          user.id,
        );
        if (recoveryMatch) {
          return { allowed: true };
        }
      }

      return {
        allowed: false,
        reason: 'Question diagram is sealed until officially revealed in the live round.',
      };
    }

    // Staged question image before question submission: only uploader
    if (user && asset.owner_user_id === user.id) {
      return { allowed: true };
    }
    return { allowed: false, reason: 'Unauthorized access to staged question image.' };
  }

  // Event & Team visuals
  if (!asset.event_id) {
    // Staged event/team asset before entity creation: uploader (or public team logo preview)
    if (user && asset.owner_user_id === user.id) return { allowed: true };
    if (asset.kind === 'TEAM_LOGO' || asset.kind === 'TEAM_AVATAR') return { allowed: true };
    return { allowed: false, reason: 'Event media is not yet published.' };
  }

  const access = getEventAccess(db, asset.event_id, user);
  if (!access) {
    return { allowed: false, reason: 'Event not found.' };
  }
  if (access.canView) {
    return { allowed: true };
  }
  return { allowed: false, reason: 'Private event media requires event authorization.' };
}
