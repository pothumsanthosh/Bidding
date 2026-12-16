import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type { MediaAssetKind } from '@auction-hub/shared';
import { loadOptionalEnvFile } from '../config.js';
import { createAdminFirestore } from '../db/firestoreClient.js';
import {
  COLLECTIONS,
  commitChunkedBatch,
  encodeLockPart,
  type FirestoreDb,
  type FirestoreDocRef,
} from '../db/firestoreTypes.js';
import { normalizePlatformRole } from '../middleware/auth.js';
import { readMediaFile } from '../media/mediaService.js';
import {
  createCloudinaryMediaStorage,
  type MediaStorageBackend,
} from '../media/mediaStorage.js';
import { publishEventSync } from '../realtime/eventSync.js';

export interface SqliteToFirestoreReport {
  dryRun: boolean;
  sourceCounts: Record<string, number>;
  writtenDocs: Record<string, number>;
  creatorPreserved: {
    userId: string;
    email: string;
    firebaseUid: string | null;
  } | null;
  mediaUploadedToCloud: number;
  mediaInlineSvgAttached: number;
  mediaMissingFiles: string[];
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined || raw === '') return fallback;
  if (typeof raw !== 'string') return raw as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function migrateSqliteToFirestore(params: {
  sqliteDb: DatabaseSync;
  firestore: FirestoreDb;
  mediaDir?: string;
  targetMediaStorage?: MediaStorageBackend;
  dryRun?: boolean;
}): Promise<SqliteToFirestoreReport> {
  const { sqliteDb, firestore, mediaDir, targetMediaStorage, dryRun = false } = params;

  const readTable = (sql: string): Array<Record<string, unknown>> =>
    sqliteDb.prepare(sql).all() as Array<Record<string, unknown>>;

  const platformSettings = readTable(`SELECT * FROM platform_settings`);
  const users = readTable(`SELECT * FROM users`);
  const organizations = readTable(`SELECT * FROM organizations`);
  const events = readTable(`SELECT * FROM events`);
  const eventMembers = readTable(`SELECT * FROM event_members`);
  const teams = readTable(`SELECT * FROM teams`);
  const teamMembers = readTable(`SELECT * FROM team_members`);
  const questions = readTable(`SELECT * FROM questions`);
  const auctionRounds = readTable(`SELECT * FROM auction_rounds`);
  const recoverySessions = readTable(`SELECT * FROM recovery_sessions`);
  const bids = readTable(`SELECT * FROM bids`);
  const transactions = readTable(`SELECT * FROM transactions`);
  const leaderboardSnapshots = readTable(`SELECT * FROM leaderboard_snapshots`);
  const eventActivities = readTable(`SELECT * FROM event_activities`);
  const invitations = readTable(`SELECT * FROM invitations`);
  const offlineReconciliations = readTable(`SELECT * FROM offline_reconciliations`);
  const mediaAssets = readTable(`SELECT * FROM media_assets`);

  const orgNameById = new Map(organizations.map((o) => [String(o.id), String(o.name ?? '')]));

  const sourceCounts: Record<string, number> = {
    platformSettings: platformSettings.length,
    users: users.length,
    organizations: organizations.length,
    events: events.length,
    eventMembers: eventMembers.length,
    teams: teams.length,
    teamMembers: teamMembers.length,
    questions: questions.length,
    auctionRounds: auctionRounds.length,
    recoverySessions: recoverySessions.length,
    bids: bids.length,
    transactions: transactions.length,
    leaderboardSnapshots: leaderboardSnapshots.length,
    eventActivities: eventActivities.length,
    invitations: invitations.length,
    offlineReconciliations: offlineReconciliations.length,
    mediaAssets: mediaAssets.length,
  };

  const ops: Array<{ kind: 'set'; ref: FirestoreDocRef; data: Record<string, unknown> }> = [];
  const writtenDocs: Record<string, number> = {};
  const queueSet = (col: string, id: string, data: Record<string, unknown>) => {
    ops.push({ kind: 'set', ref: firestore.collection(col).doc(id), data });
    writtenDocs[col] = (writtenDocs[col] ?? 0) + 1;
  };

  for (const row of platformSettings) {
    queueSet(COLLECTIONS.platformSettings, String(row.id ?? 'default'), {
      id: String(row.id ?? 'default'),
      platformName: String(row.platform_name ?? 'AUCTION HUB'),
      tagline: String(row.tagline ?? 'CREATE. COMPETE. CONQUER.'),
      logoUrl: (row.logo_url ?? null) as string | null,
      primaryAccent: String(row.primary_accent ?? '#43D9C5'),
      allowPublicSignup: Boolean(row.allow_public_signup ?? 1),
      updatedAt: String(row.updated_at ?? new Date().toISOString()),
    });
  }

  let creatorPreserved: SqliteToFirestoreReport['creatorPreserved'] = null;
  for (const row of users) {
    const id = String(row.id);
    const email = String(row.email ?? '');
    const emailLower = email.trim().toLowerCase();
    const role = normalizePlatformRole(String(row.platform_role ?? 'USER'));
    const fbUid = (row.firebase_uid ?? null) as string | null;

    if (role === 'CREATOR') {
      creatorPreserved = { userId: id, email, firebaseUid: fbUid };
      queueSet(COLLECTIONS.uniqueLocks, 'creator_singleton', {
        userId: id,
        email: emailLower,
        firebaseUid: fbUid,
        migratedFromSqlite: true,
      });
    }
    queueSet(COLLECTIONS.uniqueLocks, `user_email_${encodeLockPart(emailLower)}`, {
      userId: id,
      email: emailLower,
    });

    queueSet(COLLECTIONS.users, id, {
      id,
      email,
      emailLower,
      passwordHash: String(row.password_hash ?? ''),
      firebaseUid: fbUid,
      displayName: String(row.display_name ?? ''),
      avatarUrl: (row.avatar_url ?? null) as string | null,
      platformRole: role,
      status: String(row.status ?? 'ACTIVE'),
      preferredTheme: (row.preferred_theme ?? 'dark') as 'dark' | 'light',
      reducedMotion: Boolean(row.reduced_motion ?? 0),
      createdAt: String(row.created_at ?? ''),
      updatedAt: String(row.updated_at ?? ''),
    });
  }

  for (const row of organizations) {
    const id = String(row.id);
    queueSet(COLLECTIONS.organizations, id, {
      id,
      name: String(row.name ?? ''),
      slug: String(row.slug ?? ''),
      type: String(row.type ?? 'CLUB'),
      ownerUserId: String(row.owner_user_id ?? ''),
      logoUrl: (row.logo_url ?? null) as string | null,
      description: (row.description ?? null) as string | null,
      createdAt: String(row.created_at ?? ''),
    });
  }

  for (const row of events) {
    const id = String(row.id);
    const inviteCode = String(row.invite_code ?? '');
    const inviteUpper = inviteCode.trim().toUpperCase();
    const orgId = String(row.organization_id ?? '');

    if (inviteUpper) {
      queueSet(COLLECTIONS.uniqueLocks, `event_invite_${encodeLockPart(inviteUpper)}`, {
        eventId: id,
        inviteCode: inviteUpper,
      });
    }

    queueSet(COLLECTIONS.events, id, {
      id,
      organizationId: orgId,
      organizationName: orgNameById.get(orgId) ?? '',
      ownerUserId: String(row.owner_user_id ?? ''),
      templateId: String(row.template_id ?? ''),
      name: String(row.name ?? ''),
      subtitle: (row.subtitle ?? null) as string | null,
      tagline: (row.tagline ?? null) as string | null,
      description: String(row.description ?? ''),
      category: String(row.category ?? ''),
      mode: String(row.mode ?? 'HYBRID'),
      venue: (row.venue ?? null) as string | null,
      startsAt: String(row.starts_at ?? ''),
      endsAt: (row.ends_at ?? null) as string | null,
      registrationDeadline: (row.registration_deadline ?? null) as string | null,
      status: String(row.status ?? 'DRAFT'),
      visibility: String(row.visibility ?? 'PUBLIC'),
      inviteCode,
      inviteCodeUpper: inviteUpper,
      themeColor: String(row.theme_color ?? '#43D9C5'),
      logoUrl: (row.logo_url ?? null) as string | null,
      bannerUrl: (row.banner_url ?? null) as string | null,
      coverUrl: (row.cover_url ?? null) as string | null,
      posterUrl: (row.poster_url ?? null) as string | null,
      galleryImages: safeJsonParse(row.gallery_json, []),
      activeStageRound: Number(row.active_stage_round ?? 1),
      offlineModeActive: Boolean(row.offline_mode_active ?? 0),
      config: safeJsonParse(row.config_json, {}),
      createdAt: String(row.created_at ?? ''),
      updatedAt: String(row.updated_at ?? ''),
    });
  }

  for (const row of eventMembers) {
    const eventId = String(row.event_id ?? '');
    const userId = String(row.user_id ?? '');
    const docId = `${eventId}_${userId}`;
    queueSet(COLLECTIONS.eventMembers, docId, {
      id: String(row.id ?? docId),
      eventId,
      userId,
      role: String(row.role ?? 'SPECTATOR'),
      permissions: safeJsonParse(row.permissions_json, {}),
      joinedAt: String(row.joined_at ?? ''),
    });
  }

  for (const row of teams) {
    const id = String(row.id);
    const eventId = String(row.event_id ?? '');
    const name = String(row.name ?? '');
    const nameLower = name.trim().toLowerCase();
    const inviteCode = String(row.invite_code ?? '');

    queueSet(COLLECTIONS.uniqueLocks, `team_name_${eventId}_${encodeLockPart(nameLower)}`, {
      teamId: id,
      eventId,
      nameLower,
    });

    queueSet(COLLECTIONS.teams, id, {
      id,
      eventId,
      name,
      nameLower,
      logoUrl: (row.logo_url ?? null) as string | null,
      avatarUrl: (row.avatar_url ?? null) as string | null,
      captainUserId: String(row.captain_user_id ?? ''),
      inviteCode,
      inviteCodeUpper: inviteCode.trim().toUpperCase(),
      balance: Number(row.balance ?? 0),
      correctAnswers: Number(row.correct_answers ?? 0),
      incorrectAnswers: Number(row.incorrect_answers ?? 0),
      recoveryUsed: Number(row.recovery_used ?? 0),
      status: String(row.status ?? 'ACTIVE'),
      createdAt: String(row.created_at ?? ''),
    });
  }

  for (const row of teamMembers) {
    const eventId = String(row.event_id ?? '');
    const userId = String(row.user_id ?? '');
    const docId = `${eventId}_${userId}`;
    queueSet(COLLECTIONS.teamMembers, docId, {
      id: String(row.id ?? docId),
      eventId,
      teamId: String(row.team_id ?? ''),
      userId,
      role: String(row.role ?? 'TEAM_MEMBER'),
      joinedAt: String(row.joined_at ?? ''),
    });
  }

  for (const row of questions) {
    const id = String(row.id);
    queueSet(COLLECTIONS.questions, id, {
      id,
      eventId: String(row.event_id ?? ''),
      category: String(row.category ?? ''),
      difficulty: String(row.difficulty ?? 'MEDIUM'),
      questionType: String(row.question_type ?? 'MCQ'),
      prompt: String(row.prompt ?? ''),
      options: safeJsonParse(row.options_json, []),
      correctAnswer: String(row.correct_answer ?? ''),
      explanation: (row.explanation ?? null) as string | null,
      images: safeJsonParse(row.images_json, []),
      usedInRoundId: (row.used_in_round_id ?? null) as string | null,
      skippedAt: (row.skipped_at ?? null) as string | null,
      skippedInStage:
        row.skipped_in_stage !== null && row.skipped_in_stage !== undefined
          ? Number(row.skipped_in_stage)
          : null,
      isRecoveryPool: Boolean(row.is_recovery_pool ?? 0),
      createdAt: String(row.created_at ?? ''),
    });
  }

  for (const row of auctionRounds) {
    const id = String(row.id);
    queueSet(COLLECTIONS.auctionRounds, id, {
      id,
      eventId: String(row.event_id ?? ''),
      roundNumber: Number(row.round_number ?? 0),
      category: String(row.category ?? ''),
      difficulty: String(row.difficulty ?? ''),
      questionId: (row.question_id ?? null) as string | null,
      openingBid: Number(row.opening_bid ?? 0),
      bidIncrement: Number(row.bid_increment ?? 0),
      rewardMultiplier: Number(row.reward_multiplier ?? 1),
      answerTimeSeconds: Number(row.answer_time_seconds ?? 30),
      biddingTimeSeconds: Number(row.bidding_time_seconds ?? 45),
      maxAnswerAttempts: Number(row.max_answer_attempts ?? 2),
      status: String(row.status ?? 'BIDDING_OPEN'),
      rankedBidders: safeJsonParse(row.ranked_bidders_json, []),
      activeAttemptIndex: Number(row.active_attempt_index ?? 0),
      biddingStartedAt: (row.bidding_started_at ?? null) as string | null,
      biddingDeadlineAt: (row.bidding_deadline_at ?? null) as string | null,
      attemptStartedAt: (row.attempt_started_at ?? null) as string | null,
      attemptDeadlineAt: (row.attempt_deadline_at ?? null) as string | null,
      pausedFromStatus: (row.paused_from_status ?? null) as string | null,
      remainingMsOnPause:
        row.remaining_ms_on_pause !== null && row.remaining_ms_on_pause !== undefined
          ? Number(row.remaining_ms_on_pause)
          : null,
      answerRevealed: Boolean(row.answer_revealed ?? 0),
      winningTeamId: (row.winning_team_id ?? null) as string | null,
      outcomeSummary: (row.outcome_summary ?? null) as string | null,
      bonusesDistributed: Boolean(row.bonuses_distributed ?? 0),
      createdAt: String(row.created_at ?? ''),
      updatedAt: String(row.updated_at ?? ''),
    });
  }

  for (const row of recoverySessions) {
    const eventId = String(row.event_id ?? '');
    const teamId = String(row.team_id ?? '');
    const docId = `${eventId}_${teamId}`;
    queueSet(COLLECTIONS.recoverySessions, docId, {
      id: String(row.id ?? docId),
      eventId,
      teamId,
      chosenTopic: String(row.chosen_topic ?? ''),
      chosenIndex: Number(row.chosen_index ?? 0),
      topics: safeJsonParse(row.topics_json, []),
      questionId: (row.question_id ?? null) as string | null,
      startedAt: String(row.started_at ?? ''),
      deadlineAt: String(row.deadline_at ?? ''),
      status: String(row.status ?? 'PENDING_ANSWER'),
      rewardAwarded: Number(row.reward_awarded ?? 0),
      createdAt: String(row.created_at ?? ''),
      updatedAt: String(row.updated_at ?? ''),
    });
  }

  for (const row of bids) {
    const id = String(row.id);
    queueSet(COLLECTIONS.bids, id, {
      id,
      eventId: String(row.event_id ?? ''),
      roundId: String(row.round_id ?? ''),
      teamId: String(row.team_id ?? ''),
      submittedByUserId: String(row.submitted_by_user_id ?? ''),
      amount: Number(row.amount ?? 0),
      isPass: Boolean(row.is_pass ?? 0),
      status: String(row.status ?? 'SUBMITTED'),
      rank: row.rank !== null && row.rank !== undefined ? Number(row.rank) : null,
      createdAt: String(row.created_at ?? ''),
      updatedAt: String(row.updated_at ?? ''),
    });
  }

  for (const row of transactions) {
    const id = String(row.id);
    const idempotencyKey = String(row.idempotency_key ?? id);
    queueSet(COLLECTIONS.uniqueLocks, `tx_idem_${encodeLockPart(idempotencyKey)}`, {
      transactionId: id,
      idempotencyKey,
      eventId: String(row.event_id ?? ''),
    });
    queueSet(COLLECTIONS.transactions, id, {
      id,
      idempotencyKey,
      eventId: String(row.event_id ?? ''),
      teamId: String(row.team_id ?? ''),
      roundId: (row.round_id ?? null) as string | null,
      previousBalance: Number(row.previous_balance ?? 0),
      amount: Number(row.amount ?? 0),
      newBalance: Number(row.new_balance ?? 0),
      type: String(row.type ?? ''),
      reason: String(row.reason ?? ''),
      adminUserId: (row.admin_user_id ?? null) as string | null,
      createdAt: String(row.created_at ?? ''),
    });
  }

  for (const row of leaderboardSnapshots) {
    const id = String(row.id);
    queueSet(COLLECTIONS.leaderboardSnapshots, id, {
      id,
      eventId: String(row.event_id ?? ''),
      roundId: (row.round_id ?? null) as string | null,
      rankings: safeJsonParse(row.rankings_json, []),
      createdAt: String(row.created_at ?? ''),
    });
  }

  for (const row of eventActivities) {
    const id = String(row.id);
    queueSet(COLLECTIONS.eventActivities, id, {
      id,
      eventId: String(row.event_id ?? ''),
      actorUserId: (row.actor_user_id ?? null) as string | null,
      actorRole: String(row.actor_role ?? ''),
      type: String(row.type ?? ''),
      message: String(row.message ?? ''),
      metadata: safeJsonParse(row.metadata_json, {}),
      createdAt: String(row.created_at ?? ''),
    });
  }

  for (const row of invitations) {
    const id = String(row.id);
    queueSet(COLLECTIONS.invitations, id, {
      id,
      eventId: String(row.event_id ?? ''),
      teamId: (row.team_id ?? null) as string | null,
      email: String(row.email ?? ''),
      role: String(row.role ?? 'TEAM_MEMBER'),
      token: String(row.token ?? ''),
      status: String(row.status ?? 'PENDING'),
      expiresAt: String(row.expires_at ?? ''),
      createdAt: String(row.created_at ?? ''),
    });
  }

  for (const row of offlineReconciliations) {
    const id = String(row.id);
    queueSet(COLLECTIONS.offlineReconciliations, id, {
      id,
      eventId: String(row.event_id ?? ''),
      batchReference: String(row.batch_reference ?? ''),
      entries: safeJsonParse(row.entries_json, []),
      preview: safeJsonParse(row.preview_json, []),
      confirmedByUserId: String(row.confirmed_by_user_id ?? ''),
      createdAt: String(row.created_at ?? ''),
    });
  }

  let mediaUploadedToCloud = 0;
  let mediaInlineSvgAttached = 0;
  const mediaMissingFiles: string[] = [];

  for (const row of mediaAssets) {
    const id = String(row.id);
    const mimeType = String(row.mime_type ?? 'image/png');
    const storageKey = String(row.storage_key ?? '');
    let storageProvider = String(row.storage_provider ?? 'local');
    let storagePath = (row.storage_path ?? null) as string | null;
    let inlineSvg: string | null = null;

    if (mediaDir && storageKey) {
      const localBytes = readMediaFile(mediaDir, storageKey);
      if (mimeType === 'image/svg+xml' && localBytes) {
        inlineSvg = localBytes.toString('utf8');
        mediaInlineSvgAttached += 1;
      }

      if (
        !dryRun &&
        targetMediaStorage &&
        (storageProvider === 'local' || !storagePath)
      ) {
        if (!localBytes) {
          mediaMissingFiles.push(id);
        } else {
          const ext = path.extname(storageKey).replace(/^\./, '') || 'png';
          const built = targetMediaStorage.buildStorageLocation({
            id,
            ext,
            kind: String(row.kind ?? 'EVENT_COVER') as MediaAssetKind,
            ownerUserId: String(row.owner_user_id ?? ''),
            eventId: (row.event_id ?? null) as string | null,
          });
          await targetMediaStorage.write(built.storagePath, localBytes, mimeType);
          storageProvider = targetMediaStorage.provider;
          storagePath = built.storagePath;
          mediaUploadedToCloud += 1;
        }
      }
    }

    queueSet(COLLECTIONS.mediaAssets, id, {
      id,
      ownerUserId: String(row.owner_user_id ?? ''),
      eventId: (row.event_id ?? null) as string | null,
      questionId: (row.question_id ?? null) as string | null,
      teamId: (row.team_id ?? null) as string | null,
      kind: String(row.kind ?? 'EVENT_COVER'),
      mimeType,
      originalName: String(row.original_name ?? ''),
      sizeBytes: Number(row.size_bytes ?? 0),
      width: Number(row.width ?? 0),
      height: Number(row.height ?? 0),
      focalX: Number(row.focal_x ?? 50),
      focalY: Number(row.focal_y ?? 50),
      storageKey,
      storageProvider,
      storagePath,
      inlineSvg,
      createdAt: String(row.created_at ?? ''),
    });
  }

  if (!dryRun) {
    await commitChunkedBatch(firestore, ops);
    for (const ev of events) {
      await publishEventSync(firestore, String(ev.id), 'SQLITE_MIGRATION');
    }
  }

  return {
    dryRun,
    sourceCounts,
    writtenDocs,
    creatorPreserved,
    mediaUploadedToCloud,
    mediaInlineSvgAttached,
    mediaMissingFiles,
  };
}

