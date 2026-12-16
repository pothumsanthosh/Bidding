import crypto from 'node:crypto';
import { Router } from 'express';
import { manualBonusSchema, manualCreditSchema, offlineBatchSchema } from '@auction-hub/shared';
import { z } from 'zod';
import {
  COLLECTIONS,
  encodeLockPart,
  type FirestoreDb,
} from '../db/firestoreTypes.js';
import {
  asyncHandler,
  requireAuth,
  requirePortalRole,
  type AuthenticatedRequest,
} from '../middleware/auth.js';
import { getEventAccess } from '../middleware/eventAccess.js';
import {
  applyTeamCreditDelta,
  applyTeamCreditDeltaInTx,
  awardManualBonus,
  type TxPreloadedCreditState,
} from '../engine/auctionService.js';
import { publishEventSync } from '../realtime/eventSync.js';
import type { RealtimeHub } from '../realtime/hub.js';
import { logEventActivityInTx } from './events.js';

const toggleOfflineSchema = z.object({
  offlineModeActive: z.boolean(),
  resumeEventLive: z.boolean().optional(),
});

function csvEscape(val: unknown): string {
  const str = String(val ?? '');
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function createCreditsRouter(db: FirestoreDb, hub?: RealtimeHub) {
  const router = Router({ mergeParams: true });

  router.get(
    '/',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      if (req.user?.platformRole === 'CREATOR') {
        res.status(403).json({
          error: 'Platform Owner monitoring cannot access event credit ledgers.',
        });
        return;
      }
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      if (!access.canView) {
        res.status(403).json({ error: 'Access denied.' });
        return;
      }

      const { teamId, type, roundId, from, to } = req.query as Record<string, string | undefined>;
      const canAdjustCredits =
        req.user!.platformRole === 'ORGANIZER' && access.hasPermission('event:adjust_credits');
      const canManageOffline =
        req.user!.platformRole === 'ORGANIZER' && access.hasPermission('event:manage_offline');

      const [teamsSnap, txSnap, roundsSnap, offlineSnap, myTmSnap] = await Promise.all([
        db.collection(COLLECTIONS.teams).where('eventId', '==', eventId).get(),
        db.collection(COLLECTIONS.transactions).where('eventId', '==', eventId).get(),
        db.collection(COLLECTIONS.auctionRounds).where('eventId', '==', eventId).get(),
        db.collection(COLLECTIONS.offlineReconciliations).where('eventId', '==', eventId).get(),
        !canAdjustCredits && req.user!.platformRole !== 'ORGANIZER'
          ? db.collection(COLLECTIONS.teamMembers).doc(`${eventId}_${req.user!.id}`).get()
          : Promise.resolve(null),
      ]);

      const teams = teamsSnap.docs
        .map((d) => {
          const t = d.data()!;
          return {
            id: d.id,
            name: String(t.name ?? ''),
            balance: Number(t.balance ?? 0),
            status: String(t.status ?? 'ACTIVE'),
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name));

      const teamNameById = new Map(teams.map((t) => [t.id, t.name]));

      const restrictedTeamId =
        !canAdjustCredits && req.user!.platformRole !== 'ORGANIZER'
          ? (myTmSnap?.exists ? String(myTmSnap.data()?.teamId ?? '') : '__NONE__')
          : null;

      const fromIso = from ? (from.length === 10 ? `${from}T00:00:00.000Z` : from) : null;
      const toIso = to ? (to.length === 10 ? `${to}T23:59:59.999Z` : to) : null;

      const filteredTxDocs = txSnap.docs.filter((d) => {
        const x = d.data()!;
        const xTeamId = String(x.teamId ?? '');
        const xCreated = String(x.createdAt ?? '');
        if (restrictedTeamId !== null && xTeamId !== restrictedTeamId) return false;
        if (teamId && xTeamId !== teamId) return false;
        if (type && x.type !== type) return false;
        if (roundId && x.roundId !== roundId) return false;
        if (fromIso && xCreated < fromIso) return false;
        if (toIso && xCreated > toIso) return false;
        return true;
      });

      const adminIds = Array.from(
        new Set(
          filteredTxDocs
            .map((d) => String(d.data()?.adminUserId ?? ''))
            .filter(Boolean),
        ),
      );
      const adminSnaps = await Promise.all(
        adminIds.map((uid) => db.collection(COLLECTIONS.users).doc(uid).get()),
      );
      const adminNameById = new Map<string, string>();
      for (const as of adminSnaps) {
        if (as.exists && as.data()) adminNameById.set(as.id, String(as.data()!.displayName ?? ''));
      }

      const transactions = filteredTxDocs
        .map((d) => {
          const x = d.data()!;
          const tid = String(x.teamId ?? '');
          const aid = (x.adminUserId ?? null) as string | null;
          return {
            id: d.id,
            idempotencyKey: String(x.idempotencyKey ?? ''),
            eventId: String(x.eventId ?? eventId),
            teamId: tid,
            teamName: teamNameById.get(tid) ?? '',
            roundId: (x.roundId ?? null) as string | null,
            previousBalance: Number(x.previousBalance ?? 0),
            amount: Number(x.amount ?? 0),
            newBalance: Number(x.newBalance ?? 0),
            type: String(x.type ?? ''),
            reason: String(x.reason ?? ''),
            adminUserId: aid,
            adminName: aid ? (adminNameById.get(aid) ?? null) : null,
            createdAt: String(x.createdAt ?? ''),
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      const rounds = roundsSnap.docs
        .map((d) => {
          const r = d.data()!;
          return {
            id: d.id,
            roundNumber: Number(r.roundNumber ?? 0),
            category: String(r.category ?? ''),
            difficulty: String(r.difficulty ?? ''),
          };
        })
        .sort((a, b) => a.roundNumber - b.roundNumber);

      const offlineBatches = offlineSnap.docs
        .map((d) => {
          const b = d.data()!;
          return {
            id: d.id,
            batchReference: String(b.batchReference ?? ''),
            entries: b.entries ?? [],
            preview: b.preview ?? [],
            confirmedByUserId: String(b.confirmedByUserId ?? ''),
            createdAt: String(b.createdAt ?? ''),
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      res.json({
        event: access.event,
        canAdjustCredits,
        canManageOffline,
        teams,
        rounds,
        transactions,
        offlineBatches,
      });
    }),
  );

  router.post(
    '/adjust',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      if (!access.hasPermission('event:adjust_credits')) {
        res.status(403).json({
          error: 'Unauthorized: only authorized admins or the organizer can adjust official credits.',
        });
        return;
      }

      const parsed = manualCreditSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid credit adjustment.' });
        return;
      }

      const d = parsed.data;
      const delta = d.direction === 'CREDIT' ? d.amount : -d.amount;
      const txType = d.direction === 'CREDIT' ? 'MANUAL_CREDIT' : 'MANUAL_DEBIT';

      try {
        const result = await db.runTransaction(async (tx) => {
          const teamRef = db.collection(COLLECTIONS.teams).doc(d.teamId);
          const lockRef = db
            .collection(COLLECTIONS.uniqueLocks)
            .doc(`tx_idem_${encodeLockPart(d.idempotencyKey)}`);
          const [teamSnap, lockSnap] = await Promise.all([tx.get(teamRef), tx.get(lockRef)]);

          const preloaded: TxPreloadedCreditState = {
            balanceByTeam:
              teamSnap.exists && teamSnap.data()?.eventId === eventId
                ? new Map([[d.teamId, Number(teamSnap.data()!.balance ?? 0)]])
                : new Map(),
            existingTxByIdemKey:
              lockSnap.exists && lockSnap.data()?.transactionId
                ? new Map([[d.idempotencyKey, String(lockSnap.data()!.transactionId)]])
                : new Map(),
          };

          const applied = applyTeamCreditDeltaInTx(
            db,
            tx,
            {
              eventId,
              teamId: d.teamId,
              roundId: d.roundId ?? null,
              delta,
              type: txType,
              reason: d.reason,
              adminUserId: req.user!.id,
              idempotencyKey: d.idempotencyKey,
            },
            preloaded,
          );

          if (applied.duplicate) {
            return { duplicate: true as const, transactionId: applied.transactionId };
          }

          const teamName = String(teamSnap.data()?.name ?? d.teamId);
          logEventActivityInTx(
            db,
            tx,
            eventId,
            req.user!.id,
            access.role ?? 'EVENT_ORGANIZER',
            txType,
            `Manual ${d.direction.toLowerCase()} of ${d.amount} cr for ${teamName}: "${d.reason}"`,
          );

          return { ...applied, duplicate: false as const };
        });

        if (result.duplicate) {
          res.status(409).json({
            error: 'Duplicate transaction blocked (idempotencyKey already committed).',
            transactionId: result.transactionId,
          });
          return;
        }

        await publishEventSync(db, eventId, 'MANUAL_CREDIT_ADJUSTED', hub);
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Credit adjustment failed.' });
      }
    }),
  );

  router.post(
    '/manual-bonus',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      if (!access.hasPermission('event:adjust_credits')) {
        res.status(403).json({
          error: 'Unauthorized: only the owning organizer or authorized admin can award manual bonuses.',
        });
        return;
      }

      const parsed = manualBonusSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid manual bonus payload.' });
        return;
      }

      try {
        const result = await awardManualBonus(db, {
          event: access.event,
          teamId: parsed.data.teamId,
          amount: parsed.data.amount,
          reason: parsed.data.reason,
          idempotencyKey: parsed.data.idempotencyKey,
          actorUserId: req.user!.id,
          actorRole: access.role ?? 'EVENT_ORGANIZER',
        });

        if (result.duplicate) {
          res.status(409).json({
            error: 'Duplicate manual bonus blocked (idempotencyKey already committed).',
            transactionId: result.transactionId,
          });
          return;
        }

        await publishEventSync(db, eventId, 'MANUAL_BONUS_AWARDED', hub);
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Manual bonus failed.' });
      }
    }),
  );

  router.get(
    '/export.csv',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access || !access.canView) {
        res.status(403).json({ error: 'Access denied.' });
        return;
      }

      const [teamsSnap, txSnap] = await Promise.all([
        db.collection(COLLECTIONS.teams).where('eventId', '==', eventId).get(),
        db.collection(COLLECTIONS.transactions).where('eventId', '==', eventId).get(),
      ]);
      const teamNameById = new Map(
        teamsSnap.docs.map((d) => [d.id, String(d.data()?.name ?? '')]),
      );

      const adminIds = Array.from(
        new Set(txSnap.docs.map((d) => String(d.data()?.adminUserId ?? '')).filter(Boolean)),
      );
      const adminSnaps = await Promise.all(
        adminIds.map((uid) => db.collection(COLLECTIONS.users).doc(uid).get()),
      );
      const adminNameById = new Map<string, string>();
      for (const as of adminSnaps) {
        if (as.exists && as.data()) adminNameById.set(as.id, String(as.data()!.displayName ?? ''));
      }

      const rows = txSnap.docs
        .map((d) => {
          const x = d.data()!;
          const aid = (x.adminUserId ?? null) as string | null;
          return {
            transactionId: d.id,
            idempotencyKey: x.idempotencyKey,
            teamName: teamNameById.get(String(x.teamId ?? '')) ?? '',
            type: x.type,
            previousBalance: x.previousBalance,
            amount: x.amount,
            newBalance: x.newBalance,
            reason: x.reason,
            adminName: aid ? (adminNameById.get(aid) ?? null) : null,
            timestamp: String(x.createdAt ?? ''),
          };
        })
        .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

      const headers = [
        'Transaction ID',
        'Idempotency Key',
        'Team Name',
        'Type',
        'Previous Balance',
        'Amount',
        'New Balance',
        'Reason',
        'Admin',
        'Timestamp',
      ];
      const lines = [
        headers.join(','),
        ...rows.map((r) =>
          [
            r.transactionId,
            r.idempotencyKey,
            r.teamName,
            r.type,
            r.previousBalance,
            r.amount,
            r.newBalance,
            r.reason,
            r.adminName ?? 'System',
            r.timestamp,
          ]
            .map(csvEscape)
            .join(','),
        ),
      ];

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="credits-${eventId}.csv"`);
      res.send(lines.join('\n'));
    }),
  );

  router.post(
    '/offline-mode',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access || !access.hasPermission('event:manage_offline')) {
        res.status(403).json({ error: 'Offline mode control requires organizer/admin authorization.' });
        return;
      }

      const parsed = toggleOfflineSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid offline mode payload.' });
        return;
      }

      const now = new Date().toISOString();
      await db.runTransaction(async (tx) => {
        const eventRef = db.collection(COLLECTIONS.events).doc(eventId);
        const roundsSnap = parsed.data.offlineModeActive
          ? await tx.get(db.collection(COLLECTIONS.auctionRounds).where('eventId', '==', eventId))
          : null;

        tx.update(eventRef, {
          offlineModeActive: parsed.data.offlineModeActive,
          updatedAt: now,
        });

        if (parsed.data.offlineModeActive && roundsSnap) {
          const nowMs = Date.now();
          for (const rDoc of roundsSnap.docs) {
            const r = rDoc.data();
            if (!r) continue;
            const st = String(r.status ?? '');
            if (st === 'ROUND_COMPLETED' || st === 'AUCTION_COMPLETED' || st === 'PAUSED') continue;
            const activeDeadline =
              (r.biddingDeadlineAt as string | null) ?? (r.attemptDeadlineAt as string | null);
            const remMs = activeDeadline
              ? Math.max(0, new Date(activeDeadline).getTime() - nowMs)
              : null;
            tx.update(rDoc.ref, {
              status: 'PAUSED',
              pausedFromStatus: st,
              remainingMsOnPause: remMs,
              biddingStartedAt: null,
              biddingDeadlineAt: null,
              attemptStartedAt: null,
              attemptDeadlineAt: null,
              updatedAt: now,
            });
          }
          logEventActivityInTx(
            db,
            tx,
            eventId,
            req.user!.id,
            access.role ?? 'EVENT_ORGANIZER',
            'OFFLINE_MODE_ENABLED',
            'Organizer activated Manual Offline Mode. Active online timers paused.',
          );
        } else {
          if (
            parsed.data.resumeEventLive &&
            access.event.status !== 'COMPLETED' &&
            access.event.status !== 'CANCELLED'
          ) {
            tx.update(eventRef, { status: 'LIVE', updatedAt: now });
          }
          logEventActivityInTx(
            db,
            tx,
            eventId,
            req.user!.id,
            access.role ?? 'EVENT_ORGANIZER',
            'OFFLINE_MODE_DISABLED',
            'Organizer verified connection restored and exited Manual Offline Mode.',
          );
        }
      });

      await publishEventSync(db, eventId, 'OFFLINE_MODE_CHANGED', hub);
      res.json({ offlineModeActive: parsed.data.offlineModeActive });
    }),
  );

  router.post(
    '/offline-reconcile',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (
        !access ||
        !access.hasPermission('event:manage_offline') ||
        !access.hasPermission('event:adjust_credits')
      ) {
        res.status(403).json({
          error: 'Both offline management and credit adjustment permissions are required.',
        });
        return;
      }

      const parsed = offlineBatchSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid offline batch.' });
        return;
      }

      const { batchReference, entries, confirmCommit } = parsed.data;

      for (const entry of entries) {
        if (entry.actionType === 'OFFLINE_BID_LOSS' && entry.amount >= 0) {
          res.status(400).json({
            error: `Offline entry "${entry.externalSlipRef}" (OFFLINE_BID_LOSS) must use a negative deduction amount.`,
          });
          return;
        }
        if (
          (entry.actionType === 'OFFLINE_BID_WIN' ||
            entry.actionType === 'OFFLINE_BONUS' ||
            entry.actionType === 'OFFLINE_RECOVERY_WIN') &&
          entry.amount <= 0
        ) {
          res.status(400).json({
            error: `Offline entry "${entry.externalSlipRef}" (${entry.actionType}) must use a positive credit amount.`,
          });
          return;
        }
      }

      const [priorBatchesSnap, teamsSnap] = await Promise.all([
        db.collection(COLLECTIONS.offlineReconciliations).where('eventId', '==', eventId).get(),
        db.collection(COLLECTIONS.teams).where('eventId', '==', eventId).get(),
      ]);

      const existingBatch = priorBatchesSnap.docs.find(
        (d) => d.data()?.batchReference === batchReference,
      );
      if (existingBatch) {
        res.status(409).json({
          error: `Offline batch "${batchReference}" has already been committed.`,
        });
        return;
      }

      const committedSlipRefs = new Set<string>();
      for (const bDoc of priorBatchesSnap.docs) {
        const list = (bDoc.data()?.entries ?? []) as Array<{ externalSlipRef: string }>;
        for (const e of list) {
          committedSlipRefs.add(e.externalSlipRef.toUpperCase());
        }
      }

      const seenInBatch = new Set<string>();
      const duplicatesFound: string[] = [];
      for (const entry of entries) {
        const refUpper = entry.externalSlipRef.toUpperCase();
        if (committedSlipRefs.has(refUpper) || seenInBatch.has(refUpper)) {
          duplicatesFound.push(entry.externalSlipRef);
        }
        seenInBatch.add(refUpper);
      }

      if (duplicatesFound.length > 0) {
        res.status(409).json({
          error: `Duplicate offline slip reference(s) detected: ${duplicatesFound.join(', ')}`,
          duplicatesFound,
        });
        return;
      }

      const teams = teamsSnap.docs.map((d) => ({
        id: d.id,
        name: String(d.data()?.name ?? ''),
        balance: Number(d.data()?.balance ?? 0),
      }));
      const teamMap = new Map(teams.map((t) => [t.id, t]));

      const deltaByTeam = new Map<string, number>();
      for (const entry of entries) {
        if (!teamMap.has(entry.teamId)) {
          res.status(400).json({ error: `Unknown teamId "${entry.teamId}" in offline entries.` });
          return;
        }
        deltaByTeam.set(entry.teamId, (deltaByTeam.get(entry.teamId) ?? 0) + entry.amount);
      }

      const preview = Array.from(deltaByTeam.entries()).map(([tid, delta]) => {
        const t = teamMap.get(tid)!;
        return {
          teamId: tid,
          teamName: t.name,
          currentBalance: t.balance,
          delta,
          projectedBalance: t.balance + delta,
        };
      });

      const negative = preview.find((p) => p.projectedBalance < 0);
      if (negative) {
        res.status(400).json({
          error: `Projected balance for ${negative.teamName} cannot be negative (${negative.projectedBalance}).`,
          preview,
        });
        return;
      }

      if (!confirmCommit) {
        res.json({ preview, duplicatesFound: [], readyToCommit: true });
        return;
      }

      const now = new Date().toISOString();
      const batchId = `off_${crypto.randomUUID()}`;

      await db.runTransaction(async (tx) => {
        const teamIds = Array.from(new Set(entries.map((e) => e.teamId)));
        const idemKeys = entries.map((e) => `offline-${batchReference}-${e.id}`);

        const [txTeamSnaps, lockSnaps] = await Promise.all([
          Promise.all(teamIds.map((tid) => tx.get(db.collection(COLLECTIONS.teams).doc(tid)))),
          Promise.all(
            idemKeys.map((k) =>
              tx.get(
                db.collection(COLLECTIONS.uniqueLocks).doc(`tx_idem_${encodeLockPart(k)}`),
              ),
            ),
          ),
        ]);

        const balanceByTeam = new Map<string, number>();
        for (const s of txTeamSnaps) {
          if (s.exists && s.data()?.eventId === eventId) {
            balanceByTeam.set(s.id, Number(s.data()!.balance ?? 0));
          }
        }
        const existingTxByIdemKey = new Map<string, string>();
        idemKeys.forEach((k, idx) => {
          const s = lockSnaps[idx];
          if (s?.exists && s.data()?.transactionId) {
            existingTxByIdemKey.set(k, String(s.data()!.transactionId));
          }
        });

        const preloaded: TxPreloadedCreditState = { balanceByTeam, existingTxByIdemKey };

        for (const entry of entries) {
          applyTeamCreditDeltaInTx(
            db,
            tx,
            {
              eventId,
              teamId: entry.teamId,
              roundId: null,
              delta: entry.amount,
              type: 'OFFLINE_ADJUSTMENT',
              reason: `[Offline Slip ${entry.externalSlipRef}] ${entry.actionType}: ${entry.reason}`,
              adminUserId: req.user!.id,
              idempotencyKey: `offline-${batchReference}-${entry.id}`,
            },
            preloaded,
          );
        }

        tx.set(db.collection(COLLECTIONS.offlineReconciliations).doc(batchId), {
          id: batchId,
          eventId,
          batchReference,
          entries,
          preview,
          confirmedByUserId: req.user!.id,
          createdAt: now,
        });

        logEventActivityInTx(
          db,
          tx,
          eventId,
          req.user!.id,
          access.role ?? 'EVENT_ORGANIZER',
          'OFFLINE_RECONCILED',
          `Committed verified offline batch "${batchReference}" (${entries.length} entries).`,
        );
      });

      await publishEventSync(db, eventId, 'OFFLINE_RECONCILED', hub);
      res.status(201).json({ ok: true, batchId, preview });
    }),
  );

  return router;
}
