import React, { useEffect, useState } from 'react';
import { ImageOff, RefreshCw, ZoomIn, ZoomOut, X } from 'lucide-react';
import { getAuthToken, resolveApiUrl } from '../../lib/api';

interface AuthorizedImageProps {
  src: string | null | undefined;
  alt: string;
  className?: string;
  focalX?: number;
  focalY?: number;
  fit?: 'cover' | 'contain';
  enableZoom?: boolean;
  caption?: string | null;
  fallback?: React.ReactNode;
}

export function AuthorizedImage({
  src,
  alt,
  className = '',
  focalX = 50,
  focalY = 50,
  fit = 'contain',
  enableZoom = false,
  caption,
  fallback,
}: AuthorizedImageProps) {
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const [zoomOpen, setZoomOpen] = useState(false);
  const [zoomScale, setZoomScale] = useState(1);

  useEffect(() => {
    if (!src) {
      setResolvedUrl(null);
      setErrorMsg(null);
      setLoading(false);
      return;
    }

    if (!src.startsWith('/api/media/')) {
      setResolvedUrl(src);
      setErrorMsg(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    let objectUrl: string | null = null;
    const token = getAuthToken();

    setLoading(true);
    setErrorMsg(null);

    fetch(resolveApiUrl(src), {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then(async (res) => {
        if (!res.ok) {
          const payload = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(payload.error || `Unable to load image (${res.status})`);
        }
        return res.blob();
      })
      .then((blob) => {
        if (cancelled) return;
        if (typeof URL.createObjectURL === 'function') {
          objectUrl = URL.createObjectURL(blob);
          setResolvedUrl(objectUrl);
        } else {
          setResolvedUrl(src);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setResolvedUrl(null);
        setErrorMsg(err instanceof Error ? err.message : 'Image unavailable');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [src, retryTick]);

  if (!src) {
    return fallback ? <>{fallback}</> : null;
  }

  if (loading) {
    return (
      <div
        className={`animate-pulse bg-bg-secondary border border-border rounded-xl flex items-center justify-center ${className}`}
        aria-label={`Loading ${alt}`}
      />
    );
  }

  if (errorMsg || !resolvedUrl) {
    if (fallback) return <>{fallback}</>;
    return (
      <div
        role="alert"
        className={`rounded-xl bg-bg-secondary border border-danger/35 p-4 flex flex-col items-center justify-center text-center gap-2 ${className}`}
      >
        <ImageOff className="h-5 w-5 text-danger" />
        <p className="text-xs text-text-secondary max-w-xs">
          {errorMsg || 'Image failed to load.'}
        </p>
        <button
          type="button"
          onClick={() => setRetryTick((t) => t + 1)}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-elevated hover:bg-card border border-border text-xs font-medium text-accent transition"
        >
          <RefreshCw className="h-3 w-3" /> Retry Image
        </button>
      </div>
    );
  }

  return (
    <>
      <div className="relative group">
        <img
          src={resolvedUrl}
          alt={alt}
          style={{
            objectPosition: `${focalX}% ${focalY}%`,
          }}
          onError={() => {
            setResolvedUrl(null);
            setErrorMsg('Broken image source. Click retry to reload.');
          }}
          onClick={enableZoom ? () => { setZoomScale(1); setZoomOpen(true); } : undefined}
          className={`${fit === 'cover' ? 'object-cover' : 'object-contain'} ${
            enableZoom ? 'cursor-zoom-in' : ''
          } ${className}`}
        />
        {enableZoom && (
          <button
            type="button"
            onClick={() => {
              setZoomScale(1);
              setZoomOpen(true);
            }}
            aria-label={`Zoom ${alt}`}
            className="absolute bottom-2 right-2 p-1.5 rounded-lg bg-bg-primary/85 border border-border text-accent opacity-85 hover:opacity-100 transition"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
        )}
      </div>

      {zoomOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex flex-col p-4 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label={`Inspect ${alt}`}
        >
          <div className="flex items-center justify-between gap-3 pb-3 border-b border-border text-text-primary">
            <div className="min-w-0">
              <p className="font-display font-bold text-sm sm:text-base truncate">{alt}</p>
              {caption && <p className="text-xs text-text-secondary truncate">{caption}</p>}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setZoomScale((s) => Math.max(1, Number((s - 0.5).toFixed(1))))}
                className="p-2 rounded-lg bg-card border border-border hover:border-accent"
                aria-label="Zoom out"
              >
                <ZoomOut className="h-4 w-4" />
              </button>
              <span className="font-mono text-xs px-2">{zoomScale}x</span>
              <button
                type="button"
                onClick={() => setZoomScale((s) => Math.min(4, Number((s + 0.5).toFixed(1))))}
                className="p-2 rounded-lg bg-card border border-border hover:border-accent"
                aria-label="Zoom in"
              >
                <ZoomIn className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setZoomOpen(false)}
                className="p-2 rounded-lg bg-danger/20 border border-danger/40 text-danger"
                aria-label="Close zoom"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-auto flex items-center justify-center p-4">
            <img
              src={resolvedUrl}
              alt={alt}
              style={{
                transform: `scale(${zoomScale})`,
                transformOrigin: 'center center',
              }}
              className="max-h-[82vh] max-w-full object-contain rounded-xl transition-transform duration-150"
            />
          </div>
        </div>
      )}
    </>
  );
}
