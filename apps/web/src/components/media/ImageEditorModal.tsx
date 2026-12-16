import { useEffect, useState } from 'react';
import { Crop, Move, RotateCw, Sparkles } from 'lucide-react';
import type { ValidatedClientImage } from '../../lib/mediaApi';
import { Button, Modal } from '../ui/Primitives';

type AspectPreset = 'original' | '16:9' | '1:1' | '3:4';

interface ImageEditorModalProps {
  open: boolean;
  candidate: ValidatedClientImage | null;
  defaultAspect?: AspectPreset;
  onCancel: () => void;
  onConfirm: (result: {
    blob: Blob;
    mimeType: string;
    fileName: string;
    focalX: number;
    focalY: number;
  }) => void;
}

export function ImageEditorModal({
  open,
  candidate,
  defaultAspect = 'original',
  onCancel,
  onConfirm,
}: ImageEditorModalProps) {
  const [aspect, setAspect] = useState<AspectPreset>(defaultAspect);
  const [rotation, setRotation] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [focalX, setFocalX] = useState(50);
  const [focalY, setFocalY] = useState(50);
  const [processing, setProcessing] = useState(false);

  useEffect(() => {
    if (open) {
      setAspect(defaultAspect);
      setRotation(0);
      setZoom(1);
      setFocalX(50);
      setFocalY(50);
    }
  }, [open, candidate, defaultAspect]);

  if (!candidate) return null;

  const handleUploadOriginal = () => {
    onConfirm({
      blob: candidate.file,
      mimeType: candidate.mimeType,
      fileName: candidate.file.name,
      focalX,
      focalY,
    });
  };

  const handleApplyCropAndUpload = async () => {
    setProcessing(true);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Failed to load image for crop'));
        el.src = candidate.previewUrl;
      });

      const rad = ((rotation % 360) * Math.PI) / 180;
      const swap = rotation % 180 !== 0;
      const rotW = swap ? img.naturalHeight : img.naturalWidth;
      const rotH = swap ? img.naturalWidth : img.naturalHeight;

      let targetW = rotW;
      let targetH = rotH;
      if (aspect === '16:9') {
        if (rotW / rotH > 16 / 9) targetW = Math.round((rotH * 16) / 9);
        else targetH = Math.round((rotW * 9) / 16);
      } else if (aspect === '1:1') {
        const side = Math.min(rotW, rotH);
        targetW = side;
        targetH = side;
      } else if (aspect === '3:4') {
        if (rotW / rotH > 3 / 4) targetW = Math.round((rotH * 3) / 4);
        else targetH = Math.round((rotW * 4) / 3);
      }

      const cropW = Math.max(32, Math.round(targetW / zoom));
      const cropH = Math.max(32, Math.round(targetH / zoom));

      // Cap giant output canvases cleanly while preserving high detail for diagrams
      const maxEdge = 1920;
      const scaleOut = Math.min(1, maxEdge / Math.max(cropW, cropH));
      const outW = Math.max(32, Math.round(cropW * scaleOut));
      const outH = Math.max(32, Math.round(cropH * scaleOut));

      const rotCanvas = document.createElement('canvas');
      rotCanvas.width = rotW;
      rotCanvas.height = rotH;
      const rctx = rotCanvas.getContext('2d');
      if (!rctx) throw new Error('Canvas unavailable');
      rctx.translate(rotW / 2, rotH / 2);
      rctx.rotate(rad);
      rctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);

      const maxPanX = Math.max(0, rotW - cropW);
      const maxPanY = Math.max(0, rotH - cropH);
      const sx = Math.round((focalX / 100) * maxPanX);
      const sy = Math.round((focalY / 100) * maxPanY);

      const outCanvas = document.createElement('canvas');
      outCanvas.width = outW;
      outCanvas.height = outH;
      const octx = outCanvas.getContext('2d');
      if (!octx) throw new Error('Canvas unavailable');
      octx.drawImage(rotCanvas, sx, sy, cropW, cropH, 0, 0, outW, outH);

      const blob = await new Promise<Blob>((resolve, reject) => {
        outCanvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('Could not encode cropped image'))),
          candidate.mimeType,
          0.92,
        );
      });

      onConfirm({
        blob,
        mimeType: candidate.mimeType,
        fileName: candidate.file.name,
        focalX: 50,
        focalY: 50,
      });
    } catch {
      // Fallback to original binary if canvas encoding is unsupported (e.g. headless tests)
      handleUploadOriginal();
    } finally {
      setProcessing(false);
    }
  };

  return (
    <Modal open={open} onClose={onCancel} title="Preview, Crop, Rotate & Reposition">
      <div className="space-y-4">
        {/* Live Preview Stage */}
        <div className="rounded-2xl bg-bg-secondary border border-border p-3 flex items-center justify-center overflow-hidden min-h-52 max-h-64">
          <img
            src={candidate.previewUrl}
            alt="Upload preview"
            style={{
              transform: `rotate(${rotation}deg) scale(${zoom})`,
              objectPosition: `${focalX}% ${focalY}%`,
            }}
            className={`max-h-56 transition-transform duration-150 rounded-xl ${
              aspect === '1:1'
                ? 'w-44 h-44 object-cover'
                : aspect === '16:9'
                  ? 'w-full aspect-video object-cover'
                  : aspect === '3:4'
                    ? 'h-56 aspect-[3/4] object-cover'
                    : 'max-w-full object-contain'
            }`}
          />
        </div>

        {/* Aspect + Rotate Controls */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div className="space-y-1.5">
            <span className="text-text-secondary flex items-center gap-1.5 font-medium">
              <Crop className="h-3.5 w-3.5 text-accent" /> Crop Ratio
            </span>
            <div className="flex flex-wrap gap-1.5">
              {(['original', '16:9', '1:1', '3:4'] as AspectPreset[]).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setAspect(preset)}
                  className={`px-2.5 py-1 rounded-lg border font-medium ${
                    aspect === preset
                      ? 'bg-accent/15 border-accent text-accent'
                      : 'bg-bg-secondary border-border text-text-secondary'
                  }`}
                >
                  {preset === 'original' ? 'Original' : preset}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="text-text-secondary flex items-center gap-1.5 font-medium">
              <RotateCw className="h-3.5 w-3.5 text-accent" /> Orientation & Zoom
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setRotation((r) => (r + 90) % 360)}
              >
                <RotateCw className="h-3.5 w-3.5" /> Rotate 90°
              </Button>
              <input
                aria-label="Crop zoom"
                type="range"
                min={1}
                max={2.4}
                step={0.1}
                value={zoom}
                onChange={(e) => setZoom(Number(e.target.value))}
                className="flex-1 accent-[#43D9C5]"
              />
            </div>
          </div>
        </div>

        {/* Focal Reposition Sliders */}
        <div className="rounded-xl bg-bg-secondary p-3 border border-border space-y-2 text-xs">
          <p className="text-text-secondary flex items-center gap-1.5 font-medium">
            <Move className="h-3.5 w-3.5 text-accent" /> Reposition Focal Point ({focalX}%, {focalY}%)
          </p>
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="text-[11px] text-text-secondary">Horizontal</span>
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
              <span className="text-[11px] text-text-secondary">Vertical</span>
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
        </div>

        <div className="flex flex-wrap justify-between gap-2 pt-2">
          <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              loading={processing}
              onClick={handleUploadOriginal}
            >
              Upload Original
            </Button>
            <Button
              type="button"
              size="sm"
              loading={processing}
              onClick={() => void handleApplyCropAndUpload()}
            >
              <Sparkles className="h-3.5 w-3.5" /> Apply Crop & Upload
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
