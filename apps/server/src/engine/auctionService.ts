import crypto from 'node:crypto';
import {
  ALL_TEAMS_BONUS_TARGET,
  checkRecoveryEligibility,
  getEligibleBonusTeamIds,
  rankBids,
  resolveAnswerAttempt,
  validateBid,
  type AuctionRound,
  type Bid,
  type EventRecord,
  type EventStatus,
  type RankedBidder,
  type RoundStatus,
} from '@auction-hub/shared';
import {
  COLLECTIONS,
  commitChunkedBatch,
  encodeLockPart,
  type FirestoreDb,
  type FirestoreDocRef,
  type FirestoreTransaction,
} from '../db/firestoreTypes.js';
import type { MediaStorageBackend } from '../media/mediaStorage.js';
import { logEventActivityInTx } from '../routes/events.js';

export class DeadlineExpiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeadlineExpiredError';
  }
}

export class TeamDeletionBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TeamDeletionBlockedError';
  }
}

function assertEventAllowsAuctionOps(
  event: EventRecord,
  options: { allowWhenPaused?: boolean } = {},
) {
  if (event.status === 'COMPLETED' || event.status === 'CANCELLED') {
    throw new Error(`Event is ${event.status}; auction operations are locked.`);
  }
  if (event.restartingAt) {
    throw new Error('Event restart is currently in progress; please wait.');
  }
  if (!options.allowWhenPaused && event.status === 'PAUSED') {
    throw new Error('Auction is currently paused by the organizer.');
  }
}

export function mapRoundDoc(doc: Record<string, unknown>, idFallback?: string): AuctionRound {
  const rawRanked = doc.rankedBidders ?? doc.ranked_bidders_json;
  const rankedBidders = (
    Array.isArray(rawRanked)
      ? rawRanked
      : typeof rawRanked === 'string' && rawRanked
        ? JSON.parse(rawRanked)
        : []
  ) as RankedBidder[];

  return {
    id: String(doc.id ?? idFallback ?? ''),
    eventId: String(doc.eventId ?? doc.event_id ?? ''),
    roundNumber: Number(doc.roundNumber ?? doc.round_number ?? 0),
    category: String(doc.category ?? ''),
    difficulty: String(doc.difficulty ?? ''),
    questionId: (doc.questionId ?? doc.question_id ?? null) as string | null,
    openingBid: Number(doc.openingBid ?? doc.opening_bid ?? 0),
    bidIncrement: Number(doc.bidIncrement ?? doc.bid_increment ?? 0),
    rewardMultiplier: Number(doc.rewardMultiplier ?? doc.reward_multiplier ?? 1),
    answerTimeSeconds: Number(doc.answerTimeSeconds ?? doc.answer_time_seconds ?? 30),
    biddingTimeSeconds: Number(doc.biddingTimeSeconds ?? doc.bidding_time_seconds ?? 45),
    maxAnswerAttempts: Number(doc.maxAnswerAttempts ?? doc.max_answer_attempts ?? 2),
    status: String(doc.status ?? 'BIDDING_OPEN') as RoundStatus,
    rankedBidders,
    activeAttemptIndex: Number(doc.activeAttemptIndex ?? doc.active_attempt_index ?? 0),
    biddingStartedAt: (doc.biddingStartedAt ?? doc.bidding_started_at ?? null) as string | null,
    biddingDeadlineAt: (doc.biddingDeadlineAt ?? doc.bidding_deadline_at ?? null) as string | null,
    attemptStartedAt: (doc.attemptStartedAt ?? doc.attempt_started_at ?? null) as string | null,
    attemptDeadlineAt: (doc.attemptDeadlineAt ?? doc.attempt_deadline_at ?? null) as string | null,
    pausedFromStatus: (doc.pausedFromStatus ?? doc.paused_from_status ?? null) as RoundStatus | null,
    remainingMsOnPause:
      doc.remainingMsOnPause !== undefined
        ? (doc.remainingMsOnPause as number | null)
        : ((doc.remaining_ms_on_pause ?? null) as number | null),
    answerRevealed: Boolean(doc.answerRevealed ?? doc.answer_revealed),
    winningTeamId: (doc.winningTeamId ?? doc.winning_team_id ?? null) as string | null,
    outcomeSummary: (doc.outcomeSummary ?? doc.outcome_summary ?? null) as string | null,
    bonusesDistributed: Boolean(doc.bonusesDistributed ?? doc.bonuses_distributed),
    createdAt: String(doc.createdAt ?? doc.created_at ?? ''),
    updatedAt: String(doc.updatedAt ?? doc.updated_at ?? ''),
  };
}

export const mapRoundRow = mapRoundDoc;

export interface CreditDeltaInput {
  eventId: string;
  teamId: string;
  roundId: string | null;
  delta: number;
  type: string;
  reason: string;
  adminUserId: string | null;
  idempotencyKey: string;
}

export interface TxPreloadedCreditState {
  balanceByTeam: Map<string, number>;
  existingTxByIdemKey: Map<string, string>;
}

/**
 * Pure write-phase credit mutator for use inside an active Firestore transaction
 * after all idempotency locks and team docs have been pre-read into `preloaded`.
 */
export function applyTeamCreditDeltaInTx(
  db: FirestoreDb,
  tx: FirestoreTransaction,
  params: CreditDeltaInput,
  preloaded: TxPreloadedCreditState,
): {
  duplicate: boolean;
  transactionId: string;
  previousBalance?: number;
  newBalance?: number;
} {
  const existingId = preloaded.existingTxByIdemKey.get(params.idempotencyKey);
  if (existingId) {
    return { duplicate: true, transactionId: existingId };
  }

  const currentBalance = preloaded.balanceByTeam.get(params.teamId);
  if (currentBalance === undefined) {
    throw new Error('Team not found in this event.');
  }

  const nextBalance = currentBalance + params.delta;
  if (nextBalance < 0) {
    throw new Error(
      `Insufficient balance for deduction: current ${currentBalance}, delta ${params.delta}.`,
    );
  }

  const txId = `tx_${crypto.randomUUID()}`;
  const now = new Date().toISOString();

  preloaded.balanceByTeam.set(params.teamId, nextBalance);
  preloaded.existingTxByIdemKey.set(params.idempotencyKey, txId);

  const lockRef = db
    .collection(COLLECTIONS.uniqueLocks)
    .doc(`tx_idem_${encodeLockPart(params.idempotencyKey)}`);
  tx.set(lockRef, {
    transactionId: txId,
    idempotencyKey: params.idempotencyKey,
    eventId: params.eventId,
    createdAt: now,
  });

  tx.update(db.collection(COLLECTIONS.teams).doc(params.teamId), {
    balance: nextBalance,
  });

  tx.set(db.collection(COLLECTIONS.transactions).doc(txId), {
    id: txId,
    idempotencyKey: params.idempotencyKey,
    eventId: params.eventId,
    teamId: params.teamId,
    roundId: params.roundId,
    previousBalance: currentBalance,
    amount: params.delta,
    newBalance: nextBalance,
    type: params.type,
    reason: params.reason,
    adminUserId: params.adminUserId,
    createdAt: now,
  });

  return {
    duplicate: false,
    transactionId: txId,
    previousBalance: currentBalance,
    newBalance: nextBalance,
  };
}

export async function applyTeamCreditDelta(db: FirestoreDb, params: CreditDeltaInput) {
  return db.runTransaction(async (tx) => {
    const lockRef = db
      .collection(COLLECTIONS.uniqueLocks)
      .doc(`tx_idem_${encodeLockPart(params.idempotencyKey)}`);
    const teamRef = db.collection(COLLECTIONS.teams).doc(params.teamId);
    const [lockSnap, teamSnap] = await Promise.all([tx.get(lockRef), tx.get(teamRef)]);

    const existingTxByIdemKey = new Map<string, string>();
    if (lockSnap.exists && lockSnap.data()?.transactionId) {
      existingTxByIdemKey.set(params.idempotencyKey, String(lockSnap.data()!.transactionId));
    }

    const balanceByTeam = new Map<string, number>();
    if (teamSnap.exists && teamSnap.data()?.eventId === params.eventId) {
      balanceByTeam.set(params.teamId, Number(teamSnap.data()!.balance ?? 0));
    }

    return applyTeamCreditDeltaInTx(db, tx, params, {
      balanceByTeam,
      existingTxByIdemKey,
    });
  });
}

export async function awardManualBonus(
  db: FirestoreDb,
  params: {
    event: EventRecord;
    teamId: string;
    amount: number;
    reason: string;
    idempotencyKey: string;
    actorUserId: string;
    actorRole: string;
  },
) {
  const { event, teamId, amount, reason, idempotencyKey, actorUserId, actorRole } = params;
  const trimmedReason = reason.trim();
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new Error('Bonus amount must be a positive whole number.');
  }
  if (!trimmedReason) {
    throw new Error('Bonus reason cannot be empty.');
  }
  if (!idempotencyKey || idempotencyKey.trim().length < 8) {
    throw new Error('Valid idempotency reference is required.');
  }

  if (teamId === ALL_TEAMS_BONUS_TARGET) {
    return db.runTransaction(async (tx) => {
      const batchLockRef = db
        .collection(COLLECTIONS.uniqueLocks)
        .doc(`tx_idem_${encodeLockPart(idempotencyKey)}`);

      const [teamsSnap, batchLockSnap] = await Promise.all([
        tx.get(db.collection(COLLECTIONS.teams).where('eventId', '==', event.id)),
        tx.get(batchLockRef),
      ]);

      const activeTeams = teamsSnap.docs
        .filter((d) => String(d.data()?.status ?? 'ACTIVE') !== 'DISQUALIFIED')
        .sort((a, b) => String(a.data()?.name ?? '').localeCompare(String(b.data()?.name ?? '')));

      if (activeTeams.length === 0) {
        throw new Error('No active teams are registered in this event.');
      }

      const teamIdemPairs = activeTeams.map((d) => ({
        teamId: d.id,
        teamName: String(d.data()!.name ?? ''),
        balance: Number(d.data()!.balance ?? 0),
        idemKey: `${idempotencyKey}-${d.id}`,
      }));

      const teamLockSnaps = await Promise.all(
        teamIdemPairs.map((pair) =>
          tx.get(
            db
              .collection(COLLECTIONS.uniqueLocks)
              .doc(`tx_idem_${encodeLockPart(pair.idemKey)}`),
          ),
        ),
      );

      if (batchLockSnap.exists && batchLockSnap.data()?.transactionId) {
        return {
          duplicate: true as const,
          transactionId: String(batchLockSnap.data()!.transactionId),
          allTeams: true as const,
        };
      }

      const existingTxByIdemKey = new Map<string, string>();
      teamIdemPairs.forEach((pair, idx) => {
        const snap = teamLockSnaps[idx];
        if (snap?.exists && snap.data()?.transactionId) {
          existingTxByIdemKey.set(pair.idemKey, String(snap.data()!.transactionId));
        }
      });

      const preloaded: TxPreloadedCreditState = {
        balanceByTeam: new Map(teamIdemPairs.map((p) => [p.teamId, p.balance])),
        existingTxByIdemKey,
      };

      const awards: Array<{
        transactionId: string;
        teamId: string;
        teamName: string;
        previousBalance: number;
        newBalance: number;
      }> = [];

      for (const pair of teamIdemPairs) {
        const applied = applyTeamCreditDeltaInTx(
          db,
          tx,
          {
            eventId: event.id,
            teamId: pair.teamId,
            roundId: null,
            delta: amount,
            type: 'MANUAL_BONUS',
            reason: trimmedReason,
            adminUserId: actorUserId,
            idempotencyKey: pair.idemKey,
          },
          preloaded,
        );
        if (applied.duplicate) {
          return { duplicate: true as const, transactionId: applied.transactionId, allTeams: true as const };
        }
        awards.push({
          transactionId: applied.transactionId,
          teamId: pair.teamId,
          teamName: pair.teamName,
          previousBalance: applied.previousBalance!,
          newBalance: applied.newBalance!,
        });
      }

      const firstTxId = awards[0]!.transactionId;
      tx.set(batchLockRef, {
        transactionId: firstTxId,
        allTeams: true,
        teamCount: awards.length,
        idempotencyKey,
        createdAt: new Date().toISOString(),
      });

      logEventActivityInTx(
        db,
        tx,
        event.id,
        actorUserId,
        actorRole,
        'MANUAL_BONUS',
        `Awarded +${amount.toLocaleString()} manual bonus credits to all ${awards.length} active teams: "${trimmedReason}".`,
      );

      return {
        duplicate: false as const,
        allTeams: true as const,
        transactionId: firstTxId,
        teamId: ALL_TEAMS_BONUS_TARGET,
        teamName: `All Active Teams (${awards.length})`,
        teamCount: awards.length,
        amount,
        totalDistributed: amount * awards.length,
        type: 'MANUAL_BONUS' as const,
        reason: trimmedReason,
        awards,
      };
    });
  }

  return db.runTransaction(async (tx) => {
    const teamRef = db.collection(COLLECTIONS.teams).doc(teamId);
    const lockRef = db
      .collection(COLLECTIONS.uniqueLocks)
      .doc(`tx_idem_${encodeLockPart(idempotencyKey)}`);

    const [teamSnap, lockSnap] = await Promise.all([tx.get(teamRef), tx.get(lockRef)]);
    if (!teamSnap.exists || teamSnap.data()?.eventId !== event.id) {
      throw new Error('Selected team does not belong to this event.');
    }

    const teamName = String(teamSnap.data()!.name ?? '');
    const preloaded: TxPreloadedCreditState = {
      balanceByTeam: new Map([[teamId, Number(teamSnap.data()!.balance ?? 0)]]),
      existingTxByIdemKey: lockSnap.exists && lockSnap.data()?.transactionId
        ? new Map([[idempotencyKey, String(lockSnap.data()!.transactionId)]])
        : new Map(),
    };

    const applied = applyTeamCreditDeltaInTx(
      db,
      tx,
      {
        eventId: event.id,
        teamId,
        roundId: null,
        delta: amount,
        type: 'MANUAL_BONUS',
        reason: trimmedReason,
        adminUserId: actorUserId,
        idempotencyKey,
      },
      preloaded,
    );

    if (applied.duplicate) {
      return { duplicate: true as const, transactionId: applied.transactionId };
    }

    logEventActivityInTx(
      db,
      tx,
      event.id,
      actorUserId,
      actorRole,
      'MANUAL_BONUS',
      `Awarded +${amount.toLocaleString()} manual bonus credits to ${teamName}: "${trimmedReason}".`,
    );

    return {
      duplicate: false as const,
      transactionId: applied.transactionId,
      teamId,
      teamName,
      amount,
      previousBalance: applied.previousBalance!,
      newBalance: applied.newBalance!,
      type: 'MANUAL_BONUS' as const,
      reason: trimmedReason,
    };
  });
}

