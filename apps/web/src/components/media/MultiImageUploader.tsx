import { useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { ImagePlus, Trash2, UploadCloud } from 'lucide-react';
import type { MediaAssetKind, MediaImageRef } from '@auction-hub/shared';
import {
  deleteMediaAsset,
  uploadMediaFile,
  validateImageFile,
  type ValidatedClientImage,
} from '../../lib/mediaApi';
import { Input, useToast } from '../ui/Primitives';
import { AuthorizedImage } from './AuthorizedImage';
import { ImageEditorModal } from './ImageEditorModal';

interface MultiImageUploaderProps {
  label: string;
  hint?: string;
  kind: MediaAssetKind;
  items: MediaImageRef[];
  onChange: (next: MediaImageRef[]) => void;
  eventId?: string;
  questionId?: string;
  maxImages?: number;
}

export function MultiImageUploader({
  label,
  hint = 'Drag and drop JPG, PNG, or WebP images up to 5 MB',
  kind,
  items,
  onChange,
  eventId,
  questionId,
  maxImages = 6,
}: MultiImageUploaderProps) {
  const { pushToast } = useToast();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [candidate, setCandidate] = useState<ValidatedClientImage | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSelectFile = async (file: File | undefined) => {
    if (!file) return;
    if (items.length >= maxImages) {
      setErrorMsg(`Maximum ${maxImages} images allowed.`);
      return;
    }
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
    setProgress(10);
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
          focalX: edited.focalX,
          focalY: edited.focalY,
        },
        (pct) => setProgress(pct),
      );
      onChange([
        ...items,
        {
          id: asset.id,
          url: asset.url,
          caption: null,
          focalX: asset.focalX,
          focalY: asset.focalY,
          width: asset.width,
          height: asset.height,
        },
      ]);
      pushToast({ tone: 'success', title: 'Image attached' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Upload failed';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Upload failed', message: msg });
    } finally {
      setProgress(null);
      if (oldCandidate?.previewUrl) URL.revokeObjectURL(oldCandidate.previewUrl);
    }
  };

  const handleRemove = async (id: string) => {
    try {
      await deleteMediaAsset(id);
    } catch {
      // keep removal resilient if already detached
    }
    onChange(items.filter((i) => i.id !== id));
  };

  return (
    <div className="rounded-2xl bg-bg-secondary/70 border border-border p-4 space-y-3">
      <div>
        <p className="text-xs font-semibold text-text-primary">
          {label} ({items.length}/{maxImages})
        </p>
        <p className="text-[11px] text-text-secondary">{hint}</p>
      </div>

      {items.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
          {items.map((img, idx) => (
            <div
              key={img.id}
              className="rounded-xl bg-card border border-border p-2.5 space-y-2 relative"
            >
              <div className="relative rounded-lg overflow-hidden bg-bg-primary/60">
                <AuthorizedImage
                  src={img.url}
                  alt={img.caption || `Diagram ${idx + 1}`}
                  focalX={img.focalX}
                  focalY={img.focalY}
                  fit="contain"
                  enableZoom
                  className="h-32 w-full"
                />
                <button
                  type="button"
                  onClick={() => void handleRemove(img.id)}
                  aria-label="Remove image"
                  className="absolute top-1.5 right-1.5 p-1.5 rounded-lg bg-danger/85 text-white hover:bg-danger transition"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <Input
                placeholder="Caption / Diagram note (optional)"
                value={img.caption ?? ''}
                onChange={(e) => {
                  const val = e.target.value;
                  onChange(
                    items.map((item) =>
                      item.id === img.id ? { ...item, caption: val || null } : item,
                    ),
                  );
                }}
              />
            </div>
          ))}
        </div>
      )}

      {items.length < maxImages && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void handleSelectFile(e.dataTransfer.files?.[0]);
          }}
          onClick={() => inputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              inputRef.current?.click();
            }
          }}
          className={`rounded-xl border-2 border-dashed p-4 text-center transition cursor-pointer ${
            dragging
              ? 'border-accent bg-accent/10'
              : 'border-border hover:border-accent/60 bg-bg-primary/40'
          }`}
        >
          <div className="flex flex-col items-center gap-1.5">
            {dragging ? (
              <UploadCloud className="h-5 w-5 text-accent" />
            ) : (
              <ImagePlus className="h-5 w-5 text-accent" />
            )}
            <p className="text-xs text-text-primary">
              Drop image or <span className="text-accent underline">browse</span> to add diagram (
              {items.length}/{maxImages})
            </p>
          </div>
        </div>
      )}

      <input
        ref={inputRef}
        type="file"
        accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => {
          void handleSelectFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {progress !== null && (
        <div className="space-y-1">
          <div className="flex justify-between text-[11px] text-accent font-mono">
            <span>Uploading image...</span>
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
        defaultAspect="original"
        onCancel={() => {
          if (candidate?.previewUrl) URL.revokeObjectURL(candidate.previewUrl);
          setCandidate(null);
        }}
        onConfirm={(res) => void handleConfirmUpload(res)}
      />
    </div>
  );
}
