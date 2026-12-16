import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  checkRecoveryEligibility,
  getEligibleBonusTeamIds,
  rankBids,
  resolveAnswerAttempt,
  validateBid,
  type AuctionRound,
  type Bid,
  type EventRecord,
  type RankedBidder,
  type RoundStatus,
} from '@auction-hub/shared';
import { queryAll, queryOne, runInTransaction } from '../db/schema.js';
import { logEventActivity } from '../routes/events.js';

export class DeadlineExpiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeadlineExpiredError';
  }
}

function assertEventAllowsAuctionOps(event: EventRecord) {
  if (event.status === 'COMPLETED' || event.status === 'CANCELLED') {
    throw new Error(`Event is ${event.status}; auction operations are locked.`);
  }
}

interface DbRoundRow {
  id: string;
  event_id: string;
  round_number: number;
  category: string;
  difficulty: string;
  question_id: string | null;
  opening_bid: number;
  bid_increment: number;
  reward_multiplier: number;
  answer_time_seconds: number;
  bidding_time_seconds?: number;
  max_answer_attempts: number;
  status: RoundStatus;
  ranked_bidders_json: string;
  active_attempt_index: number;
  bidding_started_at?: string | null;
  bidding_deadline_at?: string | null;
  attempt_started_at: string | null;
  attempt_deadline_at: string | null;
  paused_from_status: RoundStatus | null;
  remaining_ms_on_pause: number | null;
  answer_revealed?: number;
  winning_team_id: string | null;
  outcome_summary: string | null;
  bonuses_distributed: number;
  created_at: string;
  updated_at: string;
}

export function mapRoundRow(row: DbRoundRow): AuctionRound {
  return {
    id: row.id,
    eventId: row.event_id,
    roundNumber: row.round_number,
    category: row.category,
    difficulty: row.difficulty,
    questionId: row.question_id,
    openingBid: row.opening_bid,
    bidIncrement: row.bid_increment,
    rewardMultiplier: row.reward_multiplier,
    answerTimeSeconds: row.answer_time_seconds,
    biddingTimeSeconds: row.bidding_time_seconds ?? 45,
    maxAnswerAttempts: row.max_answer_attempts,
    status: row.status,
    rankedBidders: JSON.parse(row.ranked_bidders_json || '[]') as RankedBidder[],
    activeAttemptIndex: row.active_attempt_index,
    biddingStartedAt: row.bidding_started_at ?? null,
    biddingDeadlineAt: row.bidding_deadline_at ?? null,
    attemptStartedAt: row.attempt_started_at,
    attemptDeadlineAt: row.attempt_deadline_at,
    pausedFromStatus: row.paused_from_status ?? null,
    remainingMsOnPause: row.remaining_ms_on_pause ?? null,
    answerRevealed: Boolean(row.answer_revealed),
    winningTeamId: row.winning_team_id,
    outcomeSummary: row.outcome_summary,
    bonusesDistributed: Boolean(row.bonuses_distributed),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function applyTeamCreditDelta(
  db: DatabaseSync,
  params: {
    eventId: string;
    teamId: string;
    roundId: string | null;
    delta: number;
    type: string;
    reason: string;
    adminUserId: string | null;
    idempotencyKey: string;
  },
) {
  const existingTx = queryOne<{ id: string }>(
    db,
    `SELECT id FROM transactions WHERE idempotency_key = ?`,
    params.idempotencyKey,
  );
  if (existingTx) {
    return { duplicate: true, transactionId: existingTx.id };
  }

  const team = queryOne<{ id: string; balance: number }>(
    db,
    `SELECT id, balance FROM teams WHERE id = ? AND event_id = ?`,
    params.teamId,
    params.eventId,
  );
  if (!team) {
    throw new Error('Team not found in this event.');
  }

  const nextBalance = team.balance + params.delta;
  if (nextBalance < 0) {
    throw new Error(
      `Insufficient balance for deduction: current ${team.balance}, delta ${params.delta}.`,
    );
  }

  const txId = `tx_${crypto.randomUUID()}`;
  const now = new Date().toISOString();

  db.prepare(`UPDATE teams SET balance = ? WHERE id = ?`).run(nextBalance, team.id);
  db.prepare(
    `INSERT INTO transactions (
      id, idempotency_key, event_id, team_id, round_id, previous_balance,
      amount, new_balance, type, reason, admin_user_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    txId,
    params.idempotencyKey,
    params.eventId,
    team.id,
    params.roundId,
    team.balance,
    params.delta,
    nextBalance,
    params.type,
    params.reason,
    params.adminUserId,
    now,
  );

  return { duplicate: false, transactionId: txId, previousBalance: team.balance, newBalance: nextBalance };
}

export function awardManualBonus(
  db: DatabaseSync,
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

  return runInTransaction(db, () => {
    const team = queryOne<{ id: string; name: string }>(
      db,
      `SELECT id, name FROM teams WHERE id = ? AND event_id = ?`,
      teamId,
      event.id,
    );
    if (!team) {
      throw new Error('Selected team does not belong to this event.');
    }

    const applied = applyTeamCreditDelta(db, {
      eventId: event.id,
      teamId: team.id,
      roundId: null,
      delta: amount,
      type: 'MANUAL_BONUS',
      reason: trimmedReason,
      adminUserId: actorUserId,
      idempotencyKey,
    });

    if (applied.duplicate) {
      return { duplicate: true as const, transactionId: applied.transactionId };
    }

    logEventActivity(
      db,
      event.id,
      actorUserId,
      actorRole,
      'MANUAL_BONUS',
      `Awarded +${amount.toLocaleString()} manual bonus credits to ${team.name}: "${trimmedReason}".`,
    );

    return {
      duplicate: false as const,
      transactionId: applied.transactionId,
      teamId: team.id,
      teamName: team.name,
      amount,
      previousBalance: applied.previousBalance!,
      newBalance: applied.newBalance!,
      type: 'MANUAL_BONUS' as const,
      reason: trimmedReason,
    };
  });
}

export function startAuctionRound(
  db: DatabaseSync,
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
): AuctionRound {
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

  const activeUnfinished = queryOne<{ id: string; status: string }>(
    db,
    `SELECT id, status FROM auction_rounds WHERE event_id = ? AND status != 'ROUND_COMPLETED'`,
    event.id,
  );
  if (activeUnfinished) {
    throw new Error('Finish and complete the current round before opening a new round.');
  }

  if (selectionMode === 'MANUAL' && !questionId) {
    throw new Error('Please choose a specific question for Manual Selection, or switch to Auto-pick.');
  }

  return runInTransaction(db, () => {
    let selectedQuestionId: string | null = questionId ?? null;
    let effectiveCategory = category;
    if (selectedQuestionId) {
      const q = queryOne<{
        id: string;
        category: string;
        difficulty: string;
        used_in_round_id: string | null;
        skipped_at: string | null;
        is_recovery_pool: number;
      }>(
        db,
        `SELECT id, category, difficulty, used_in_round_id, skipped_at, is_recovery_pool FROM questions WHERE id = ? AND event_id = ?`,
        selectedQuestionId,
        event.id,
      );
      if (!q) throw new Error('Selected question not found in this event.');
      if (q.is_recovery_pool === 1) {
        throw new Error('Recovery pool questions cannot be selected for main auction rounds.');
      }
      if (q.difficulty.toUpperCase() !== level.key.toUpperCase()) {
        throw new Error(
          `Selected question belongs to ${q.difficulty} difficulty and cannot be used in ${level.key}.`,
        );
      }
      if (q.used_in_round_id && !authorizeReuse) {
        throw new Error('Selected question was already used in another round. Reuse is blocked unless explicitly authorized.');
      }
      if (q.skipped_at && !authorizeReuse) {
        throw new Error('Selected question was skipped. Restore it or choose an unused question.');
      }
      if (effectiveCategory.toUpperCase() === 'ALL') {
        effectiveCategory = q.category;
      }
    } else {
      const isAllCategories = category.trim().toUpperCase() === 'ALL';
      const autoQ = isAllCategories
        ? queryOne<{ id: string; category: string }>(
            db,
            `SELECT id, category FROM questions
             WHERE event_id = ? AND UPPER(difficulty) = UPPER(?)
               AND used_in_round_id IS NULL AND skipped_at IS NULL AND is_recovery_pool = 0
             ORDER BY created_at ASC LIMIT 1`,
            event.id,
            level.key,
          )
        : queryOne<{ id: string; category: string }>(
            db,
            `SELECT id, category FROM questions
             WHERE event_id = ? AND LOWER(category) = LOWER(?) AND UPPER(difficulty) = UPPER(?)
               AND used_in_round_id IS NULL AND skipped_at IS NULL AND is_recovery_pool = 0
             ORDER BY created_at ASC LIMIT 1`,
            event.id,
            category,
            level.key,
          );
      selectedQuestionId = autoQ?.id ?? null;
      if (autoQ) {
        effectiveCategory = autoQ.category;
      } else if (selectionMode === 'AUTO') {
        throw new Error(
          isAllCategories
            ? `No unused questions remain in ${level.label}. Add questions or switch to another round.`
            : `No unused questions remain in ${category} (${level.label}). Choose another category or add questions.`,
        );
      }
    }

    const maxRound =
      queryOne<{ maxNum: number | null }>(
        db,
        `SELECT MAX(round_number) as maxNum FROM auction_rounds WHERE event_id = ?`,
        event.id,
      )?.maxNum ?? 0;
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

    db.prepare(
      `INSERT INTO auction_rounds (
        id, event_id, round_number, category, difficulty, question_id,
        opening_bid, bid_increment, reward_multiplier, answer_time_seconds, bidding_time_seconds,
        max_answer_attempts, status, ranked_bidders_json, active_attempt_index,
        bidding_started_at, bidding_deadline_at,
        answer_revealed, bonuses_distributed, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'BIDDING_OPEN', '[]', 0, ?, ?, 0, 0, ?, ?)`,
    ).run(
      roundId,
      event.id,
      roundNumber,
      effectiveCategory,
      level.key,
      selectedQuestionId,
      level.openingBid,
      event.config.bidMultiple || level.bidIncrement,
      level.rewardMultiplier,
      level.answerTimeSeconds,
      effectiveBiddingSeconds,
      event.config.maxAnswerOpportunities,
      now,
      biddingDeadlineAt,
      now,
      now,
    );

    if (selectedQuestionId) {
      db.prepare(
        `UPDATE questions SET used_in_round_id = ?, skipped_at = NULL, skipped_in_stage = NULL WHERE id = ?`,
      ).run(roundId, selectedQuestionId);
    }

    if (event.status !== 'LIVE') {
      db.prepare(`UPDATE events SET status = 'LIVE', updated_at = ? WHERE id = ?`).run(
        now,
        event.id,
      );
    }

    const modeTag =
      selectionMode === 'MANUAL'
        ? ' [Manual selection]'
        : selectedQuestionId
          ? ' [Auto-pick]'
          : ' [Verbal/Open]';

    logEventActivity(
      db,
      event.id,
      actorUserId,
      actorRole,
      'ROUND_OPENED',
      `Auction #${roundNumber} opened for blind bidding (${effectiveCategory} • ${level.label})${modeTag}.`,
    );

    const created = queryOne<DbRoundRow>(db, `SELECT * FROM auction_rounds WHERE id = ?`, roundId)!;
    return mapRoundRow(created);
  });
}

