export type PlatformRole = 'CREATOR' | 'ORGANIZER' | 'USER';

export type EventRole =
  | 'EVENT_ORGANIZER'
  | 'EVENT_ADMIN'
  | 'TEAM_LEAD'
  | 'TEAM_MEMBER'
  | 'SPECTATOR';

export type AccountStatus = 'ACTIVE' | 'SUSPENDED';

export type EventStatus =
  | 'DRAFT'
  | 'UPCOMING'
  | 'REGISTRATION_OPEN'
  | 'LIVE'
  | 'PAUSED'
  | 'COMPLETED'
  | 'CANCELLED';

export type EventMode = 'ONLINE' | 'OFFLINE_VENUE' | 'HYBRID';
export type EventVisibility = 'PUBLIC' | 'PRIVATE';
export type ParticipationMode = 'TEAM' | 'INDIVIDUAL';
export type RegistrationMethod = 'INVITE_CODE' | 'JOIN_LINK' | 'OPEN' | 'APPROVAL_REQUIRED';
export type BiddingType = 'BLIND_SEALED' | 'OPEN_ASCENDING';
export type CreditManagementMode = 'AUTOMATIC' | 'MANUAL' | 'HYBRID';

export type RoundStatus =
  | 'WAITING_FOR_BIDS'
  | 'BIDDING_OPEN'
  | 'BIDS_LOCKED'
  | 'REVEALING_BIDS'
  | 'QUESTION_REVEALED'
  | 'FIRST_BIDDER_ANSWERING'
  | 'SECOND_BIDDER_ANSWERING'
  | 'AUCTION_COMPLETED'
  | 'ROUND_COMPLETED'
  | 'PAUSED';

export type BidStatus =
  | 'SUBMITTED'
  | 'LOCKED'
  | 'FIRST_OPPORTUNITY'
  | 'SECOND_OPPORTUNITY'
  | 'WON'
  | 'LOST_PENALTY'
  | 'RETURNED'
  | 'PASSED';

export type TransactionType =
  | 'STARTING_BALANCE'
  | 'BID_LOCK'
  | 'BID_RETURN'
  | 'REWARD_PAYOUT'
  | 'PENALTY_DEDUCTION'
  | 'PARTICIPATION_BONUS'
  | 'RECOVERY_REWARD'
  | 'MANUAL_BONUS'
  | 'MANUAL_CREDIT'
  | 'MANUAL_DEBIT'
  | 'OFFLINE_ADJUSTMENT';

export type ConnectionStatus =
  | 'ONLINE'
  | 'RECONNECTING'
  | 'OFFLINE'
  | 'CONNECTION_RESTORED'
  | 'READY_TO_RESUME';

export type MediaAssetKind =
  | 'EVENT_COVER'
  | 'EVENT_POSTER'
  | 'EVENT_BANNER'
  | 'EVENT_GALLERY'
  | 'QUESTION_IMAGE'
  | 'TEAM_AVATAR'
  | 'TEAM_LOGO'
  | 'USER_AVATAR'
  | 'PLATFORM_LOGO';

export type QuestionType = 'MCQ' | 'NUMERICAL' | 'DESCRIPTIVE';

export interface MediaImageRef {
  id: string;
  url: string;
  caption?: string | null;
  focalX?: number;
  focalY?: number;
  width?: number;
  height?: number;
}

export interface MediaAssetRecord {
  id: string;
  ownerUserId: string;
  eventId: string | null;
  questionId: string | null;
  teamId: string | null;
  kind: MediaAssetKind;
  mimeType: string;
  originalName: string;
  sizeBytes: number;
  width: number;
  height: number;
  focalX: number;
  focalY: number;
  url: string;
  createdAt: string;
}

export interface PlatformSettings {
  id: string;
  platformName: string;
  tagline: string;
  logoUrl: string | null;
  primaryAccent: string;
  allowPublicSignup: boolean;
  updatedAt: string;
}

