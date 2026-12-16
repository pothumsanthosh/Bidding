import React, { useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { ImagePlus, Move, RefreshCw, Trash2, UploadCloud } from 'lucide-react';
import type { MediaAssetKind, MediaAssetRecord } from '@auction-hub/shared';
import {
  deleteMediaAsset,
  extractMediaIdFromUrl,
  updateMediaFocalPoint,
  uploadMediaFile,
  validateImageFile,
  type ValidatedClientImage,
} from '../../lib/mediaApi';
import { Button, useToast } from '../ui/Primitives';
import { AuthorizedImage } from './AuthorizedImage';
import { ImageEditorModal } from './ImageEditorModal';

interface ImageUploaderProps {
  label: string;
  hint?: string;
  kind: MediaAssetKind;
  value: string | null | undefined;
  onChange: (nextUrl: string | null, asset?: MediaAssetRecord) => void;
  eventId?: string;
  questionId?: string;
  teamId?: string;
  defaultAspect?: 'original' | '16:9' | '1:1' | '3:4';
  previewFit?: 'cover' | 'contain';
  previewClassName?: string;
  disabled?: boolean;
}

export function ImageUploader({
  label,
  hint = 'JPG, JPEG, PNG or WebP up to 5 MB',
  kind,
  value,
  onChange,
  eventId,
  questionId,
  teamId,
  defaultAspect = 'original',
  previewFit = 'cover',
  previewClassName = 'h-36 w-full rounded-xl',
  disabled = false,
}: ImageUploaderProps) {
  const { pushToast } = useToast();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [candidate, setCandidate] = useState<ValidatedClientImage | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [focalOpen, setFocalOpen] = useState(false);
  const [focalX, setFocalX] = useState(50);
  const [focalY, setFocalY] = useState(50);

  const handleSelectFile = async (file: File | undefined) => {
    if (!file || disabled) return;
    setErrorMsg(null);
    try {
      const validated = await validateImageFile(file);
      setCandidate(validated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid image file.';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Upload rejected', message: msg });
    }
  };

  const handleConfirmUpload = async (edited: {
    blob: Blob;
    mimeType: string;
    fileName: string;
    focalX: number;
    focalY: number;
  }) => {
    const oldCandidate = candidate;
    setCandidate(null);
    setProgress(5);
    setErrorMsg(null);
    try {
      const asset = await uploadMediaFile(
        edited.blob,
        {
          kind,
          fileName: edited.fileName,
          mimeType: edited.mimeType,
          eventId,
          questionId,
          teamId,
          focalX: edited.focalX,
          focalY: edited.focalY,
        },
        (pct) => setProgress(pct),
      );
      setFocalX(asset.focalX);
      setFocalY(asset.focalY);
      onChange(asset.url, asset);
      pushToast({ tone: 'success', title: `${label} uploaded` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Image upload failed.';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Upload failed', message: msg });
    } finally {
      setProgress(null);
      if (oldCandidate?.previewUrl) URL.revokeObjectURL(oldCandidate.previewUrl);
    }
  };

  const handleDelete = async () => {
    const mediaId = extractMediaIdFromUrl(value);
    setErrorMsg(null);
    try {
      if (mediaId) {
        await deleteMediaAsset(mediaId);
      }
      onChange(null);
      pushToast({ tone: 'info', title: `${label} removed` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not delete image.';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Remove failed', message: msg });
    }
  };

  const handleSaveFocal = async () => {
    const mediaId = extractMediaIdFromUrl(value);
    if (!mediaId) {
      setFocalOpen(false);
      return;
    }
    try {
      await updateMediaFocalPoint(mediaId, focalX, focalY);
      setFocalOpen(false);
      pushToast({ tone: 'success', title: 'Image position updated' });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Reposition failed',
        message: err instanceof Error ? err.message : undefined,
      });
    }
  };

  return (
    <div className="rounded-2xl bg-bg-secondary/70 border border-border p-4 space-y-3 overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-text-primary">{label}</p>
          <p className="text-[11px] text-text-secondary">{hint}</p>
        </div>
        {value && !disabled && (
          <div className="flex flex-wrap items-center gap-1.5">
            {extractMediaIdFromUrl(value) && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setFocalOpen((o) => !o)}
                title="Reposition image"
              >
                <Move className="h-3.5 w-3.5" /> Reposition
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => inputRef.current?.click()}
            >
              <RefreshCw className="h-3.5 w-3.5" /> Replace
            </Button>
            <Button type="button" size="sm" variant="danger" onClick={() => void handleDelete()}>
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        )}
      </div>

      <input
        ref={inputRef}
        type="file"
        accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
        className="hidden"
        disabled={disabled}
        onChange={(e) => {
          void handleSelectFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {value ? (
        <div className="space-y-2">
          <div className="rounded-xl overflow-hidden border border-border bg-bg-primary/60">
            <AuthorizedImage
              src={value}
              alt={label}
              focalX={focalX}
              focalY={focalY}
              fit={previewFit}
              className={previewClassName}
            />
          </div>
          {focalOpen && (
            <div className="rounded-xl bg-card p-3 border border-accent/30 space-y-2 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-[11px] text-text-secondary">Horizontal ({focalX}%)</span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={focalX}
                    onChange={(e) => setFocalX(Number(e.target.value))}
                    className="w-full accent-[#43D9C5]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-text-secondary">Vertical ({focalY}%)</span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={focalY}
                    onChange={(e) => setFocalY(Number(e.target.value))}
                    className="w-full accent-[#43D9C5]"
                  />
                </label>
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" size="sm" variant="ghost" onClick={() => setFocalOpen(false)}>
                  Cancel
                </Button>
                <Button type="button" size="sm" onClick={() => void handleSaveFocal()}>
                  Save Position
                </Button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (!disabled) setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void handleSelectFile(e.dataTransfer.files?.[0]);
          }}
          onClick={() => !disabled && inputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if ((e.key === 'Enter' || e.key === ' ') && !disabled) {
              e.preventDefault();
              inputRef.current?.click();
            }
          }}
          className={`rounded-xl border-2 border-dashed p-5 text-center transition cursor-pointer ${
            dragging
              ? 'border-accent bg-accent/10'
              : 'border-border hover:border-accent/60 bg-bg-primary/40'
          }`}
        >
          <div className="flex flex-col items-center gap-2">
            {dragging ? (
              <UploadCloud className="h-6 w-6 text-accent" />
            ) : (
              <ImagePlus className="h-6 w-6 text-accent" />
            )}
            <p className="text-xs font-medium text-text-primary">
              Drag & drop image here, or <span className="text-accent underline">browse files</span>
            </p>
          </div>
        </div>
      )}

      {progress !== null && (
        <div className="space-y-1">
          <div className="flex justify-between text-[11px] text-accent font-mono">
            <span>Uploading persistently...</span>
            <span>{progress}%</span>
          </div>
          <div className="h-1.5 rounded-full bg-bg-primary overflow-hidden">
            <motion.div
              className="h-full bg-gradient-to-r from-accent to-accent-secondary"
              initial={{ width: 0 }}
              animate={{ width: `${progress}%` }}
              transition={{ duration: 0.2 }}
            />
          </div>
        </div>
      )}

      {errorMsg && (
        <p className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-xl px-3 py-2">
          {errorMsg}
        </p>
      )}

      <ImageEditorModal
        open={Boolean(candidate)}
        candidate={candidate}
        defaultAspect={defaultAspect}
        onCancel={() => {
          if (candidate?.previewUrl) URL.revokeObjectURL(candidate.previewUrl);
          setCandidate(null);
        }}
        onConfirm={(res) => void handleConfirmUpload(res)}
      />
    </div>
  );
}