export function submitTeamBid(
  db: DatabaseSync,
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

  return runInTransaction(db, () => {
    const roundRow = queryOne<DbRoundRow>(
      db,
      `SELECT * FROM auction_rounds WHERE id = ? AND event_id = ?`,
      roundId,
      event.id,
    );
    if (!roundRow) throw new Error('Round not found.');
    if (roundRow.status !== 'BIDDING_OPEN') {
      throw new Error('Bidding is not currently open for this round.');
    }
    if (
      roundRow.bidding_deadline_at &&
      Date.now() > new Date(roundRow.bidding_deadline_at).getTime()
    ) {
      throw new DeadlineExpiredError('Bidding countdown expired; bids are now locked.');
    }

    const team = queryOne<{ id: string; name: string; balance: number; status: string }>(
      db,
      `SELECT id, name, balance, status FROM teams WHERE id = ? AND event_id = ?`,
      teamId,
      event.id,
    );
    if (!team || team.status !== 'ACTIVE') {
      throw new Error('Team is not active in this event.');
    }

    const level = event.config.levels.find((l) => l.key === roundRow.difficulty) ?? {
      key: roundRow.difficulty,
      label: roundRow.difficulty,
      openingBid: roundRow.opening_bid,
      bidIncrement: roundRow.bid_increment,
      rewardMultiplier: roundRow.reward_multiplier,
      answerTimeSeconds: roundRow.answer_time_seconds,
    };

    const check = validateBid({
      amount,
      isPass,
      teamBalance: team.balance,
      level,
      config: event.config,
    });
    if (!check.valid) {
      throw new Error(check.error ?? 'Invalid bid.');
    }

    const now = new Date().toISOString();
    const existing = queryOne<{ id: string }>(
      db,
      `SELECT id FROM bids WHERE round_id = ? AND team_id = ?`,
      roundId,
      teamId,
    );

    const status = isPass ? 'PASSED' : 'SUBMITTED';
    const bidId = existing?.id ?? `bid_${crypto.randomUUID()}`;

    if (existing) {
      db.prepare(
        `UPDATE bids SET submitted_by_user_id = ?, amount = ?, is_pass = ?, status = ?, updated_at = ? WHERE id = ?`,
      ).run(userId, isPass ? 0 : amount, isPass ? 1 : 0, status, now, existing.id);
    } else {
      db.prepare(
        `INSERT INTO bids (id, event_id, round_id, team_id, submitted_by_user_id, amount, is_pass, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        bidId,
        event.id,
        roundId,
        teamId,
        userId,
        isPass ? 0 : amount,
        isPass ? 1 : 0,
        status,
        now,
        now,
      );
    }

    logEventActivity(
      db,
      event.id,
      userId,
      'TEAM_LEAD',
      'BID_SUBMITTED',
      `${team.name} submitted a sealed ${isPass ? 'PASS' : 'bid'} for Round #${roundRow.round_number}.`,
    );

    return { bidId, status, isPass, amount: isPass ? 0 : amount };
  });
}

export function lockRoundBids(
  db: DatabaseSync,
  event: EventRecord,
  roundId: string,
  actorUserId: string,
  actorRole: string,
  isAutoLock = false,
): AuctionRound {
  assertEventAllowsAuctionOps(event);
  return runInTransaction(db, () => {
    const roundRow = queryOne<DbRoundRow>(
      db,
      `SELECT * FROM auction_rounds WHERE id = ? AND event_id = ?`,
      roundId,
      event.id,
    );
    if (!roundRow) throw new Error('Round not found.');
    if (roundRow.status !== 'BIDDING_OPEN') {
      throw new Error('Round must be in BIDDING_OPEN state to lock bids.');
    }

    const rawBids = queryAll<{
      id: string;
      teamId: string;
      teamName: string;
      amount: number;
      isPass: number;
      createdAt: string;
    }>(
      db,
      `SELECT b.id, b.team_id as teamId, t.name as teamName, b.amount, b.is_pass as isPass, b.created_at as createdAt
       FROM bids b
       JOIN teams t ON t.id = b.team_id
       WHERE b.round_id = ?`,
      roundId,
    );

    const ranked = rankBids(
      rawBids.map((b) => ({
        id: b.id,
        teamId: b.teamId,
        teamName: b.teamName,
        amount: b.amount,
        isPass: Boolean(b.isPass),
        createdAt: b.createdAt,
      })),
    );

    for (const r of ranked) {
      db.prepare(`UPDATE bids SET status = 'LOCKED', rank = ? WHERE id = ?`).run(r.rank, r.bidId);
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE auction_rounds
       SET status = 'BIDS_LOCKED', ranked_bidders_json = ?,
           bidding_started_at = NULL, bidding_deadline_at = NULL, updated_at = ?
       WHERE id = ?`,
    ).run(JSON.stringify(ranked), now, roundId);

    logEventActivity(
      db,
      event.id,
      actorUserId,
      actorRole,
      'BIDS_LOCKED',
      `Round #${roundRow.round_number} bids ${isAutoLock ? 'automatically locked as bidding timer expired' : 'locked'} (${ranked.length} active bids).`,
    );

    return mapRoundRow(queryOne<DbRoundRow>(db, `SELECT * FROM auction_rounds WHERE id = ?`, roundId)!);
  });
}

export function revealRoundBids(
  db: DatabaseSync,
  event: EventRecord,
  roundId: string,
  actorUserId: string,
  actorRole: string,
): AuctionRound {
  assertEventAllowsAuctionOps(event);
  return runInTransaction(db, () => {
    const roundRow = queryOne<DbRoundRow>(
      db,
      `SELECT * FROM auction_rounds WHERE id = ? AND event_id = ?`,
      roundId,
      event.id,
    );
    if (!roundRow) throw new Error('Round not found.');
    if (roundRow.status !== 'BIDS_LOCKED') {
      throw new Error('Bids must be locked before revealing.');
    }

    const ranked = JSON.parse(roundRow.ranked_bidders_json || '[]') as RankedBidder[];
    if (ranked[0]) {
      db.prepare(`UPDATE bids SET status = 'FIRST_OPPORTUNITY' WHERE id = ?`).run(ranked[0].bidId);
    }

    const now = new Date().toISOString();
    db.prepare(`UPDATE auction_rounds SET status = 'REVEALING_BIDS', updated_at = ? WHERE id = ?`).run(
      now,
      roundId,
    );

    logEventActivity(
      db,
      event.id,
      actorUserId,
      actorRole,
      'BIDS_REVEALED',
      ranked[0]
        ? `Bids revealed for Round #${roundRow.round_number}: ${ranked[0].teamName} leads at ${ranked[0].amount} credits.`
        : `Bids revealed for Round #${roundRow.round_number}: all teams passed.`,
    );

    return mapRoundRow(queryOne<DbRoundRow>(db, `SELECT * FROM auction_rounds WHERE id = ?`, roundId)!);
  });
}

export function revealRoundQuestion(
  db: DatabaseSync,
  event: EventRecord,
  roundId: string,
  actorUserId: string,
  actorRole: string,
): AuctionRound {
  assertEventAllowsAuctionOps(event);
  return runInTransaction(db, () => {
    const roundRow = queryOne<DbRoundRow>(
      db,
      `SELECT * FROM auction_rounds WHERE id = ? AND event_id = ?`,
      roundId,
      event.id,
    );
    if (!roundRow) throw new Error('Round not found.');
    if (roundRow.status !== 'REVEALING_BIDS' && roundRow.status !== 'QUESTION_REVEALED') {
      throw new Error('Reveal bids before revealing the question.');
    }

    const ranked = JSON.parse(roundRow.ranked_bidders_json || '[]') as RankedBidder[];
    const now = new Date();
    const nowIso = now.toISOString();

    if (ranked.length === 0) {
      db.prepare(
        `UPDATE auction_rounds SET status = 'AUCTION_COMPLETED', outcome_summary = ?, updated_at = ? WHERE id = ?`,
      ).run('No active bids submitted in this round.', nowIso, roundId);
      return mapRoundRow(queryOne<DbRoundRow>(db, `SELECT * FROM auction_rounds WHERE id = ?`, roundId)!);
    }

    const deadline = new Date(now.getTime() + roundRow.answer_time_seconds * 1000).toISOString();
    db.prepare(
      `UPDATE auction_rounds
       SET status = 'FIRST_BIDDER_ANSWERING', active_attempt_index = 0,
           attempt_started_at = ?, attempt_deadline_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(nowIso, deadline, nowIso, roundId);

    logEventActivity(
      db,
      event.id,
      actorUserId,
      actorRole,
      'QUESTION_REVEALED',
      `Question revealed! ${ranked[0].teamName} has ${roundRow.answer_time_seconds}s to answer.`,
    );

    return mapRoundRow(queryOne<DbRoundRow>(db, `SELECT * FROM auction_rounds WHERE id = ?`, roundId)!);
  });
}

export function submitRoundAnswer(
  db: DatabaseSync,
  params: {
    event: EventRecord;
    roundId: string;
    actorUserId: string;
    actorRole: string;
    selectedOption?: string;
    isCorrectOverride?: boolean;
    timedOut?: boolean;
  },
): AuctionRound {
  const { event, roundId, actorUserId, actorRole, selectedOption, isCorrectOverride, timedOut } =
    params;
  assertEventAllowsAuctionOps(event);

  const txOutcome = runInTransaction(db, () => {
    const roundRow = queryOne<DbRoundRow>(
      db,
      `SELECT * FROM auction_rounds WHERE id = ? AND event_id = ?`,
      roundId,
      event.id,
    );
    if (!roundRow) throw new Error('Round not found.');
    if (
      roundRow.status !== 'FIRST_BIDDER_ANSWERING' &&
      roundRow.status !== 'SECOND_BIDDER_ANSWERING'
    ) {
      throw new Error('No bidder is currently answering this round.');
    }

    const round = mapRoundRow(roundRow);
    const activeBidder = round.rankedBidders[round.activeAttemptIndex];
    if (!activeBidder) {
      throw new Error('No eligible bidder found for current attempt.');
    }

    const now = new Date();
    const deadlinePassed =
      roundRow.attempt_deadline_at !== null &&
      now.getTime() > new Date(roundRow.attempt_deadline_at).getTime();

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
      const q = queryOne<{ correct_answer: string; question_type: string }>(
        db,
        `SELECT correct_answer, question_type FROM questions WHERE id = ?`,
        round.questionId,
      );
      if (!q) throw new Error('Question record missing.');
      const expected = q.correct_answer.trim().toLowerCase();
      const submitted = selectedOption.trim().toLowerCase();
      if (q.question_type === 'NUMERICAL') {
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

    const nowIso = now.toISOString();

    if (isCorrect) {
      // Lock bid and credit total payout (bid returned + reward profit)
      applyTeamCreditDelta(db, {
        eventId: event.id,
        teamId: activeBidder.teamId,
        roundId: round.id,
        delta: -activeBidder.amount,
        type: 'BID_LOCK',
        reason: `Round #${round.roundNumber} winning bid committed (${activeBidder.amount} cr)`,
        adminUserId: actorUserId,
        idempotencyKey: `bidlock-${round.id}-${activeBidder.teamId}`,
      });
      applyTeamCreditDelta(db, {
        eventId: event.id,
        teamId: activeBidder.teamId,
        roundId: round.id,
        delta: resolution.totalPayout,
        type: 'REWARD_PAYOUT',
        reason: `Round #${round.roundNumber} correct answer payout (${round.rewardMultiplier}x on ${activeBidder.amount} cr)`,
        adminUserId: actorUserId,
        idempotencyKey: `payout-${round.id}-${activeBidder.teamId}`,
      });

      db.prepare(`UPDATE teams SET correct_answers = correct_answers + 1 WHERE id = ?`).run(
        activeBidder.teamId,
      );
      db.prepare(`UPDATE bids SET status = 'WON' WHERE id = ?`).run(activeBidder.bidId);

      // All other non-pass bids that never attempted are returned untouched
      for (const other of round.rankedBidders) {
        if (other.teamId !== activeBidder.teamId) {
          db.prepare(
            `UPDATE bids SET status = 'RETURNED' WHERE id = ? AND status NOT IN ('LOST_PENALTY', 'PASSED')`,
          ).run(other.bidId);
        }
      }

      const summary = `${activeBidder.teamName} answered correctly! Payout: ${resolution.totalPayout} cr (Net +${resolution.netBalanceDelta} cr).`;
      db.prepare(
        `UPDATE auction_rounds
         SET status = 'AUCTION_COMPLETED', winning_team_id = ?, outcome_summary = ?,
             attempt_started_at = NULL, attempt_deadline_at = NULL, updated_at = ?
         WHERE id = ?`,
      ).run(activeBidder.teamId, summary, nowIso, round.id);

      logEventActivity(db, event.id, actorUserId, actorRole, 'ROUND_WON', summary);
    } else {
      // Incorrect or timeout -> deduct penalty if configured
      if (resolution.netBalanceDelta < 0) {
        applyTeamCreditDelta(db, {
          eventId: event.id,
          teamId: activeBidder.teamId,
          roundId: round.id,
          delta: resolution.netBalanceDelta,
          type: 'PENALTY_DEDUCTION',
          reason: `Round #${round.roundNumber} ${effectiveTimedOut ? 'timeout' : 'incorrect answer'} bid forfeiture`,
          adminUserId: actorUserId,
          idempotencyKey: `penalty-${round.id}-${activeBidder.teamId}`,
        });
      }

      db.prepare(`UPDATE teams SET incorrect_answers = incorrect_answers + 1 WHERE id = ?`).run(
        activeBidder.teamId,
      );
      db.prepare(`UPDATE bids SET status = 'LOST_PENALTY' WHERE id = ?`).run(activeBidder.bidId);

      if (resolution.shouldAdvanceToNextBidder && resolution.nextAttemptIndex !== null) {
        const nextBidder = round.rankedBidders[resolution.nextAttemptIndex];
        const nextDeadline = new Date(now.getTime() + round.answerTimeSeconds * 1000).toISOString();
        db.prepare(`UPDATE bids SET status = 'SECOND_OPPORTUNITY' WHERE id = ?`).run(
          nextBidder.bidId,
        );
        db.prepare(
          `UPDATE auction_rounds
           SET status = 'SECOND_BIDDER_ANSWERING', active_attempt_index = ?,
               attempt_started_at = ?, attempt_deadline_at = ?, updated_at = ?
           WHERE id = ?`,
        ).run(resolution.nextAttemptIndex, nowIso, nextDeadline, nowIso, round.id);

        logEventActivity(
          db,
          event.id,
          actorUserId,
          actorRole,
          'ESCALATED_SECOND_BIDDER',
          `${activeBidder.teamName} ${effectiveTimedOut ? 'timed out' : 'missed'}. Second opportunity assigned to ${nextBidder.teamName}.`,
        );
      } else {
        // Return any remaining unattempted bids (3rd+ teams)
        for (const other of round.rankedBidders) {
          if (other.rank > round.maxAnswerAttempts) {
            db.prepare(`UPDATE bids SET status = 'RETURNED' WHERE id = ?`).run(other.bidId);
          }
        }
        const summary = `No winning answer within ${Math.min(round.maxAnswerAttempts, round.rankedBidders.length)} allowed opportunity/opportunities.`;
        db.prepare(
          `UPDATE auction_rounds
           SET status = 'AUCTION_COMPLETED', outcome_summary = ?,
               attempt_started_at = NULL, attempt_deadline_at = NULL, updated_at = ?
           WHERE id = ?`,
        ).run(summary, nowIso, round.id);

        logEventActivity(db, event.id, actorUserId, actorRole, 'ROUND_NO_WINNER', summary);
      }
    }

    return {
      rejectedLate,
      round: mapRoundRow(queryOne<DbRoundRow>(db, `SELECT * FROM auction_rounds WHERE id = ?`, round.id)!),
    };
  });

  if (txOutcome.rejectedLate) {
    throw new DeadlineExpiredError('Answer deadline expired; round automatically timed out.');
  }

  return txOutcome.round;
}