export async function startAuctionRound(
  db: FirestoreDb,
  params: {
    event: EventRecord;
    category: string;
    difficulty: string;
    questionId?: string;
    selectionMode?: 'MANUAL' | 'AUTO';
    stageRound?: number;
    authorizeReuse?: boolean;
    biddingTimeSeconds?: number;
    actorUserId: string;
    actorRole: string;
  },
): Promise<AuctionRound> {
  const {
    event,
    category,
    difficulty,
    questionId,
    selectionMode,
    stageRound,
    authorizeReuse = false,
    biddingTimeSeconds,
    actorUserId,
    actorRole,
  } = params;

  assertEventAllowsAuctionOps(event);
  if (event.status === 'PAUSED') {
    throw new Error('Event is paused; resume the event before opening a new round.');
  }
  if (event.offlineModeActive) {
    throw new Error('Cannot start a live online round while Manual Offline Mode is active.');
  }

  const level = event.config.levels.find(
    (l) => l.key.toUpperCase() === difficulty.toUpperCase(),
  );
  if (!level) {
    throw new Error(`Invalid difficulty level "${difficulty}" for this event.`);
  }

  if (stageRound !== undefined) {
    const stageLevel = event.config.levels[stageRound - 1];
    if (!stageLevel) {
      throw new Error(`Invalid stage round ${stageRound} for this event.`);
    }
    if (stageLevel.key.toUpperCase() !== level.key.toUpperCase()) {
      throw new Error(
        `Difficulty "${level.label}" does not match Round ${stageRound} (${stageLevel.label}).`,
      );
    }
  }

  if (selectionMode === 'MANUAL' && !questionId) {
    throw new Error('Please choose a specific question for Manual Selection, or switch to Auto-pick.');
  }

  return db.runTransaction(async (tx) => {
    const eventRef = db.collection(COLLECTIONS.events).doc(event.id);
    const [eventSnap, roundsSnap, questionsSnap] = await Promise.all([
      tx.get(eventRef),
      tx.get(db.collection(COLLECTIONS.auctionRounds).where('eventId', '==', event.id)),
      tx.get(db.collection(COLLECTIONS.questions).where('eventId', '==', event.id)),
    ]);

    const liveEventData = eventSnap.data();
    if (!eventSnap.exists || !liveEventData) {
      throw new Error('Event not found.');
    }
    if (liveEventData.status === 'COMPLETED' || liveEventData.status === 'CANCELLED') {
      throw new Error(`Event is ${liveEventData.status}; auction operations are locked.`);
    }
    if (liveEventData.restartingAt) {
      throw new Error('Event restart is currently in progress; please wait.');
    }
    if (liveEventData.status === 'PAUSED') {
      throw new Error('Event is paused; resume the auction before opening a new round.');
    }

    const activeUnfinished = roundsSnap.docs.find((d) => d.data()?.status !== 'ROUND_COMPLETED');
    if (activeUnfinished) {
      throw new Error('Finish and complete the current round before opening a new round.');
    }

    let selectedQuestionId: string | null = questionId ?? null;
    let effectiveCategory = category;

    if (selectedQuestionId) {
      const qDoc = questionsSnap.docs.find((d) => d.id === selectedQuestionId);
      const q = qDoc?.data();
      if (!qDoc || !q) {
        throw new Error('Selected question not found in this event.');
      }
      if (q.isRecoveryPool) {
        throw new Error('Recovery pool questions cannot be selected for main auction rounds.');
      }
      if (String(q.difficulty ?? '').toUpperCase() !== level.key.toUpperCase()) {
        throw new Error(
          `Selected question belongs to ${q.difficulty} difficulty and cannot be used in ${level.key}.`,
        );
      }
      if (q.usedInRoundId && !authorizeReuse) {
        throw new Error(
          'Selected question was already used in another round. Reuse is blocked unless explicitly authorized.',
        );
      }
      if (q.skippedAt && !authorizeReuse) {
        throw new Error('Selected question was skipped. Restore it or choose an unused question.');
      }
      if (effectiveCategory.toUpperCase() === 'ALL') {
        effectiveCategory = String(q.category ?? category);
      }
    } else {
      const isAllCategories = category.trim().toUpperCase() === 'ALL';
      const matching = questionsSnap.docs
        .map((d) => ({ id: d.id, data: d.data()! }))
        .filter(({ data: q }) => {
          if (q.isRecoveryPool) return false;
          if (q.usedInRoundId || q.skippedAt) return false;
          if (String(q.difficulty ?? '').toUpperCase() !== level.key.toUpperCase()) return false;
          if (!isAllCategories && String(q.category ?? '').toLowerCase() !== category.trim().toLowerCase()) {
            return false;
          }
          return true;
        })
        .sort((a, b) => String(a.data.createdAt ?? '').localeCompare(String(b.data.createdAt ?? '')));

      const autoQ = matching[0];
      selectedQuestionId = autoQ?.id ?? null;
      if (autoQ) {
        effectiveCategory = String(autoQ.data.category ?? category);
      } else if (selectionMode === 'AUTO') {
        throw new Error(
          isAllCategories
            ? `No unused questions remain in ${level.label}. Add questions or switch to another round.`
            : `No unused questions remain in ${category} (${level.label}). Choose another category or add questions.`,
        );
      }
    }

    const maxRound = roundsSnap.docs.reduce(
      (max, d) => Math.max(max, Number(d.data()?.roundNumber ?? 0)),
      0,
    );
    const roundNumber = maxRound + 1;
    const roundId = `rnd_${crypto.randomUUID()}`;
    const nowDate = new Date();
    const now = nowDate.toISOString();
    const effectiveBiddingSeconds = Math.min(
      300,
      Math.max(5, Math.round(biddingTimeSeconds ?? level.biddingTimeSeconds ?? 45)),
    );
    const biddingDeadlineAt = new Date(
      nowDate.getTime() + effectiveBiddingSeconds * 1000,
    ).toISOString();

    const roundDoc: Record<string, unknown> = {
      id: roundId,
      eventId: event.id,
      roundNumber,
      category: effectiveCategory,
      difficulty: level.key,
      questionId: selectedQuestionId,
      openingBid: level.openingBid,
      bidIncrement: event.config.bidMultiple || level.bidIncrement,
      rewardMultiplier: level.rewardMultiplier,
      answerTimeSeconds: level.answerTimeSeconds,
      biddingTimeSeconds: effectiveBiddingSeconds,
      maxAnswerAttempts: event.config.maxAnswerOpportunities,
      status: 'BIDDING_OPEN',
      rankedBidders: [],
      activeAttemptIndex: 0,
      biddingStartedAt: now,
      biddingDeadlineAt,
      attemptStartedAt: null,
      attemptDeadlineAt: null,
      pausedFromStatus: null,
      remainingMsOnPause: null,
      answerRevealed: false,
      winningTeamId: null,
      outcomeSummary: null,
      bonusesDistributed: false,
      createdAt: now,
      updatedAt: now,
    };

    tx.set(db.collection(COLLECTIONS.auctionRounds).doc(roundId), roundDoc);

    if (selectedQuestionId) {
      tx.update(db.collection(COLLECTIONS.questions).doc(selectedQuestionId), {
        usedInRoundId: roundId,
        skippedAt: null,
        skippedInStage: null,
      });
    }

    if (liveEventData.status !== 'LIVE') {
      tx.update(eventRef, { status: 'LIVE', updatedAt: now });
    }

    const modeTag =
      selectionMode === 'MANUAL'
        ? ' [Manual selection]'
        : selectedQuestionId
          ? ' [Auto-pick]'
          : ' [Verbal/Open]';

    logEventActivityInTx(
      db,
      tx,
      event.id,
      actorUserId,
      actorRole,
      'ROUND_OPENED',
      `Auction #${roundNumber} opened for blind bidding (${effectiveCategory} • ${level.label})${modeTag}.`,
    );

    return mapRoundDoc(roundDoc, roundId);
  });
}

export async function submitTeamBid(
  db: FirestoreDb,
  params: {
    event: EventRecord;
    roundId: string;
    teamId: string;
    userId: string;
    amount: number;
    isPass: boolean;
  },
) {
  const { event, roundId, teamId, userId, amount, isPass } = params;
  assertEventAllowsAuctionOps(event);
  if (event.offlineModeActive || event.status !== 'LIVE') {
    throw new Error('Online bidding is only accepted while the event is LIVE and online.');
  }

  return db.runTransaction(async (tx) => {
    const eventRef = db.collection(COLLECTIONS.events).doc(event.id);
    const roundRef = db.collection(COLLECTIONS.auctionRounds).doc(roundId);
    const teamRef = db.collection(COLLECTIONS.teams).doc(teamId);
    const deterministicBidId = `${roundId}_${teamId}`;
    const bidRef = db.collection(COLLECTIONS.bids).doc(deterministicBidId);

    const [eventSnap, roundSnap, teamSnap, bidSnap, legacyBidsSnap] = await Promise.all([
      tx.get(eventRef),
      tx.get(roundRef),
      tx.get(teamRef),
      tx.get(bidRef),
      tx.get(db.collection(COLLECTIONS.bids).where('roundId', '==', roundId)),
    ]);

    const liveEventData = eventSnap.data();
    if (!eventSnap.exists || !liveEventData) {
      throw new Error('Event not found.');
    }
    if (liveEventData.restartingAt) {
      throw new Error('Event has been restarted or reset; please refresh your screen.');
    }
    if (liveEventData.status === 'PAUSED') {
      throw new Error('Auction is currently paused by the organizer.');
    }
    if (liveEventData.status === 'COMPLETED' || liveEventData.status === 'CANCELLED') {
      throw new Error(`Event is ${liveEventData.status}; bidding is closed.`);
    }

    const roundRow = roundSnap.data();
    if (!roundSnap.exists || !roundRow || roundRow.eventId !== event.id) {
      throw new Error('Round not found.');
    }
    if (roundRow.status !== 'BIDDING_OPEN') {
      throw new Error('Bidding is not currently open for this round.');
    }
    if (
      typeof roundRow.biddingDeadlineAt === 'string' &&
      Date.now() > new Date(roundRow.biddingDeadlineAt).getTime()
    ) {
      throw new DeadlineExpiredError('Bidding countdown expired; bids are now locked.');
    }

    const team = teamSnap.data();
    if (!teamSnap.exists || !team || team.eventId !== event.id || team.status !== 'ACTIVE') {
      throw new Error('Team is not active in this event.');
    }

    const round = mapRoundDoc(roundRow, roundId);
    const level = event.config.levels.find((l) => l.key === round.difficulty) ?? {
      key: round.difficulty,
      label: round.difficulty,
      openingBid: round.openingBid,
      bidIncrement: round.bidIncrement,
      rewardMultiplier: round.rewardMultiplier,
      answerTimeSeconds: round.answerTimeSeconds,
    };

    const check = validateBid({
      amount,
      isPass,
      teamBalance: Number(team.balance ?? 0),
      level,
      config: event.config,
    });
    if (!check.valid) {
      throw new Error(check.error ?? 'Invalid bid.');
    }

    const now = new Date().toISOString();
    const existingBidDoc = bidSnap.exists
      ? bidSnap
      : legacyBidsSnap.docs.find((d) => d.data()?.teamId === teamId);
    const status = isPass ? 'PASSED' : 'SUBMITTED';
    const bidId = existingBidDoc?.id ?? deterministicBidId;
    const effectiveBidRef = existingBidDoc?.ref ?? bidRef;

    if (existingBidDoc) {
      tx.update(effectiveBidRef, {
        submittedByUserId: userId,
        amount: isPass ? 0 : amount,
        isPass,
        status,
        updatedAt: now,
      });
    } else {
      tx.set(effectiveBidRef, {
        id: bidId,
        eventId: event.id,
        roundId,
        teamId,
        submittedByUserId: userId,
        amount: isPass ? 0 : amount,
        isPass,
        status,
        rank: null,
        createdAt: now,
        updatedAt: now,
      });
    }

    logEventActivityInTx(
      db,
      tx,
      event.id,
      userId,
      'TEAM_LEAD',
      'BID_SUBMITTED',
      `${String(team.name)} submitted a sealed ${isPass ? 'PASS' : 'bid'} for Round #${round.roundNumber}.`,
    );

    return { bidId, status, isPass, amount: isPass ? 0 : amount };
  });
}

export async function lockRoundBids(
  db: FirestoreDb,
  event: EventRecord,
  roundId: string,
  actorUserId: string,
  actorRole: string,
  isAutoLock = false,
): Promise<AuctionRound> {
  assertEventAllowsAuctionOps(event);
  return db.runTransaction(async (tx) => {
    const eventRef = db.collection(COLLECTIONS.events).doc(event.id);
    const roundRef = db.collection(COLLECTIONS.auctionRounds).doc(roundId);
    const [eventSnap, roundSnap, bidsSnap, teamsSnap] = await Promise.all([
      tx.get(eventRef),
      tx.get(roundRef),
      tx.get(db.collection(COLLECTIONS.bids).where('roundId', '==', roundId)),
      tx.get(db.collection(COLLECTIONS.teams).where('eventId', '==', event.id)),
    ]);

    const liveEventData = eventSnap.data();
    if (!eventSnap.exists || !liveEventData || liveEventData.restartingAt) {
      throw new Error('Event is unavailable or restarting.');
    }
    if (liveEventData.status === 'PAUSED') {
      throw new Error('Auction is currently paused by the organizer.');
    }

    const roundData = roundSnap.data();
    if (!roundSnap.exists || !roundData || roundData.eventId !== event.id) {
      throw new Error('Round not found.');
    }
    if (roundData.status !== 'BIDDING_OPEN') {
      throw new Error('Round must be in BIDDING_OPEN state to lock bids.');
    }

    const teamNameById = new Map<string, string>();
    for (const tDoc of teamsSnap.docs) {
      if (tDoc.data()) teamNameById.set(tDoc.id, String(tDoc.data()!.name ?? ''));
    }

    const rawBids = bidsSnap.docs.map((d) => {
      const b = d.data()!;
      const tid = String(b.teamId ?? '');
      return {
        id: d.id,
        teamId: tid,
        teamName: teamNameById.get(tid) ?? '',
        amount: Number(b.amount ?? 0),
        isPass: Boolean(b.isPass),
        createdAt: String(b.createdAt ?? ''),
      };
    });

    const ranked = rankBids(rawBids);
    const bidRefById = new Map(bidsSnap.docs.map((d) => [d.id, d.ref]));

    for (const r of ranked) {
      const bRef = bidRefById.get(r.bidId) ?? db.collection(COLLECTIONS.bids).doc(r.bidId);
      tx.update(bRef, { status: 'LOCKED', rank: r.rank });
    }

    const now = new Date().toISOString();
    tx.update(roundRef, {
      status: 'BIDS_LOCKED',
      rankedBidders: ranked,
      biddingStartedAt: null,
      biddingDeadlineAt: null,
      updatedAt: now,
    });

    const roundNumber = Number(roundData.roundNumber ?? 0);
    logEventActivityInTx(
      db,
      tx,
      event.id,
      actorUserId,
      actorRole,
      'BIDS_LOCKED',
      `Round #${roundNumber} bids ${isAutoLock ? 'automatically locked as bidding timer expired' : 'locked'} (${ranked.length} active bids).`,
    );

    return mapRoundDoc(
      {
        ...roundData,
        status: 'BIDS_LOCKED',
        rankedBidders: ranked,
        biddingStartedAt: null,
        biddingDeadlineAt: null,
        updatedAt: now,
      },
      roundId,
    );
  });
}

export async function revealRoundBids(
  db: FirestoreDb,
  event: EventRecord,
  roundId: string,
  actorUserId: string,
  actorRole: string,
): Promise<AuctionRound> {
  assertEventAllowsAuctionOps(event);
  return db.runTransaction(async (tx) => {
    const roundRef = db.collection(COLLECTIONS.auctionRounds).doc(roundId);
    const roundSnap = await tx.get(roundRef);
    const roundData = roundSnap.data();
    if (!roundSnap.exists || !roundData || roundData.eventId !== event.id) {
      throw new Error('Round not found.');
    }
    if (roundData.status !== 'BIDS_LOCKED') {
      throw new Error('Bids must be locked before revealing.');
    }

    const round = mapRoundDoc(roundData, roundId);
    const firstBidRef = round.rankedBidders[0]
      ? db.collection(COLLECTIONS.bids).doc(round.rankedBidders[0].bidId)
      : null;
    const firstBidSnap = firstBidRef ? await tx.get(firstBidRef) : null;

    if (firstBidRef && firstBidSnap?.exists) {
      tx.update(firstBidRef, { status: 'FIRST_OPPORTUNITY' });
    }

    const now = new Date().toISOString();
    tx.update(roundRef, { status: 'REVEALING_BIDS', updatedAt: now });

    logEventActivityInTx(
      db,
      tx,
      event.id,
      actorUserId,
      actorRole,
      'BIDS_REVEALED',
      round.rankedBidders[0]
        ? `Bids revealed for Round #${round.roundNumber}: ${round.rankedBidders[0].teamName} leads at ${round.rankedBidders[0].amount} credits.`
        : `Bids revealed for Round #${round.roundNumber}: all teams passed.`,
    );

    return { ...round, status: 'REVEALING_BIDS', updatedAt: now };
  });
}

