import crypto from 'node:crypto';
import { ELECTRONIC_AUCTION_CONFIG } from '@auction-hub/shared';
import { hashPassword } from '../auth/crypto.js';
import type { BootstrapCreatorConfig } from '../config.js';
import { insertElectronicAuction40Pack } from '../data/electronicAuction40.js';
import { publishEventSync } from '../realtime/eventSync.js';
import {
  COLLECTIONS,
  commitChunkedBatch,
  encodeLockPart,
  type FirestoreDb,
  type FirestoreDocRef,
} from './firestoreTypes.js';

export interface SeedOptions {
  includeDemoData?: boolean;
  bootstrapCreator?: BootstrapCreatorConfig;
}

export async function seedInitialData(
  db: FirestoreDb,
  mediaDir?: string,
  options?: SeedOptions,
): Promise<void> {
  if (mediaDir) {
    (db as unknown as { __mediaDir?: string }).__mediaDir = mediaDir;
  }
  const now = new Date().toISOString();
  const isProduction = process.env.NODE_ENV === 'production';
  const shouldSeedDemo =
    !isProduction && (options?.includeDemoData ?? process.env.SEED_DEMO_DATA !== 'false');

  const psRef = db.collection(COLLECTIONS.platformSettings).doc('default');
  const psSnap = await psRef.get();
  if (!psSnap.exists) {
    await psRef.set({
      id: 'default',
      platformName: 'AUCTION HUB',
      tagline: 'CREATE. COMPETE. CONQUER.',
      logoUrl: null,
      primaryAccent: '#43D9C5',
      allowPublicSignup: true,
      updatedAt: now,
    });
  }

  if (options?.bootstrapCreator) {
    const creatorsSnap = await db
      .collection(COLLECTIONS.users)
      .where('platformRole', 'in', ['CREATOR', 'PLATFORM_OWNER'])
      .limit(1)
      .get();
    const normalizedEmail = options.bootstrapCreator.email.trim().toLowerCase();
    const emailSnap = await db
      .collection(COLLECTIONS.users)
      .where('emailLower', '==', normalizedEmail)
      .limit(1)
      .get();

    if (creatorsSnap.empty && emailSnap.empty) {
      const uid = `usr_creator_${crypto.randomUUID()}`;
      await db.collection(COLLECTIONS.users).doc(uid).set({
        id: uid,
        email: normalizedEmail,
        emailLower: normalizedEmail,
        passwordHash: hashPassword(options.bootstrapCreator.password),
        firebaseUid: null,
        displayName: options.bootstrapCreator.displayName,
        avatarUrl: null,
        platformRole: 'CREATOR',
        status: 'ACTIVE',
        preferredTheme: 'dark',
        reducedMotion: false,
        createdAt: now,
        updatedAt: now,
      });
      await db
        .collection(COLLECTIONS.uniqueLocks)
        .doc('creator_singleton')
        .set({ userId: uid, email: normalizedEmail, createdAt: now });
      await db
        .collection(COLLECTIONS.uniqueLocks)
        .doc(`user_email_${encodeLockPart(normalizedEmail)}`)
        .set({ userId: uid, email: normalizedEmail, createdAt: now });
    }
  }

  if (!shouldSeedDemo) {
    return;
  }

  const creatorSnap = await db
    .collection(COLLECTIONS.users)
    .where('platformRole', '==', 'CREATOR')
    .limit(1)
    .get();

  if (!creatorSnap.empty) {
    const existingCreator = creatorSnap.docs[0]!;
    const orgUserSnap = await db
      .collection(COLLECTIONS.users)
      .where('emailLower', '==', 'organizer@college.edu')
      .limit(1)
      .get();
    const existingOrganizer = orgUserSnap.docs[0];

    if (existingOrganizer) {
      if (!existingCreator.data()?.firebaseUid) {
        await existingCreator.ref.update({ displayName: 'Platform Owner' });
      }
      const orgRef = db.collection(COLLECTIONS.organizations).doc('org_iete_forum');
      if ((await orgRef.get()).exists) {
        await orgRef.update({ ownerUserId: existingOrganizer.id });
      }
      const evtRef = db.collection(COLLECTIONS.events).doc('evt_iete_electronic_auction');
      const evtSnap = await evtRef.get();
      if (evtSnap.exists) {
        await evtRef.update({ ownerUserId: existingOrganizer.id });
        const emRef = db
          .collection(COLLECTIONS.eventMembers)
          .doc(`evt_iete_electronic_auction_${existingOrganizer.id}`);
        if (!(await emRef.get()).exists) {
          await emRef.set({
            id: `em_${crypto.randomUUID()}`,
            eventId: 'evt_iete_electronic_auction',
            userId: existingOrganizer.id,
            role: 'EVENT_ORGANIZER',
            permissions: {},
            joinedAt: now,
          });
        }
      }
    }
    return;
  }

  const creatorId = 'usr_creator_main';
  const organizerId = 'usr_iete_organizer';
  const user1Id = 'usr_participant_alpha';
  const user2Id = 'usr_participant_beta';
  const orgId = 'org_iete_forum';
  const eventId = 'evt_iete_electronic_auction';
  const team1Id = 'team_silicon_titans';
  const team2Id = 'team_pulse_pioneers';
  const startsAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 3).toISOString();

  const ops: Array<{ kind: 'set'; ref: FirestoreDocRef; data: Record<string, unknown> }> = [
    {
      kind: 'set',
      ref: db.collection(COLLECTIONS.users).doc(creatorId),
      data: {
        id: creatorId,
        email: 'creator@auctionhub.io',
        emailLower: 'creator@auctionhub.io',
        passwordHash: hashPassword('CreatorPass123!'),
        firebaseUid: null,
        displayName: 'Platform Owner',
        avatarUrl: null,
        platformRole: 'CREATOR',
        status: 'ACTIVE',
        preferredTheme: 'dark',
        reducedMotion: false,
        createdAt: now,
        updatedAt: now,
      },
    },
    {
      kind: 'set',
      ref: db.collection(COLLECTIONS.uniqueLocks).doc('creator_singleton'),
      data: { userId: creatorId, email: 'creator@auctionhub.io', createdAt: now },
    },
    {
      kind: 'set',
      ref: db.collection(COLLECTIONS.users).doc(organizerId),
      data: {
        id: organizerId,
        email: 'organizer@college.edu',
        emailLower: 'organizer@college.edu',
        passwordHash: hashPassword('OrganizerPass123!'),
        firebaseUid: null,
        displayName: 'IETE Event Organizer',
        avatarUrl: null,
        platformRole: 'ORGANIZER',
        status: 'ACTIVE',
        preferredTheme: 'dark',
        reducedMotion: false,
        createdAt: now,
        updatedAt: now,
      },
    },
    {
      kind: 'set',
      ref: db.collection(COLLECTIONS.users).doc(user1Id),
      data: {
        id: user1Id,
        email: 'user.alpha@college.edu',
        emailLower: 'user.alpha@college.edu',
        passwordHash: hashPassword('UserPass123!'),
        firebaseUid: null,
        displayName: 'Arjun Mehta',
        avatarUrl: null,
        platformRole: 'USER',
        status: 'ACTIVE',
        preferredTheme: 'dark',
        reducedMotion: false,
        createdAt: now,
        updatedAt: now,
      },
    },
    {
      kind: 'set',
      ref: db.collection(COLLECTIONS.users).doc(user2Id),
      data: {
        id: user2Id,
        email: 'user.beta@college.edu',
        emailLower: 'user.beta@college.edu',
        passwordHash: hashPassword('UserPass123!'),
        firebaseUid: null,
        displayName: 'Priya Nair',
        avatarUrl: null,
        platformRole: 'USER',
        status: 'ACTIVE',
        preferredTheme: 'dark',
        reducedMotion: false,
        createdAt: now,
        updatedAt: now,
      },
    },
    {
      kind: 'set',
      ref: db.collection(COLLECTIONS.organizations).doc(orgId),
      data: {
        id: orgId,
        name: 'IETE Student Forum',
        slug: 'iete-student-forum',
        type: 'CLUB',
        ownerUserId: organizerId,
        logoUrl: null,
        description: 'Official technical chapter hosting engineering competitions.',
        createdAt: now,
      },
    },
    {
      kind: 'set',
      ref: db.collection(COLLECTIONS.events).doc(eventId),
      data: {
        id: eventId,
        organizationId: orgId,
        organizationName: 'IETE Student Forum',
        ownerUserId: organizerId,
        templateId: 'electronic-auction-iete',
        name: 'ELECTRONIC AUCTION',
        subtitle: 'THE BLIND BIDDING CHALLENGE',
        tagline: 'THINK SMART. BID BLIND. WIN BIG.',
        description:
          'Flagship IETE Student Forum blind bidding electronics engineering challenge for teams of 4.',
        category: 'Engineering & Electronics',
        mode: 'HYBRID',
        venue: 'Main Auditorium & Live Arena',
        startsAt,
        endsAt: null,
        registrationDeadline: null,
        status: 'REGISTRATION_OPEN',
        visibility: 'PUBLIC',
        inviteCode: 'IETE-EA26',
        inviteCodeUpper: 'IETE-EA26',
        themeColor: '#43D9C5',
        logoUrl: null,
        bannerUrl: null,
        coverUrl: null,
        posterUrl: null,
        galleryImages: [],
        activeStageRound: 1,
        offlineModeActive: false,
        config: ELECTRONIC_AUCTION_CONFIG,
        createdAt: now,
        updatedAt: now,
      },
    },
    {
      kind: 'set',
      ref: db.collection(COLLECTIONS.eventMembers).doc(`${eventId}_${organizerId}`),
      data: {
        id: `em_${crypto.randomUUID()}`,
        eventId,
        userId: organizerId,
        role: 'EVENT_ORGANIZER',
        permissions: {},
        joinedAt: now,
      },
    },
    {
      kind: 'set',
      ref: db.collection(COLLECTIONS.teams).doc(team1Id),
      data: {
        id: team1Id,
        eventId,
        name: 'Silicon Titans',
        nameLower: 'silicon titans',
        logoUrl: null,
        avatarUrl: null,
        captainUserId: user1Id,
        inviteCode: 'TM-SILICON',
        inviteCodeUpper: 'TM-SILICON',
        balance: 5000,
        correctAnswers: 0,
        incorrectAnswers: 0,
        recoveryUsed: 0,
        status: 'ACTIVE',
        createdAt: now,
      },
    },
    {
      kind: 'set',
      ref: db.collection(COLLECTIONS.teams).doc(team2Id),
      data: {
        id: team2Id,
        eventId,
        name: 'Pulse Pioneers',
        nameLower: 'pulse pioneers',
        logoUrl: null,
        avatarUrl: null,
        captainUserId: user2Id,
        inviteCode: 'TM-PULSE',
        inviteCodeUpper: 'TM-PULSE',
        balance: 5000,
        correctAnswers: 0,
        incorrectAnswers: 0,
        recoveryUsed: 0,
        status: 'ACTIVE',
        createdAt: now,
      },
    },
    {
      kind: 'set',
      ref: db.collection(COLLECTIONS.eventMembers).doc(`${eventId}_${user1Id}`),
      data: {
        id: `em_${crypto.randomUUID()}`,
        eventId,
        userId: user1Id,
        role: 'TEAM_LEAD',
        permissions: {},
        joinedAt: now,
      },
    },
    {
      kind: 'set',
      ref: db.collection(COLLECTIONS.eventMembers).doc(`${eventId}_${user2Id}`),
      data: {
        id: `em_${crypto.randomUUID()}`,
        eventId,
        userId: user2Id,
        role: 'TEAM_LEAD',
        permissions: {},
        joinedAt: now,
      },
    },
    {
      kind: 'set',
      ref: db.collection(COLLECTIONS.teamMembers).doc(`${eventId}_${user1Id}`),
      data: {
        id: `tm_${crypto.randomUUID()}`,
        eventId,
        teamId: team1Id,
        userId: user1Id,
        role: 'TEAM_LEAD',
        joinedAt: now,
      },
    },
    {
      kind: 'set',
      ref: db.collection(COLLECTIONS.teamMembers).doc(`${eventId}_${user2Id}`),
      data: {
        id: `tm_${crypto.randomUUID()}`,
        eventId,
        teamId: team2Id,
        userId: user2Id,
        role: 'TEAM_LEAD',
        joinedAt: now,
      },
    },
    {
      kind: 'set',
      ref: db.collection(COLLECTIONS.transactions).doc(`tx_seed_${team1Id}`),
      data: {
        id: `tx_seed_${team1Id}`,
        idempotencyKey: `seed-start-${team1Id}`,
        eventId,
        teamId: team1Id,
        roundId: null,
        previousBalance: 0,
        amount: 5000,
        newBalance: 5000,
        type: 'STARTING_BALANCE',
        reason: 'Initial Electronic Auction credit allocation',
        adminUserId: organizerId,
        createdAt: now,
      },
    },
    {
      kind: 'set',
      ref: db.collection(COLLECTIONS.transactions).doc(`tx_seed_${team2Id}`),
      data: {
        id: `tx_seed_${team2Id}`,
        idempotencyKey: `seed-start-${team2Id}`,
        eventId,
        teamId: team2Id,
        roundId: null,
        previousBalance: 0,
        amount: 5000,
        newBalance: 5000,
        type: 'STARTING_BALANCE',
        reason: 'Initial Electronic Auction credit allocation',
        adminUserId: organizerId,
        createdAt: now,
      },
    },
  ];

  for (const email of [
    'creator@auctionhub.io',
    'organizer@college.edu',
    'user.alpha@college.edu',
    'user.beta@college.edu',
  ]) {
    ops.push({
      kind: 'set',
      ref: db.collection(COLLECTIONS.uniqueLocks).doc(`user_email_${encodeLockPart(email)}`),
      data: { email, createdAt: now },
    });
  }

  await commitChunkedBatch(db, ops);

  await insertElectronicAuction40Pack(db, {
    eventId,
    ownerUserId: organizerId,
    mediaDir,
    useFixedQuestionIds: true,
    includeRecoveryPool: true,
  });

  await publishEventSync(db, eventId, 'INITIAL_SEED');
}