export function processExpiredBiddingDeadline(
  db: DatabaseSync,
  event: EventRecord,
  roundId?: string,
): { processed: boolean; round: AuctionRound | null } {
  if (event.status === 'COMPLETED' || event.status === 'CANCELLED' || event.offlineModeActive) {
    return { processed: false, round: null };
  }

  const candidate = roundId
    ? queryOne<DbRoundRow>(
        db,
        `SELECT * FROM auction_rounds WHERE id = ? AND event_id = ? AND status = 'BIDDING_OPEN'`,
        roundId,
        event.id,
      )
    : queryOne<DbRoundRow>(
        db,
        `SELECT * FROM auction_rounds WHERE event_id = ? AND status = 'BIDDING_OPEN' ORDER BY round_number DESC LIMIT 1`,
        event.id,
      );

  if (!candidate || !candidate.bidding_deadline_at) {
    return { processed: false, round: null };
  }

  if (Date.now() <= new Date(candidate.bidding_deadline_at).getTime()) {
    return { processed: false, round: null };
  }

  try {
    const updated = lockRoundBids(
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

export function processExpiredAnswerDeadline(
  db: DatabaseSync,
  event: EventRecord,
  roundId?: string,
): { processed: boolean; round: AuctionRound | null } {
  if (event.status === 'COMPLETED' || event.status === 'CANCELLED' || event.offlineModeActive) {
    return { processed: false, round: null };
  }

  const candidate = roundId
    ? queryOne<DbRoundRow>(
        db,
        `SELECT * FROM auction_rounds WHERE id = ? AND event_id = ? AND status IN ('FIRST_BIDDER_ANSWERING', 'SECOND_BIDDER_ANSWERING')`,
        roundId,
        event.id,
      )
    : queryOne<DbRoundRow>(
        db,
        `SELECT * FROM auction_rounds WHERE event_id = ? AND status IN ('FIRST_BIDDER_ANSWERING', 'SECOND_BIDDER_ANSWERING') ORDER BY round_number DESC LIMIT 1`,
        event.id,
      );

  if (!candidate || !candidate.attempt_deadline_at) {
    return { processed: false, round: null };
  }

  if (Date.now() <= new Date(candidate.attempt_deadline_at).getTime()) {
    return { processed: false, round: null };
  }

  try {
    const updated = submitRoundAnswer(db, {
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

export function pauseAuctionRound(
  db: DatabaseSync,
  event: EventRecord,
  roundId: string,
  actorUserId: string,
  actorRole: string,
): AuctionRound {
  assertEventAllowsAuctionOps(event);

  return runInTransaction(db, () => {
    const roundRow = queryOne<DbRoundRow>(
      db,
      `SELECT * FROM auction_rounds WHERE id = ? AND event_id = ?`,
      roundId,
      event.id,
    );
    if (!roundRow) throw new Error('Round not found.');
    if (roundRow.status === 'ROUND_COMPLETED' || roundRow.status === 'AUCTION_COMPLETED') {
      throw new Error('Completed rounds cannot be paused.');
    }
    if (roundRow.status === 'PAUSED') {
      throw new Error('Round is already paused.');
    }

    const now = Date.now();
    const activeDeadline = roundRow.bidding_deadline_at ?? roundRow.attempt_deadline_at;
    const remainingMs = activeDeadline
      ? Math.max(0, new Date(activeDeadline).getTime() - now)
      : null;

    db.prepare(
      `UPDATE auction_rounds
       SET status = 'PAUSED', paused_from_status = ?, remaining_ms_on_pause = ?,
           bidding_started_at = NULL, bidding_deadline_at = NULL,
           attempt_started_at = NULL, attempt_deadline_at = NULL, updated_at = ?
       WHERE id = ?`,
    ).run(roundRow.status, remainingMs, new Date(now).toISOString(), roundRow.id);

    logEventActivity(
      db,
      event.id,
      actorUserId,
      actorRole,
      'ROUND_PAUSED',
      `Round #${roundRow.round_number} paused (saved state: ${roundRow.status}${
        remainingMs !== null ? `, ${Math.ceil(remainingMs / 1000)}s remaining` : ''
      }).`,
    );

    return mapRoundRow(queryOne<DbRoundRow>(db, `SELECT * FROM auction_rounds WHERE id = ?`, roundRow.id)!);
  });
}

export function resumeAuctionRound(
  db: DatabaseSync,
  event: EventRecord,
  roundId: string,
  actorUserId: string,
  actorRole: string,
): AuctionRound {
  assertEventAllowsAuctionOps(event);
  if (event.offlineModeActive) {
    throw new Error('Exit Manual Offline Mode before resuming the online round.');
  }

  return runInTransaction(db, () => {
    const roundRow = queryOne<DbRoundRow>(
      db,
      `SELECT * FROM auction_rounds WHERE id = ? AND event_id = ?`,
      roundId,
      event.id,
    );
    if (!roundRow) throw new Error('Round not found.');
    if (roundRow.status !== 'PAUSED' || !roundRow.paused_from_status) {
      throw new Error('Round is not paused or has no saved state to resume.');
    }

    const restoredStatus = roundRow.paused_from_status;
    const now = Date.now();
    const nowIso = new Date(now).toISOString();

    let nextBiddingStartedAt: string | null = null;
    let nextBiddingDeadlineAt: string | null = null;
    let nextStartedAt: string | null = null;
    let nextDeadlineAt: string | null = null;
    if (restoredStatus === 'BIDDING_OPEN') {
      const remainingMs =
        roundRow.remaining_ms_on_pause !== null
          ? Math.max(0, roundRow.remaining_ms_on_pause)
          : (roundRow.bidding_time_seconds ?? 45) * 1000;
      nextBiddingStartedAt = nowIso;
      nextBiddingDeadlineAt = new Date(now + remainingMs).toISOString();
    } else if (
      restoredStatus === 'FIRST_BIDDER_ANSWERING' ||
      restoredStatus === 'SECOND_BIDDER_ANSWERING'
    ) {
      const remainingMs =
        roundRow.remaining_ms_on_pause !== null
          ? Math.max(0, roundRow.remaining_ms_on_pause)
          : roundRow.answer_time_seconds * 1000;
      nextStartedAt = nowIso;
      nextDeadlineAt = new Date(now + remainingMs).toISOString();
    }

    db.prepare(
      `UPDATE auction_rounds
       SET status = ?, paused_from_status = NULL, remaining_ms_on_pause = NULL,
           bidding_started_at = ?, bidding_deadline_at = ?,
           attempt_started_at = ?, attempt_deadline_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      restoredStatus,
      nextBiddingStartedAt,
      nextBiddingDeadlineAt,
      nextStartedAt,
      nextDeadlineAt,
      nowIso,
      roundRow.id,
    );

    logEventActivity(
      db,
      event.id,
      actorUserId,
      actorRole,
      'ROUND_RESUMED',
      `Round #${roundRow.round_number} resumed to ${restoredStatus}.`,
    );

    return mapRoundRow(queryOne<DbRoundRow>(db, `SELECT * FROM auction_rounds WHERE id = ?`, roundRow.id)!);
  });
}

export function revealRoundAnswer(
  db: DatabaseSync,
  event: EventRecord,
  roundId: string,
  actorUserId: string,
  actorRole: string,
): AuctionRound {
  assertEventAllowsAuctionOps(event);
  return runInTransaction(db, () => {
    const roundRow = queryOne<DbRoundRow>(
      db,
      `SELECT * FROM auction_rounds WHERE id = ? AND event_id = ?`,
      roundId,
      event.id,
    );
    if (!roundRow) throw new Error('Round not found.');
    if (roundRow.status !== 'AUCTION_COMPLETED' && roundRow.status !== 'ROUND_COMPLETED') {
      throw new Error('Complete the bidding and answering opportunities before revealing the official answer.');
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE auction_rounds SET answer_revealed = 1, updated_at = ? WHERE id = ?`,
    ).run(now, roundId);

    logEventActivity(
      db,
      event.id,
      actorUserId,
      actorRole,
      'ANSWER_REVEALED',
      `Official answer and explanation revealed on projector for Turn #${roundRow.round_number}.`,
    );

    return mapRoundRow(queryOne<DbRoundRow>(db, `SELECT * FROM auction_rounds WHERE id = ?`, roundId)!);
  });
}

export function completeRoundWithBonuses(
  db: DatabaseSync,
  event: EventRecord,
  roundId: string,
  actorUserId: string,
  actorRole: string,
) {
  assertEventAllowsAuctionOps(event);
  return runInTransaction(db, () => {
    const roundRow = queryOne<DbRoundRow>(
      db,
      `SELECT * FROM auction_rounds WHERE id = ? AND event_id = ?`,
      roundId,
      event.id,
    );
    if (!roundRow) throw new Error('Round not found.');
    if (roundRow.status !== 'AUCTION_COMPLETED') {
      throw new Error('Auction must be completed before finalizing the round.');
    }

    const bidsInRound = queryAll<{ teamId: string; isPass: number; amount: number }>(
      db,
      `SELECT team_id as teamId, is_pass as isPass, amount FROM bids WHERE round_id = ?`,
      roundId,
    );

    const existingBonusRows = queryAll<{ teamId: string }>(
      db,
      `SELECT team_id as teamId FROM transactions WHERE round_id = ? AND type = 'PARTICIPATION_BONUS'`,
      roundId,
    );
    const alreadyRewarded = new Set(existingBonusRows.map((r) => r.teamId));

    const eligibleTeamIds = getEligibleBonusTeamIds({
      bidsInRound: bidsInRound.map((b) => ({
        teamId: b.teamId,
        isPass: Boolean(b.isPass),
        amount: b.amount,
      })),
      alreadyRewardedTeamIds: alreadyRewarded,
      config: event.config,
    });

    for (const teamId of eligibleTeamIds) {
      applyTeamCreditDelta(db, {
        eventId: event.id,
        teamId,
        roundId,
        delta: event.config.participationBonus.amount,
        type: 'PARTICIPATION_BONUS',
        reason: `Round #${roundRow.round_number} participation bonus (+${event.config.participationBonus.amount} cr)`,
        adminUserId: actorUserId,
        idempotencyKey: `bonus-${roundId}-${teamId}`,
      });
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE auction_rounds SET status = 'ROUND_COMPLETED', bonuses_distributed = 1, updated_at = ? WHERE id = ?`,
    ).run(now, roundId);

    // Record leaderboard snapshot
    const rankings = queryAll(
      db,
      `SELECT id as teamId, name as teamName, balance, correct_answers as correctAnswers, incorrect_answers as incorrectAnswers
       FROM teams WHERE event_id = ? ORDER BY balance DESC, correct_answers DESC, created_at ASC`,
      event.id,
    );
    db.prepare(
      `INSERT INTO leaderboard_snapshots (id, event_id, round_id, rankings_json, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(`snap_${crypto.randomUUID()}`, event.id, roundId, JSON.stringify(rankings), now);

    logEventActivity(
      db,
      event.id,
      actorUserId,
      actorRole,
      'ROUND_COMPLETED',
      `Round #${roundRow.round_number} completed. Participation bonus awarded to ${eligibleTeamIds.length} team(s).`,
    );

    return {
      round: mapRoundRow(queryOne<DbRoundRow>(db, `SELECT * FROM auction_rounds WHERE id = ?`, roundId)!),
      bonusAwardedCount: eligibleTeamIds.length,
    };
  });
}

export function skipQuestionInRound(
  db: DatabaseSync,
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
  return runInTransaction(db, () => {
    const q = queryOne<{
      id: string;
      category: string;
      difficulty: string;
      used_in_round_id: string | null;
      skipped_at: string | null;
      is_recovery_pool: number;
    }>(
      db,
      `SELECT id, category, difficulty, used_in_round_id, skipped_at, is_recovery_pool FROM questions WHERE id = ? AND event_id = ?`,
      questionId,
      event.id,
    );
    if (!q) throw new Error('Question not found in this event.');
    if (q.is_recovery_pool === 1) {
      throw new Error('Recovery pool questions cannot be skipped here.');
    }
    if (q.used_in_round_id) {
      throw new Error('Completed auction questions cannot be marked skipped.');
    }

    const now = new Date().toISOString();
    const effectiveStage = stageRound ?? event.activeStageRound ?? 1;
    if (unskip) {
      db.prepare(`UPDATE questions SET skipped_at = NULL, skipped_in_stage = NULL WHERE id = ?`).run(
        questionId,
      );
      logEventActivity(
        db,
        event.id,
        actorUserId,
        actorRole,
        'QUESTION_RESTORED',
        `Restored previously skipped question (${q.category} • ${q.difficulty}) to available pool.`,
      );
    } else {
      db.prepare(`UPDATE questions SET skipped_at = ?, skipped_in_stage = ? WHERE id = ?`).run(
        now,
        effectiveStage,
        questionId,
      );
      logEventActivity(
        db,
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

export function changeEventStageRound(
  db: DatabaseSync,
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
    throw new Error(`Invalid round ${targetStageRound}; event has ${event.config.levels.length} round(s).`);
  }

  return runInTransaction(db, () => {
    const activeTurn = queryOne<{ id: string; status: string }>(
      db,
      `SELECT id, status FROM auction_rounds WHERE event_id = ? AND status != 'ROUND_COMPLETED'`,
      event.id,
    );
    if (activeTurn) {
      throw new Error('End or complete the active live question before switching rounds.');
    }

    const prevStage = event.activeStageRound ?? 1;
    const prevLevel = event.config.levels[prevStage - 1];
    const targetLevel = event.config.levels[targetStageRound - 1];
    const now = new Date().toISOString();

    let skippedCount = 0;
    if (skipRemaining && prevLevel) {
      const res = db
        .prepare(
          `UPDATE questions
           SET skipped_at = ?, skipped_in_stage = ?
           WHERE event_id = ? AND UPPER(difficulty) = UPPER(?)
             AND used_in_round_id IS NULL AND skipped_at IS NULL AND is_recovery_pool = 0`,
        )
        .run(now, prevStage, event.id, prevLevel.key);
      skippedCount = Number(res.changes ?? 0);
    }

    db.prepare(`UPDATE events SET active_stage_round = ?, updated_at = ? WHERE id = ?`).run(
      targetStageRound,
      now,
      event.id,
    );

    const actionWord = targetStageRound > prevStage ? 'Moved' : 'Returned';
    logEventActivity(
      db,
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

export function endActiveQuestionTurn(
  db: DatabaseSync,
  params: {
    event: EventRecord;
    roundId: string;
    actorUserId: string;
    actorRole: string;
  },
) {
  const { event, roundId, actorUserId, actorRole } = params;
  assertEventAllowsAuctionOps(event);

  return runInTransaction(db, () => {
    const roundRow = queryOne<DbRoundRow>(
      db,
      `SELECT * FROM auction_rounds WHERE id = ? AND event_id = ?`,
      roundId,
      event.id,
    );
    if (!roundRow) throw new Error('Active round turn not found.');
    if (roundRow.status === 'ROUND_COMPLETED') {
      throw new Error('This round turn is already completed.');
    }

    const now = new Date().toISOString();
    const txCount =
      queryOne<{ cnt: number }>(db, `SELECT COUNT(*) as cnt FROM transactions WHERE round_id = ?`, roundId)
        ?.cnt ?? 0;

    // Never mark an unanswered skipped question as completed; preserve any completed credit transactions intact
    if (roundRow.question_id && txCount === 0) {
      db.prepare(
        `UPDATE questions SET used_in_round_id = NULL, skipped_at = ?, skipped_in_stage = ? WHERE id = ?`,
      ).run(now, event.activeStageRound ?? 1, roundRow.question_id);
    }

    const summary =
      txCount > 0
        ? 'Turn ended manually by organizer (resolved transactions preserved).'
        : 'Turn ended manually by organizer (question marked skipped).';

    db.prepare(
      `UPDATE auction_rounds SET status = 'ROUND_COMPLETED', outcome_summary = ?, attempt_started_at = NULL, attempt_deadline_at = NULL, updated_at = ? WHERE id = ?`,
    ).run(summary, now, roundId);

    logEventActivity(
      db,
      event.id,
      actorUserId,
      actorRole,
      'ROUND_ENDED_MANUALLY',
      `Auction #${roundRow.round_number} ended manually by organizer.`,
    );

    return mapRoundRow(queryOne<DbRoundRow>(db, `SELECT * FROM auction_rounds WHERE id = ?`, roundId)!);
  });
}

export function endEventFromLiveRoom(
  db: DatabaseSync,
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

  return runInTransaction(db, () => {
    const activeTurn = queryOne<{ id: string }>(
      db,
      `SELECT id FROM auction_rounds WHERE event_id = ? AND status != 'ROUND_COMPLETED'`,
      event.id,
    );
    if (activeTurn) {
      throw new Error('End or complete the active live question before ending the event.');
    }

    const now = new Date().toISOString();
    db.prepare(`UPDATE events SET status = 'COMPLETED', updated_at = ? WHERE id = ?`).run(
      now,
      event.id,
    );

    logEventActivity(
      db,
      event.id,
      actorUserId,
      actorRole,
      'EVENT_ENDED',
      'Event manually ended and finalized by organizer.',
    );

    return { status: 'COMPLETED' as const };
  });
}

interface DbRecoverySessionRow {
  id: string;
  event_id: string;
  team_id: string;
  chosen_topic: string;
  chosen_index: number;
  topics_json: string;
  question_id: string | null;
  started_at: string;
  deadline_at: string;
  status: 'PENDING_ANSWER' | 'COMPLETED_WIN' | 'COMPLETED_LOSS' | 'EXPIRED';
  reward_awarded: number;
  created_at: string;
  updated_at: string;
}

function loadPublicRecoveryQuestion(db: DatabaseSync, questionId: string | null) {
  if (!questionId) return null;
  const q = queryOne<{
    id: string;
    category: string;
    difficulty: string;
    question_type: string;
    prompt: string;
    options_json: string;
    images_json: string;
  }>(
    db,
    `SELECT id, category, difficulty, question_type, prompt, options_json, images_json FROM questions WHERE id = ?`,
    questionId,
  );
  if (!q) return null;
  return {
    id: q.id,
    category: q.category,
    difficulty: q.difficulty,
    questionType: (q.question_type || 'MCQ') as 'MCQ' | 'NUMERICAL' | 'DESCRIPTIVE',
    prompt: q.prompt,
    options: JSON.parse(q.options_json || '[]') as string[],
    images: JSON.parse(q.images_json || '[]'),
  };
}

function expireRecoverySessionIfNeeded(
  db: DatabaseSync,
  event: EventRecord,
  session: DbRecoverySessionRow,
  actorUserId: string,
): DbRecoverySessionRow {
  if (session.status !== 'PENDING_ANSWER') return session;
  if (Date.now() <= new Date(session.deadline_at).getTime()) return session;

  const nowIso = new Date().toISOString();
  db.prepare(
    `UPDATE recovery_sessions SET status = 'EXPIRED', reward_awarded = 0, updated_at = ? WHERE id = ?`,
  ).run(nowIso, session.id);
  db.prepare(`UPDATE teams SET recovery_used = recovery_used + 1 WHERE id = ? AND recovery_used = 0`).run(
    session.team_id,
  );
  const team = queryOne<{ name: string }>(db, `SELECT name FROM teams WHERE id = ?`, session.team_id);
  logEventActivity(
    db,
    event.id,
    actorUserId,
    'SYSTEM_TIMER',
    'RECOVERY_EXPIRED',
    `${team?.name ?? session.team_id} timed out on Recovery Spin Wheel (0 credit penalty).`,
  );
  return { ...session, status: 'EXPIRED', reward_awarded: 0, updated_at: nowIso };
}

export function spinRecoveryWheel(
  db: DatabaseSync,
  event: EventRecord,
  teamId: string,
  userId: string,
) {
  assertEventAllowsAuctionOps(event);

  const outcome = runInTransaction(db, () => {
    const team = queryOne<{
      id: string;
      name: string;
      balance: number;
      recovery_used: number;
      status: 'ACTIVE' | 'DISQUALIFIED';
    }>(db, `SELECT id, name, balance, recovery_used, status FROM teams WHERE id = ? AND event_id = ?`, teamId, event.id);

    if (!team) throw new Error('Team not found.');

    const existing = queryOne<DbRecoverySessionRow>(
      db,
      `SELECT * FROM recovery_sessions WHERE event_id = ? AND team_id = ?`,
      event.id,
      team.id,
    );

    if (existing) {
      const checked = expireRecoverySessionIfNeeded(db, event, existing, userId);
      if (checked.status === 'PENDING_ANSWER') {
        const topics = JSON.parse(checked.topics_json) as string[];
        const remainingSeconds = Math.max(
          1,
          Math.ceil((new Date(checked.deadline_at).getTime() - Date.now()) / 1000),
        );
        return {
          expired: false as const,
          resumed: true,
          chosenTopic: checked.chosen_topic,
          chosenIndex: checked.chosen_index,
          topics,
          answerTimeSeconds: remainingSeconds,
          rewardAmount: event.config.recoveryRule.rewardAmount,
          startedAt: checked.started_at,
          deadlineAt: checked.deadline_at,
          question: loadPublicRecoveryQuestion(db, checked.question_id),
        };
      }
      if (checked.status === 'EXPIRED') {
        return { expired: true as const };
      }
      throw new Error('Team has already used its recovery spin for this event.');
    }

    const completedRound = queryOne<{ id: string }>(
      db,
      `SELECT id FROM auction_rounds WHERE event_id = ? AND status = 'ROUND_COMPLETED' LIMIT 1`,
      event.id,
    );

    const elig = checkRecoveryEligibility({
      team: {
        balance: team.balance,
        recoveryUsed: team.recovery_used,
        status: team.status,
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
    const chosenTopic = topics[chosenIndex];

    const question = queryOne<{ id: string }>(
      db,
      `SELECT id
       FROM questions
       WHERE event_id = ? AND LOWER(category) = LOWER(?) AND is_recovery_pool = 1
       ORDER BY RANDOM() LIMIT 1`,
      event.id,
      chosenTopic,
    );

    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const answerTimeSeconds = event.config.recoveryRule.answerTimeSeconds;
    const deadlineIso = new Date(now + answerTimeSeconds * 1000).toISOString();
    const sessionId = `rec_${crypto.randomUUID()}`;

    db.prepare(
      `INSERT INTO recovery_sessions (
        id, event_id, team_id, chosen_topic, chosen_index, topics_json,
        question_id, started_at, deadline_at, status, reward_awarded, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_ANSWER', 0, ?, ?)`,
    ).run(
      sessionId,
      event.id,
      team.id,
      chosenTopic,
      chosenIndex,
      JSON.stringify(topics),
      question?.id ?? null,
      nowIso,
      deadlineIso,
      nowIso,
      nowIso,
    );

    logEventActivity(
      db,
      event.id,
      userId,
      'TEAM_LEAD',
      'RECOVERY_SPIN',
      `${team.name} spun the Recovery Wheel and landed on "${chosenTopic}".`,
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
      question: loadPublicRecoveryQuestion(db, question?.id ?? null),
    };
  });

  if (outcome.expired) {
    throw new DeadlineExpiredError('Recovery session expired before an answer was submitted.');
  }
  return outcome;
}

export function resolveRecoveryAnswer(
  db: DatabaseSync,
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
  const { event, teamId, questionId, selectedOption, isCorrectOverride, timedOut, actorUserId } = params;
  assertEventAllowsAuctionOps(event);

  const outcome = runInTransaction(db, () => {
    const team = queryOne<{ id: string; name: string }>(
      db,
      `SELECT id, name FROM teams WHERE id = ? AND event_id = ?`,
      teamId,
      event.id,
    );
    if (!team) throw new Error('Team not found.');

    const session = queryOne<DbRecoverySessionRow>(
      db,
      `SELECT * FROM recovery_sessions WHERE event_id = ? AND team_id = ?`,
      event.id,
      team.id,
    );
    if (!session) {
      throw new Error('No recovery session started for this team. Spin the wheel first.');
    }
    if (session.status !== 'PENDING_ANSWER') {
      throw new Error('Recovery challenge has already been completed or expired.');
    }

    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const deadlinePassed = now > new Date(session.deadline_at).getTime();

    if (timedOut || deadlinePassed) {
      db.prepare(
        `UPDATE recovery_sessions SET status = 'EXPIRED', reward_awarded = 0, updated_at = ? WHERE id = ?`,
      ).run(nowIso, session.id);
      db.prepare(`UPDATE teams SET recovery_used = recovery_used + 1 WHERE id = ? AND recovery_used = 0`).run(
        team.id,
      );
      logEventActivity(
        db,
        event.id,
        actorUserId,
        'TEAM_LEAD',
        'RECOVERY_EXPIRED',
        `${team.name} timed out on the recovery challenge (0 credit penalty).`,
      );
      return {
        rejectedLate: !timedOut && deadlinePassed,
        isCorrect: false,
        rewardAwarded: 0,
      };
    }

    const effectiveQuestionId = session.question_id ?? questionId;
    let isCorrect = false;
    if (typeof isCorrectOverride === 'boolean') {
      isCorrect = isCorrectOverride;
    } else if (effectiveQuestionId && selectedOption !== undefined) {
      const q = queryOne<{ correct_answer: string }>(
        db,
        `SELECT correct_answer FROM questions WHERE id = ? AND event_id = ?`,
        effectiveQuestionId,
        event.id,
      );
      if (!q) throw new Error('Recovery question not found.');
      isCorrect = q.correct_answer.trim().toLowerCase() === selectedOption.trim().toLowerCase();
    } else {
      throw new Error('Please choose an answer option.');
    }

    db.prepare(`UPDATE teams SET recovery_used = recovery_used + 1 WHERE id = ? AND recovery_used = 0`).run(
      team.id,
    );

    if (isCorrect) {
      const reward = event.config.recoveryRule.rewardAmount;
      applyTeamCreditDelta(db, {
        eventId: event.id,
        teamId: team.id,
        roundId: null,
        delta: reward,
        type: 'RECOVERY_REWARD',
        reason: `Recovery Spin Wheel correct answer reward (+${reward} cr)`,
        adminUserId: actorUserId,
        idempotencyKey: `recovery-${event.id}-${team.id}`,
      });
      db.prepare(
        `UPDATE recovery_sessions SET status = 'COMPLETED_WIN', reward_awarded = ?, updated_at = ? WHERE id = ?`,
      ).run(reward, nowIso, session.id);
      logEventActivity(
        db,
        event.id,
        actorUserId,
        'TEAM_LEAD',
        'RECOVERY_WON',
        `${team.name} answered the recovery challenge correctly (+${reward} cr)!`,
      );
      return { rejectedLate: false, isCorrect: true, rewardAwarded: reward };
    }

    db.prepare(
      `UPDATE recovery_sessions SET status = 'COMPLETED_LOSS', reward_awarded = 0, updated_at = ? WHERE id = ?`,
    ).run(nowIso, session.id);
    logEventActivity(
      db,
      event.id,
      actorUserId,
      'TEAM_LEAD',
      'RECOVERY_MISSED',
      `${team.name} missed the recovery challenge (0 credit penalty).`,
    );
    return { rejectedLate: false, isCorrect: false, rewardAwarded: 0 };
  });

  if (outcome.rejectedLate) {
    throw new DeadlineExpiredError('Recovery answer deadline has expired.');
  }

  return { isCorrect: outcome.isCorrect, rewardAwarded: outcome.rewardAwarded };
}

export function getFilteredLiveState(
  db: DatabaseSync,
  event: EventRecord,
  access: {
    role: string | null;
    canManageQuestions: boolean;
    canOperateAuction: boolean;
    userId: string | undefined;
  },
) {
  // Automatically enforce expired bidding & answer deadlines using server time
  processExpiredBiddingDeadline(db, event);
  processExpiredAnswerDeadline(db, event);

  const teams = queryAll<{
    id: string;
    name: string;
    logoUrl: string | null;
    avatarUrl: string | null;
    balance: number;
    correctAnswers: number;
    incorrectAnswers: number;
    recoveryUsed: number;
    status: 'ACTIVE' | 'DISQUALIFIED';
  }>(
    db,
    `SELECT id, name, logo_url as logoUrl, avatar_url as avatarUrl, balance, correct_answers as correctAnswers,
            incorrect_answers as incorrectAnswers, recovery_used as recoveryUsed, status
     FROM teams WHERE event_id = ? ORDER BY balance DESC, correct_answers DESC, created_at ASC`,
    event.id,
  );

  let myTeamId: string | null = null;
  if (access.userId) {
    myTeamId =
      queryOne<{ team_id: string }>(
        db,
        `SELECT team_id FROM team_members WHERE event_id = ? AND user_id = ?`,
        event.id,
        access.userId,
      )?.team_id ?? null;
  }

  const latestRoundRow = queryOne<DbRoundRow>(
    db,
    `SELECT * FROM auction_rounds WHERE event_id = ? ORDER BY round_number DESC LIMIT 1`,
    event.id,
  );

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

  if (latestRoundRow) {
    const round = mapRoundRow(latestRoundRow);
    const isAdminOrOrg = access.canOperateAuction || access.canManageQuestions;
    const isQuestionVisible =
      isAdminOrOrg ||
      round.status === 'QUESTION_REVEALED' ||
      round.status === 'FIRST_BIDDER_ANSWERING' ||
      round.status === 'SECOND_BIDDER_ANSWERING' ||
      round.status === 'AUCTION_COMPLETED' ||
      round.status === 'ROUND_COMPLETED';

    const isAnswerVisible = isAdminOrOrg || Boolean(round.answerRevealed);

    let questionPayload = null;
    if (round.questionId && isQuestionVisible) {
      const q = queryOne<{
        id: string;
        category: string;
        difficulty: string;
        question_type: string;
        prompt: string;
        options_json: string;
        images_json: string;
        correct_answer: string;
        explanation: string | null;
      }>(db, `SELECT * FROM questions WHERE id = ?`, round.questionId);
      if (q) {
        const allMainQuestions = queryAll<{ id: string; difficulty: string }>(
          db,
          `SELECT id, difficulty FROM questions WHERE event_id = ? AND is_recovery_pool = 0 ORDER BY created_at ASC`,
          event.id,
        );
        const sortedMain = [...allMainQuestions].sort((a, b) => {
          const ai = event.config.levels.findIndex(
            (l) => l.key.toUpperCase() === a.difficulty.toUpperCase(),
          );
          const bi = event.config.levels.findIndex(
            (l) => l.key.toUpperCase() === b.difficulty.toUpperCase(),
          );
          return (ai >= 0 ? ai : 99) - (bi >= 0 ? bi : 99);
        });
        const idxInAll = sortedMain.findIndex((item) => item.id === q.id);
        questionPayload = {
          id: q.id,
          questionNumber: idxInAll >= 0 ? idxInAll + 1 : undefined,
          totalQuestions: sortedMain.length > 0 ? sortedMain.length : undefined,
          category: q.category,
          difficulty: q.difficulty,
          questionType: (q.question_type || 'MCQ') as 'MCQ' | 'NUMERICAL' | 'DESCRIPTIVE',
          prompt: q.prompt,
          options: JSON.parse(q.options_json || '[]') as string[],
          images: JSON.parse(q.images_json || '[]'),
          ...(isAnswerVisible ? { correctAnswer: q.correct_answer, explanation: q.explanation } : {}),
        };
      }
    }

    const roundBids = queryAll<{
      id: string;
      eventId: string;
      roundId: string;
      teamId: string;
      submittedByUserId: string;
      amount: number;
      isPass: number;
      status: Bid['status'];
      rank: number | null;
      createdAt: string;
      updatedAt: string;
    }>(
      db,
      `SELECT id, event_id as eventId, round_id as roundId, team_id as teamId,
              submitted_by_user_id as submittedByUserId, amount, is_pass as isPass,
              status, rank, created_at as createdAt, updated_at as updatedAt
       FROM bids WHERE round_id = ?`,
      round.id,
    );

    const myBidRow = myTeamId ? roundBids.find((b) => b.teamId === myTeamId) : undefined;
    const bidsRevealed =
      isAdminOrOrg ||
      round.status === 'REVEALING_BIDS' ||
      round.status === 'QUESTION_REVEALED' ||
      round.status === 'FIRST_BIDDER_ANSWERING' ||
      round.status === 'SECOND_BIDDER_ANSWERING' ||
      round.status === 'AUCTION_COMPLETED' ||
      round.status === 'ROUND_COMPLETED';

    currentRound = {
      ...round,
      rankedBidders: bidsRevealed ? round.rankedBidders : [],
      question: questionPayload,
      myBid: myBidRow
        ? { ...myBidRow, isPass: Boolean(myBidRow.isPass) }
        : null,
      submittedTeamIds: roundBids.map((b) => b.teamId),
    };
  }

  const completedRound = queryOne<{ id: string }>(
    db,
    `SELECT id FROM auction_rounds WHERE event_id = ? AND status = 'ROUND_COMPLETED' LIMIT 1`,
    event.id,
  );
  const myTeam = myTeamId ? teams.find((t) => t.id === myTeamId) : undefined;
  let activeRecoverySession: {
    chosenTopic: string;
    chosenIndex: number;
    topics: string[];
    answerTimeSeconds: number;
    rewardAmount: number;
    startedAt: string;
    deadlineAt: string;
    question: ReturnType<typeof loadPublicRecoveryQuestion>;
  } | null = null;

  if (myTeam) {
    const recRow = queryOne<DbRecoverySessionRow>(
      db,
      `SELECT * FROM recovery_sessions WHERE event_id = ? AND team_id = ?`,
      event.id,
      myTeam.id,
    );
    if (recRow && recRow.status === 'PENDING_ANSWER') {
      const checked = runInTransaction(db, () =>
        expireRecoverySessionIfNeeded(db, event, recRow, access.userId ?? event.ownerUserId),
      );
      if (checked.status === 'PENDING_ANSWER') {
        activeRecoverySession = {
          chosenTopic: checked.chosen_topic,
          chosenIndex: checked.chosen_index,
          topics: JSON.parse(checked.topics_json) as string[],
          answerTimeSeconds: Math.max(
            1,
            Math.ceil((new Date(checked.deadline_at).getTime() - Date.now()) / 1000),
          ),
          rewardAmount: event.config.recoveryRule.rewardAmount,
          startedAt: checked.started_at,
          deadlineAt: checked.deadline_at,
          question: loadPublicRecoveryQuestion(db, checked.question_id),
        };
      }
    }
  }

  const refreshedMyTeam = myTeamId
    ? queryOne<{ balance: number; recovery_used: number; status: 'ACTIVE' | 'DISQUALIFIED' }>(
        db,
        `SELECT balance, recovery_used, status FROM teams WHERE id = ?`,
        myTeamId,
      )
    : undefined;

  const recoveryEligibility = refreshedMyTeam
    ? checkRecoveryEligibility({
        team: {
          balance: refreshedMyTeam.balance,
          recoveryUsed: refreshedMyTeam.recovery_used,
          status: refreshedMyTeam.status,
        },
        config: event.config,
        hasCompletedRound: Boolean(completedRound),
      })
    : { eligible: false, reason: 'Join a team to use recovery.' };

  const recentActivities = queryAll(
    db,
    `SELECT id, actor_role as actorRole, type, message, created_at as createdAt
     FROM event_activities WHERE event_id = ? ORDER BY created_at DESC LIMIT 20`,
    event.id,
  );

  const recentTransactions = queryAll(
    db,
    `SELECT tx.id, tx.team_id as teamId, t.name as teamName, tx.amount, tx.new_balance as newBalance,
            tx.type, tx.reason, tx.created_at as createdAt
     FROM transactions tx
     JOIN teams t ON t.id = tx.team_id
     WHERE tx.event_id = ? ORDER BY tx.created_at DESC LIMIT 20`,
    event.id,
  );

  // Strictly organizer-only question selector & stage console (never sent to teams, spectators, or projector)
  let organizerQuestionConsole:
    | {
        activeStageRound: number;
        stages: Array<{
          stageNumber: number;
          key: string;
          label: string;
          openingBid: number;
          rewardMultiplier: number;
          answerTimeSeconds: number;
          totalQuestions: number;
          completedCount: number;
          skippedCount: number;
          remainingCount: number;
        }>;
        questions: Array<{
          id: string;
          questionNumber: number;
          stageNumber: number;
          category: string;
          difficulty: string;
          questionType: string;
          prompt: string;
          options: string[];
          correctAnswer: string;
          images: unknown[];
          diagramCount: number;
          usedInRoundId: string | null;
          skippedAt: string | null;
          skippedInStage: number | null;
          status: 'AVAILABLE' | 'COMPLETED' | 'SKIPPED';
        }>;
      }
    | undefined;

  if (access.canOperateAuction) {
    const rawQuestions = queryAll<{
      id: string;
      category: string;
      difficulty: string;
      questionType: string;
      prompt: string;
      optionsJson: string;
      correctAnswer: string;
      imagesJson: string;
      usedInRoundId: string | null;
      skippedAt: string | null;
      skippedInStage: number | null;
    }>(
      db,
      `SELECT id, category, difficulty, question_type as questionType, prompt,
              options_json as optionsJson, correct_answer as correctAnswer,
              images_json as imagesJson, used_in_round_id as usedInRoundId,
              skipped_at as skippedAt, skipped_in_stage as skippedInStage
       FROM questions
       WHERE event_id = ? AND is_recovery_pool = 0
       ORDER BY created_at ASC`,
      event.id,
    );

    const perStageCounters = new Map<number, number>();
    const questions = rawQuestions.map((q) => {
      const stageIdx = event.config.levels.findIndex(
        (l) => l.key.toUpperCase() === q.difficulty.toUpperCase(),
      );
      const stageNumber = stageIdx >= 0 ? stageIdx + 1 : 1;
      const num = (perStageCounters.get(stageNumber) ?? 0) + 1;
      perStageCounters.set(stageNumber, num);
      const imgs = JSON.parse(q.imagesJson || '[]') as unknown[];
      const status: 'AVAILABLE' | 'COMPLETED' | 'SKIPPED' = q.usedInRoundId
        ? 'COMPLETED'
        : q.skippedAt
          ? 'SKIPPED'
          : 'AVAILABLE';
      return {
        id: q.id,
        questionNumber: num,
        stageNumber,
        category: q.category,
        difficulty: q.difficulty,
        questionType: q.questionType || 'MCQ',
        prompt: q.prompt,
        options: JSON.parse(q.optionsJson || '[]') as string[],
        correctAnswer: q.correctAnswer,
        images: imgs,
        diagramCount: imgs.length,
        usedInRoundId: q.usedInRoundId,
        skippedAt: q.skippedAt,
        skippedInStage: q.skippedInStage,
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

export function processAllExpiredDeadlines(
  db: DatabaseSync,
  onProcessed?: (eventId: string) => void,
) {
  const nowIso = new Date().toISOString();
  const expiredEvents = queryAll<{ id: string }>(
    db,
    `SELECT DISTINCT event_id as id
     FROM auction_rounds
     WHERE (status IN ('FIRST_BIDDER_ANSWERING', 'SECOND_BIDDER_ANSWERING')
            AND attempt_deadline_at IS NOT NULL
            AND attempt_deadline_at < ?)
        OR (status = 'BIDDING_OPEN'
            AND bidding_deadline_at IS NOT NULL
            AND bidding_deadline_at < ?)`,
    nowIso,
    nowIso,
  );

  for (const row of expiredEvents) {
    const evtRow = queryOne<Record<string, unknown>>(
      db,
      `SELECT e.*, o.name as organization_name FROM events e JOIN organizations o ON o.id = e.organization_id WHERE e.id = ?`,
      row.id,
    );
    if (!evtRow) continue;
    const evt: EventRecord = {
      id: String(evtRow.id),
      organizationId: String(evtRow.organization_id),
      organizationName: evtRow.organization_name ? String(evtRow.organization_name) : undefined,
      ownerUserId: String(evtRow.owner_user_id),
      templateId: String(evtRow.template_id),
      name: String(evtRow.name),
      subtitle: evtRow.subtitle ? String(evtRow.subtitle) : null,
      tagline: evtRow.tagline ? String(evtRow.tagline) : null,
      description: String(evtRow.description),
      category: String(evtRow.category),
      mode: evtRow.mode as EventRecord['mode'],
      venue: evtRow.venue ? String(evtRow.venue) : null,
      startsAt: String(evtRow.starts_at),
      endsAt: evtRow.ends_at ? String(evtRow.ends_at) : null,
      registrationDeadline: evtRow.registration_deadline ? String(evtRow.registration_deadline) : null,
      status: evtRow.status as EventRecord['status'],
      visibility: evtRow.visibility as EventRecord['visibility'],
      inviteCode: String(evtRow.invite_code),
      themeColor: String(evtRow.theme_color),
      logoUrl: evtRow.logo_url ? String(evtRow.logo_url) : null,
      bannerUrl: evtRow.banner_url ? String(evtRow.banner_url) : null,
      offlineModeActive: Boolean(evtRow.offline_mode_active),
      config: JSON.parse(String(evtRow.config_json)),
      createdAt: String(evtRow.created_at),
      updatedAt: String(evtRow.updated_at),
    };
    const bidRes = processExpiredBiddingDeadline(db, evt);
    if (bidRes.processed && onProcessed) {
      onProcessed(evt.id);
    }
    const res = processExpiredAnswerDeadline(db, evt);
    if (res.processed && onProcessed) {
      onProcessed(evt.id);
    }
  }
}
