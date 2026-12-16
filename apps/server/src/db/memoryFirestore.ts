import crypto from 'node:crypto';
import {
  sanitizeForFirestore,
  type FirestoreCollectionRef,
  type FirestoreDb,
  type FirestoreDocRef,
  type FirestoreDocSnapshot,
  type FirestoreQuery,
  type FirestoreQuerySnapshot,
  type FirestoreTransaction,
  type FirestoreWriteBatch,
  type WhereFilterOp,
} from './firestoreTypes.js';

interface StoredRecord {
  data: Record<string, unknown>;
  version: number;
}

interface WhereClause {
  field: string;
  op: WhereFilterOp;
  value: unknown;
}

interface OrderByClause {
  field: string;
  dir: 'asc' | 'desc';
}

function getFieldValue(obj: Record<string, unknown>, fieldPath: string): unknown {
  const parts = fieldPath.split('.');
  let cur: unknown = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') {
      return undefined;
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function setFieldValue(obj: Record<string, unknown>, fieldPath: string, value: unknown): void {
  const parts = fieldPath.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const part = parts[i]!;
    if (!cur[part] || typeof cur[part] !== 'object' || Array.isArray(cur[part])) {
      cur[part] = {};
    }
    cur = cur[part] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]!] = sanitizeForFirestore(value);
}

function compareValues(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === undefined || a === null) return -1;
  if (b === undefined || b === null) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  return String(a).localeCompare(String(b));
}

function matchesClause(docData: Record<string, unknown>, clause: WhereClause): boolean {
  const val = getFieldValue(docData, clause.field);
  switch (clause.op) {
    case '==':
      return val === clause.value;
    case '!=':
      return val !== clause.value;
    case '<':
      return val !== undefined && val !== null && compareValues(val, clause.value) < 0;
    case '<=':
      return val !== undefined && val !== null && compareValues(val, clause.value) <= 0;
    case '>':
      return val !== undefined && val !== null && compareValues(val, clause.value) > 0;
    case '>=':
      return val !== undefined && val !== null && compareValues(val, clause.value) >= 0;
    case 'in':
      return Array.isArray(clause.value) && clause.value.includes(val);
    case 'not-in':
      return Array.isArray(clause.value) && !clause.value.includes(val);
    case 'array-contains':
      return Array.isArray(val) && val.includes(clause.value);
    default:
      return false;
  }
}

export class MemoryFirestore implements FirestoreDb {
  private collections = new Map<string, Map<string, StoredRecord>>();
  private lockTail: Promise<void> = Promise.resolve();
  public __mediaDir?: string;

  private getColMap(name: string): Map<string, StoredRecord> {
    let map = this.collections.get(name);
    if (!map) {
      map = new Map<string, StoredRecord>();
      this.collections.set(name, map);
    }
    return map;
  }

  private createDocRef(collectionName: string, id: string): FirestoreDocRef {
    const path = `${collectionName}/${id}`;
    return {
      id,
      path,
      get: async () => this.readDoc(collectionName, id, path),
      set: async (data) => {
        this.writeSet(collectionName, id, data);
      },
      update: async (data) => {
        this.writeUpdate(collectionName, id, data);
      },
      delete: async () => {
        this.writeDelete(collectionName, id);
      },
    };
  }

  private readDoc(collectionName: string, id: string, path: string): FirestoreDocSnapshot {
    const ref = this.createDocRef(collectionName, id);
    const rec = this.getColMap(collectionName).get(id);
    if (!rec) {
      return {
        exists: false,
        id,
        ref,
        data: () => undefined,
      };
    }
    const copy = structuredClone(rec.data);
    return {
      exists: true,
      id,
      ref,
      data: () => structuredClone(copy),
    };
  }

  private runQuery(
    collectionName: string,
    wheres: WhereClause[],
    orders: OrderByClause[],
    limitCount?: number,
  ): FirestoreQuerySnapshot {
    const map = this.getColMap(collectionName);
    let entries: Array<{ id: string; rec: StoredRecord }> = [];
    for (const [id, rec] of map.entries()) {
      if (wheres.every((w) => matchesClause(rec.data, w))) {
        entries.push({ id, rec });
      }
    }

    if (orders.length > 0) {
      entries.sort((a, b) => {
        for (const ord of orders) {
          const av = getFieldValue(a.rec.data, ord.field);
          const bv = getFieldValue(b.rec.data, ord.field);
          const cmp = compareValues(av, bv);
          if (cmp !== 0) {
            return ord.dir === 'desc' ? -cmp : cmp;
          }
        }
        return a.id.localeCompare(b.id);
      });
    }

    if (typeof limitCount === 'number') {
      entries = entries.slice(0, limitCount);
    }

    const docs: FirestoreDocSnapshot[] = entries.map(({ id, rec }) => {
      const ref = this.createDocRef(collectionName, id);
      const copy = structuredClone(rec.data);
      return {
        exists: true,
        id,
        ref,
        data: () => structuredClone(copy),
      };
    });

    return {
      empty: docs.length === 0,
      size: docs.length,
      docs,
    };
  }

  private createQuery(
    collectionName: string,
    wheres: WhereClause[] = [],
    orders: OrderByClause[] = [],
    limitCount?: number,
  ): FirestoreQuery {
    return {
      where: (fieldPath, opStr, value) =>
        this.createQuery(
          collectionName,
          [...wheres, { field: fieldPath, op: opStr, value }],
          orders,
          limitCount,
        ),
      orderBy: (fieldPath, directionStr = 'asc') =>
        this.createQuery(
          collectionName,
          wheres,
          [...orders, { field: fieldPath, dir: directionStr }],
          limitCount,
        ),
      limit: (n) => this.createQuery(collectionName, wheres, orders, n),
      get: async () => this.runQuery(collectionName, wheres, orders, limitCount),
    };
  }