export async function revealRoundQuestion(
  db: FirestoreDb,
  event: EventRecord,
  roundId: string,
  actorUserId: string,
  actorRole: string,
): Promise<AuctionRound> {
  assertEventAllowsAuctionOps(event);
  return db.runTransaction(async (tx) => {
    const roundRef = db.collection(COLLECTIONS.auctionRounds).doc(roundId);
    const roundSnap = await tx.get(roundRef);
    const roundData = roundSnap.data();
    if (!roundSnap.exists || !roundData || roundData.eventId !== event.id) {
      throw new Error('Round not found.');
    }
    if (roundData.status !== 'REVEALING_BIDS' && roundData.status !== 'QUESTION_REVEALED') {
      throw new Error('Reveal bids before revealing the question.');
    }

    const round = mapRoundDoc(roundData, roundId);
    const now = new Date();
    const nowIso = now.toISOString();

    if (round.rankedBidders.length === 0) {
      const summary = 'No active bids submitted in this round.';
      tx.update(roundRef, {
        status: 'AUCTION_COMPLETED',
        outcomeSummary: summary,
        updatedAt: nowIso,
      });
      return {
        ...round,
        status: 'AUCTION_COMPLETED',
        outcomeSummary: summary,
        updatedAt: nowIso,
      };
    }

    const deadline = new Date(now.getTime() + round.answerTimeSeconds * 1000).toISOString();
    tx.update(roundRef, {
      status: 'FIRST_BIDDER_ANSWERING',
      activeAttemptIndex: 0,
      attemptStartedAt: nowIso,
      attemptDeadlineAt: deadline,
      updatedAt: nowIso,
    });

    logEventActivityInTx(
      db,
      tx,
      event.id,
      actorUserId,
      actorRole,
      'QUESTION_REVEALED',
      `Question revealed! ${round.rankedBidders[0]!.teamName} has ${round.answerTimeSeconds}s to answer.`,
    );

    return {
      ...round,
      status: 'FIRST_BIDDER_ANSWERING',
      activeAttemptIndex: 0,
      attemptStartedAt: nowIso,
      attemptDeadlineAt: deadline,
      updatedAt: nowIso,
    };
  });
}

export async function submitRoundAnswer(
  db: FirestoreDb,
  params: {
    event: EventRecord;
    roundId: string;
    actorUserId: string;
    actorRole: string;
    selectedOption?: string;
    isCorrectOverride?: boolean;
    timedOut?: boolean;
  },
): Promise<AuctionRound> {
  const { event, roundId, actorUserId, actorRole, selectedOption, isCorrectOverride, timedOut } =
    params;
  assertEventAllowsAuctionOps(event);

  const txOutcome = await db.runTransaction(async (tx) => {
    const eventRef = db.collection(COLLECTIONS.events).doc(event.id);
    const roundRef = db.collection(COLLECTIONS.auctionRounds).doc(roundId);
    const [eventSnap, roundSnap, bidsSnap] = await Promise.all([
      tx.get(eventRef),
      tx.get(roundRef),
      tx.get(db.collection(COLLECTIONS.bids).where('roundId', '==', roundId)),
    ]);

    const liveEventData = eventSnap.data();
    if (!eventSnap.exists || !liveEventData || liveEventData.restartingAt) {
      throw new Error('Event is unavailable or restarting.');
    }
    if (liveEventData.status === 'PAUSED') {
      throw new Error('Auction is currently paused by the organizer.');
    }

    const roundData = roundSnap.data();
    if (!roundSnap.exists || !roundData || roundData.eventId !== event.id) {
      throw new Error('Round not found.');
    }
    if (
      roundData.status !== 'FIRST_BIDDER_ANSWERING' &&
      roundData.status !== 'SECOND_BIDDER_ANSWERING'
    ) {
      throw new Error('No bidder is currently answering this round.');
    }

    const round = mapRoundDoc(roundData, roundId);
    const activeBidder = round.rankedBidders[round.activeAttemptIndex];
    if (!activeBidder) {
      throw new Error('No eligible bidder found for current attempt.');
    }

    const teamRef = db.collection(COLLECTIONS.teams).doc(activeBidder.teamId);
    const questionRef = round.questionId
      ? db.collection(COLLECTIONS.questions).doc(round.questionId)
      : null;
    const bidLockIdem = `bidlock-${round.id}-${activeBidder.teamId}`;
    const payoutIdem = `payout-${round.id}-${activeBidder.teamId}`;
    const penaltyIdem = `penalty-${round.id}-${activeBidder.teamId}`;

    const [teamSnap, questionSnap, lockBidLockSnap, lockPayoutSnap, lockPenaltySnap] =
      await Promise.all([
        tx.get(teamRef),
        questionRef ? tx.get(questionRef) : Promise.resolve(null),
        tx.get(db.collection(COLLECTIONS.uniqueLocks).doc(`tx_idem_${encodeLockPart(bidLockIdem)}`)),
        tx.get(db.collection(COLLECTIONS.uniqueLocks).doc(`tx_idem_${encodeLockPart(payoutIdem)}`)),
        tx.get(db.collection(COLLECTIONS.uniqueLocks).doc(`tx_idem_${encodeLockPart(penaltyIdem)}`)),
      ]);

    const now = new Date();
    const deadlinePassed =
      round.attemptDeadlineAt !== null &&
      now.getTime() > new Date(round.attemptDeadlineAt).getTime();
    const effectiveTimedOut = Boolean(timedOut || deadlinePassed);
    const rejectedLate = Boolean(!timedOut && deadlinePassed);

    let isCorrect = false;
    if (effectiveTimedOut) {
      isCorrect = false;
    } else if (typeof isCorrectOverride === 'boolean') {
      isCorrect = isCorrectOverride;
    } else if (selectedOption !== undefined) {
      if (!round.questionId) {
        throw new Error('No linked question found to auto-verify; organizer must adjudicate.');
      }
      if (!questionSnap?.exists || !questionSnap.data()) {
        throw new Error('Question record missing.');
      }
      const qData = questionSnap.data()!;
      const expected = String(qData.correctAnswer ?? '').trim().toLowerCase();
      const submitted = selectedOption.trim().toLowerCase();
      const qType = String(qData.questionType ?? 'MCQ');
      if (qType === 'NUMERICAL') {
        const expNum = Number(expected);
        const subNum = Number(submitted);
        isCorrect =
          Number.isFinite(expNum) && Number.isFinite(subNum) && expected !== '' && submitted !== ''
            ? Math.abs(expNum - subNum) < 1e-6
            : expected === submitted;
      } else {
        isCorrect = expected === submitted;
      }
    } else {
      throw new Error('Provide selectedOption, isCorrect, or timedOut.');
    }

    const resolution = resolveAnswerAttempt({
      bidAmount: activeBidder.amount,
      isCorrect,
      round,
      config: event.config,
    });

    const teamData = teamSnap.data() ?? {};
    const existingTxByIdemKey = new Map<string, string>();
    if (lockBidLockSnap.exists && lockBidLockSnap.data()?.transactionId) {
      existingTxByIdemKey.set(bidLockIdem, String(lockBidLockSnap.data()!.transactionId));
    }
    if (lockPayoutSnap.exists && lockPayoutSnap.data()?.transactionId) {
      existingTxByIdemKey.set(payoutIdem, String(lockPayoutSnap.data()!.transactionId));
    }
    if (lockPenaltySnap.exists && lockPenaltySnap.data()?.transactionId) {
      existingTxByIdemKey.set(penaltyIdem, String(lockPenaltySnap.data()!.transactionId));
    }

    const preloaded: TxPreloadedCreditState = {
      balanceByTeam: teamSnap.exists
        ? new Map([[activeBidder.teamId, Number(teamData.balance ?? 0)]])
        : new Map(),
      existingTxByIdemKey,
    };

    const bidDocById = new Map(bidsSnap.docs.map((d) => [d.id, d]));
    const nowIso = now.toISOString();
    const updatedRound: AuctionRound = { ...round, updatedAt: nowIso };

    if (isCorrect) {
      applyTeamCreditDeltaInTx(
        db,
        tx,
        {
          eventId: event.id,
          teamId: activeBidder.teamId,
          roundId: round.id,
          delta: -activeBidder.amount,
          type: 'BID_LOCK',
          reason: `Round #${round.roundNumber} winning bid committed (${activeBidder.amount} cr)`,
          adminUserId: actorUserId,
          idempotencyKey: bidLockIdem,
        },
        preloaded,
      );
      applyTeamCreditDeltaInTx(
        db,
        tx,
        {
          eventId: event.id,
          teamId: activeBidder.teamId,
          roundId: round.id,
          delta: resolution.totalPayout,
          type: 'REWARD_PAYOUT',
          reason: `Round #${round.roundNumber} correct answer payout (${round.rewardMultiplier}x on ${activeBidder.amount} cr)`,
          adminUserId: actorUserId,
          idempotencyKey: payoutIdem,
        },
        preloaded,
      );

      tx.update(teamRef, {
        correctAnswers: Number(teamData.correctAnswers ?? 0) + 1,
      });

      const winBidDoc = bidDocById.get(activeBidder.bidId);
      tx.update(winBidDoc?.ref ?? db.collection(COLLECTIONS.bids).doc(activeBidder.bidId), {
        status: 'WON',
      });

      for (const other of round.rankedBidders) {
        if (other.teamId !== activeBidder.teamId) {
          const otherDoc = bidDocById.get(other.bidId);
          const curStatus = otherDoc?.data()?.status;
          if (curStatus !== 'LOST_PENALTY' && curStatus !== 'PASSED') {
            tx.update(otherDoc?.ref ?? db.collection(COLLECTIONS.bids).doc(other.bidId), {
              status: 'RETURNED',
            });
          }
        }
      }

      const summary = `${activeBidder.teamName} answered correctly! Payout: ${resolution.totalPayout} cr (Net +${resolution.netBalanceDelta} cr).`;
      tx.update(roundRef, {
        status: 'AUCTION_COMPLETED',
        winningTeamId: activeBidder.teamId,
        outcomeSummary: summary,
        attemptStartedAt: null,
        attemptDeadlineAt: null,
        updatedAt: nowIso,
      });

      updatedRound.status = 'AUCTION_COMPLETED';
      updatedRound.winningTeamId = activeBidder.teamId;
      updatedRound.outcomeSummary = summary;
      updatedRound.attemptStartedAt = null;
      updatedRound.attemptDeadlineAt = null;

      logEventActivityInTx(db, tx, event.id, actorUserId, actorRole, 'ROUND_WON', summary);
    } else {
      if (resolution.netBalanceDelta < 0) {
        applyTeamCreditDeltaInTx(
          db,
          tx,
          {
            eventId: event.id,
            teamId: activeBidder.teamId,
            roundId: round.id,
            delta: resolution.netBalanceDelta,
            type: 'PENALTY_DEDUCTION',
            reason: `Round #${round.roundNumber} ${effectiveTimedOut ? 'timeout' : 'incorrect answer'} bid forfeiture`,
            adminUserId: actorUserId,
            idempotencyKey: penaltyIdem,
          },
          preloaded,
        );
      }

      tx.update(teamRef, {
        incorrectAnswers: Number(teamData.incorrectAnswers ?? 0) + 1,
      });

      const lostBidDoc = bidDocById.get(activeBidder.bidId);
      tx.update(lostBidDoc?.ref ?? db.collection(COLLECTIONS.bids).doc(activeBidder.bidId), {
        status: 'LOST_PENALTY',
      });

      if (resolution.shouldAdvanceToNextBidder && resolution.nextAttemptIndex !== null) {
        const nextBidder = round.rankedBidders[resolution.nextAttemptIndex]!;
        const nextDeadline = new Date(now.getTime() + round.answerTimeSeconds * 1000).toISOString();
        const nextBidDoc = bidDocById.get(nextBidder.bidId);
        tx.update(nextBidDoc?.ref ?? db.collection(COLLECTIONS.bids).doc(nextBidder.bidId), {
          status: 'SECOND_OPPORTUNITY',
        });
        tx.update(roundRef, {
          status: 'SECOND_BIDDER_ANSWERING',
          activeAttemptIndex: resolution.nextAttemptIndex,
          attemptStartedAt: nowIso,
          attemptDeadlineAt: nextDeadline,
          updatedAt: nowIso,
        });

        updatedRound.status = 'SECOND_BIDDER_ANSWERING';
        updatedRound.activeAttemptIndex = resolution.nextAttemptIndex;
        updatedRound.attemptStartedAt = nowIso;
        updatedRound.attemptDeadlineAt = nextDeadline;

        logEventActivityInTx(
          db,
          tx,
          event.id,
          actorUserId,
          actorRole,
          'ESCALATED_SECOND_BIDDER',
          `${activeBidder.teamName} ${effectiveTimedOut ? 'timed out' : 'missed'}. Second opportunity assigned to ${nextBidder.teamName}.`,
        );
      } else {
        for (const other of round.rankedBidders) {
          if (other.rank > round.maxAnswerAttempts) {
            const otherDoc = bidDocById.get(other.bidId);
            tx.update(otherDoc?.ref ?? db.collection(COLLECTIONS.bids).doc(other.bidId), {
              status: 'RETURNED',
            });
          }
        }
        const summary = `No winning answer within ${Math.min(round.maxAnswerAttempts, round.rankedBidders.length)} allowed opportunity/opportunities.`;
        tx.update(roundRef, {
          status: 'AUCTION_COMPLETED',
          outcomeSummary: summary,
          attemptStartedAt: null,
          attemptDeadlineAt: null,
          updatedAt: nowIso,
        });

        updatedRound.status = 'AUCTION_COMPLETED';
        updatedRound.outcomeSummary = summary;
        updatedRound.attemptStartedAt = null;
        updatedRound.attemptDeadlineAt = null;

        logEventActivityInTx(db, tx, event.id, actorUserId, actorRole, 'ROUND_NO_WINNER', summary);
      }
    }

    return { rejectedLate, round: updatedRound };
  });

  if (txOutcome.rejectedLate) {
    throw new DeadlineExpiredError('Answer deadline expired; round automatically timed out.');
  }

  return txOutcome.round;
}

export async function processExpiredBiddingDeadline(
  db: FirestoreDb,
  event: EventRecord,
  roundId?: string,
): Promise<{ processed: boolean; round: AuctionRound | null }> {
  if (
    event.status === 'COMPLETED' ||
    event.status === 'CANCELLED' ||
    event.status === 'PAUSED' ||
    event.restartingAt ||
    event.offlineModeActive
  ) {
    return { processed: false, round: null };
  }

  let candidate: AuctionRound | null = null;
  if (roundId) {
    const snap = await db.collection(COLLECTIONS.auctionRounds).doc(roundId).get();
    const d = snap.data();
    if (snap.exists && d && d.eventId === event.id && d.status === 'BIDDING_OPEN') {
      candidate = mapRoundDoc(d, snap.id);
    }
  } else {
    const snap = await db
      .collection(COLLECTIONS.auctionRounds)
      .where('eventId', '==', event.id)
      .get();
    const sorted = snap.docs
      .filter((d) => d.data()?.status === 'BIDDING_OPEN')
      .map((d) => mapRoundDoc(d.data()!, d.id))
      .sort((a, b) => b.roundNumber - a.roundNumber);
    candidate = sorted[0] ?? null;
  }

  if (!candidate || !candidate.biddingDeadlineAt) {
    return { processed: false, round: null };
  }

  if (Date.now() <= new Date(candidate.biddingDeadlineAt).getTime()) {
    return { processed: false, round: null };
  }

  try {
    const updated = await lockRoundBids(
      db,
      event,
      candidate.id,
      event.ownerUserId,
      'SYSTEM_TIMER',
      true,
    );
    return { processed: true, round: updated };
  } catch {
    return { processed: false, round: null };
  }
}