export interface User {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  platformRole: PlatformRole;
  status: AccountStatus;
  preferredTheme: 'dark' | 'light';
  reducedMotion: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Organization {
  id: string;
  name: string;
  slug: string;
  type: 'COLLEGE' | 'UNIVERSITY' | 'CLUB' | 'COMPANY' | 'INDIVIDUAL' | 'ASSOCIATION';
  ownerUserId: string;
  logoUrl: string | null;
  description: string | null;
  createdAt: string;
}

export interface EventLevelConfig {
  key: string;
  label: string;
  openingBid: number;
  bidIncrement: number;
  rewardMultiplier: number;
  answerTimeSeconds: number;
  biddingTimeSeconds?: number;
}

export interface ParticipationBonusConfig {
  enabled: boolean;
  amount: number;
  requireBidOrPass: boolean;
  oncePerRound: boolean;
}

export interface RecoveryRuleConfig {
  enabled: boolean;
  thresholdBalance: number;
  maxUsesPerEvent: number;
  answerTimeSeconds: number;
  rewardAmount: number;
  penaltyAmount: number;
  topics: string[];
}

export interface EventConfig {
  participationMode: ParticipationMode;
  teamSize: number;
  maxTeams: number;
  registrationMethod: RegistrationMethod;
  startingCredits: number;
  biddingType: BiddingType;
  bidMultiple: number;
  categories: string[];
  levels: EventLevelConfig[];
  maxAnswerOpportunities: number;
  allowPass: boolean;
  allowSimultaneousAllTeams: boolean;
  participationBonus: ParticipationBonusConfig;
  recoveryRule: RecoveryRuleConfig;
  creditManagementMode: CreditManagementMode;
  requireAdminApprovalForManualCredits: boolean;
  incorrectPenaltyMode: 'FORFEIT_BID' | 'NONE' | 'CUSTOM_PERCENT';
}

export interface EventRecord {
  id: string;
  organizationId: string;
  organizationName?: string;
  ownerUserId: string;
  templateId: string;
  name: string;
  subtitle: string | null;
  tagline: string | null;
  description: string;
  category: string;
  mode: EventMode;
  venue: string | null;
  startsAt: string;
  endsAt: string | null;
  registrationDeadline: string | null;
  status: EventStatus;
  visibility: EventVisibility;
  inviteCode: string;
  themeColor: string;
  logoUrl: string | null;
  bannerUrl: string | null;
  coverUrl?: string | null;
  posterUrl?: string | null;
  galleryImages?: MediaImageRef[];
  activeStageRound?: number;
  offlineModeActive: boolean;
  pausedFromStatus?: EventStatus | null;
  pausedAt?: string | null;
  runNumber?: number;
  restartingAt?: string | null;
  lastRestartedAt?: string | null;
  config: EventConfig;
  createdAt: string;
  updatedAt: string;
}

export interface EventAdminPermissions {
  canOperateAuction: boolean;
  canManageQuestions: boolean;
  canManageTeams: boolean;
  canAdjustCredits: boolean;
  canManageOffline: boolean;
}

export interface EventMember {
  id: string;
  eventId: string;
  userId: string;
  userDisplayName?: string;
  userEmail?: string;
  role: EventRole;
  permissions: EventAdminPermissions;
  joinedAt: string;
}

export interface Team {
  id: string;
  eventId: string;
  name: string;
  logoUrl: string | null;
  avatarUrl?: string | null;
  leadUserId: string;
  inviteCode: string;
  balance: number;
  correctAnswers: number;
  incorrectAnswers: number;
  recoveryUsed: number;
  status: 'ACTIVE' | 'DISQUALIFIED';
  createdAt: string;
}

export interface TeamMember {
  id: string;
  eventId: string;
  teamId: string;
  userId: string;
  displayName?: string;
  email?: string;
  role: 'TEAM_LEAD' | 'TEAM_MEMBER';
  joinedAt: string;
}

export interface Question {
  id: string;
  eventId: string;
  category: string;
  difficulty: string;
  questionType: QuestionType;
  prompt: string;
  options: string[];
  correctAnswer: string;
  explanation: string | null;
  images: MediaImageRef[];
  usedInRoundId: string | null;
  skippedAt?: string | null;
  skippedInStage?: number | null;
  isRecoveryPool: boolean;
  createdAt: string;
}

export interface PublicQuestion {
  id: string;
  category: string;
  difficulty: string;
  questionType: QuestionType;
  prompt: string;
  options: string[];
  images: MediaImageRef[];
}

export interface RankedBidder {
  teamId: string;
  teamName: string;
  amount: number;
  rank: number;
  bidId: string;
  submittedAt: string;
}

export interface AuctionRound {
  id: string;
  eventId: string;
  roundNumber: number;
  category: string;
  difficulty: string;
  questionId: string | null;
  openingBid: number;
  bidIncrement: number;
  rewardMultiplier: number;
  answerTimeSeconds: number;
  biddingTimeSeconds?: number;
  maxAnswerAttempts: number;
  status: RoundStatus;
  answerRevealed?: boolean;
  rankedBidders: RankedBidder[];
  activeAttemptIndex: number;
  biddingStartedAt?: string | null;
  biddingDeadlineAt?: string | null;
  attemptStartedAt: string | null;
  attemptDeadlineAt: string | null;
  pausedFromStatus?: RoundStatus | null;
  remainingMsOnPause?: number | null;
  winningTeamId: string | null;
  outcomeSummary: string | null;
  bonusesDistributed: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RecoverySession {
  id: string;
  eventId: string;
  teamId: string;
  chosenTopic: string;
  chosenIndex: number;
  topics: string[];
  answerTimeSeconds: number;
  rewardAmount: number;
  startedAt: string;
  deadlineAt: string;
  status: 'PENDING_ANSWER' | 'COMPLETED_WIN' | 'COMPLETED_LOSS' | 'EXPIRED';
  question: PublicQuestion | null;
}

export interface Bid {
  id: string;
  eventId: string;
  roundId: string;
  teamId: string;
  teamName?: string;
  submittedByUserId: string;
  amount: number;
  isPass: boolean;
  status: BidStatus;
  rank: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreditTransaction {
  id: string;
  idempotencyKey: string;
  eventId: string;
  teamId: string;
  teamName?: string;
  roundId: string | null;
  previousBalance: number;
  amount: number;
  newBalance: number;
  type: TransactionType;
  reason: string;
  adminUserId: string | null;
  adminName?: string | null;
  createdAt: string;
}

export interface EventActivity {
  id: string;
  eventId: string;
  actorUserId: string | null;
  actorRole: string;
  type: string;
  message: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  previousRank: number | null;
  teamId: string;
  teamName: string;
  logoUrl: string | null;
  avatarUrl?: string | null;
  balance: number;
  netChange: number;
  correctAnswers: number;
  incorrectAnswers: number;
  recoveryUsed: number;
}

export interface OfflineReconciliationEntry {
  id: string;
  teamId: string;
  roundNumber: number | null;
  actionType: 'OFFLINE_BID_WIN' | 'OFFLINE_BID_LOSS' | 'OFFLINE_BONUS' | 'OFFLINE_RECOVERY_WIN' | 'OFFLINE_MANUAL_ADJUSTMENT';
  amount: number;
  reason: string;
  externalSlipRef: string;
}

export interface OfflineReconciliationBatch {
  id: string;
  eventId: string;
  batchReference: string;
  entries: OfflineReconciliationEntry[];
  preview: {
    teamId: string;
    teamName: string;
    currentBalance: number;
    delta: number;
    projectedBalance: number;
  }[];
  confirmedByUserId: string;
  createdAt: string;
}

export interface EventTemplate {
  id: string;
  name: string;
  subtitle: string;
  tagline: string;
  description: string;
  category: string;
  recommendedAudience: string;
  badge: string;
  defaultConfig: EventConfig;
  sampleCategories: string[];
}
