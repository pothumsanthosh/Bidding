import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { queryAll, queryOne } from '../db/schema.js';
import { requireAuth, requirePortalRole, type AuthenticatedRequest } from '../middleware/auth.js';
import { getEventAccess } from '../middleware/eventAccess.js';

export function createAnalyticsRouter(db: DatabaseSync) {
  const router = Router({ mergeParams: true });

  router.get('/leaderboard', (req: AuthenticatedRequest, res) => {
    const eventId = String(req.params.eventId);
    const access = getEventAccess(db, eventId, req.user);
    if (!access) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }
    if (!access.canView) {
      res.status(403).json({ error: 'This event is private.' });
      return;
    }

    const teams = queryAll<{
      id: string;
      name: string;
      logoUrl: string | null;
      avatarUrl: string | null;
      balance: number;
      correctAnswers: number;
      incorrectAnswers: number;
      recoveryUsed: number;
      status: string;
    }>(
      db,
      `SELECT id, name, logo_url as logoUrl, avatar_url as avatarUrl, balance, correct_answers as correctAnswers,
              incorrect_answers as incorrectAnswers, recovery_used as recoveryUsed, status
       FROM teams WHERE event_id = ?
       ORDER BY balance DESC, correct_answers DESC, created_at ASC`,
      eventId,
    );

    const prevSnap = queryOne<{ rankings_json: string }>(
      db,
      `SELECT rankings_json FROM leaderboard_snapshots WHERE event_id = ? ORDER BY created_at DESC LIMIT 1 OFFSET 1`,
      eventId,
    );
    const prevRankMap = new Map<string, number>();
    if (prevSnap) {
      const parsed = JSON.parse(prevSnap.rankings_json) as Array<{ teamId: string }>;
      parsed.forEach((p, idx) => prevRankMap.set(p.teamId, idx + 1));
    }

    const starting = access.event.config.startingCredits;
    const leaderboard = teams.map((t, idx) => ({
      rank: idx + 1,
      previousRank: prevRankMap.get(t.id) ?? null,
      teamId: t.id,
      teamName: t.name,
      logoUrl: t.logoUrl,
      avatarUrl: t.avatarUrl,
      balance: t.balance,
      netChange: t.balance - starting,
      correctAnswers: t.correctAnswers,
      incorrectAnswers: t.incorrectAnswers,
      recoveryUsed: t.recoveryUsed,
      status: t.status,
    }));

    res.json({
      event: {
        id: access.event.id,
        name: access.event.name,
        subtitle: access.event.subtitle,
        status: access.event.status,
        startingCredits: starting,
      },
      leaderboard,
      winner: access.event.status === 'COMPLETED' && leaderboard[0] ? leaderboard[0] : null,
    });
  });

  router.get('/history', requireAuth, (req: AuthenticatedRequest, res) => {
    const eventId = String(req.params.eventId);
    const access = getEventAccess(db, eventId, req.user);
    if (!access || !access.canView) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const rounds = queryAll<{
      id: string;
      roundNumber: number;
      category: string;
      difficulty: string;
      openingBid: number;
      rewardMultiplier: number;
      status: string;
      rankedBiddersJson: string;
      winningTeamId: string | null;
      outcomeSummary: string | null;
      createdAt: string;
    }>(
      db,
      `SELECT id, round_number as roundNumber, category, difficulty, opening_bid as openingBid,
              reward_multiplier as rewardMultiplier, status, ranked_bidders_json as rankedBiddersJson,
              winning_team_id as winningTeamId, outcome_summary as outcomeSummary, created_at as createdAt
       FROM auction_rounds WHERE event_id = ? ORDER BY round_number DESC`,
      eventId,
    );

    const isOperator = access.hasPermission('event:operate_auction');
    const safeRounds = rounds.map((r) => {
      const revealed =
        isOperator || r.status === 'AUCTION_COMPLETED' || r.status === 'ROUND_COMPLETED';
      return {
        id: r.id,
        roundNumber: r.roundNumber,
        category: r.category,
        difficulty: r.difficulty,
        openingBid: r.openingBid,
        rewardMultiplier: r.rewardMultiplier,
        status: r.status,
        rankedBidders: revealed ? JSON.parse(r.rankedBiddersJson || '[]') : [],
        winningTeamId: r.winningTeamId,
        outcomeSummary: r.outcomeSummary,
        createdAt: r.createdAt,
      };
    });

    const activities = queryAll(
      db,
      `SELECT id, actor_role as actorRole, type, message, created_at as createdAt
       FROM event_activities WHERE event_id = ? ORDER BY created_at DESC LIMIT 100`,
      eventId,
    );

    const offlineBatches = queryAll<{
      id: string;
      batchReference: string;
      entriesJson: string;
      previewJson: string;
      createdAt: string;
    }>(
      db,
      `SELECT id, batch_reference as batchReference, entries_json as entriesJson, preview_json as previewJson, created_at as createdAt
       FROM offline_reconciliations WHERE event_id = ? ORDER BY created_at DESC`,
      eventId,
    );

    res.json({
      event: access.event,
      rounds: safeRounds,
      activities,
      offlineBatches: offlineBatches.map((b) => ({
        id: b.id,
        batchReference: b.batchReference,
        entries: JSON.parse(b.entriesJson),
        preview: JSON.parse(b.previewJson),
        createdAt: b.createdAt,
      })),
    });
  });

  router.get('/analytics', requirePortalRole('ORGANIZER'), (req: AuthenticatedRequest, res) => {
    const eventId = String(req.params.eventId);
    const access = getEventAccess(db, eventId, req.user);
    if (!access) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }
    if (!access.hasPermission('event:view_analytics')) {
      res.status(403).json({ error: 'Analytics access is restricted to event organizers and admins.' });
      return;
    }

    const counts = queryOne<Record<string, number>>(
      db,
      `SELECT
        (SELECT COUNT(*) FROM team_members WHERE event_id = ?) as totalParticipants,
        (SELECT COUNT(*) FROM teams WHERE event_id = ?) as totalTeams,
        (SELECT COUNT(*) FROM auction_rounds WHERE event_id = ? AND status = 'ROUND_COMPLETED') as completedRounds,
        (SELECT COUNT(*) FROM bids WHERE event_id = ?) as totalBids,
        (SELECT COALESCE(SUM(correct_answers), 0) FROM teams WHERE event_id = ?) as correctAnswers,
        (SELECT COALESCE(SUM(incorrect_answers), 0) FROM teams WHERE event_id = ?) as incorrectAnswers`,
      eventId,
      eventId,
      eventId,
      eventId,
      eventId,
      eventId,
    );

    const txTotals = queryOne<{ distributed: number; deducted: number }>(
      db,
      `SELECT
        COALESCE(SUM(CASE WHEN amount > 0 AND type != 'STARTING_BALANCE' THEN amount ELSE 0 END), 0) as distributed,
        COALESCE(SUM(CASE WHEN amount < 0 AND type != 'BID_LOCK' THEN ABS(amount) ELSE 0 END), 0) as deducted
       FROM transactions WHERE event_id = ?`,
      eventId,
    );

    const teamPerformance = queryAll(
      db,
      `SELECT name as teamName, balance, correct_answers as correctAnswers, incorrect_answers as incorrectAnswers
       FROM teams WHERE event_id = ? ORDER BY balance DESC`,
      eventId,
    );

    const rounds = queryAll<{
      roundNumber: number;
      category: string;
      difficulty: string;
      rankedBiddersJson: string;
      winningTeamId: string | null;
    }>(
      db,
      `SELECT round_number as roundNumber, category, difficulty, ranked_bidders_json as rankedBiddersJson, winning_team_id as winningTeamId
       FROM auction_rounds WHERE event_id = ? ORDER BY round_number ASC`,
      eventId,
    );

    const roundPerformance = rounds.map((r) => {
      const ranked = JSON.parse(r.rankedBiddersJson || '[]') as Array<{ amount: number }>;
      const topBid = ranked[0]?.amount ?? 0;
      const avgBid =
        ranked.length > 0
          ? Math.round(ranked.reduce((s, b) => s + b.amount, 0) / ranked.length)
          : 0;
      return {
        round: `R${r.roundNumber}`,
        category: r.category,
        difficulty: r.difficulty,
        topBid,
        avgBid,
        hadWinner: Boolean(r.winningTeamId),
      };
    });

    const timeline = queryAll(
      db,
      `SELECT id, actor_role as actorRole, type, message, created_at as createdAt
       FROM event_activities WHERE event_id = ? ORDER BY created_at DESC LIMIT 30`,
      eventId,
    );

    res.json({
      event: access.event,
      summary: {
        totalParticipants: counts?.totalParticipants ?? 0,
        totalTeams: counts?.totalTeams ?? 0,
        completedRounds: counts?.completedRounds ?? 0,
        totalBids: counts?.totalBids ?? 0,
        correctAnswers: counts?.correctAnswers ?? 0,
        incorrectAnswers: counts?.incorrectAnswers ?? 0,
        totalCreditsDistributed: txTotals?.distributed ?? 0,
        totalCreditsDeducted: txTotals?.deducted ?? 0,
      },
      teamPerformance,
      roundPerformance,
      timeline,
    });
  });

  router.get('/analytics/export.csv', requirePortalRole('ORGANIZER'), (req: AuthenticatedRequest, res) => {
    const eventId = String(req.params.eventId);
    const access = getEventAccess(db, eventId, req.user);
    if (!access || !access.hasPermission('event:view_analytics')) {
      res.status(403).json({ error: 'Unauthorized.' });
      return;
    }

    const teams = queryAll<{
      name: string;
      balance: number;
      correctAnswers: number;
      incorrectAnswers: number;
      recoveryUsed: number;
      status: string;
    }>(
      db,
      `SELECT name, balance, correct_answers as correctAnswers, incorrect_answers as incorrectAnswers, recovery_used as recoveryUsed, status
       FROM teams WHERE event_id = ? ORDER BY balance DESC`,
      eventId,
    );

    const lines = [
      'Rank,Team Name,Final Balance,Correct Answers,Incorrect Answers,Recovery Used,Status',
      ...teams.map(
        (t, idx) =>
          `${idx + 1},"${t.name.replace(/"/g, '""')}",${t.balance},${t.correctAnswers},${t.incorrectAnswers},${t.recoveryUsed},${t.status}`,
      ),
    ];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="analytics-${eventId}.csv"`);
    res.send(lines.join('\n'));
  });

  return router;
}
