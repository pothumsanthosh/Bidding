import { z } from 'zod';

export const signupSchema = z.object({
  email: z.string().trim().email('Valid email is required'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
  displayName: z.string().trim().min(2, 'Display name must be at least 2 characters').max(60),
  portalRole: z.enum(['CREATOR', 'ORGANIZER', 'USER']).default('USER'),
  organizationName: z.string().trim().min(2).max(80).optional(),
  organizationType: z
    .enum(['COLLEGE', 'UNIVERSITY', 'CLUB', 'COMPANY', 'INDIVIDUAL', 'ASSOCIATION'])
    .optional(),
});

export const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
  expectedPortal: z.enum(['CREATOR', 'ORGANIZER', 'USER']).optional(),
});

export const eventLevelSchema = z.object({
  key: z.string().trim().min(1).max(32),
  label: z.string().trim().min(1).max(40),
  openingBid: z.number().int().min(0),
  bidIncrement: z.number().int().min(1),
  rewardMultiplier: z.number().min(1).max(20),
  answerTimeSeconds: z.number().int().min(5).max(300),
  biddingTimeSeconds: z.number().int().min(5).max(300).optional(),
});

export const eventConfigSchema = z.object({
  participationMode: z.enum(['TEAM', 'INDIVIDUAL']),
  teamSize: z.number().int().min(1).max(20),
  maxTeams: z.number().int().min(2).max(500),
  registrationMethod: z.enum(['INVITE_CODE', 'JOIN_LINK', 'OPEN', 'APPROVAL_REQUIRED']),
  startingCredits: z.number().int().min(0).max(1000000),
  biddingType: z.enum(['BLIND_SEALED', 'OPEN_ASCENDING']),
  bidMultiple: z.number().int().min(1).max(10000),
  categories: z.array(z.string().trim().min(1)).min(1),
  levels: z.array(eventLevelSchema).min(1),
  maxAnswerOpportunities: z.number().int().min(1).max(10),
  allowPass: z.boolean(),
  allowSimultaneousAllTeams: z.boolean(),
  participationBonus: z.object({
    enabled: z.boolean(),
    amount: z.number().int().min(0).max(100000),
    requireBidOrPass: z.boolean(),
    oncePerRound: z.boolean(),
  }),
  recoveryRule: z.object({
    enabled: z.boolean(),
    thresholdBalance: z.number().int().min(0),
    maxUsesPerEvent: z.number().int().min(0).max(10),
    answerTimeSeconds: z.number().int().min(5).max(300),
    rewardAmount: z.number().int().min(0),
    penaltyAmount: z.number().int().min(0),
    topics: z.array(z.string().trim().min(1)),
  }),
  creditManagementMode: z.enum(['AUTOMATIC', 'MANUAL', 'HYBRID']),
  requireAdminApprovalForManualCredits: z.boolean(),
  incorrectPenaltyMode: z.enum(['FORFEIT_BID', 'NONE', 'CUSTOM_PERCENT']),
});

export const mediaImageRefSchema = z.object({
  id: z.string().min(1),
  url: z.string().min(1).max(500),
  caption: z.string().trim().max(300).nullable().optional(),
  focalX: z.number().min(0).max(100).optional(),
  focalY: z.number().min(0).max(100).optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});

export const createEventSchema = z.object({
  organizationId: z.string().min(1).optional(),
  organizationName: z.string().trim().min(2).max(100).optional(),
  templateId: z.string().min(1),
  name: z.string().trim().min(3, 'Event name is required').max(120),
  subtitle: z.string().trim().max(160).nullable().optional(),
  tagline: z.string().trim().max(160).nullable().optional(),
  description: z.string().trim().min(10, 'Description must be at least 10 characters').max(4000),
  category: z.string().trim().min(2).max(80),
  mode: z.enum(['ONLINE', 'OFFLINE_VENUE', 'HYBRID']),
  venue: z.string().trim().max(200).nullable().optional(),
  startsAt: z.string().min(1),
  endsAt: z.string().nullable().optional(),
  registrationDeadline: z.string().nullable().optional(),
  visibility: z.enum(['PUBLIC', 'PRIVATE']),
  themeColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  logoUrl: z.string().max(500).nullable().optional(),
  bannerUrl: z.string().max(500).nullable().optional(),
  coverUrl: z.string().max(500).nullable().optional(),
  posterUrl: z.string().max(500).nullable().optional(),
  galleryImages: z.array(mediaImageRefSchema).max(12).optional(),
  publishNow: z.boolean().optional(),
  config: eventConfigSchema,
});

export const submitBidSchema = z.object({
  teamId: z.string().min(1),
  amount: z.number().int().min(0),
  isPass: z.boolean().default(false),
});

export const manualCreditSchema = z.object({
  teamId: z.string().min(1),
  direction: z.enum(['CREDIT', 'DEBIT']),
  amount: z.number().int().positive('Amount must be greater than zero'),
  reason: z.string().trim().min(3, 'Reason is required').max(300),
  roundId: z.string().nullable().optional(),
  idempotencyKey: z.string().min(8).max(128),
});

export const ALL_TEAMS_BONUS_TARGET = '__ALL_TEAMS__';

export const manualBonusSchema = z.object({
  teamId: z.string().min(1, 'Please select a team'),
  amount: z.number().int('Bonus amount must be a whole number').positive('Bonus amount must be greater than zero'),
  reason: z.string().trim().min(1, 'Reason cannot be empty').max(300),
  idempotencyKey: z.string().min(8).max(128),
});

export const createQuestionSchema = z
  .object({
    category: z.string().trim().min(1).max(100),
    difficulty: z.string().trim().min(1).max(32),
    questionType: z.enum(['MCQ', 'NUMERICAL', 'DESCRIPTIVE']).default('MCQ'),
    prompt: z.string().trim().min(5).max(2000),
    options: z.array(z.string().trim().min(1)).max(6).default([]),
    correctAnswer: z.string().trim().min(1),
    explanation: z.string().trim().max(1000).nullable().optional(),
    images: z.array(mediaImageRefSchema).max(6).default([]),
    isRecoveryPool: z.boolean().default(false),
  })
  .superRefine((val, ctx) => {
    if (val.questionType === 'MCQ' && val.options.length < 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['options'],
        message: 'MCQ questions require at least 2 answer options.',
      });
    }
  });

export const offlineBatchSchema = z.object({
  batchReference: z.string().trim().min(3).max(80),
  entries: z
    .array(
      z.object({
        id: z.string().min(1),
        teamId: z.string().min(1),
        roundNumber: z.number().int().min(1).nullable(),
        actionType: z.enum([
          'OFFLINE_BID_WIN',
          'OFFLINE_BID_LOSS',
          'OFFLINE_BONUS',
          'OFFLINE_RECOVERY_WIN',
          'OFFLINE_MANUAL_ADJUSTMENT',
        ]),
        amount: z.number().int(),
        reason: z.string().trim().min(2).max(300),
        externalSlipRef: z.string().trim().min(1).max(80),
      }),
    )
    .min(1),
  confirmCommit: z.boolean().default(false),
});
