import type {
  AuctionRound,
  Bid,
  EventConfig,
  EventLevelConfig,
  RankedBidder,
  Team,
} from './types.js';

export interface BidValidationInput {
  amount: number;
  isPass: boolean;
  teamBalance: number;
  level: EventLevelConfig;
  config: EventConfig;
}

export interface BidValidationResult {
  valid: boolean;
  error?: string;
}

/**
 * Validates a bid against configurable event rules (opening bid, multiples, balance, pass allowance).
 */
export function validateBid(input: BidValidationInput): BidValidationResult {
  const { amount, isPass, teamBalance, level, config } = input;

  if (isPass) {
    if (!config.allowPass) {
      return { valid: false, error: 'Passing is not allowed in this event configuration.' };
    }
    if (amount !== 0) {
      return { valid: false, error: 'A pass bid must have an amount of 0.' };
    }
    return { valid: true };
  }

  if (!Number.isInteger(amount) || amount <= 0) {
    return { valid: false, error: 'Bid amount must be a positive integer.' };
  }

  if (amount < level.openingBid) {
    return {
      valid: false,
      error: `Bid must be at least the opening bid of ${level.openingBid} credits for ${level.label}.`,
    };
  }

  const step = config.bidMultiple > 0 ? config.bidMultiple : level.bidIncrement;
  if (amount % step !== 0) {
    return {
      valid: false,
      error: `Bid must be a multiple of ${step} credits.`,
    };
  }

  if (amount > teamBalance) {
    return {
      valid: false,
      error: `Insufficient balance (${teamBalance} credits available).`,
    };
  }

  return { valid: true };
}

/**
 * Ranks non-pass bids descending by amount, breaking ties by earliest submission timestamp.
 */
export function rankBids(
  bids: Array<Pick<Bid, 'id' | 'teamId' | 'amount' | 'isPass' | 'createdAt'> & { teamName: string }>,
): RankedBidder[] {
  const active = bids
    .filter((b) => !b.isPass && b.amount > 0)
    .sort((a, b) => {
      if (b.amount !== a.amount) return b.amount - a.amount;
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    });

  return active.map((b, index) => ({
    teamId: b.teamId,
    teamName: b.teamName,
    amount: b.amount,
    rank: index + 1,
    bidId: b.id,
    submittedAt: b.createdAt,
  }));
}

export interface AnswerResolutionResult {
  bidAmount: number;
  totalPayout: number;
  netBalanceDelta: number;
  shouldAdvanceToNextBidder: boolean;
  nextAttemptIndex: number | null;
  roundCompleted: boolean;
}

/**
 * Computes credit delta and escalation state for an answer attempt according to configurable rules.
 * Reward multiplier represents total payout including original bid (e.g., 1000 * 4x = 4000 total, +3000 net).
 * If a bidder answers correctly, their net delta is (totalPayout - bid) because bid is only forfeited on loss.
 */
export function resolveAnswerAttempt(params: {
  bidAmount: number;
  isCorrect: boolean;
  round: Pick<AuctionRound, 'rewardMultiplier' | 'maxAnswerAttempts' | 'activeAttemptIndex' | 'rankedBidders'>;
  config: EventConfig;
}): AnswerResolutionResult {
  const { bidAmount, isCorrect, round, config } = params;
  const maxAttempts = Math.min(round.maxAnswerAttempts, round.rankedBidders.length);

  if (isCorrect) {
    const totalPayout = Math.round(bidAmount * round.rewardMultiplier);
    const netProfit = totalPayout - bidAmount;
    return {
      bidAmount,
      totalPayout,
      netBalanceDelta: netProfit,
      shouldAdvanceToNextBidder: false,
      nextAttemptIndex: null,
      roundCompleted: true,
    };
  }

  // Incorrect or timed out
  let penalty = 0;
  if (config.incorrectPenaltyMode === 'FORFEIT_BID') {
    penalty = bidAmount;
  }

  const nextIndex = round.activeAttemptIndex + 1;
  const canEscalate = !config.allowSimultaneousAllTeams && nextIndex < maxAttempts;

  return {
    bidAmount,
    totalPayout: 0,
    netBalanceDelta: -penalty,
    shouldAdvanceToNextBidder: canEscalate,
    nextAttemptIndex: canEscalate ? nextIndex : null,
    roundCompleted: !canEscalate,
  };
}

/**
 * Determines which teams qualify for the round participation bonus (once per round, if bid or passed).
 */
export function getEligibleBonusTeamIds(params: {
  bidsInRound: Array<Pick<Bid, 'teamId' | 'isPass' | 'amount'>>;
  alreadyRewardedTeamIds: Set<string>;
  config: EventConfig;
}): string[] {
  const { bidsInRound, alreadyRewardedTeamIds, config } = params;
  if (!config.participationBonus.enabled || config.participationBonus.amount <= 0) {
    return [];
  }

  const eligible = new Set<string>();
  for (const bid of bidsInRound) {
    if (config.participationBonus.oncePerRound && alreadyRewardedTeamIds.has(bid.teamId)) {
      continue;
    }
    const validParticipation = !config.participationBonus.requireBidOrPass || bid.isPass || bid.amount > 0;
    if (validParticipation) {
      eligible.add(bid.teamId);
    }
  }
  return Array.from(eligible);
}

/**
 * Checks whether a team is eligible for the Recovery Spin Wheel.
 */
export function checkRecoveryEligibility(params: {
  team: Pick<Team, 'balance' | 'recoveryUsed' | 'status'>;
  config: EventConfig;
  hasCompletedRound: boolean;
}): { eligible: boolean; reason?: string } {
  const { team, config, hasCompletedRound } = params;

  if (!config.recoveryRule.enabled) {
    return { eligible: false, reason: 'Recovery wheel is disabled for this event.' };
  }
  if (team.status !== 'ACTIVE') {
    return { eligible: false, reason: 'Only active teams can activate recovery.' };
  }
  if (!hasCompletedRound) {
    return { eligible: false, reason: 'Recovery becomes available after at least one completed round.' };
  }
  if (team.recoveryUsed >= config.recoveryRule.maxUsesPerEvent) {
    return { eligible: false, reason: 'Team has already used its recovery spin for this event.' };
  }
  if (team.balance >= config.recoveryRule.thresholdBalance) {
    return {
      eligible: false,
      reason: `Recovery is available only when balance is below ${config.recoveryRule.thresholdBalance} credits.`,
    };
  }
  return { eligible: true };
}
