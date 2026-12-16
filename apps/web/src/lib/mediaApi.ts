import type { MediaAssetKind, MediaAssetRecord } from '@auction-hub/shared';
import { apiRequest, getAuthToken, resolveApiUrl } from './api';

export const ALLOWED_IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const MAX_IMAGE_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MIN_IMAGE_DIMENSION = 16;
export const MAX_IMAGE_DIMENSION = 6000;

export interface ValidatedClientImage {
  file: File;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  width?: number;
  height?: number;
  previewUrl: string;
}

export async function validateImageFile(file: File): Promise<ValidatedClientImage> {
  const mime = file.type.toLowerCase();
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  const validExt = ['jpg', 'jpeg', 'png', 'webp'].includes(ext);

  if (
    !ALLOWED_IMAGE_MIME_TYPES.includes(mime as (typeof ALLOWED_IMAGE_MIME_TYPES)[number]) &&
    !validExt
  ) {
    throw new Error('Unsupported file type. Please choose a JPG, JPEG, PNG, or WebP image.');
  }
  if (mime.includes('svg') || ext === 'svg') {
    throw new Error('SVG files are rejected for security. Please use JPG, PNG, or WebP.');
  }
  if (file.size <= 0) {
    throw new Error('The selected image file is empty.');
  }
  if (file.size > MAX_IMAGE_FILE_BYTES) {
    throw new Error('Image exceeds the 5 MB maximum upload size.');
  }

  const normalizedMime =
    mime === 'image/png' || ext === 'png'
      ? 'image/png'
      : mime === 'image/webp' || ext === 'webp'
        ? 'image/webp'
        : 'image/jpeg';

  const previewUrl = URL.createObjectURL(file);

  // Probe natural image dimensions when browser decodes images
  const dims = await new Promise<{ width: number; height: number } | null>((resolve) => {
    if (typeof Image === 'undefined') {
      resolve(null);
      return;
    }
    const img = new Image();
    const timer = window.setTimeout(() => resolve(null), 1500);
    img.onload = () => {
      window.clearTimeout(timer);
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      resolve({ width: 0, height: 0 });
    };
    img.src = previewUrl;
  });

  if (dims) {
    if (dims.width === 0 && dims.height === 0) {
      URL.revokeObjectURL(previewUrl);
      throw new Error('Could not decode image file. Please select a valid JPG, PNG, or WebP image.');
    }
    if (
      dims.width < MIN_IMAGE_DIMENSION ||
      dims.height < MIN_IMAGE_DIMENSION ||
      dims.width > MAX_IMAGE_DIMENSION ||
      dims.height > MAX_IMAGE_DIMENSION
    ) {
      URL.revokeObjectURL(previewUrl);
      throw new Error(
        `Image dimensions (${dims.width}x${dims.height}) must be between ${MIN_IMAGE_DIMENSION}px and ${MAX_IMAGE_DIMENSION}px.`,
      );
    }
  }

  return {
    file,
    mimeType: normalizedMime,
    width: dims?.width,
    height: dims?.height,
    previewUrl,
  };
}

export function extractMediaIdFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (!url.startsWith('/api/media/')) return null;
  const raw = url.slice('/api/media/'.length).split('?')[0]?.trim();
  return raw || null;
}

export function uploadMediaFile(
  blobOrFile: Blob,
  options: {
    kind: MediaAssetKind;
    fileName: string;
    mimeType: string;
    eventId?: string;
    questionId?: string;
    teamId?: string;
    focalX?: number;
    focalY?: number;
  },
  onProgress?: (percent: number) => void,
): Promise<MediaAssetRecord> {
  return new Promise((resolve, reject) => {
    const params = new URLSearchParams();
    params.set('kind', options.kind);
    params.set('fileName', options.fileName);
    if (options.eventId) params.set('eventId', options.eventId);
    if (options.questionId) params.set('questionId', options.questionId);
    if (options.teamId) params.set('teamId', options.teamId);
    if (typeof options.focalX === 'number') params.set('focalX', String(Math.round(options.focalX)));
    if (typeof options.focalY === 'number') params.set('focalY', String(Math.round(options.focalY)));

    const xhr = new XMLHttpRequest();
    xhr.open('POST', resolveApiUrl(`/api/media/upload?${params.toString()}`), true);
    const token = getAuthToken();
    if (token) {
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    }
    xhr.setRequestHeader('Content-Type', options.mimeType);

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && onProgress) {
        onProgress(Math.min(99, Math.round((ev.loaded / ev.total) * 100)));
      }
    };

    xhr.onload = () => {
      try {
        const parsed = JSON.parse(xhr.responseText || '{}') as {
          asset?: MediaAssetRecord;
          error?: string;
        };
        if (xhr.status >= 200 && xhr.status < 300 && parsed.asset) {
          onProgress?.(100);
          resolve(parsed.asset);
        } else {
          reject(new Error(parsed.error || `Upload failed (${xhr.status})`));
        }
      } catch {
        reject(new Error(`Upload failed (${xhr.status})`));
      }
    };

    xhr.onerror = () => {
      reject(new Error('Network error during image upload. Please retry.'));
    };

    xhr.send(blobOrFile);
  });
}

export async function updateMediaFocalPoint(
  mediaId: string,
  focalX: number,
  focalY: number,
): Promise<void> {
  await apiRequest(`/api/media/${mediaId}`, {
    method: 'PATCH',
    body: JSON.stringify({ focalX, focalY }),
  });
}

export async function deleteMediaAsset(mediaId: string): Promise<void> {
  await apiRequest(`/api/media/${mediaId}`, { method: 'DELETE' });
}