  private writeSet(collectionName: string, id: string, data: Record<string, unknown>): void {
    const col = this.getColMap(collectionName);
    const prev = col.get(id);
    col.set(id, {
      data: structuredClone(sanitizeForFirestore(data)),
      version: (prev?.version ?? 0) + 1,
    });
  }

  private writeUpdate(collectionName: string, id: string, data: Record<string, unknown>): void {
    const col = this.getColMap(collectionName);
    const prev = col.get(id);
    if (!prev) {
      throw new Error(`NOT_FOUND: No document to update at ${collectionName}/${id}`);
    }
    const merged = structuredClone(prev.data);
    for (const [k, v] of Object.entries(data)) {
      if (v === undefined) continue;
      setFieldValue(merged, k, v);
    }
    col.set(id, {
      data: merged,
      version: prev.version + 1,
    });
  }

  private writeDelete(collectionName: string, id: string): void {
    this.getColMap(collectionName).delete(id);
  }

  collection(collectionPath: string): FirestoreCollectionRef {
    const colName = collectionPath.replace(/^\/+|\/+$/g, '');
    const query = this.createQuery(colName);
    return {
      id: colName,
      path: colName,
      doc: (documentPath?: string) =>
        this.createDocRef(colName, documentPath ?? crypto.randomUUID().replace(/-/g, '').slice(0, 20)),
      where: query.where,
      orderBy: query.orderBy,
      limit: query.limit,
      get: query.get,
    };
  }

  doc(documentPath: string): FirestoreDocRef {
    const parts = documentPath.replace(/^\/+|\/+$/g, '').split('/');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new Error(`Invalid Firestore document path: ${documentPath}`);
    }
    return this.createDocRef(parts[0], parts[1]);
  }

  async runTransaction<T>(
    updateFunction: (transaction: FirestoreTransaction) => Promise<T>,
  ): Promise<T> {
    // Serialize execution sequentially like a pessimistic/serializable Firestore commit queue
    // while enforcing Firestore's read-before-write discipline.
    const previous = this.lockTail;
    let release!: () => void;
    this.lockTail = new Promise<void>((resolve) => {
      release = resolve;
    });

    await previous;
    try {
      const stagedOps: Array<
        | { kind: 'set'; col: string; id: string; data: Record<string, unknown> }
        | { kind: 'update'; col: string; id: string; data: Record<string, unknown> }
        | { kind: 'delete'; col: string; id: string }
      > = [];

      const assertNoStagedWrites = () => {
        if (stagedOps.length > 0) {
          throw new Error(
            'Firestore transactions require all reads to be executed before all writes.',
          );
        }
      };

      const tx: FirestoreTransaction = {
        get: (async (target: FirestoreDocRef | FirestoreQuery) => {
          assertNoStagedWrites();
          return target.get();
        }) as FirestoreTransaction['get'],
        set: (docRef, data) => {
          const [col, id] = docRef.path.split('/');
          stagedOps.push({ kind: 'set', col: col!, id: id!, data: structuredClone(data) });
          return tx;
        },
        update: (docRef, data) => {
          const [col, id] = docRef.path.split('/');
          stagedOps.push({ kind: 'update', col: col!, id: id!, data: structuredClone(data) });
          return tx;
        },
        delete: (docRef) => {
          const [col, id] = docRef.path.split('/');
          stagedOps.push({ kind: 'delete', col: col!, id: id! });
          return tx;
        },
      };

      const result = await updateFunction(tx);
      for (const op of stagedOps) {
        if (op.kind === 'set') {
          this.writeSet(op.col, op.id, op.data);
        } else if (op.kind === 'update') {
          this.writeUpdate(op.col, op.id, op.data);
        } else {
          this.writeDelete(op.col, op.id);
        }
      }
      return result;
    } finally {
      release();
    }
  }

  batch(): FirestoreWriteBatch {
    const ops: Array<
      | { kind: 'set'; col: string; id: string; data: Record<string, unknown> }
      | { kind: 'update'; col: string; id: string; data: Record<string, unknown> }
      | { kind: 'delete'; col: string; id: string }
    > = [];
    const batchObj: FirestoreWriteBatch = {
      set: (docRef, data) => {
        const [col, id] = docRef.path.split('/');
        ops.push({ kind: 'set', col: col!, id: id!, data: structuredClone(data) });
        return batchObj;
      },
      update: (docRef, data) => {
        const [col, id] = docRef.path.split('/');
        ops.push({ kind: 'update', col: col!, id: id!, data: structuredClone(data) });
        return batchObj;
      },
      delete: (docRef) => {
        const [col, id] = docRef.path.split('/');
        ops.push({ kind: 'delete', col: col!, id: id! });
        return batchObj;
      },
      commit: async () => {
        for (const op of ops) {
          if (op.kind === 'set') {
            this.writeSet(op.col, op.id, op.data);
          } else if (op.kind === 'update') {
            this.writeUpdate(op.col, op.id, op.data);
          } else {
            this.writeDelete(op.col, op.id);
          }
        }
      },
    };
    return batchObj;
  }

  getCollectionCount(collectionName: string): number {
    return this.getColMap(collectionName).size;
  }
}

export function createMemoryFirestore(mediaDir?: string): MemoryFirestore {
  const db = new MemoryFirestore();
  if (mediaDir) {
    db.__mediaDir = mediaDir;
  }
  return db;
}
