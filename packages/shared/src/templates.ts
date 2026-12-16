import type { EventConfig, EventTemplate } from './types.js';

export const IETE_RECOVERY_TOPICS = [
  'Analog Electronics',
  'Digital Electronics',
  'Communication Systems',
  'Microcontrollers and Embedded Systems',
  'Signals and Systems',
  'Electronic Devices and Circuits',
  'VLSI Technology',
  'Circuit Theory',
];

export const ELECTRONIC_AUCTION_CONFIG: EventConfig = {
  participationMode: 'TEAM',
  teamSize: 4,
  maxTeams: 25,
  registrationMethod: 'INVITE_CODE',
  startingCredits: 5000,
  biddingType: 'BLIND_SEALED',
  bidMultiple: 100,
  categories: IETE_RECOVERY_TOPICS,
  levels: [
    {
      key: 'EASY',
      label: 'Easy',
      openingBid: 100,
      bidIncrement: 100,
      rewardMultiplier: 1.5,
      answerTimeSeconds: 30,
      biddingTimeSeconds: 45,
    },
    {
      key: 'MEDIUM',
      label: 'Medium',
      openingBid: 200,
      bidIncrement: 100,
      rewardMultiplier: 2,
      answerTimeSeconds: 30,
      biddingTimeSeconds: 45,
    },
    {
      key: 'HARD',
      label: 'Hard',
      openingBid: 300,
      bidIncrement: 100,
      rewardMultiplier: 3,
      answerTimeSeconds: 30,
      biddingTimeSeconds: 45,
    },
  ],
  maxAnswerOpportunities: 2,
  allowPass: true,
  allowSimultaneousAllTeams: false,
  participationBonus: {
    enabled: true,
    amount: 100,
    requireBidOrPass: true,
    oncePerRound: true,
  },
  recoveryRule: {
    enabled: true,
    thresholdBalance: 5000,
    maxUsesPerEvent: 1,
    answerTimeSeconds: 30,
    rewardAmount: 500,
    penaltyAmount: 0,
    topics: IETE_RECOVERY_TOPICS,
  },
  creditManagementMode: 'HYBRID',
  requireAdminApprovalForManualCredits: true,
  incorrectPenaltyMode: 'FORFEIT_BID',
};

export const EVENT_TEMPLATES: EventTemplate[] = [
  {
    id: 'electronic-auction-iete',
    name: 'ELECTRONIC AUCTION',
    subtitle: 'THE BLIND BIDDING CHALLENGE',
    tagline: 'THINK SMART. BID BLIND. WIN BIG.',
    description:
      'Complete 40-question IETE blind bidding championship across 3 rounds (16 Easy, 16 Medium, 8 Hard), 8 ECE topics, 2-answerer escalation, +100 round bonus, and an 8-topic Recovery Spin Wheel.',
    category: 'Engineering & Electronics',
    recommendedAudience: '50–100 students (Teams of 4)',
    badge: 'Flagship Preset',
    defaultConfig: ELECTRONIC_AUCTION_CONFIG,
    sampleCategories: IETE_RECOVERY_TOPICS,
  },
  {
    id: 'knowledge-auction',
    name: 'Knowledge Auction',
    subtitle: 'STRATEGIC SUBJECT BIDDING',
    tagline: 'WAGER ON WHAT YOU KNOW.',
    description:
      'Adaptable academic auction for universities, hackathons, and quiz clubs with 3 difficulty levels and configurable bonus rules.',
    category: 'Academic & Quiz',
    recommendedAudience: '20–120 participants',
    badge: 'University',
    defaultConfig: {
      ...ELECTRONIC_AUCTION_CONFIG,
      teamSize: 3,
      startingCredits: 3000,
      bidMultiple: 50,
      categories: ['Computer Science', 'Physics', 'Mathematics', 'AI & Data', 'General Tech'],
      levels: [
        { key: 'STANDARD', label: 'Standard', openingBid: 100, bidIncrement: 50, rewardMultiplier: 1.5, answerTimeSeconds: 30 },
        { key: 'ADVANCED', label: 'Advanced', openingBid: 250, bidIncrement: 50, rewardMultiplier: 2.5, answerTimeSeconds: 40 },
        { key: 'MASTER', label: 'Master', openingBid: 400, bidIncrement: 50, rewardMultiplier: 3.5, answerTimeSeconds: 45 },
      ],
      recoveryRule: {
        ...ELECTRONIC_AUCTION_CONFIG.recoveryRule,
        thresholdBalance: 3000,
        topics: ['Computer Science', 'Physics', 'Mathematics', 'AI & Data', 'General Tech'],
      },
    },
    sampleCategories: ['Computer Science', 'Physics', 'Mathematics', 'AI & Data', 'General Tech'],
  },
  {
    id: 'general-quiz-auction',
    name: 'General Quiz Auction',
    subtitle: 'FAST-PACED TRIVIA BIDDING',
    tagline: 'FAST READS. BOLD BIDS.',
    description:
      'Quick-turn trivia auction designed for student fests, cultural clubs, and corporate team-building sessions.',
    category: 'Trivia & Fun',
    recommendedAudience: '15–80 participants',
    badge: 'Fast Paced',
    defaultConfig: {
      ...ELECTRONIC_AUCTION_CONFIG,
      teamSize: 2,
      startingCredits: 2000,
      bidMultiple: 50,
      categories: ['World Affairs', 'Pop Culture', 'Science', 'Sports', 'History'],
      levels: [
        { key: 'EASY', label: 'Warmup', openingBid: 50, bidIncrement: 50, rewardMultiplier: 1.5, answerTimeSeconds: 20 },
        { key: 'MEDIUM', label: 'Challenge', openingBid: 150, bidIncrement: 50, rewardMultiplier: 2, answerTimeSeconds: 25 },
        { key: 'HARD', label: 'Showstopper', openingBid: 300, bidIncrement: 50, rewardMultiplier: 3, answerTimeSeconds: 30 },
      ],
      participationBonus: { enabled: true, amount: 50, requireBidOrPass: true, oncePerRound: true },
      recoveryRule: {
        enabled: false,
        thresholdBalance: 2000,
        maxUsesPerEvent: 0,
        answerTimeSeconds: 30,
        rewardAmount: 250,
        penaltyAmount: 0,
        topics: ['World Affairs', 'Science', 'History'],
      },
    },
    sampleCategories: ['World Affairs', 'Pop Culture', 'Science', 'Sports', 'History'],
  },
  {
    id: 'custom-auction',
    name: 'Custom Auction',
    subtitle: 'BUILD YOUR OWN RULES',
    tagline: 'TOTAL RULEBOOK FREEDOM.',
    description:
      'Start from a clean configurable baseline and tailor every credit rule, tier multiplier, team limit, and recovery mechanism.',
    category: 'Custom',
    recommendedAudience: 'Any group size',
    badge: 'Flexible',
    defaultConfig: {
      ...ELECTRONIC_AUCTION_CONFIG,
      categories: ['Round Category 1', 'Round Category 2'],
      recoveryRule: {
        ...ELECTRONIC_AUCTION_CONFIG.recoveryRule,
        topics: ['Bonus Topic 1', 'Bonus Topic 2', 'Bonus Topic 3', 'Bonus Topic 4'],
      },
    },
    sampleCategories: ['Round Category 1', 'Round Category 2'],
  },
];

export function getTemplateById(templateId: string): EventTemplate {
  return EVENT_TEMPLATES.find((t) => t.id === templateId) ?? EVENT_TEMPLATES[3];
}
