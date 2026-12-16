import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { manualBonusSchema, manualCreditSchema, offlineBatchSchema } from '@auction-hub/shared';
import { z } from 'zod';
import { queryAll, queryOne, runInTransaction } from '../db/schema.js';
import { requireAuth, requirePortalRole, type AuthenticatedRequest } from '../middleware/auth.js';
import { getEventAccess } from '../middleware/eventAccess.js';
import { applyTeamCreditDelta, awardManualBonus } from '../engine/auctionService.js';
import { logEventActivity } from './events.js';
import type { RealtimeHub } from '../realtime/hub.js';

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

export function createCreditsRouter(db: DatabaseSync, hub?: RealtimeHub) {
  const router = Router({ mergeParams: true });

  router.get('/', requireAuth, (req: AuthenticatedRequest, res) => {
    if (req.user?.platformRole === 'CREATOR') {
      res.status(403).json({ error: 'Platform Owner monitoring cannot access event credit ledgers.' });
      return;
    }
    const eventId = String(req.params.eventId);
    const access = getEventAccess(db, eventId, req.user);
    if (!access) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }
    if (!access.canView) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const { teamId, type, roundId, from, to } = req.query as Record<string, string | undefined>;

    const teams = queryAll<{ id: string; name: string; balance: number; status: string }>(
      db,
      `SELECT id, name, balance, status FROM teams WHERE event_id = ? ORDER BY name ASC`,
      eventId,
    );

    const canAdjustCredits =
      req.user!.platformRole === 'ORGANIZER' && access.hasPermission('event:adjust_credits');
    const canManageOffline =
      req.user!.platformRole === 'ORGANIZER' && access.hasPermission('event:manage_offline');

    const conditions = ['tx.event_id = ?'];
    const params: unknown[] = [eventId];
    // Never expose other teams' private manual/bonus ledger details to ordinary participants
    if (!canAdjustCredits && req.user!.platformRole !== 'ORGANIZER') {
      const memberTeam = queryOne<{ team_id: string }>(
        db,
        `SELECT team_id FROM team_members WHERE event_id = ? AND user_id = ?`,
        eventId,
        req.user!.id,
      );
      if (!memberTeam) {
        conditions.push('1 = 0');
      } else {
        conditions.push('tx.team_id = ?');
        params.push(memberTeam.team_id);
      }
    }
    if (teamId) {
      conditions.push('tx.team_id = ?');
      params.push(teamId);
    }
    if (type) {
      conditions.push('tx.type = ?');
      params.push(type);
    }
    if (roundId) {
      conditions.push('tx.round_id = ?');
      params.push(roundId);
    }
    if (from) {
      conditions.push('tx.created_at >= ?');
      params.push(from.length === 10 ? `${from}T00:00:00.000Z` : from);
    }
    if (to) {
      conditions.push('tx.created_at <= ?');
      params.push(to.length === 10 ? `${to}T23:59:59.999Z` : to);
    }

    const transactions = queryAll(
      db,
      `SELECT tx.id, tx.idempotency_key as idempotencyKey, tx.event_id as eventId, tx.team_id as teamId,
              t.name as teamName, tx.round_id as roundId, tx.previous_balance as previousBalance,
              tx.amount, tx.new_balance as newBalance, tx.type, tx.reason,
              tx.admin_user_id as adminUserId, u.display_name as adminName, tx.created_at as createdAt
       FROM transactions tx
       JOIN teams t ON t.id = tx.team_id
       LEFT JOIN users u ON u.id = tx.admin_user_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY tx.created_at DESC`,
      ...params,
    );

    const rounds = queryAll(
      db,
      `SELECT id, round_number as roundNumber, category, difficulty FROM auction_rounds WHERE event_id = ? ORDER BY round_number ASC`,
      eventId,
    );

    const offlineBatches = queryAll<{
      id: string;
      batchReference: string;
      entriesJson: string;
      previewJson: string;
      confirmedByUserId: string;
      createdAt: string;
    }>(
      db,
      `SELECT id, batch_reference as batchReference, entries_json as entriesJson, preview_json as previewJson,
              confirmed_by_user_id as confirmedByUserId, created_at as createdAt
       FROM offline_reconciliations WHERE event_id = ? ORDER BY created_at DESC`,
      eventId,
    );

    res.json({
      event: access.event,
      canAdjustCredits,
      canManageOffline,
      teams,
      rounds,
      transactions,
      offlineBatches: offlineBatches.map((b) => ({
        id: b.id,
        batchReference: b.batchReference,
        entries: JSON.parse(b.entriesJson),
        preview: JSON.parse(b.previewJson),
        confirmedByUserId: b.confirmedByUserId,
        createdAt: b.createdAt,
      })),
    });
  });

  router.post('/adjust', requirePortalRole('ORGANIZER'), (req: AuthenticatedRequest, res) => {
    const eventId = String(req.params.eventId);
    const access = getEventAccess(db, eventId, req.user);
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
      const result = runInTransaction(db, () => {
        const applied = applyTeamCreditDelta(db, {
          eventId,
          teamId: d.teamId,
          roundId: d.roundId ?? null,
          delta,
          type: txType,
          reason: d.reason,
          adminUserId: req.user!.id,
          idempotencyKey: d.idempotencyKey,
        });

        if (applied.duplicate) {
          return { duplicate: true as const, transactionId: applied.transactionId };
        }

        const team = queryOne<{ name: string }>(db, `SELECT name FROM teams WHERE id = ?`, d.teamId);
        logEventActivity(
          db,
          eventId,
          req.user!.id,
          access.role ?? 'EVENT_ORGANIZER',
          txType,
          `Manual ${d.direction.toLowerCase()} of ${d.amount} cr for ${team?.name ?? d.teamId}: "${d.reason}"`,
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

      hub?.broadcastEventSync(eventId, 'MANUAL_CREDIT_ADJUSTED');
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Credit adjustment failed.' });
    }
  });

  router.post('/manual-bonus', requirePortalRole('ORGANIZER'), (req: AuthenticatedRequest, res) => {
    const eventId = String(req.params.eventId);
    const access = getEventAccess(db, eventId, req.user);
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
      const result = awardManualBonus(db, {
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

      hub?.broadcastEventSync(eventId, 'MANUAL_BONUS_AWARDED');
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Manual bonus failed.' });
    }
  });

  router.get('/export.csv', requireAuth, (req: AuthenticatedRequest, res) => {
    const eventId = String(req.params.eventId);
    const access = getEventAccess(db, eventId, req.user);
    if (!access || !access.canView) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const rows = queryAll<Record<string, unknown>>(
      db,
      `SELECT tx.id as transactionId, tx.idempotency_key as idempotencyKey, t.name as teamName,
              tx.type, tx.previous_balance as previousBalance, tx.amount, tx.new_balance as newBalance,
              tx.reason, u.display_name as adminName, tx.created_at as timestamp
       FROM transactions tx
       JOIN teams t ON t.id = tx.team_id
       LEFT JOIN users u ON u.id = tx.admin_user_id
       WHERE tx.event_id = ?
       ORDER BY tx.created_at ASC`,
      eventId,
    );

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
  });

  router.post('/offline-mode', requirePortalRole('ORGANIZER'), (req: AuthenticatedRequest, res) => {
    const eventId = String(req.params.eventId);
    const access = getEventAccess(db, eventId, req.user);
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
    runInTransaction(db, () => {
      db.prepare(`UPDATE events SET offline_mode_active = ?, updated_at = ? WHERE id = ?`).run(
        parsed.data.offlineModeActive ? 1 : 0,
        now,
        eventId,
      );

      if (parsed.data.offlineModeActive) {
        const activeRounds = queryAll<{
          id: string;
          status: string;
          attempt_deadline_at: string | null;
        }>(
          db,
          `SELECT id, status, attempt_deadline_at FROM auction_rounds
           WHERE event_id = ? AND status NOT IN ('ROUND_COMPLETED', 'AUCTION_COMPLETED', 'PAUSED')`,
          eventId,
        );
        const nowMs = Date.now();
        for (const r of activeRounds) {
          const remMs = r.attempt_deadline_at
            ? Math.max(0, new Date(r.attempt_deadline_at).getTime() - nowMs)
            : null;
          db.prepare(
            `UPDATE auction_rounds
             SET status = 'PAUSED', paused_from_status = ?, remaining_ms_on_pause = ?,
                 attempt_started_at = NULL, attempt_deadline_at = NULL, updated_at = ?
             WHERE id = ?`,
          ).run(r.status, remMs, now, r.id);
        }
        logEventActivity(
          db,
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
          db.prepare(`UPDATE events SET status = 'LIVE', updated_at = ? WHERE id = ?`).run(now, eventId);
        }
        logEventActivity(
          db,
          eventId,
          req.user!.id,
          access.role ?? 'EVENT_ORGANIZER',
          'OFFLINE_MODE_DISABLED',
          'Organizer verified connection restored and exited Manual Offline Mode.',
        );
      }
    });

    hub?.broadcastEventSync(eventId, 'OFFLINE_MODE_CHANGED');
    res.json({ offlineModeActive: parsed.data.offlineModeActive });
  });

  router.post('/offline-reconcile', requirePortalRole('ORGANIZER'), (req: AuthenticatedRequest, res) => {
    const eventId = String(req.params.eventId);
    const access = getEventAccess(db, eventId, req.user);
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

    // Duplicate batch reference check
    const existingBatch = queryOne<{ id: string }>(
      db,
      `SELECT id FROM offline_reconciliations WHERE batch_reference = ?`,
      batchReference,
    );
    if (existingBatch) {
      res.status(409).json({ error: `Offline batch "${batchReference}" has already been committed.` });
      return;
    }

    // Check duplicate slip references across prior batches and within current batch
    const priorBatches = queryAll<{ entries_json: string }>(
      db,
      `SELECT entries_json FROM offline_reconciliations WHERE event_id = ?`,
      eventId,
    );
    const committedSlipRefs = new Set<string>();
    for (const b of priorBatches) {
      const parsedEntries = JSON.parse(b.entries_json) as Array<{ externalSlipRef: string }>;
      for (const e of parsedEntries) {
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

    const teams = queryAll<{ id: string; name: string; balance: number }>(
      db,
      `SELECT id, name, balance FROM teams WHERE event_id = ?`,
      eventId,
    );
    const teamMap = new Map(teams.map((t) => [t.id, t]));

    const deltaByTeam = new Map<string, number>();
    for (const entry of entries) {
      if (!teamMap.has(entry.teamId)) {
        res.status(400).json({ error: `Unknown teamId "${entry.teamId}" in offline entries.` });
        return;
      }
      deltaByTeam.set(entry.teamId, (deltaByTeam.get(entry.teamId) ?? 0) + entry.amount);
    }

    const preview = Array.from(deltaByTeam.entries()).map(([teamId, delta]) => {
      const t = teamMap.get(teamId)!;
      return {
        teamId,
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

    runInTransaction(db, () => {
      for (const entry of entries) {
        applyTeamCreditDelta(db, {
          eventId,
          teamId: entry.teamId,
          roundId: null,
          delta: entry.amount,
          type: 'OFFLINE_ADJUSTMENT',
          reason: `[Offline Slip ${entry.externalSlipRef}] ${entry.actionType}: ${entry.reason}`,
          adminUserId: req.user!.id,
          idempotencyKey: `offline-${batchReference}-${entry.id}`,
        });
      }

      db.prepare(
        `INSERT INTO offline_reconciliations (id, event_id, batch_reference, entries_json, preview_json, confirmed_by_user_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        batchId,
        eventId,
        batchReference,
        JSON.stringify(entries),
        JSON.stringify(preview),
        req.user!.id,
        now,
      );

      logEventActivity(
        db,
        eventId,
        req.user!.id,
        access.role ?? 'EVENT_ORGANIZER',
        'OFFLINE_RECONCILED',
        `Committed verified offline batch "${batchReference}" (${entries.length} entries).`,
      );
    });

    hub?.broadcastEventSync(eventId, 'OFFLINE_RECONCILED');
    res.status(201).json({ ok: true, batchId, preview });
  });

  return router;
}
