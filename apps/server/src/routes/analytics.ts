import { Router } from 'express';
import { COLLECTIONS, type FirestoreDb } from '../db/firestoreTypes.js';
import { asyncHandler, requireAuth, requirePortalRole, type AuthenticatedRequest } from '../middleware/auth.js';
import { getEventAccess } from '../middleware/eventAccess.js';

export function createAnalyticsRouter(db: FirestoreDb) {
  const router = Router({ mergeParams: true });

  router.get(
    '/leaderboard',
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      if (!access.canView) {
        res.status(403).json({ error: 'This event is private.' });
        return;
      }

      const [teamsSnap, snapsSnap] = await Promise.all([
        db.collection(COLLECTIONS.teams).where('eventId', '==', eventId).get(),
        db.collection(COLLECTIONS.leaderboardSnapshots).where('eventId', '==', eventId).get(),
      ]);

      const teams = teamsSnap.docs
        .map((d) => {
          const t = d.data()!;
          return {
            id: d.id,
            name: String(t.name ?? ''),
            logoUrl: (t.logoUrl ?? null) as string | null,
            avatarUrl: (t.avatarUrl ?? null) as string | null,
            balance: Number(t.balance ?? 0),
            correctAnswers: Number(t.correctAnswers ?? 0),
            incorrectAnswers: Number(t.incorrectAnswers ?? 0),
            recoveryUsed: Number(t.recoveryUsed ?? 0),
            status: String(t.status ?? 'ACTIVE'),
            createdAt: String(t.createdAt ?? ''),
          };
        })
        .sort((a, b) => {
          if (b.balance !== a.balance) return b.balance - a.balance;
          if (b.correctAnswers !== a.correctAnswers) return b.correctAnswers - a.correctAnswers;
          return a.createdAt.localeCompare(b.createdAt);
        });

      const sortedSnaps = snapsSnap.docs
        .map((d) => d.data()!)
        .sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
      const prevSnap = sortedSnaps[1];
      const prevRankMap = new Map<string, number>();
      if (prevSnap) {
        const rankings = Array.isArray(prevSnap.rankings)
          ? (prevSnap.rankings as Array<{ teamId: string }>)
          : typeof prevSnap.rankingsJson === 'string'
            ? (JSON.parse(prevSnap.rankingsJson) as Array<{ teamId: string }>)
            : [];
        rankings.forEach((p, idx) => prevRankMap.set(p.teamId, idx + 1));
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
    }),
  );

  router.get(
    '/history',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access || !access.canView) {
        res.status(403).json({ error: 'Access denied.' });
        return;
      }

      const [roundsSnap, activitiesSnap, offlineSnap, archivesSnap] = await Promise.all([
        db.collection(COLLECTIONS.auctionRounds).where('eventId', '==', eventId).get(),
        db.collection(COLLECTIONS.eventActivities).where('eventId', '==', eventId).get(),
        db.collection(COLLECTIONS.offlineReconciliations).where('eventId', '==', eventId).get(),
        db.collection(COLLECTIONS.eventRunArchives).where('eventId', '==', eventId).get(),
      ]);

      const isOperator = access.hasPermission('event:operate_auction');
      const rounds = roundsSnap.docs
        .map((d) => {
          const r = d.data()!;
          const status = String(r.status ?? '');
          const revealed =
            isOperator || status === 'AUCTION_COMPLETED' || status === 'ROUND_COMPLETED';
          const ranked = Array.isArray(r.rankedBidders) ? r.rankedBidders : [];
          return {
            id: d.id,
            roundNumber: Number(r.roundNumber ?? 0),
            category: String(r.category ?? ''),
            difficulty: String(r.difficulty ?? ''),
            openingBid: Number(r.openingBid ?? 0),
            rewardMultiplier: Number(r.rewardMultiplier ?? 1),
            status,
            rankedBidders: revealed ? ranked : [],
            winningTeamId: (r.winningTeamId ?? null) as string | null,
            outcomeSummary: (r.outcomeSummary ?? null) as string | null,
            createdAt: String(r.createdAt ?? ''),
          };
        })
        .sort((a, b) => b.roundNumber - a.roundNumber);

      const activities = activitiesSnap.docs
        .map((d) => {
          const a = d.data()!;
          return {
            id: d.id,
            actorRole: String(a.actorRole ?? ''),
            type: String(a.type ?? ''),
            message: String(a.message ?? ''),
            createdAt: String(a.createdAt ?? ''),
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 100);

      const offlineBatches = offlineSnap.docs
        .map((d) => {
          const b = d.data()!;
          return {
            id: d.id,
            batchReference: String(b.batchReference ?? ''),
            entries: b.entries ?? [],
            preview: b.preview ?? [],
            createdAt: String(b.createdAt ?? ''),
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      const runArchives = archivesSnap.docs
        .map((d) => {
          const a = d.data()!;
          const rawStandings = Array.isArray(a.finalStandings)
            ? (a.finalStandings as Array<Record<string, unknown>>)
            : [];
          return {
            id: d.id,
            runNumber: Number(a.runNumber ?? 1),
            archivedAt: String(a.archivedAt ?? ''),
            previousEventStatus: String(a.previousEventStatus ?? ''),
            roundsCount: Number(a.roundsCount ?? 0),
            bidsCount: Number(a.bidsCount ?? 0),
            transactionsCount: Number(a.transactionsCount ?? 0),
            finalStandings: rawStandings.map((s) => ({
              teamId: String(s.teamId ?? ''),
              teamName: String(s.teamName ?? ''),
              balance: Number(s.balance ?? 0),
              correctAnswers: Number(s.correctAnswers ?? 0),
              incorrectAnswers: Number(s.incorrectAnswers ?? 0),
            })),
          };
        })
        .sort((a, b) => b.runNumber - a.runNumber);

      res.json({
        event: access.event,
        rounds,
        activities,
        offlineBatches,
        runArchives,
      });
    }),
  );

  router.get(
    '/analytics',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      if (!access.hasPermission('event:view_analytics')) {
        res.status(403).json({
          error: 'Analytics access is restricted to event organizers and admins.',
        });
        return;
      }

      const [tmSnap, teamsSnap, roundsSnap, bidsSnap, txSnap, activitiesSnap] = await Promise.all([
        db.collection(COLLECTIONS.teamMembers).where('eventId', '==', eventId).get(),
        db.collection(COLLECTIONS.teams).where('eventId', '==', eventId).get(),
        db.collection(COLLECTIONS.auctionRounds).where('eventId', '==', eventId).get(),
        db.collection(COLLECTIONS.bids).where('eventId', '==', eventId).get(),
        db.collection(COLLECTIONS.transactions).where('eventId', '==', eventId).get(),
        db.collection(COLLECTIONS.eventActivities).where('eventId', '==', eventId).get(),
      ]);

      let correctAnswers = 0;
      let incorrectAnswers = 0;
      const teamPerformance = teamsSnap.docs
        .map((d) => {
          const t = d.data()!;
          const c = Number(t.correctAnswers ?? 0);
          const inc = Number(t.incorrectAnswers ?? 0);
          correctAnswers += c;
          incorrectAnswers += inc;
          return {
            teamName: String(t.name ?? ''),
            balance: Number(t.balance ?? 0),
            correctAnswers: c,
            incorrectAnswers: inc,
          };
        })
        .sort((a, b) => b.balance - a.balance);

      let completedRounds = 0;
      const roundPerformance = roundsSnap.docs
        .map((d) => {
          const r = d.data()!;
          if (r.status === 'ROUND_COMPLETED') completedRounds += 1;
          const ranked = Array.isArray(r.rankedBidders)
            ? (r.rankedBidders as Array<{ amount: number }>)
            : [];
          const topBid = ranked[0]?.amount ?? 0;
          const avgBid =
            ranked.length > 0
              ? Math.round(ranked.reduce((s, b) => s + b.amount, 0) / ranked.length)
              : 0;
          return {
            roundNumber: Number(r.roundNumber ?? 0),
            round: `R${Number(r.roundNumber ?? 0)}`,
            category: String(r.category ?? ''),
            difficulty: String(r.difficulty ?? ''),
            topBid,
            avgBid,
            hadWinner: Boolean(r.winningTeamId),
          };
        })
        .sort((a, b) => a.roundNumber - b.roundNumber)
        .map(({ roundNumber: _rn, ...rest }) => rest);

      let distributed = 0;
      let deducted = 0;
      for (const doc of txSnap.docs) {
        const tx = doc.data()!;
        const amt = Number(tx.amount ?? 0);
        const type = String(tx.type ?? '');
        if (amt > 0 && type !== 'STARTING_BALANCE') distributed += amt;
        if (amt < 0 && type !== 'BID_LOCK') deducted += Math.abs(amt);
      }

      const timeline = activitiesSnap.docs
        .map((d) => {
          const a = d.data()!;
          return {
            id: d.id,
            actorRole: String(a.actorRole ?? ''),
            type: String(a.type ?? ''),
            message: String(a.message ?? ''),
            createdAt: String(a.createdAt ?? ''),
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 30);

      res.json({
        event: access.event,
        summary: {
          totalParticipants: tmSnap.size,
          totalTeams: teamsSnap.size,
          completedRounds,
          totalBids: bidsSnap.size,
          correctAnswers,
          incorrectAnswers,
          totalCreditsDistributed: distributed,
          totalCreditsDeducted: deducted,
        },
        teamPerformance,
        roundPerformance,
        timeline,
      });
    }),
  );

  router.get(
    '/analytics/export.csv',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access || !access.hasPermission('event:view_analytics')) {
        res.status(403).json({ error: 'Unauthorized.' });
        return;
      }

      const teamsSnap = await db.collection(COLLECTIONS.teams).where('eventId', '==', eventId).get();
      const teams = teamsSnap.docs
        .map((d) => {
          const t = d.data()!;
          return {
            name: String(t.name ?? ''),
            balance: Number(t.balance ?? 0),
            correctAnswers: Number(t.correctAnswers ?? 0),
            incorrectAnswers: Number(t.incorrectAnswers ?? 0),
            recoveryUsed: Number(t.recoveryUsed ?? 0),
            status: String(t.status ?? 'ACTIVE'),
          };
        })
        .sort((a, b) => b.balance - a.balance);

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
    }),
  );

  return router;
}
