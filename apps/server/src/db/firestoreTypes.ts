export type WhereFilterOp =
  | '=='
  | '!='
  | '<'
  | '<='
  | '>'
  | '>='
  | 'in'
  | 'not-in'
  | 'array-contains';

export interface FirestoreDocSnapshot {
  readonly exists: boolean;
  readonly id: string;
  readonly ref: FirestoreDocRef;
  data(): Record<string, unknown> | undefined;
}

export interface FirestoreQuerySnapshot {
  readonly empty: boolean;
  readonly size: number;
  readonly docs: FirestoreDocSnapshot[];
}

export interface FirestoreDocRef {
  readonly id: string;
  readonly path: string;
  get(): Promise<FirestoreDocSnapshot>;
  set(data: Record<string, unknown>): Promise<unknown>;
  update(data: Record<string, unknown>): Promise<unknown>;
  delete(): Promise<unknown>;
}

export interface FirestoreQuery {
  where(fieldPath: string, opStr: WhereFilterOp, value: unknown): FirestoreQuery;
  orderBy(fieldPath: string, directionStr?: 'asc' | 'desc'): FirestoreQuery;
  limit(limit: number): FirestoreQuery;
  get(): Promise<FirestoreQuerySnapshot>;
}

export interface FirestoreCollectionRef extends FirestoreQuery {
  readonly id: string;
  readonly path: string;
  doc(documentPath?: string): FirestoreDocRef;
}

export interface FirestoreTransaction {
  get(docRef: FirestoreDocRef): Promise<FirestoreDocSnapshot>;
  get(query: FirestoreQuery): Promise<FirestoreQuerySnapshot>;
  set(docRef: FirestoreDocRef, data: Record<string, unknown>): unknown;
  update(docRef: FirestoreDocRef, data: Record<string, unknown>): unknown;
  delete(docRef: FirestoreDocRef): unknown;
}

export interface FirestoreWriteBatch {
  set(docRef: FirestoreDocRef, data: Record<string, unknown>): unknown;
  update(docRef: FirestoreDocRef, data: Record<string, unknown>): unknown;
  delete(docRef: FirestoreDocRef): unknown;
  commit(): Promise<unknown>;
}

export interface FirestoreDb {
  collection(collectionPath: string): FirestoreCollectionRef;
  doc(documentPath: string): FirestoreDocRef;
  runTransaction<T>(updateFunction: (transaction: FirestoreTransaction) => Promise<T>): Promise<T>;
  batch(): FirestoreWriteBatch;
}

export const COLLECTIONS = {
  platformSettings: 'platformSettings',
  users: 'users',
  organizations: 'organizations',
  events: 'events',
  eventMembers: 'eventMembers',
  teams: 'teams',
  teamMembers: 'teamMembers',
  questions: 'questions',
  auctionRounds: 'auctionRounds',
  recoverySessions: 'recoverySessions',
  bids: 'bids',
  transactions: 'transactions',
  leaderboardSnapshots: 'leaderboardSnapshots',
  eventActivities: 'eventActivities',
  eventRunArchives: 'eventRunArchives',
  invitations: 'invitations',
  offlineReconciliations: 'offlineReconciliations',
  mediaAssets: 'mediaAssets',
  eventSync: 'eventSync',
  uniqueLocks: 'uniqueLocks',
} as const;

export function encodeLockPart(raw: string): string {
  return Buffer.from(raw, 'utf8').toString('base64url');
}

export function sanitizeForFirestore<T>(value: T): T {
  if (value === null || value === undefined) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForFirestore(item)) as unknown as T;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = sanitizeForFirestore(v);
      }
    }
    return out as T;
  }
  return value;
}

export async function commitChunkedBatch(
  db: FirestoreDb,
  ops: Array<
    | { kind: 'set'; ref: FirestoreDocRef; data: Record<string, unknown> }
    | { kind: 'update'; ref: FirestoreDocRef; data: Record<string, unknown> }
    | { kind: 'delete'; ref: FirestoreDocRef }
  >,
  chunkSize = 400,
): Promise<void> {
  for (let i = 0; i < ops.length; i += chunkSize) {
    const chunk = ops.slice(i, i + chunkSize);
    const batch = db.batch();
    for (const op of chunk) {
      if (op.kind === 'set') {
        batch.set(op.ref, sanitizeForFirestore(op.data));
      } else if (op.kind === 'update') {
        batch.update(op.ref, sanitizeForFirestore(op.data));
      } else {
        batch.delete(op.ref);
      }
    }
    await batch.commit();
  }
}