async function main() {
  loadOptionalEnvFile();

  const argv = process.argv.slice(2);
  const dryRun = argv.includes('--dry-run');
  const skipMediaUpload = argv.includes('--skip-media-upload');

  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const defaultDbPath = path.resolve(scriptDir, '../../data/auction-hub.sqlite');
  const dbPath =
    argv.find((a) => a.startsWith('--db-path='))?.slice('--db-path='.length) ||
    process.env.DB_PATH?.trim() ||
    defaultDbPath;
  const mediaDir = process.env.MEDIA_DIR?.trim() || path.resolve(path.dirname(dbPath), 'media');

  if (!fs.existsSync(dbPath)) {
    throw new Error(`SQLite source database not found at: ${dbPath}`);
  }

  const sqliteDb = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const projectId = (
      process.env.FIREBASE_PROJECT_ID ??
      process.env.VITE_FIREBASE_PROJECT_ID ??
      'bidding-68450'
    ).trim();

    const firestore = createAdminFirestore({
      projectId,
      serviceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
    });

    const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim() ?? '';
    const apiKey = process.env.CLOUDINARY_API_KEY?.trim() ?? '';
    const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim() ?? '';
    const targetMediaStorage =
      !skipMediaUpload && cloudName && apiKey && apiSecret
        ? createCloudinaryMediaStorage({
            cloudName,
            apiKey,
            apiSecret,
            folder: process.env.CLOUDINARY_FOLDER?.trim() || 'auction-hub',
            mediaDir,
          })
        : undefined;

    const report = await migrateSqliteToFirestore({
      sqliteDb,
      firestore,
      mediaDir,
      targetMediaStorage,
      dryRun,
    });

    console.log(JSON.stringify({ ok: true, report }, null, 2));
  } finally {
    sqliteDb.close();
  }
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : 'SQLite to Firestore migration failed.');
    process.exit(1);
  });
}
