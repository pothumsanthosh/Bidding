import { doc, getFirestore, onSnapshot } from 'firebase/firestore';
import { getFirebaseApp } from './firebase';

export interface EventSyncSubscriptionOptions {
  eventId: string;
  onSync: (revision?: number) => void;
  onConnectionChange?: (connected: boolean) => void;
}

/**
 * Subscribes to `eventSync/{eventId}` using Firestore `onSnapshot` so live
 * auction participants, organizers, and projectors receive real-time invalidation
 * updates without WebSockets. Falls back gracefully when Firebase is unavailable.
 */
export function subscribeToEventSync({
  eventId,
  onSync,
  onConnectionChange,
}: EventSyncSubscriptionOptions): () => void {
  if (import.meta.env.MODE === 'test' || !eventId) {
    onConnectionChange?.(false);
    return () => {};
  }
  const app = getFirebaseApp();
  if (!app) {
    onConnectionChange?.(false);
    return () => {};
  }

  let initialized = false;
  let lastRevision: number | null = null;
  let unsub: (() => void) | null = null;

  try {
    const db = getFirestore(app);
    unsub = onSnapshot(
      doc(db, 'eventSync', eventId),
      (snap) => {
        onConnectionChange?.(true);
        if (!snap.exists()) {
          initialized = true;
          return;
        }
        const rawRev = snap.data()?.revision;
        const rev = typeof rawRev === 'number' ? rawRev : null;
        if (!initialized) {
          initialized = true;
          lastRevision = rev;
          return;
        }
        if (rev === null || rev !== lastRevision) {
          lastRevision = rev;
          onSync(rev ?? undefined);
        }
      },
      () => {
        onConnectionChange?.(false);
      },
    );
  } catch {
    onConnectionChange?.(false);
    return () => {};
  }

  return () => {
    unsub?.();
  };
}