export async function processExpiredAnswerDeadline(
  db: FirestoreDb,
  event: EventRecord,
  roundId?: string,
): Promise<{ processed: boolean; round: AuctionRound | null }> {
  if (
    event.status === 'COMPLETED' ||
    event.status === 'CANCELLED' ||
    event.status === 'PAUSED' ||
    event.restartingAt ||
    event.offlineModeActive
  ) {
    return { processed: false, round: null };
  }

  let candidate: AuctionRound | null = null;
  if (roundId) {
    const snap = await db.collection(COLLECTIONS.auctionRounds).doc(roundId).get();
    const d = snap.data();
    if (
      snap.exists &&
      d &&
      d.eventId === event.id &&
      (d.status === 'FIRST_BIDDER_ANSWERING' || d.status === 'SECOND_BIDDER_ANSWERING')
    ) {
      candidate = mapRoundDoc(d, snap.id);
    }
  } else {
    const snap = await db
      .collection(COLLECTIONS.auctionRounds)
      .where('eventId', '==', event.id)
      .get();
    const sorted = snap.docs
      .filter((d) => {
        const st = d.data()?.status;
        return st === 'FIRST_BIDDER_ANSWERING' || st === 'SECOND_BIDDER_ANSWERING';
      })
      .map((d) => mapRoundDoc(d.data()!, d.id))
      .sort((a, b) => b.roundNumber - a.roundNumber);
    candidate = sorted[0] ?? null;
  }

  if (!candidate || !candidate.attemptDeadlineAt) {
    return { processed: false, round: null };
  }

  if (Date.now() <= new Date(candidate.attemptDeadlineAt).getTime()) {
    return { processed: false, round: null };
  }

  try {
    const updated = await submitRoundAnswer(db, {
      event,
      roundId: candidate.id,
      actorUserId: event.ownerUserId,
      actorRole: 'SYSTEM_TIMER',
      timedOut: true,
    });
    return { processed: true, round: updated };
  } catch {
    return { processed: false, round: null };
  }
}

function computeRoundPauseFields(round: AuctionRound, nowMs: number, nowIso: string) {
  const activeDeadline = round.biddingDeadlineAt ?? round.attemptDeadlineAt;
  const remainingMs = activeDeadline
    ? Math.max(0, new Date(activeDeadline).getTime() - nowMs)
    : null;
  return {
    remainingMs,
    patch: {
      status: 'PAUSED' as const,
      pausedFromStatus: round.status,
      remainingMsOnPause: remainingMs,
      biddingStartedAt: null,
      biddingDeadlineAt: null,
      attemptStartedAt: null,
      attemptDeadlineAt: null,
      updatedAt: nowIso,
    },
  };
}

function computeRoundResumeFields(round: AuctionRound, nowMs: number, nowIso: string) {
  const restoredStatus = round.pausedFromStatus!;
  let nextBiddingStartedAt: string | null = null;
  let nextBiddingDeadlineAt: string | null = null;
  let nextStartedAt: string | null = null;
  let nextDeadlineAt: string | null = null;

  if (restoredStatus === 'BIDDING_OPEN') {
    const remainingMs =
      round.remainingMsOnPause !== null && round.remainingMsOnPause !== undefined
        ? Math.max(0, round.remainingMsOnPause)
        : (round.biddingTimeSeconds ?? 45) * 1000;
    nextBiddingStartedAt = nowIso;
    nextBiddingDeadlineAt = new Date(nowMs + remainingMs).toISOString();
  } else if (
    restoredStatus === 'FIRST_BIDDER_ANSWERING' ||
    restoredStatus === 'SECOND_BIDDER_ANSWERING'
  ) {
    const remainingMs =
      round.remainingMsOnPause !== null && round.remainingMsOnPause !== undefined
        ? Math.max(0, round.remainingMsOnPause)
        : round.answerTimeSeconds * 1000;
    nextStartedAt = nowIso;
    nextDeadlineAt = new Date(nowMs + remainingMs).toISOString();
  }

  return {
    restoredStatus,
    patch: {
      status: restoredStatus,
      pausedFromStatus: null,
      remainingMsOnPause: null,
      biddingStartedAt: nextBiddingStartedAt,
      biddingDeadlineAt: nextBiddingDeadlineAt,
      attemptStartedAt: nextStartedAt,
      attemptDeadlineAt: nextDeadlineAt,
      updatedAt: nowIso,
    },
  };
}

