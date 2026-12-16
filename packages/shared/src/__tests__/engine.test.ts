import { describe, expect, it } from 'vitest';
import {
  ELECTRONIC_AUCTION_CONFIG,
  EVENT_TEMPLATES,
  checkRecoveryEligibility,
  getEligibleBonusTeamIds,
  hasEventPermission,
  hasPlatformPermission,
  rankBids,
  resolveAnswerAttempt,
  validateBid,
} from '../index.js';

describe('Phase 1 — Shared RBAC & Configurable Auction Engine', () => {
  it('enforces portal and event role permissions accurately', () => {
    expect(hasPlatformPermission('CREATOR', 'platform:monitor')).toBe(true);
    expect(hasPlatformPermission('CREATOR', 'event:create')).toBe(false);
    expect(hasPlatformPermission('ORGANIZER', 'event:create')).toBe(true);
    expect(hasPlatformPermission('USER', 'event:create')).toBe(false);
    expect(hasPlatformPermission('ORGANIZER', 'portal:organizer')).toBe(true);
    expect(hasPlatformPermission('USER', 'portal:user')).toBe(true);

    expect(hasEventPermission('CREATOR', 'EVENT_ORGANIZER', 'event:configure')).toBe(false);
    expect(hasEventPermission('CREATOR', 'EVENT_ORGANIZER', 'event:operate_auction')).toBe(false);
    expect(hasEventPermission('ORGANIZER', 'EVENT_ORGANIZER', 'event:configure')).toBe(true);
    expect(hasEventPermission('ORGANIZER', 'EVENT_ORGANIZER', 'event:delete')).toBe(true);
    expect(hasEventPermission('ORGANIZER', 'EVENT_ORGANIZER', 'event:lifecycle')).toBe(true);
    expect(hasEventPermission('ORGANIZER', 'EVENT_ORGANIZER', 'event:adjust_credits')).toBe(true);
    expect(hasEventPermission('USER', 'TEAM_LEAD', 'event:submit_bid')).toBe(true);
    expect(hasEventPermission('USER', 'TEAM_LEAD', 'event:adjust_credits')).toBe(false);
    expect(hasEventPermission('USER', 'TEAM_MEMBER', 'event:submit_bid')).toBe(false);
    expect(hasEventPermission('USER', 'SPECTATOR', 'event:view_public')).toBe(true);
    expect(hasEventPermission('USER', 'SPECTATOR', 'event:view_private')).toBe(false);

    expect(
      hasEventPermission('ORGANIZER', 'EVENT_ADMIN', 'event:operate_auction', {
        canOperateAuction: true,
        canAdjustCredits: false,
      }),
    ).toBe(true);
    expect(
      hasEventPermission('ORGANIZER', 'EVENT_ADMIN', 'event:adjust_credits', {
        canOperateAuction: true,
        canAdjustCredits: false,
      }),
    ).toBe(false);
  });

  it('includes Electronic Auction template with exact IETE rules', () => {
    const iete = EVENT_TEMPLATES.find((t) => t.id === 'electronic-auction-iete');
    expect(iete).toBeDefined();
    expect(iete?.name).toBe('ELECTRONIC AUCTION');
    expect(iete?.defaultConfig.startingCredits).toBe(5000);
    expect(iete?.defaultConfig.teamSize).toBe(4);
    expect(iete?.defaultConfig.maxAnswerOpportunities).toBe(2);
    expect(iete?.defaultConfig.levels.map((l) => [l.key, l.openingBid, l.rewardMultiplier, l.answerTimeSeconds])).toEqual([
      ['EASY', 100, 1.5, 30],
      ['MEDIUM', 200, 2, 30],
      ['HARD', 300, 3, 30],
    ]);
  });

  it('validates bids against opening bid, multiples of 100, balance, and pass', () => {
    const hard = ELECTRONIC_AUCTION_CONFIG.levels[2];
    expect(
      validateBid({
        amount: 300,
        isPass: false,
        teamBalance: 5000,
        level: hard,
        config: ELECTRONIC_AUCTION_CONFIG,
      }).valid,
    ).toBe(true);

    expect(
      validateBid({
        amount: 200,
        isPass: false,
        teamBalance: 5000,
        level: hard,
        config: ELECTRONIC_AUCTION_CONFIG,
      }).valid,
    ).toBe(false);

    expect(
      validateBid({
        amount: 350,
        isPass: false,
        teamBalance: 5000,
        level: hard,
        config: ELECTRONIC_AUCTION_CONFIG,
      }).valid,
    ).toBe(false);

    expect(
      validateBid({
        amount: 6000,
        isPass: false,
        teamBalance: 5000,
        level: hard,
        config: ELECTRONIC_AUCTION_CONFIG,
      }).valid,
    ).toBe(false);

    expect(
      validateBid({
        amount: 0,
        isPass: true,
        teamBalance: 5000,
        level: hard,
        config: ELECTRONIC_AUCTION_CONFIG,
      }).valid,
    ).toBe(true);
  });

  it('ranks non-pass bids descending and breaks ties by earliest timestamp', () => {
    const ranked = rankBids([
      { id: 'b1', teamId: 't1', teamName: 'Alpha', amount: 0, isPass: true, createdAt: '2026-12-15T10:00:00Z' },
      { id: 'b2', teamId: 't2', teamName: 'Beta', amount: 1000, isPass: false, createdAt: '2026-12-15T10:00:05Z' },
      { id: 'b3', teamId: 't3', teamName: 'Gamma', amount: 1000, isPass: false, createdAt: '2026-12-15T10:00:02Z' },
      { id: 'b4', teamId: 't4', teamName: 'Delta', amount: 1500, isPass: false, createdAt: '2026-12-15T10:00:09Z' },
    ]);
    expect(ranked.map((r) => [r.rank, r.teamId, r.amount])).toEqual([
      [1, 't4', 1500],
      [2, 't3', 1000],
      [3, 't2', 1000],
    ]);
  });

  it('calculates payout, penalty, and max-2-opportunity escalation correctly', () => {
    const round = {
      rewardMultiplier: 4,
      maxAnswerAttempts: 2,
      activeAttemptIndex: 0,
      rankedBidders: [
        { teamId: 't1', teamName: 'A', amount: 1000, rank: 1, bidId: 'b1', submittedAt: '' },
        { teamId: 't2', teamName: 'B', amount: 800, rank: 2, bidId: 'b2', submittedAt: '' },
        { teamId: 't3', teamName: 'C', amount: 600, rank: 3, bidId: 'b3', submittedAt: '' },
      ],
    };

    const win1 = resolveAnswerAttempt({
      bidAmount: 1000,
      isCorrect: true,
      round,
      config: ELECTRONIC_AUCTION_CONFIG,
    });
    expect(win1.totalPayout).toBe(4000);
    expect(win1.netBalanceDelta).toBe(3000);
    expect(win1.roundCompleted).toBe(true);

    const lose1 = resolveAnswerAttempt({
      bidAmount: 1000,
      isCorrect: false,
      round,
      config: ELECTRONIC_AUCTION_CONFIG,
    });
    expect(lose1.netBalanceDelta).toBe(-1000);
    expect(lose1.shouldAdvanceToNextBidder).toBe(true);
    expect(lose1.nextAttemptIndex).toBe(1);

    const lose2 = resolveAnswerAttempt({
      bidAmount: 800,
      isCorrect: false,
      round: { ...round, activeAttemptIndex: 1 },
      config: ELECTRONIC_AUCTION_CONFIG,
    });
    expect(lose2.netBalanceDelta).toBe(-800);
    expect(lose2.shouldAdvanceToNextBidder).toBe(false);
    expect(lose2.roundCompleted).toBe(true);
  });

  it('enforces round participation bonus once per team per round and recovery wheel rules', () => {
    const eligibleIds = getEligibleBonusTeamIds({
      bidsInRound: [
        { teamId: 't1', isPass: false, amount: 500 },
        { teamId: 't2', isPass: true, amount: 0 },
        { teamId: 't3', isPass: false, amount: 300 },
      ],
      alreadyRewardedTeamIds: new Set(['t3']),
      config: ELECTRONIC_AUCTION_CONFIG,
    });
    expect(eligibleIds).toEqual(['t1', 't2']);

    expect(
      checkRecoveryEligibility({
        team: { balance: 4800, recoveryUsed: 0, status: 'ACTIVE' },
        config: ELECTRONIC_AUCTION_CONFIG,
        hasCompletedRound: true,
      }).eligible,
    ).toBe(true);

    expect(
      checkRecoveryEligibility({
        team: { balance: 5000, recoveryUsed: 0, status: 'ACTIVE' },
        config: ELECTRONIC_AUCTION_CONFIG,
        hasCompletedRound: true,
      }).eligible,
    ).toBe(false);

    expect(
      checkRecoveryEligibility({
        team: { balance: 4200, recoveryUsed: 1, status: 'ACTIVE' },
        config: ELECTRONIC_AUCTION_CONFIG,
        hasCompletedRound: true,
      }).eligible,
    ).toBe(false);
  });
});
