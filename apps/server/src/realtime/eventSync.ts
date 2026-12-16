import {
  COLLECTIONS,
  type FirestoreDb,
} from '../db/firestoreTypes.js';
import type { RealtimeHub } from './hub.js';

export interface EventSyncPayload {
  eventId: string;
  visibility: 'PUBLIC' | 'PRIVATE';
  ownerUserId: string;
  authorizedUids: string[];
  revision: number;
  lastReason: string;
  eventStatus: string;
  runNumber: number;
  restartingAt: string | null;
  currentRoundId: string | null;
  roundStatus: string | null;
  biddingDeadlineAt: string | null;
  attemptDeadlineAt: string | null;
  activeStageRound: number;
  offlineModeActive: boolean;
  updatedAt: string;
}

/**
 * Updates `eventSync/{eventId}` with non-sensitive live invalidation metadata
 * so connected web clients using Firestore `onSnapshot` refresh immediately.
 * Private bids, unrevealed question stems/options, and answer keys are NEVER stored here.
 */
export async function publishEventSync(
  db: FirestoreDb,
  eventId: string,
  reason: string,
  hub?: RealtimeHub,
): Promise<void> {
  const eventSnap = await db.collection(COLLECTIONS.events).doc(eventId).get();
  if (!eventSnap.exists) {
    hub?.broadcastEventSync(eventId, reason);
    return;
  }
  const event = eventSnap.data()!;

  const [membersSnap, roundsSnap, syncSnap] = await Promise.all([
    db.collection(COLLECTIONS.eventMembers).where('eventId', '==', eventId).get(),
    db.collection(COLLECTIONS.auctionRounds).where('eventId', '==', eventId).get(),
    db.collection(COLLECTIONS.eventSync).doc(eventId).get(),
  ]);

  const memberUserIds = new Set<string>();
  const ownerUserId = String(event.ownerUserId ?? '');
  if (ownerUserId) memberUserIds.add(ownerUserId);
  for (const mDoc of membersSnap.docs) {
    const uid = mDoc.data()?.userId;
    if (typeof uid === 'string' && uid) memberUserIds.add(uid);
  }

  // Also include linked Firebase UIDs so Firebase-authenticated clients match security rules cleanly
  const authorizedUids = new Set<string>(memberUserIds);
  const uidSnaps = await Promise.all(
    Array.from(memberUserIds).map((uid) => db.collection(COLLECTIONS.users).doc(uid).get()),
  );
  for (const uSnap of uidSnaps) {
    if (!uSnap.exists) continue;
    const fbUid = uSnap.data()?.firebaseUid;
    if (typeof fbUid === 'string' && fbUid) {
      authorizedUids.add(fbUid);
    }
  }

  const rounds = roundsSnap.docs
    .map((d) => ({ id: d.id, ...(d.data() ?? {}) }) as Record<string, unknown>)
    .sort((a, b) => Number(b.roundNumber ?? 0) - Number(a.roundNumber ?? 0));
  const currentRound = rounds[0];
  const prevRev = Number(syncSnap.data()?.revision ?? 0);
  const now = new Date().toISOString();

  const docData: EventSyncPayload = {
    eventId,
    visibility: event.visibility === 'PRIVATE' ? 'PRIVATE' : 'PUBLIC',
    ownerUserId,
    authorizedUids: Array.from(authorizedUids),
    revision: prevRev + 1,
    lastReason: reason,
    eventStatus: String(event.status ?? 'DRAFT'),
    runNumber: Number(event.runNumber ?? 1),
    restartingAt: (event.restartingAt ?? null) as string | null,
    currentRoundId: currentRound ? String(currentRound.id) : null,
    roundStatus: currentRound ? String(currentRound.status ?? '') : null,
    biddingDeadlineAt:
      currentRound && typeof currentRound.biddingDeadlineAt === 'string'
        ? currentRound.biddingDeadlineAt
        : null,
    attemptDeadlineAt:
      currentRound && typeof currentRound.attemptDeadlineAt === 'string'
        ? currentRound.attemptDeadlineAt
        : null,
    activeStageRound: Number(event.activeStageRound ?? 1),
    offlineModeActive: Boolean(event.offlineModeActive),
    updatedAt: now,
  };

  await db.collection(COLLECTIONS.eventSync).doc(eventId).set(docData as unknown as Record<string, unknown>);
  hub?.broadcastEventSync(eventId, reason);
}