export async function pauseLiveEvent(
  db: FirestoreDb,
  params: {
    event: EventRecord;
    actorUserId: string;
    actorRole: string;
  },
): Promise<{ eventStatus: 'PAUSED'; round: AuctionRound | null }> {
  const { event, actorUserId, actorRole } = params;
  assertEventAllowsAuctionOps(event);

  return db.runTransaction(async (tx) => {
    const eventRef = db.collection(COLLECTIONS.events).doc(event.id);
    const [eventSnap, roundsSnap] = await Promise.all([
      tx.get(eventRef),
      tx.get(db.collection(COLLECTIONS.auctionRounds).where('eventId', '==', event.id)),
    ]);

    const liveEventData = eventSnap.data();
    if (!eventSnap.exists || !liveEventData) {
      throw new Error('Event not found.');
    }
    if (liveEventData.status === 'COMPLETED' || liveEventData.status === 'CANCELLED') {
      throw new Error(`Event is ${liveEventData.status}; cannot pause.`);
    }
    if (liveEventData.restartingAt) {
      throw new Error('Event restart is in progress; please wait.');
    }
    if (liveEventData.status === 'PAUSED') {
      throw new Error('Auction is already paused.');
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const activeDoc = roundsSnap.docs
      .filter((d) => {
        const st = String(d.data()?.status ?? '');
        return st !== 'ROUND_COMPLETED' && st !== 'AUCTION_COMPLETED' && st !== 'PAUSED';
      })
      .sort((a, b) => Number(b.data()?.roundNumber ?? 0) - Number(a.data()?.roundNumber ?? 0))[0];

    let pausedRound: AuctionRound | null = null;
    let remainingSecNote = '';
    if (activeDoc?.data()) {
      const round = mapRoundDoc(activeDoc.data()!, activeDoc.id);
      const { remainingMs, patch } = computeRoundPauseFields(round, nowMs, nowIso);
      tx.update(activeDoc.ref, patch);
      pausedRound = { ...round, ...patch };
      if (remainingMs !== null) {
        remainingSecNote = ` (${Math.ceil(remainingMs / 1000)}s timer frozen)`;
      }
    }

    tx.update(eventRef, {
      status: 'PAUSED',
      pausedFromStatus: String(liveEventData.status ?? 'LIVE'),
      pausedAt: nowIso,
      pausedByUserId: actorUserId,
      updatedAt: nowIso,
    });

    logEventActivityInTx(
      db,
      tx,
      event.id,
      actorUserId,
      actorRole,
      'EVENT_PAUSED',
      `Auction paused by organizer${pausedRound ? ` during Round #${pausedRound.roundNumber}` : ''}${remainingSecNote}.`,
    );

    return { eventStatus: 'PAUSED', round: pausedRound };
  });
}

export async function resumeLiveEvent(
  db: FirestoreDb,
  params: {
    event: EventRecord;
    actorUserId: string;
    actorRole: string;
  },
): Promise<{ eventStatus: EventStatus; round: AuctionRound | null }> {
  const { event, actorUserId, actorRole } = params;
  assertEventAllowsAuctionOps(event, { allowWhenPaused: true });
  if (event.offlineModeActive) {
    throw new Error('Exit Manual Offline Mode before resuming the live auction.');
  }

  return db.runTransaction(async (tx) => {
    const eventRef = db.collection(COLLECTIONS.events).doc(event.id);
    const [eventSnap, roundsSnap] = await Promise.all([
      tx.get(eventRef),
      tx.get(db.collection(COLLECTIONS.auctionRounds).where('eventId', '==', event.id)),
    ]);

    const liveEventData = eventSnap.data();
    if (!eventSnap.exists || !liveEventData) {
      throw new Error('Event not found.');
    }
    if (liveEventData.restartingAt) {
      throw new Error('Event restart is in progress; please wait.');
    }

    const pausedRoundDoc = roundsSnap.docs
      .filter((d) => String(d.data()?.status ?? '') === 'PAUSED')
      .sort((a, b) => Number(b.data()?.roundNumber ?? 0) - Number(a.data()?.roundNumber ?? 0))[0];

    if (liveEventData.status !== 'PAUSED' && !pausedRoundDoc) {
      throw new Error('Auction is not currently paused.');
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    let resumedRound: AuctionRound | null = null;
    if (pausedRoundDoc?.data()) {
      const round = mapRoundDoc(pausedRoundDoc.data()!, pausedRoundDoc.id);
      if (round.pausedFromStatus) {
        const { patch } = computeRoundResumeFields(round, nowMs, nowIso);
        tx.update(pausedRoundDoc.ref, patch);
        resumedRound = { ...round, ...patch };
      }
    }

    const savedEventStatus = String(liveEventData.pausedFromStatus ?? 'LIVE');
    const restoredEventStatus = (
      savedEventStatus && savedEventStatus !== 'PAUSED' ? savedEventStatus : 'LIVE'
    ) as EventStatus;

    tx.update(eventRef, {
      status: restoredEventStatus,
      pausedFromStatus: null,
      pausedAt: null,
      pausedByUserId: null,
      updatedAt: nowIso,
    });

    logEventActivityInTx(
      db,
      tx,
      event.id,
      actorUserId,
      actorRole,
      'EVENT_RESUMED',
      `Auction resumed by organizer to ${restoredEventStatus}${resumedRound ? ` (Round #${resumedRound.roundNumber} -> ${resumedRound.status})` : ''}.`,
    );

    return { eventStatus: restoredEventStatus, round: resumedRound };
  });
}

export async function pauseAuctionRound(
  db: FirestoreDb,
  event: EventRecord,
  roundId: string,
  actorUserId: string,
  actorRole: string,
): Promise<AuctionRound> {
  assertEventAllowsAuctionOps(event);

  return db.runTransaction(async (tx) => {
    const eventRef = db.collection(COLLECTIONS.events).doc(event.id);
    const roundRef = db.collection(COLLECTIONS.auctionRounds).doc(roundId);
    const [eventSnap, roundSnap] = await Promise.all([tx.get(eventRef), tx.get(roundRef)]);
    const liveEventData = eventSnap.data();
    const roundData = roundSnap.data();
    if (!eventSnap.exists || !liveEventData) {
      throw new Error('Event not found.');
    }
    if (!roundSnap.exists || !roundData || roundData.eventId !== event.id) {
      throw new Error('Round not found.');
    }

    const round = mapRoundDoc(roundData, roundId);
    if (round.status === 'ROUND_COMPLETED' || round.status === 'AUCTION_COMPLETED') {
      throw new Error('Completed rounds cannot be paused.');
    }
    if (round.status === 'PAUSED') {
      throw new Error('Round is already paused.');
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const { remainingMs, patch } = computeRoundPauseFields(round, nowMs, nowIso);

    tx.update(roundRef, patch);
    if (liveEventData.status !== 'PAUSED') {
      tx.update(eventRef, {
        status: 'PAUSED',
        pausedFromStatus: String(liveEventData.status ?? 'LIVE'),
        pausedAt: nowIso,
        pausedByUserId: actorUserId,
        updatedAt: nowIso,
      });
    }

    logEventActivityInTx(
      db,
      tx,
      event.id,
      actorUserId,
      actorRole,
      'ROUND_PAUSED',
      `Round #${round.roundNumber} paused (saved state: ${round.status}${
        remainingMs !== null ? `, ${Math.ceil(remainingMs / 1000)}s remaining` : ''
      }).`,
    );

    return { ...round, ...patch };
  });
}

export async function resumeAuctionRound(
  db: FirestoreDb,
  event: EventRecord,
  roundId: string,
  actorUserId: string,
  actorRole: string,
): Promise<AuctionRound> {
  assertEventAllowsAuctionOps(event, { allowWhenPaused: true });
  if (event.offlineModeActive) {
    throw new Error('Exit Manual Offline Mode before resuming the online round.');
  }

  return db.runTransaction(async (tx) => {
    const eventRef = db.collection(COLLECTIONS.events).doc(event.id);
    const roundRef = db.collection(COLLECTIONS.auctionRounds).doc(roundId);
    const [eventSnap, roundSnap] = await Promise.all([tx.get(eventRef), tx.get(roundRef)]);
    const liveEventData = eventSnap.data();
    const roundData = roundSnap.data();
    if (!eventSnap.exists || !liveEventData) {
      throw new Error('Event not found.');
    }
    if (!roundSnap.exists || !roundData || roundData.eventId !== event.id) {
      throw new Error('Round not found.');
    }

    const round = mapRoundDoc(roundData, roundId);
    if (round.status !== 'PAUSED' || !round.pausedFromStatus) {
      throw new Error('Round is not paused or has no saved state to resume.');
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const { restoredStatus, patch } = computeRoundResumeFields(round, nowMs, nowIso);

    tx.update(roundRef, patch);
    if (liveEventData.status === 'PAUSED') {
      const savedEventStatus = String(liveEventData.pausedFromStatus ?? 'LIVE');
      tx.update(eventRef, {
        status: savedEventStatus && savedEventStatus !== 'PAUSED' ? savedEventStatus : 'LIVE',
        pausedFromStatus: null,
        pausedAt: null,
        pausedByUserId: null,
        updatedAt: nowIso,
      });
    }

    logEventActivityInTx(
      db,
      tx,
      event.id,
      actorUserId,
      actorRole,
      'ROUND_RESUMED',
      `Round #${round.roundNumber} resumed to ${restoredStatus}.`,
    );

    return { ...round, ...patch };
  });
}

export async function restartEvent(
  db: FirestoreDb,
  params: {
    event: EventRecord;
    idempotencyKey?: string;
    actorUserId: string;
    actorRole: string;
  },
) {
  const { event, idempotencyKey, actorUserId, actorRole } = params;
  if (event.status === 'CANCELLED') {
    throw new Error('Cancelled events cannot be restarted.');
  }

  const cleanIdemKey = idempotencyKey?.trim() || `restart-${crypto.randomUUID()}`;
  const eventRef = db.collection(COLLECTIONS.events).doc(event.id);
  const restartLockRef = db
    .collection(COLLECTIONS.uniqueLocks)
    .doc(`restart_${encodeLockPart(`${event.id}_${cleanIdemKey}`)}`);

  const lockOutcome = await db.runTransaction(async (tx) => {
    const [evSnap, lockSnap] = await Promise.all([tx.get(eventRef), tx.get(restartLockRef)]);
    if (!evSnap.exists || !evSnap.data()) {
      throw new Error('Event not found.');
    }
    const evData = evSnap.data()!;
    if (lockSnap.exists) {
      return { duplicate: true as const, archivedRunId: String(lockSnap.data()?.archivedRunId ?? '') };
    }
    if (evData.restartingAt) {
      const lockAgeMs = Date.now() - new Date(String(evData.restartingAt)).getTime();
      if (Number.isFinite(lockAgeMs) && lockAgeMs < 30_000) {
        throw new Error('Event restart is already in progress.');
      }
    }

    const nowIso = new Date().toISOString();
    const currentRunNumber = Number(evData.runNumber ?? 1);
    const archivedRunId = `arch_${crypto.randomUUID()}`;

    tx.update(eventRef, { restartingAt: nowIso, updatedAt: nowIso });
    tx.set(restartLockRef, {
      eventId: event.id,
      archivedRunId,
      runNumber: currentRunNumber,
      actorUserId,
      createdAt: nowIso,
    });

    return {
      duplicate: false as const,
      archivedRunId,
      previousRunNumber: currentRunNumber,
      previousEventStatus: String(evData.status ?? event.status),
      nowIso,
    };
  });

  if (lockOutcome.duplicate) {
    return lockOutcome;
  }

  const { archivedRunId, previousRunNumber, previousEventStatus, nowIso } = lockOutcome;

  try {
    const [
      roundsSnap,
      bidsSnap,
      txSnap,
      snapsSnap,
      recoverySnap,
      offlineSnap,
      questionsSnap,
      teamsSnap,
    ] = await Promise.all([
      db.collection(COLLECTIONS.auctionRounds).where('eventId', '==', event.id).get(),
      db.collection(COLLECTIONS.bids).where('eventId', '==', event.id).get(),
      db.collection(COLLECTIONS.transactions).where('eventId', '==', event.id).get(),
      db.collection(COLLECTIONS.leaderboardSnapshots).where('eventId', '==', event.id).get(),
      db.collection(COLLECTIONS.recoverySessions).where('eventId', '==', event.id).get(),
      db.collection(COLLECTIONS.offlineReconciliations).where('eventId', '==', event.id).get(),
      db.collection(COLLECTIONS.questions).where('eventId', '==', event.id).get(),
      db.collection(COLLECTIONS.teams).where('eventId', '==', event.id).get(),
    ]);

    const finalStandings = teamsSnap.docs
      .map((d) => {
        const t = d.data()!;
        return {
          teamId: d.id,
          teamName: String(t.name ?? ''),
          balance: Number(t.balance ?? 0),
          correctAnswers: Number(t.correctAnswers ?? 0),
          incorrectAnswers: Number(t.incorrectAnswers ?? 0),
          recoveryUsed: Number(t.recoveryUsed ?? 0),
        };
      })
      .sort((a, b) => b.balance - a.balance);

    // 1. Persist immutable historical archive BEFORE clearing runtime state
    const archiveDoc: Record<string, unknown> = {
      id: archivedRunId,
      eventId: event.id,
      runNumber: previousRunNumber,
      archivedAt: nowIso,
      archivedByUserId: actorUserId,
      previousEventStatus,
      roundsCount: roundsSnap.size,
      bidsCount: bidsSnap.size,
      transactionsCount: txSnap.size,
      finalStandings,
      rounds: roundsSnap.docs.map((d) => ({ id: d.id, ...(d.data() ?? {}) })),
      bids: bidsSnap.docs.map((d) => ({ id: d.id, ...(d.data() ?? {}) })),
      transactions: txSnap.docs.map((d) => ({ id: d.id, ...(d.data() ?? {}) })),
      leaderboardSnapshots: snapsSnap.docs.map((d) => ({ id: d.id, ...(d.data() ?? {}) })),
      recoverySessions: recoverySnap.docs.map((d) => ({ id: d.id, ...(d.data() ?? {}) })),
      offlineReconciliations: offlineSnap.docs.map((d) => ({ id: d.id, ...(d.data() ?? {}) })),
    };

    await db.collection(COLLECTIONS.eventRunArchives).doc(archivedRunId).set(archiveDoc);

    // 2. Atomically/safely clear active runtime state, reset questions & team starting credits
    const ops: Array<
      | { kind: 'set'; ref: FirestoreDocRef; data: Record<string, unknown> }
      | { kind: 'update'; ref: FirestoreDocRef; data: Record<string, unknown> }
      | { kind: 'delete'; ref: FirestoreDocRef }
    > = [];

    for (const snap of [roundsSnap, bidsSnap, txSnap, snapsSnap, recoverySnap, offlineSnap]) {
      for (const d of snap.docs) {
        ops.push({ kind: 'delete', ref: d.ref });
      }
    }

    for (const qDoc of questionsSnap.docs) {
      ops.push({
        kind: 'update',
        ref: qDoc.ref,
        data: {
          usedInRoundId: null,
          skippedAt: null,
          skippedInStage: null,
        },
      });
    }

    const startingCredits = Number(event.config.startingCredits ?? 0);
    for (const tDoc of teamsSnap.docs) {
      ops.push({
        kind: 'update',
        ref: tDoc.ref,
        data: {
          balance: startingCredits,
          correctAnswers: 0,
          incorrectAnswers: 0,
          recoveryUsed: 0,
          updatedAt: nowIso,
        },
      });
    }

    const nextRunNumber = previousRunNumber + 1;
    ops.push({
      kind: 'update',
      ref: eventRef,
      data: {
        status: 'REGISTRATION_OPEN',
        activeStageRound: 1,
        offlineModeActive: false,
        pausedFromStatus: null,
        pausedAt: null,
        pausedByUserId: null,
        restartingAt: null,
        lastRestartedAt: nowIso,
        runNumber: nextRunNumber,
        updatedAt: nowIso,
      },
    });

    const actId = `act_${crypto.randomUUID()}`;
    ops.push({
      kind: 'set',
      ref: db.collection(COLLECTIONS.eventActivities).doc(actId),
      data: {
        id: actId,
        eventId: event.id,
        actorUserId,
        actorRole,
        type: 'EVENT_RESTARTED',
        message: `Event restarted cleanly by organizer (Run #${previousRunNumber} archived: ${roundsSnap.size} round(s), ${bidsSnap.size} bid(s), ${txSnap.size} transaction(s); all teams reset to ${startingCredits.toLocaleString()} cr).`,
        metadata: {
          archivedRunId,
          previousRunNumber,
          nextRunNumber,
        },
        createdAt: nowIso,
      },
    });

    await commitChunkedBatch(db, ops);

    return {
      duplicate: false as const,
      eventId: event.id,
      archivedRunId,
      previousRunNumber,
      runNumber: nextRunNumber,
      archivedCounts: {
        rounds: roundsSnap.size,
        bids: bidsSnap.size,
        transactions: txSnap.size,
      },
    };
  } catch (err) {
    await eventRef.update({ restartingAt: null }).catch(() => {});
    throw err;
  }
}

export async function deleteEventTeam(
  db: FirestoreDb,
  params: {
    event: EventRecord;
    teamId: string;
    actorUserId: string;
    actorRole: string;
    mediaStorage?: MediaStorageBackend;
  },
) {
  const { event, teamId, actorUserId, actorRole, mediaStorage } = params;

  const txResult = await db.runTransaction(async (tx) => {
    const eventRef = db.collection(COLLECTIONS.events).doc(event.id);
    const teamRef = db.collection(COLLECTIONS.teams).doc(teamId);

    // 1. Read all team-scoped & event-state collections up front (strict Firestore read-before-write)
    const [
      evSnap,
      teamSnap,
      teamsSnap,
      roundsSnap,
      membersSnap,
      bidsSnap,
      txSnap,
      recoverySnap,
      invitesSnap,
      mediaSnap,
    ] = await Promise.all([
      tx.get(eventRef),
      tx.get(teamRef),
      tx.get(db.collection(COLLECTIONS.teams).where('eventId', '==', event.id)),
      tx.get(db.collection(COLLECTIONS.auctionRounds).where('eventId', '==', event.id)),
      tx.get(db.collection(COLLECTIONS.teamMembers).where('teamId', '==', teamId)),
      tx.get(db.collection(COLLECTIONS.bids).where('teamId', '==', teamId)),
      tx.get(db.collection(COLLECTIONS.transactions).where('teamId', '==', teamId)),
      tx.get(db.collection(COLLECTIONS.recoverySessions).where('teamId', '==', teamId)),
      tx.get(db.collection(COLLECTIONS.invitations).where('teamId', '==', teamId)),
      tx.get(db.collection(COLLECTIONS.mediaAssets).where('teamId', '==', teamId)),
    ]);

    const liveEventData = evSnap.data();
    if (!evSnap.exists || !liveEventData) {
      throw new Error('Event not found.');
    }
    if (liveEventData.restartingAt) {
      throw new TeamDeletionBlockedError('Event restart is currently in progress; please wait.');
    }

    const teamData = teamSnap.data();
    if (!teamSnap.exists || !teamData || teamData.eventId !== event.id) {
      return { found: false as const };
    }

    const teamName = String(teamData.name ?? '');
    const teamNameLower = String(teamData.nameLower ?? teamName.trim().toLowerCase());
    const nameLockRef = db
      .collection(COLLECTIONS.uniqueLocks)
      .doc(`team_name_${event.id}_${encodeLockPart(teamNameLower)}`);

    const memberUserIds = Array.from(
      new Set(
        membersSnap.docs
          .filter((d) => d.data()?.eventId === event.id)
          .map((d) => String(d.data()?.userId ?? ''))
          .filter(Boolean),
      ),
    );
    const emRefs = memberUserIds.map((uid) =>
      db.collection(COLLECTIONS.eventMembers).doc(`${event.id}_${uid}`),
    );

    const txIdemLockRefs = txSnap.docs
      .filter((d) => d.data()?.eventId === event.id && typeof d.data()?.idempotencyKey === 'string')
      .map((d) =>
        db
          .collection(COLLECTIONS.uniqueLocks)
          .doc(`tx_idem_${encodeLockPart(String(d.data()!.idempotencyKey))}`),
      );

    // Collect URL-referenced media assets tied to logoUrl/avatarUrl in case teamId wasn't indexed on doc
    const urlMediaRefs: FirestoreDocRef[] = [];
    const seenMediaIds = new Set(mediaSnap.docs.map((d) => d.id));
    for (const rawUrl of [teamData.logoUrl, teamData.avatarUrl]) {
      if (typeof rawUrl === 'string' && rawUrl.startsWith('/api/media/')) {
        const medId = rawUrl.slice('/api/media/'.length).split('?')[0];
        if (medId && !seenMediaIds.has(medId)) {
          seenMediaIds.add(medId);
          urlMediaRefs.push(db.collection(COLLECTIONS.mediaAssets).doc(medId));
        }
      }
    }

    const [nameLockSnap, emSnaps, txLockSnaps, urlMediaSnaps] = await Promise.all([
      tx.get(nameLockRef),
      Promise.all(emRefs.map((ref) => tx.get(ref))),
      Promise.all(txIdemLockRefs.map((ref) => tx.get(ref))),
      Promise.all(urlMediaRefs.map((ref) => tx.get(ref))),
    ]);

    // 2. Live Auction Safety Enforcement
    const unfinishedRounds = roundsSnap.docs
      .map((d) => ({ ref: d.ref, data: d.data()! }))
      .filter((r) => String(r.data.status ?? '') !== 'ROUND_COMPLETED');

    if (liveEventData.status === 'LIVE' && unfinishedRounds.length > 0) {
      throw new TeamDeletionBlockedError(
        'Cannot delete a team while a live auction round is active. Pause the auction or complete the current turn first.',
      );
    }

    const eventBidsForTeam = bidsSnap.docs.filter((d) => d.data()?.eventId === event.id);
    const unfinishedRoundIds = new Set(unfinishedRounds.map((r) => r.ref.id));

    for (const r of unfinishedRounds) {
      const ranked = Array.isArray(r.data.rankedBidders)
        ? (r.data.rankedBidders as Array<Record<string, unknown>>)
        : [];
      const isInRanked = ranked.some((rb) => rb.teamId === teamId);
      const isWinner = r.data.winningTeamId === teamId;
      const hasBidInRound = eventBidsForTeam.some(
        (b) => String(b.data()?.roundId ?? '') === r.ref.id,
      );
      if (isInRanked || isWinner || hasBidInRound) {
        throw new TeamDeletionBlockedError(
          `Cannot delete "${teamName}" because it has active participation in Round #${String(
            r.data.roundNumber ?? '',
          )}. Complete or end the current round turn first.`,
        );
      }
    }

    const pendingRecovery = recoverySnap.docs.find(
      (d) => d.data()?.eventId === event.id && d.data()?.status === 'PENDING_ANSWER',
    );
    if (pendingRecovery) {
      throw new TeamDeletionBlockedError(
        `Cannot delete "${teamName}" while a recovery question session is active.`,
      );
    }

    // 3. Atomic Deletes & Consistent History Cleanup
    tx.delete(teamRef);
    if (nameLockSnap.exists) {
      tx.delete(nameLockRef);
    }

    for (const mDoc of membersSnap.docs) {
      if (mDoc.data()?.eventId === event.id || mDoc.data()?.teamId === teamId) {
        tx.delete(mDoc.ref);
      }
    }

    for (const emSnap of emSnaps) {
      if (!emSnap.exists || !emSnap.data()) continue;
      const emRole = String(emSnap.data()!.role ?? '');
      if (emRole === 'TEAM_LEAD' || emRole === 'TEAM_MEMBER') {
        tx.delete(emSnap.ref);
      }
    }

    for (const bDoc of eventBidsForTeam) {
      tx.delete(bDoc.ref);
    }

    const eventTxForTeam = txSnap.docs.filter((d) => d.data()?.eventId === event.id);
    for (const tDoc of eventTxForTeam) {
      tx.delete(tDoc.ref);
    }

    for (const lockSnap of txLockSnaps) {
      if (lockSnap.exists) {
        tx.delete(lockSnap.ref);
      }
    }

    const eventRecoveryDocs = recoverySnap.docs.filter((d) => d.data()?.eventId === event.id);
    for (const recDoc of eventRecoveryDocs) {
      tx.delete(recDoc.ref);
    }

    const eventInviteDocs = invitesSnap.docs.filter((d) => d.data()?.eventId === event.id);
    for (const invDoc of eventInviteDocs) {
      tx.delete(invDoc.ref);
    }

    const storageObjectsToDelete: Array<{ storagePath: string; storageKey: string; provider?: string }> = [];
    for (const medDoc of [...mediaSnap.docs, ...urlMediaSnaps]) {
      if (!medDoc.exists || !medDoc.data()) continue;
      const md = medDoc.data()!;
      if (md.eventId && md.eventId !== event.id) continue;
      if (md.kind === 'TEAM_LOGO' || md.kind === 'TEAM_AVATAR' || md.teamId === teamId) {
        storageObjectsToDelete.push({
          storagePath: String(md.storagePath ?? md.storageKey ?? ''),
          storageKey: String(md.storageKey ?? ''),
          provider: md.storageProvider as string | undefined,
        });
        tx.delete(medDoc.ref);
      }
    }

    // Scrub deleted team from completed rounds' rankedBidders/winningTeamId while leaving all other teams intact
    const nowIso = new Date().toISOString();
    for (const rDoc of roundsSnap.docs) {
      const rData = rDoc.data();
      if (!rData || String(rData.status ?? '') !== 'ROUND_COMPLETED') continue;
      const ranked = Array.isArray(rData.rankedBidders)
        ? (rData.rankedBidders as Array<Record<string, unknown>>)
        : [];
      const hadInRanked = ranked.some((rb) => rb.teamId === teamId);
      const wasWinner = rData.winningTeamId === teamId;
      if (hadInRanked || wasWinner) {
        const filteredRanked = ranked.filter((rb) => rb.teamId !== teamId);
        tx.update(rDoc.ref, {
          rankedBidders: filteredRanked,
          winningTeamId: wasWinner ? null : (rData.winningTeamId ?? null),
          updatedAt: nowIso,
        });
      }
    }

    // Update leaderboard snapshot with remaining teams only
    const remainingRankings = teamsSnap.docs
      .filter((d) => d.id !== teamId && d.data())
      .map((d) => {
        const t = d.data()!;
        return {
          teamId: d.id,
          teamName: String(t.name ?? ''),
          balance: Number(t.balance ?? 0),
          correctAnswers: Number(t.correctAnswers ?? 0),
          incorrectAnswers: Number(t.incorrectAnswers ?? 0),
          createdAt: String(t.createdAt ?? ''),
        };
      })
      .sort((a, b) => {
        if (b.balance !== a.balance) return b.balance - a.balance;
        if (b.correctAnswers !== a.correctAnswers) return b.correctAnswers - a.correctAnswers;
        return a.createdAt.localeCompare(b.createdAt);
      })
      .map(({ createdAt: _c, ...rest }) => rest);

    const snapId = `snap_${crypto.randomUUID()}`;
    tx.set(db.collection(COLLECTIONS.leaderboardSnapshots).doc(snapId), {
      id: snapId,
      eventId: event.id,
      roundId: null,
      rankings: remainingRankings,
      createdAt: nowIso,
    });

    logEventActivityInTx(
      db,
      tx,
      event.id,
      actorUserId,
      actorRole,
      'TEAM_DELETED',
      `Organizer deleted team "${teamName}" (${memberUserIds.length} member(s), ${eventBidsForTeam.length} bid(s), ${eventTxForTeam.length} ledger transaction(s) removed).`,
      { deletedTeamId: teamId, deletedTeamName: teamName },
    );

    return {
      found: true as const,
      deletedTeamId: teamId,
      teamName,
      removedCounts: {
        members: memberUserIds.length,
        bids: eventBidsForTeam.length,
        transactions: eventTxForTeam.length,
      },
      storageObjectsToDelete,
    };
  });

  if (!txResult.found) {
    return txResult;
  }

  if (mediaStorage && txResult.storageObjectsToDelete.length > 0) {
    await Promise.all(
      txResult.storageObjectsToDelete
        .filter((item) => item.provider !== 'inline_svg' && (item.storagePath || item.storageKey))
        .map((item) =>
          mediaStorage.delete(item.storagePath || item.storageKey, item.storageKey).catch(() => {}),
        ),
    );
  }

  return txResult;
}

export async function revealRoundAnswer(
  db: FirestoreDb,
  event: EventRecord,
  roundId: string,
  actorUserId: string,
  actorRole: string,
): Promise<AuctionRound> {
  assertEventAllowsAuctionOps(event);
  return db.runTransaction(async (tx) => {
    const roundRef = db.collection(COLLECTIONS.auctionRounds).doc(roundId);
    const roundSnap = await tx.get(roundRef);
    const roundData = roundSnap.data();
    if (!roundSnap.exists || !roundData || roundData.eventId !== event.id) {
      throw new Error('Round not found.');
    }

    const round = mapRoundDoc(roundData, roundId);
    if (round.status !== 'AUCTION_COMPLETED' && round.status !== 'ROUND_COMPLETED') {
      throw new Error(
        'Complete the bidding and answering opportunities before revealing the official answer.',
      );
    }

    const now = new Date().toISOString();
    tx.update(roundRef, { answerRevealed: true, updatedAt: now });

    logEventActivityInTx(
      db,
      tx,
      event.id,
      actorUserId,
      actorRole,
      'ANSWER_REVEALED',
      `Official answer and explanation revealed on projector for Turn #${round.roundNumber}.`,
    );

    return { ...round, answerRevealed: true, updatedAt: now };
  });
}

export async function completeRoundWithBonuses(
  db: FirestoreDb,
  event: EventRecord,
  roundId: string,
  actorUserId: string,
  actorRole: string,
) {
  assertEventAllowsAuctionOps(event);
  return db.runTransaction(async (tx) => {
    const roundRef = db.collection(COLLECTIONS.auctionRounds).doc(roundId);
    const [roundSnap, bidsSnap, roundTxSnap, teamsSnap] = await Promise.all([
      tx.get(roundRef),
      tx.get(db.collection(COLLECTIONS.bids).where('roundId', '==', roundId)),
      tx.get(db.collection(COLLECTIONS.transactions).where('roundId', '==', roundId)),
      tx.get(db.collection(COLLECTIONS.teams).where('eventId', '==', event.id)),
    ]);

    const roundData = roundSnap.data();
    if (!roundSnap.exists || !roundData || roundData.eventId !== event.id) {
      throw new Error('Round not found.');
    }

    const round = mapRoundDoc(roundData, roundId);
    if (round.status !== 'AUCTION_COMPLETED') {
      throw new Error('Auction must be completed before finalizing the round.');
    }

    const alreadyRewarded = new Set(
      roundTxSnap.docs
        .filter((d) => d.data()?.type === 'PARTICIPATION_BONUS')
        .map((d) => String(d.data()!.teamId ?? '')),
    );

    const bidsInRound = bidsSnap.docs.map((d) => {
      const b = d.data()!;
      return {
        teamId: String(b.teamId ?? ''),
        isPass: Boolean(b.isPass),
        amount: Number(b.amount ?? 0),
      };
    });

    const eligibleTeamIds = getEligibleBonusTeamIds({
      bidsInRound,
      alreadyRewardedTeamIds: alreadyRewarded,
      config: event.config,
    });

    const lockSnaps = await Promise.all(
      eligibleTeamIds.map((tid) =>
        tx.get(
          db
            .collection(COLLECTIONS.uniqueLocks)
            .doc(`tx_idem_${encodeLockPart(`bonus-${roundId}-${tid}`)}`),
        ),
      ),
    );

    const existingTxByIdemKey = new Map<string, string>();
    eligibleTeamIds.forEach((tid, idx) => {
      const snap = lockSnaps[idx];
      if (snap?.exists && snap.data()?.transactionId) {
        existingTxByIdemKey.set(`bonus-${roundId}-${tid}`, String(snap.data()!.transactionId));
      }
    });

    const balanceByTeam = new Map<string, number>();
    const teamRows = teamsSnap.docs.map((d) => {
      const t = d.data()!;
      const bal = Number(t.balance ?? 0);
      balanceByTeam.set(d.id, bal);
      return {
        teamId: d.id,
        teamName: String(t.name ?? ''),
        balance: bal,
        correctAnswers: Number(t.correctAnswers ?? 0),
        incorrectAnswers: Number(t.incorrectAnswers ?? 0),
        createdAt: String(t.createdAt ?? ''),
      };
    });

    const preloaded: TxPreloadedCreditState = {
      balanceByTeam,
      existingTxByIdemKey,
    };

    for (const tid of eligibleTeamIds) {
      applyTeamCreditDeltaInTx(
        db,
        tx,
        {
          eventId: event.id,
          teamId: tid,
          roundId,
          delta: event.config.participationBonus.amount,
          type: 'PARTICIPATION_BONUS',
          reason: `Round #${round.roundNumber} participation bonus (+${event.config.participationBonus.amount} cr)`,
          adminUserId: actorUserId,
          idempotencyKey: `bonus-${roundId}-${tid}`,
        },
        preloaded,
      );
    }

    const now = new Date().toISOString();
    tx.update(roundRef, {
      status: 'ROUND_COMPLETED',
      bonusesDistributed: true,
      updatedAt: now,
    });

    const rankings = teamRows
      .map((t) => ({
        teamId: t.teamId,
        teamName: t.teamName,
        balance: preloaded.balanceByTeam.get(t.teamId) ?? t.balance,
        correctAnswers: t.correctAnswers,
        incorrectAnswers: t.incorrectAnswers,
        createdAt: t.createdAt,
      }))
      .sort((a, b) => {
        if (b.balance !== a.balance) return b.balance - a.balance;
        if (b.correctAnswers !== a.correctAnswers) return b.correctAnswers - a.correctAnswers;
        return a.createdAt.localeCompare(b.createdAt);
      })
      .map(({ createdAt: _c, ...rest }) => rest);

    const snapId = `snap_${crypto.randomUUID()}`;
    tx.set(db.collection(COLLECTIONS.leaderboardSnapshots).doc(snapId), {
      id: snapId,
      eventId: event.id,
      roundId,
      rankings,
      createdAt: now,
    });

    logEventActivityInTx(
      db,
      tx,
      event.id,
      actorUserId,
      actorRole,
      'ROUND_COMPLETED',
      `Round #${round.roundNumber} completed. Participation bonus awarded to ${eligibleTeamIds.length} team(s).`,
    );

    return {
      round: {
        ...round,
        status: 'ROUND_COMPLETED' as const,
        bonusesDistributed: true,
        updatedAt: now,
      },
      bonusAwardedCount: eligibleTeamIds.length,
    };
  });
}

export async function skipQuestionInRound(
  db: FirestoreDb,
  params: {
    event: EventRecord;
    questionId: string;
    unskip?: boolean;
    stageRound?: number;
    actorUserId: string;
    actorRole: string;
  },
) {
  const { event, questionId, unskip = false, stageRound, actorUserId, actorRole } = params;
  assertEventAllowsAuctionOps(event);
  return db.runTransaction(async (tx) => {
    const qRef = db.collection(COLLECTIONS.questions).doc(questionId);
    const qSnap = await tx.get(qRef);
    const q = qSnap.data();
    if (!qSnap.exists || !q || q.eventId !== event.id) {
      throw new Error('Question not found in this event.');
    }
    if (q.isRecoveryPool) {
      throw new Error('Recovery pool questions cannot be skipped here.');
    }
    if (q.usedInRoundId) {
      throw new Error('Completed auction questions cannot be marked skipped.');
    }

    const now = new Date().toISOString();
    const effectiveStage = stageRound ?? event.activeStageRound ?? 1;
    if (unskip) {
      tx.update(qRef, { skippedAt: null, skippedInStage: null });
      logEventActivityInTx(
        db,
        tx,
        event.id,
        actorUserId,
        actorRole,
        'QUESTION_RESTORED',
        `Restored previously skipped question (${q.category} • ${q.difficulty}) to available pool.`,
      );
    } else {
      tx.update(qRef, { skippedAt: now, skippedInStage: effectiveStage });
      logEventActivityInTx(
        db,
        tx,
        event.id,
        actorUserId,
        actorRole,
        'QUESTION_SKIPPED',
        `Organizer skipped question in ${q.category} • ${q.difficulty} (without auto-advancing round).`,
      );
    }

    return { ok: true, questionId, skipped: !unskip };
  });
}

export async function changeEventStageRound(
  db: FirestoreDb,
  params: {
    event: EventRecord;
    targetStageRound: number;
    skipRemaining?: boolean;
    actorUserId: string;
    actorRole: string;
  },
) {
  const { event, targetStageRound, skipRemaining = false, actorUserId, actorRole } = params;
  assertEventAllowsAuctionOps(event);

  if (targetStageRound < 1 || targetStageRound > event.config.levels.length) {
    throw new Error(
      `Invalid round ${targetStageRound}; event has ${event.config.levels.length} round(s).`,
    );
  }

  return db.runTransaction(async (tx) => {
    const [roundsSnap, questionsSnap] = await Promise.all([
      tx.get(db.collection(COLLECTIONS.auctionRounds).where('eventId', '==', event.id)),
      skipRemaining
        ? tx.get(db.collection(COLLECTIONS.questions).where('eventId', '==', event.id))
        : Promise.resolve(null),
    ]);

    const activeTurn = roundsSnap.docs.find((d) => d.data()?.status !== 'ROUND_COMPLETED');
    if (activeTurn) {
      throw new Error('End or complete the active live question before switching rounds.');
    }

    const prevStage = event.activeStageRound ?? 1;
    const prevLevel = event.config.levels[prevStage - 1];
    const targetLevel = event.config.levels[targetStageRound - 1]!;
    const now = new Date().toISOString();

    let skippedCount = 0;
    if (skipRemaining && prevLevel && questionsSnap) {
      for (const qDoc of questionsSnap.docs) {
        const q = qDoc.data();
        if (
          q &&
          !q.isRecoveryPool &&
          !q.usedInRoundId &&
          !q.skippedAt &&
          String(q.difficulty ?? '').toUpperCase() === prevLevel.key.toUpperCase()
        ) {
          tx.update(qDoc.ref, { skippedAt: now, skippedInStage: prevStage });
          skippedCount += 1;
        }
      }
    }

    tx.update(db.collection(COLLECTIONS.events).doc(event.id), {
      activeStageRound: targetStageRound,
      updatedAt: now,
    });

    const actionWord = targetStageRound > prevStage ? 'Moved' : 'Returned';
    logEventActivityInTx(
      db,
      tx,
      event.id,
      actorUserId,
      actorRole,
      'STAGE_CHANGED',
      `${actionWord} from Round ${prevStage} (${prevLevel?.label ?? prevStage}) to Round ${targetStageRound} (${targetLevel.label})${
        skippedCount > 0 ? ` and marked ${skippedCount} remaining unused question(s) as skipped.` : '.'
      }`,
    );

    return {
      previousStageRound: prevStage,
      activeStageRound: targetStageRound,
      skippedRemainingCount: skippedCount,
    };
  });
}

export async function endActiveQuestionTurn(
  db: FirestoreDb,
  params: {
    event: EventRecord;
    roundId: string;
    actorUserId: string;
    actorRole: string;
  },
): Promise<AuctionRound> {
  const { event, roundId, actorUserId, actorRole } = params;
  assertEventAllowsAuctionOps(event);

  return db.runTransaction(async (tx) => {
    const roundRef = db.collection(COLLECTIONS.auctionRounds).doc(roundId);
    const [roundSnap, roundTxSnap] = await Promise.all([
      tx.get(roundRef),
      tx.get(db.collection(COLLECTIONS.transactions).where('roundId', '==', roundId)),
    ]);

    const roundData = roundSnap.data();
    if (!roundSnap.exists || !roundData || roundData.eventId !== event.id) {
      throw new Error('Active round turn not found.');
    }
    const round = mapRoundDoc(roundData, roundId);
    if (round.status === 'ROUND_COMPLETED') {
      throw new Error('This round turn is already completed.');
    }

    const now = new Date().toISOString();
    const txCount = roundTxSnap.size;

    if (round.questionId && txCount === 0) {
      tx.update(db.collection(COLLECTIONS.questions).doc(round.questionId), {
        usedInRoundId: null,
        skippedAt: now,
        skippedInStage: event.activeStageRound ?? 1,
      });
    }

    const summary =
      txCount > 0
        ? 'Turn ended manually by organizer (resolved transactions preserved).'
        : 'Turn ended manually by organizer (question marked skipped).';

    tx.update(roundRef, {
      status: 'ROUND_COMPLETED',
      outcomeSummary: summary,
      attemptStartedAt: null,
      attemptDeadlineAt: null,
      updatedAt: now,
    });

    logEventActivityInTx(
      db,
      tx,
      event.id,
      actorUserId,
      actorRole,
      'ROUND_ENDED_MANUALLY',
      `Auction #${round.roundNumber} ended manually by organizer.`,
    );

    return {
      ...round,
      status: 'ROUND_COMPLETED',
      outcomeSummary: summary,
      attemptStartedAt: null,
      attemptDeadlineAt: null,
      updatedAt: now,
    };
  });
}

export async function endEventFromLiveRoom(
  db: FirestoreDb,
  params: {
    event: EventRecord;
    actorUserId: string;
    actorRole: string;
  },
) {
  const { event, actorUserId, actorRole } = params;
  if (event.status === 'COMPLETED' || event.status === 'CANCELLED') {
    throw new Error(`Event is already ${event.status}.`);
  }

  return db.runTransaction(async (tx) => {
    const roundsSnap = await tx.get(
      db.collection(COLLECTIONS.auctionRounds).where('eventId', '==', event.id),
    );
    const activeTurn = roundsSnap.docs.find((d) => d.data()?.status !== 'ROUND_COMPLETED');
    if (activeTurn) {
      throw new Error('End or complete the active live question before ending the event.');
    }

    const now = new Date().toISOString();
    tx.update(db.collection(COLLECTIONS.events).doc(event.id), {
      status: 'COMPLETED',
      updatedAt: now,
    });

    logEventActivityInTx(
      db,
      tx,
      event.id,
      actorUserId,
      actorRole,
      'EVENT_ENDED',
      'Event manually ended and finalized by organizer.',
    );

    return { status: 'COMPLETED' as const };
  });
}

export interface RecoverySessionDoc {
  id: string;
  eventId: string;
  teamId: string;
  chosenTopic: string;
  chosenIndex: number;
  topics: string[];
  questionId: string | null;
  startedAt: string;
  deadlineAt: string;
  status: 'PENDING_ANSWER' | 'COMPLETED_WIN' | 'COMPLETED_LOSS' | 'EXPIRED';
  rewardAwarded: number;
  createdAt: string;
  updatedAt: string;
}

function mapRecoverySessionDoc(doc: Record<string, unknown>, idFallback?: string): RecoverySessionDoc {
  const rawTopics = doc.topics ?? doc.topics_json;
  const topics = (
    Array.isArray(rawTopics) ? rawTopics : rawTopics ? JSON.parse(String(rawTopics)) : []
  ) as string[];
  return {
    id: String(doc.id ?? idFallback ?? ''),
    eventId: String(doc.eventId ?? doc.event_id ?? ''),
    teamId: String(doc.teamId ?? doc.team_id ?? ''),
    chosenTopic: String(doc.chosenTopic ?? doc.chosen_topic ?? ''),
    chosenIndex: Number(doc.chosenIndex ?? doc.chosen_index ?? 0),
    topics,
    questionId: (doc.questionId ?? doc.question_id ?? null) as string | null,
    startedAt: String(doc.startedAt ?? doc.started_at ?? ''),
    deadlineAt: String(doc.deadlineAt ?? doc.deadline_at ?? ''),
    status: (doc.status ?? 'PENDING_ANSWER') as RecoverySessionDoc['status'],
    rewardAwarded: Number(doc.rewardAwarded ?? doc.reward_awarded ?? 0),
    createdAt: String(doc.createdAt ?? doc.created_at ?? ''),
    updatedAt: String(doc.updatedAt ?? doc.updated_at ?? ''),
  };
}

function formatPublicRecoveryQuestion(qData: Record<string, unknown> | undefined, qId: string | null) {
  if (!qData || !qId) return null;
  const rawOpts = qData.options ?? qData.options_json;
  const options = (
    Array.isArray(rawOpts) ? rawOpts : rawOpts ? JSON.parse(String(rawOpts)) : []
  ) as string[];
  const rawImgs = qData.images ?? qData.images_json;
  const images = Array.isArray(rawImgs) ? rawImgs : rawImgs ? JSON.parse(String(rawImgs)) : [];
  return {
    id: qId,
    category: String(qData.category ?? ''),
    difficulty: String(qData.difficulty ?? 'MEDIUM'),
    questionType: (qData.questionType || qData.question_type || 'MCQ') as
      | 'MCQ'
      | 'NUMERICAL'
      | 'DESCRIPTIVE',
    prompt: String(qData.prompt ?? ''),
    options,
    images,
  };
}

function applyRecoveryExpirationInTx(
  db: FirestoreDb,
  tx: FirestoreTransaction,
  event: EventRecord,
  session: RecoverySessionDoc,
  teamData: Record<string, unknown>,
  actorUserId: string,
): RecoverySessionDoc {
  if (session.status !== 'PENDING_ANSWER') return session;
  if (Date.now() <= new Date(session.deadlineAt).getTime()) return session;

  const nowIso = new Date().toISOString();
  tx.update(db.collection(COLLECTIONS.recoverySessions).doc(session.id), {
    status: 'EXPIRED',
    rewardAwarded: 0,
    updatedAt: nowIso,
  });
  const currentRecUsed = Number(teamData.recoveryUsed ?? 0);
  if (currentRecUsed === 0) {
    tx.update(db.collection(COLLECTIONS.teams).doc(session.teamId), {
      recoveryUsed: currentRecUsed + 1,
    });
  }
  logEventActivityInTx(
    db,
    tx,
    event.id,
    actorUserId,
    'SYSTEM_TIMER',
    'RECOVERY_EXPIRED',
    `${String(teamData.name ?? session.teamId)} timed out on Recovery Spin Wheel (0 credit penalty).`,
  );
  return { ...session, status: 'EXPIRED', rewardAwarded: 0, updatedAt: nowIso };
}

export async function spinRecoveryWheel(
  db: FirestoreDb,
  event: EventRecord,
  teamId: string,
  userId: string,
) {
  assertEventAllowsAuctionOps(event);

  const outcome = await db.runTransaction(async (tx) => {
    const teamRef = db.collection(COLLECTIONS.teams).doc(teamId);
    const deterministicSessionId = `${event.id}_${teamId}`;
    const recRef = db.collection(COLLECTIONS.recoverySessions).doc(deterministicSessionId);

    const [teamSnap, recSnap, legacyRecSnap, roundsSnap, questionsSnap] = await Promise.all([
      tx.get(teamRef),
      tx.get(recRef),
      tx.get(db.collection(COLLECTIONS.recoverySessions).where('eventId', '==', event.id)),
      tx.get(db.collection(COLLECTIONS.auctionRounds).where('eventId', '==', event.id)),
      tx.get(db.collection(COLLECTIONS.questions).where('eventId', '==', event.id)),
    ]);

    const teamData = teamSnap.data();
    if (!teamSnap.exists || !teamData || teamData.eventId !== event.id) {
      throw new Error('Team not found.');
    }

    const existingDoc = recSnap.exists
      ? recSnap
      : legacyRecSnap.docs.find((d) => d.data()?.teamId === teamId);
    const questionDocById = new Map(questionsSnap.docs.map((d) => [d.id, d.data()!]));

    if (existingDoc?.data()) {
      const existingSession = mapRecoverySessionDoc(existingDoc.data()!, existingDoc.id);
      const checked = applyRecoveryExpirationInTx(db, tx, event, existingSession, teamData, userId);
      if (checked.status === 'PENDING_ANSWER') {
        const remainingSeconds = Math.max(
          1,
          Math.ceil((new Date(checked.deadlineAt).getTime() - Date.now()) / 1000),
        );
        return {
          expired: false as const,
          resumed: true,
          chosenTopic: checked.chosenTopic,
          chosenIndex: checked.chosenIndex,
          topics: checked.topics,
          answerTimeSeconds: remainingSeconds,
          rewardAmount: event.config.recoveryRule.rewardAmount,
          startedAt: checked.startedAt,
          deadlineAt: checked.deadlineAt,
          question: formatPublicRecoveryQuestion(
            checked.questionId ? questionDocById.get(checked.questionId) : undefined,
            checked.questionId,
          ),
        };
      }
      if (checked.status === 'EXPIRED') {
        return { expired: true as const };
      }
      throw new Error('Team has already used its recovery spin for this event.');
    }

    const completedRound = roundsSnap.docs.find((d) => d.data()?.status === 'ROUND_COMPLETED');
    const elig = checkRecoveryEligibility({
      team: {
        balance: Number(teamData.balance ?? 0),
        recoveryUsed: Number(teamData.recoveryUsed ?? 0),
        status: (teamData.status ?? 'ACTIVE') as 'ACTIVE' | 'DISQUALIFIED',
      },
      config: event.config,
      hasCompletedRound: Boolean(completedRound),
    });
    if (!elig.eligible) {
      throw new Error(elig.reason ?? 'Team is not eligible for recovery.');
    }

    const topics = event.config.recoveryRule.topics;
    if (!topics.length) {
      throw new Error('No recovery topics configured for this event.');
    }
    const chosenIndex = crypto.randomInt(0, topics.length);
    const chosenTopic = topics[chosenIndex]!;

    const poolQuestions = questionsSnap.docs.filter(
      (d) =>
        Boolean(d.data()?.isRecoveryPool) &&
        String(d.data()?.category ?? '').toLowerCase() === chosenTopic.toLowerCase(),
    );
    const pickedQuestion =
      poolQuestions.length > 0
        ? poolQuestions[crypto.randomInt(0, poolQuestions.length)]
        : undefined;

    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const answerTimeSeconds = event.config.recoveryRule.answerTimeSeconds;
    const deadlineIso = new Date(now + answerTimeSeconds * 1000).toISOString();

    tx.set(recRef, {
      id: deterministicSessionId,
      eventId: event.id,
      teamId,
      chosenTopic,
      chosenIndex,
      topics,
      questionId: pickedQuestion?.id ?? null,
      startedAt: nowIso,
      deadlineAt: deadlineIso,
      status: 'PENDING_ANSWER',
      rewardAwarded: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    logEventActivityInTx(
      db,
      tx,
      event.id,
      userId,
      'TEAM_LEAD',
      'RECOVERY_SPIN',
      `${String(teamData.name)} spun the Recovery Wheel and landed on "${chosenTopic}".`,
    );

    return {
      expired: false as const,
      resumed: false,
      chosenTopic,
      chosenIndex,
      topics,
      answerTimeSeconds,
      rewardAmount: event.config.recoveryRule.rewardAmount,
      startedAt: nowIso,
      deadlineAt: deadlineIso,
      question: formatPublicRecoveryQuestion(pickedQuestion?.data(), pickedQuestion?.id ?? null),
    };
  });

  if (outcome.expired) {
    throw new DeadlineExpiredError('Recovery session expired before an answer was submitted.');
  }
  return outcome;
}

export async function resolveRecoveryAnswer(
  db: FirestoreDb,
  params: {
    event: EventRecord;
    teamId: string;
    questionId: string | null;
    selectedOption?: string;
    isCorrectOverride?: boolean;
    timedOut?: boolean;
    actorUserId: string;
  },
) {
  const { event, teamId, questionId, selectedOption, isCorrectOverride, timedOut, actorUserId } =
    params;
  assertEventAllowsAuctionOps(event);

  const outcome = await db.runTransaction(async (tx) => {
    const teamRef = db.collection(COLLECTIONS.teams).doc(teamId);
    const recRef = db.collection(COLLECTIONS.recoverySessions).doc(`${event.id}_${teamId}`);
    const recoveryIdem = `recovery-${event.id}-${teamId}`;
    const lockRef = db
      .collection(COLLECTIONS.uniqueLocks)
      .doc(`tx_idem_${encodeLockPart(recoveryIdem)}`);

    const [teamSnap, recSnap, legacyRecSnap, lockSnap] = await Promise.all([
      tx.get(teamRef),
      tx.get(recRef),
      tx.get(db.collection(COLLECTIONS.recoverySessions).where('eventId', '==', event.id)),
      tx.get(lockRef),
    ]);

    const teamData = teamSnap.data();
    if (!teamSnap.exists || !teamData || teamData.eventId !== event.id) {
      throw new Error('Team not found.');
    }

    const sessionDoc = recSnap.exists
      ? recSnap
      : legacyRecSnap.docs.find((d) => d.data()?.teamId === teamId);
    if (!sessionDoc?.data()) {
      throw new Error('No recovery session started for this team. Spin the wheel first.');
    }
    const session = mapRecoverySessionDoc(sessionDoc.data()!, sessionDoc.id);
    if (session.status !== 'PENDING_ANSWER') {
      throw new Error('Recovery challenge has already been completed or expired.');
    }

    const effectiveQuestionId = session.questionId ?? questionId;
    const questionSnap = effectiveQuestionId
      ? await tx.get(db.collection(COLLECTIONS.questions).doc(effectiveQuestionId))
      : null;

    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const deadlinePassed = now > new Date(session.deadlineAt).getTime();

    if (timedOut || deadlinePassed) {
      tx.update(sessionDoc.ref, {
        status: 'EXPIRED',
        rewardAwarded: 0,
        updatedAt: nowIso,
      });
      const currentRecUsed = Number(teamData.recoveryUsed ?? 0);
      if (currentRecUsed === 0) {
        tx.update(teamRef, { recoveryUsed: currentRecUsed + 1 });
      }
      logEventActivityInTx(
        db,
        tx,
        event.id,
        actorUserId,
        'TEAM_LEAD',
        'RECOVERY_EXPIRED',
        `${String(teamData.name)} timed out on the recovery challenge (0 credit penalty).`,
      );
      return {
        rejectedLate: !timedOut && deadlinePassed,
        isCorrect: false,
        rewardAwarded: 0,
      };
    }

    let isCorrect = false;
    if (typeof isCorrectOverride === 'boolean') {
      isCorrect = isCorrectOverride;
    } else if (effectiveQuestionId && selectedOption !== undefined) {
      if (!questionSnap?.exists || questionSnap.data()?.eventId !== event.id) {
        throw new Error('Recovery question not found.');
      }
      isCorrect =
        String(questionSnap.data()!.correctAnswer ?? '').trim().toLowerCase() ===
        selectedOption.trim().toLowerCase();
    } else {
      throw new Error('Please choose an answer option.');
    }

    const currentRecUsed = Number(teamData.recoveryUsed ?? 0);
    if (currentRecUsed === 0) {
      tx.update(teamRef, { recoveryUsed: currentRecUsed + 1 });
    }

    if (isCorrect) {
      const reward = event.config.recoveryRule.rewardAmount;
      const preloaded: TxPreloadedCreditState = {
        balanceByTeam: new Map([[teamId, Number(teamData.balance ?? 0)]]),
        existingTxByIdemKey:
          lockSnap.exists && lockSnap.data()?.transactionId
            ? new Map([[recoveryIdem, String(lockSnap.data()!.transactionId)]])
            : new Map(),
      };
      applyTeamCreditDeltaInTx(
        db,
        tx,
        {
          eventId: event.id,
          teamId,
          roundId: null,
          delta: reward,
          type: 'RECOVERY_REWARD',
          reason: `Recovery Spin Wheel correct answer reward (+${reward} cr)`,
          adminUserId: actorUserId,
          idempotencyKey: recoveryIdem,
        },
        preloaded,
      );
      tx.update(sessionDoc.ref, {
        status: 'COMPLETED_WIN',
        rewardAwarded: reward,
        updatedAt: nowIso,
      });
      logEventActivityInTx(
        db,
        tx,
        event.id,
        actorUserId,
        'TEAM_LEAD',
        'RECOVERY_WON',
        `${String(teamData.name)} answered the recovery challenge correctly (+${reward} cr)!`,
      );
      return { rejectedLate: false, isCorrect: true, rewardAwarded: reward };
    }

    tx.update(sessionDoc.ref, {
      status: 'COMPLETED_LOSS',
      rewardAwarded: 0,
      updatedAt: nowIso,
    });
    logEventActivityInTx(
      db,
      tx,
      event.id,
      actorUserId,
      'TEAM_LEAD',
      'RECOVERY_MISSED',
      `${String(teamData.name)} missed the recovery challenge (0 credit penalty).`,
    );
    return { rejectedLate: false, isCorrect: false, rewardAwarded: 0 };
  });

  if (outcome.rejectedLate) {
    throw new DeadlineExpiredError('Recovery answer deadline has expired.');
  }

  return { isCorrect: outcome.isCorrect, rewardAwarded: outcome.rewardAwarded };
}

export async function getFilteredLiveState(
  db: FirestoreDb,
  event: EventRecord,
  access: {
    role: string | null;
    canManageQuestions: boolean;
    canOperateAuction: boolean;
    userId: string | undefined;
  },
) {
  await processExpiredBiddingDeadline(db, event);
  await processExpiredAnswerDeadline(db, event);

  const [teamsSnap, roundsSnap, questionsSnap, activitiesSnap, txSnap, myTmSnap] = await Promise.all([
    db.collection(COLLECTIONS.teams).where('eventId', '==', event.id).get(),
    db.collection(COLLECTIONS.auctionRounds).where('eventId', '==', event.id).get(),
    db.collection(COLLECTIONS.questions).where('eventId', '==', event.id).get(),
    db.collection(COLLECTIONS.eventActivities).where('eventId', '==', event.id).get(),
    db.collection(COLLECTIONS.transactions).where('eventId', '==', event.id).get(),
    access.userId
      ? db.collection(COLLECTIONS.teamMembers).doc(`${event.id}_${access.userId}`).get()
      : Promise.resolve(null),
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
        status: (t.status ?? 'ACTIVE') as 'ACTIVE' | 'DISQUALIFIED',
        createdAt: String(t.createdAt ?? ''),
      };
    })
    .sort((a, b) => {
      if (b.balance !== a.balance) return b.balance - a.balance;
      if (b.correctAnswers !== a.correctAnswers) return b.correctAnswers - a.correctAnswers;
      return a.createdAt.localeCompare(b.createdAt);
    })
    .map(({ createdAt: _c, ...rest }) => rest);

  const teamNameById = new Map(teams.map((t) => [t.id, t.name]));
  const myTeamId = myTmSnap?.exists ? String(myTmSnap.data()?.teamId ?? '') || null : null;

  const sortedRounds = roundsSnap.docs
    .map((d) => mapRoundDoc(d.data()!, d.id))
    .sort((a, b) => b.roundNumber - a.roundNumber);
  const latestRound = sortedRounds[0] ?? null;

  const questionMap = new Map(questionsSnap.docs.map((d) => [d.id, d.data()!]));

  let currentRound: (AuctionRound & {
    question: {
      id: string;
      questionNumber?: number;
      totalQuestions?: number;
      category: string;
      difficulty: string;
      questionType: 'MCQ' | 'NUMERICAL' | 'DESCRIPTIVE';
      prompt: string;
      options: string[];
      images: unknown[];
      correctAnswer?: string;
      explanation?: string | null;
    } | null;
    myBid: Bid | null;
    submittedTeamIds: string[];
  }) | null = null;

  if (latestRound) {
    const isAdminOrOrg = access.canOperateAuction || access.canManageQuestions;
    const isQuestionVisible =
      isAdminOrOrg ||
      latestRound.status === 'QUESTION_REVEALED' ||
      latestRound.status === 'FIRST_BIDDER_ANSWERING' ||
      latestRound.status === 'SECOND_BIDDER_ANSWERING' ||
      latestRound.status === 'AUCTION_COMPLETED' ||
      latestRound.status === 'ROUND_COMPLETED';

    const isAnswerVisible = isAdminOrOrg || Boolean(latestRound.answerRevealed);

    let questionPayload = null;
    if (latestRound.questionId && isQuestionVisible) {
      const q = questionMap.get(latestRound.questionId);
      if (q) {
        const allMainQuestions = questionsSnap.docs
          .filter((d) => !d.data()?.isRecoveryPool)
          .map((d) => ({
            id: d.id,
            difficulty: String(d.data()?.difficulty ?? ''),
            createdAt: String(d.data()?.createdAt ?? ''),
          }))
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

        const sortedMain = [...allMainQuestions].sort((a, b) => {
          const ai = event.config.levels.findIndex(
            (l) => l.key.toUpperCase() === a.difficulty.toUpperCase(),
          );
          const bi = event.config.levels.findIndex(
            (l) => l.key.toUpperCase() === b.difficulty.toUpperCase(),
          );
          return (ai >= 0 ? ai : 99) - (bi >= 0 ? bi : 99);
        });
        const idxInAll = sortedMain.findIndex((item) => item.id === latestRound.questionId);
        const rawOpts = q.options ?? q.options_json;
        const options = (
          Array.isArray(rawOpts) ? rawOpts : rawOpts ? JSON.parse(String(rawOpts)) : []
        ) as string[];
        const rawImgs = q.images ?? q.images_json;
        const images = Array.isArray(rawImgs)
          ? rawImgs
          : rawImgs
            ? JSON.parse(String(rawImgs))
            : [];

        questionPayload = {
          id: latestRound.questionId,
          questionNumber: idxInAll >= 0 ? idxInAll + 1 : undefined,
          totalQuestions: sortedMain.length > 0 ? sortedMain.length : undefined,
          category: String(q.category ?? ''),
          difficulty: String(q.difficulty ?? ''),
          questionType: (q.questionType || 'MCQ') as 'MCQ' | 'NUMERICAL' | 'DESCRIPTIVE',
          prompt: String(q.prompt ?? ''),
          options,
          images,
          ...(isAnswerVisible
            ? {
                correctAnswer: String(q.correctAnswer ?? ''),
                explanation: (q.explanation ?? null) as string | null,
              }
            : {}),
        };
      }
    }

    const roundBidsSnap = await db
      .collection(COLLECTIONS.bids)
      .where('roundId', '==', latestRound.id)
      .get();

    const roundBids = roundBidsSnap.docs.map((d) => {
      const b = d.data()!;
      return {
        id: d.id,
        eventId: String(b.eventId ?? event.id),
        roundId: String(b.roundId ?? latestRound.id),
        teamId: String(b.teamId ?? ''),
        submittedByUserId: String(b.submittedByUserId ?? ''),
        amount: Number(b.amount ?? 0),
        isPass: Boolean(b.isPass),
        status: String(b.status ?? 'SUBMITTED') as Bid['status'],
        rank: (b.rank ?? null) as number | null,
        createdAt: String(b.createdAt ?? ''),
        updatedAt: String(b.updatedAt ?? ''),
      };
    });

    const myBidRow = myTeamId ? roundBids.find((b) => b.teamId === myTeamId) : undefined;
    const bidsRevealed =
      isAdminOrOrg ||
      latestRound.status === 'REVEALING_BIDS' ||
      latestRound.status === 'QUESTION_REVEALED' ||
      latestRound.status === 'FIRST_BIDDER_ANSWERING' ||
      latestRound.status === 'SECOND_BIDDER_ANSWERING' ||
      latestRound.status === 'AUCTION_COMPLETED' ||
      latestRound.status === 'ROUND_COMPLETED';

    currentRound = {
      ...latestRound,
      rankedBidders: bidsRevealed ? latestRound.rankedBidders : [],
      question: questionPayload,
      myBid: myBidRow ?? null,
      submittedTeamIds: roundBids.map((b) => b.teamId),
    };
  }

  const completedRound = sortedRounds.find((r) => r.status === 'ROUND_COMPLETED');
  let activeRecoverySession: {
    chosenTopic: string;
    chosenIndex: number;
    topics: string[];
    answerTimeSeconds: number;
    rewardAmount: number;
    startedAt: string;
    deadlineAt: string;
    question: ReturnType<typeof formatPublicRecoveryQuestion>;
  } | null = null;

  if (myTeamId) {
    const recSnap = await db
      .collection(COLLECTIONS.recoverySessions)
      .doc(`${event.id}_${myTeamId}`)
      .get();
    if (recSnap.exists && recSnap.data()?.status === 'PENDING_ANSWER') {
      const checked = await db.runTransaction(async (tx) => {
        const [rSnap, tSnap] = await Promise.all([
          tx.get(recSnap.ref),
          tx.get(db.collection(COLLECTIONS.teams).doc(myTeamId)),
        ]);
        if (!rSnap.exists || !rSnap.data()) return null;
        const sess = mapRecoverySessionDoc(rSnap.data()!, rSnap.id);
        return applyRecoveryExpirationInTx(
          db,
          tx,
          event,
          sess,
          tSnap.data() ?? {},
          access.userId ?? event.ownerUserId,
        );
      });
      if (checked && checked.status === 'PENDING_ANSWER') {
        activeRecoverySession = {
          chosenTopic: checked.chosenTopic,
          chosenIndex: checked.chosenIndex,
          topics: checked.topics,
          answerTimeSeconds: Math.max(
            1,
            Math.ceil((new Date(checked.deadlineAt).getTime() - Date.now()) / 1000),
          ),
          rewardAmount: event.config.recoveryRule.rewardAmount,
          startedAt: checked.startedAt,
          deadlineAt: checked.deadlineAt,
          question: formatPublicRecoveryQuestion(
            checked.questionId ? questionMap.get(checked.questionId) : undefined,
            checked.questionId,
          ),
        };
      }
    }
  }

  const refreshedTeamSnap = myTeamId
    ? await db.collection(COLLECTIONS.teams).doc(myTeamId).get()
    : null;
  const refreshedMyTeam = refreshedTeamSnap?.data();

  const recoveryEligibility = refreshedMyTeam
    ? checkRecoveryEligibility({
        team: {
          balance: Number(refreshedMyTeam.balance ?? 0),
          recoveryUsed: Number(refreshedMyTeam.recoveryUsed ?? 0),
          status: (refreshedMyTeam.status ?? 'ACTIVE') as 'ACTIVE' | 'DISQUALIFIED',
        },
        config: event.config,
        hasCompletedRound: Boolean(completedRound),
      })
    : { eligible: false, reason: 'Join a team to use recovery.' };

  const recentActivities = activitiesSnap.docs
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
    .slice(0, 20);

  const recentTransactions = txSnap.docs
    .map((d) => {
      const t = d.data()!;
      const tid = String(t.teamId ?? '');
      return {
        id: d.id,
        teamId: tid,
        teamName: teamNameById.get(tid) ?? '',
        amount: Number(t.amount ?? 0),
        newBalance: Number(t.newBalance ?? 0),
        type: String(t.type ?? ''),
        reason: String(t.reason ?? ''),
        createdAt: String(t.createdAt ?? ''),
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 20);

  let organizerQuestionConsole;
  if (access.canOperateAuction) {
    const rawQuestions = questionsSnap.docs
      .filter((d) => !d.data()?.isRecoveryPool)
      .map((d) => ({ id: d.id, data: d.data()! }))
      .sort((a, b) => String(a.data.createdAt ?? '').localeCompare(String(b.data.createdAt ?? '')));

    const perStageCounters = new Map<number, number>();
    const questions = rawQuestions.map(({ id: qId, data: q }) => {
      const diff = String(q.difficulty ?? '');
      const stageIdx = event.config.levels.findIndex(
        (l) => l.key.toUpperCase() === diff.toUpperCase(),
      );
      const stageNumber = stageIdx >= 0 ? stageIdx + 1 : 1;
      const num = (perStageCounters.get(stageNumber) ?? 0) + 1;
      perStageCounters.set(stageNumber, num);
      const rawImgs = q.images ?? q.images_json;
      const imgs = (Array.isArray(rawImgs) ? rawImgs : rawImgs ? JSON.parse(String(rawImgs)) : []) as unknown[];
      const rawOpts = q.options ?? q.options_json;
      const options = (
        Array.isArray(rawOpts) ? rawOpts : rawOpts ? JSON.parse(String(rawOpts)) : []
      ) as string[];
      const usedInRoundId = (q.usedInRoundId ?? null) as string | null;
      const skippedAt = (q.skippedAt ?? null) as string | null;
      const status: 'AVAILABLE' | 'COMPLETED' | 'SKIPPED' = usedInRoundId
        ? 'COMPLETED'
        : skippedAt
          ? 'SKIPPED'
          : 'AVAILABLE';
      return {
        id: qId,
        questionNumber: num,
        stageNumber,
        category: String(q.category ?? ''),
        difficulty: diff,
        questionType: String(q.questionType ?? 'MCQ'),
        prompt: String(q.prompt ?? ''),
        options,
        correctAnswer: String(q.correctAnswer ?? ''),
        images: imgs,
        diagramCount: imgs.length,
        usedInRoundId,
        skippedAt,
        skippedInStage: (q.skippedInStage ?? null) as number | null,
        status,
      };
    });

    const stages = event.config.levels.map((lvl, idx) => {
      const stageNumber = idx + 1;
      const qs = questions.filter((q) => q.difficulty.toUpperCase() === lvl.key.toUpperCase());
      return {
        stageNumber,
        key: lvl.key,
        label: `Round ${stageNumber} – ${lvl.label}`,
        openingBid: lvl.openingBid,
        rewardMultiplier: lvl.rewardMultiplier,
        answerTimeSeconds: lvl.answerTimeSeconds,
        biddingTimeSeconds: lvl.biddingTimeSeconds ?? 45,
        totalQuestions: qs.length,
        completedCount: qs.filter((q) => q.status === 'COMPLETED').length,
        skippedCount: qs.filter((q) => q.status === 'SKIPPED').length,
        remainingCount: qs.filter((q) => q.status === 'AVAILABLE').length,
      };
    });

    organizerQuestionConsole = {
      activeStageRound: event.activeStageRound ?? 1,
      stages,
      questions,
    };
  }

  return {
    event,
    myRole: access.role,
    myTeamId,
    teams,
    currentRound,
    recoveryEligibility,
    activeRecoverySession,
    recentActivities,
    recentTransactions,
    ...(organizerQuestionConsole ? { organizerQuestionConsole } : {}),
  };
}

export async function processAllExpiredDeadlines(
  db: FirestoreDb,
  onProcessed?: (eventId: string) => void | Promise<void>,
) {
  const nowIso = new Date().toISOString();
  const [ansRoundsSnap, bidRoundsSnap] = await Promise.all([
    db
      .collection(COLLECTIONS.auctionRounds)
      .where('status', 'in', ['FIRST_BIDDER_ANSWERING', 'SECOND_BIDDER_ANSWERING'])
      .get(),
    db.collection(COLLECTIONS.auctionRounds).where('status', '==', 'BIDDING_OPEN').get(),
  ]);

  const expiredEventIds = new Set<string>();
  for (const doc of ansRoundsSnap.docs) {
    const d = doc.data();
    if (d?.attemptDeadlineAt && String(d.attemptDeadlineAt) < nowIso && d.eventId) {
      expiredEventIds.add(String(d.eventId));
    }
  }
  for (const doc of bidRoundsSnap.docs) {
    const d = doc.data();
    if (d?.biddingDeadlineAt && String(d.biddingDeadlineAt) < nowIso && d.eventId) {
      expiredEventIds.add(String(d.eventId));
    }
  }

  for (const eventId of expiredEventIds) {
    const evSnap = await db.collection(COLLECTIONS.events).doc(eventId).get();
    const evData = evSnap.data();
    if (!evSnap.exists || !evData) continue;
    if (evData.status === 'PAUSED' || evData.status === 'COMPLETED' || evData.status === 'CANCELLED' || evData.restartingAt) {
      continue;
    }

    let orgName = evData.organizationName as string | undefined;
    if (!orgName && typeof evData.organizationId === 'string') {
      const orgSnap = await db.collection(COLLECTIONS.organizations).doc(evData.organizationId).get();
      orgName = orgSnap.data()?.name as string | undefined;
    }

    const evt: EventRecord = {
      id: evSnap.id,
      organizationId: String(evData.organizationId ?? ''),
      organizationName: orgName,
      ownerUserId: String(evData.ownerUserId ?? ''),
      templateId: String(evData.templateId ?? ''),
      name: String(evData.name ?? ''),
      subtitle: (evData.subtitle ?? null) as string | null,
      tagline: (evData.tagline ?? null) as string | null,
      description: String(evData.description ?? ''),
      category: String(evData.category ?? ''),
      mode: (evData.mode ?? 'HYBRID') as EventRecord['mode'],
      venue: (evData.venue ?? null) as string | null,
      startsAt: String(evData.startsAt ?? ''),
      endsAt: (evData.endsAt ?? null) as string | null,
      registrationDeadline: (evData.registrationDeadline ?? null) as string | null,
      status: (evData.status ?? 'LIVE') as EventRecord['status'],
      visibility: (evData.visibility ?? 'PUBLIC') as EventRecord['visibility'],
      inviteCode: String(evData.inviteCode ?? ''),
      themeColor: String(evData.themeColor ?? '#43D9C5'),
      logoUrl: (evData.logoUrl ?? null) as string | null,
      bannerUrl: (evData.bannerUrl ?? null) as string | null,
      offlineModeActive: Boolean(evData.offlineModeActive),
      config: evData.config as EventRecord['config'],
      createdAt: String(evData.createdAt ?? ''),
      updatedAt: String(evData.updatedAt ?? ''),
    };

    const bidRes = await processExpiredBiddingDeadline(db, evt);
    if (bidRes.processed && onProcessed) {
      await onProcessed(evt.id);
    }
    const ansRes = await processExpiredAnswerDeadline(db, evt);
    if (ansRes.processed && onProcessed) {
      await onProcessed(evt.id);
    }
  }
}
