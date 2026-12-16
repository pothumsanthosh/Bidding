import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { hashPassword } from './crypto.js';
import type { FirebaseCreatorAdminClient } from './firebaseAdmin.js';
import { runInTransaction } from '../db/schema.js';

export const DEFAULT_CREATOR_EMAIL = 'pothumsanthosh@gmail.com';
export const MIN_CREATOR_PASSWORD_LENGTH = 10;

export interface InitializeCreatorOptions {
  email?: string;
  password: string;
  displayName?: string;
  resetPassword?: boolean;
}

export interface InitializeCreatorResult {
  action: 'created' | 'linked' | 'updated';
  userId: string;
  email: string;
  firebaseUid: string;
  platformRole: 'CREATOR';
  firebaseProviderIds: string[];
  firebaseEmailVerified: boolean;
  firebaseDisabled: boolean;
}

export interface CreatorPreconditionState {
  existingCreators: Array<{ id: string; email: string; firebase_uid: string | null }>;
  existingCreator?: { id: string; email: string; firebase_uid: string | null };
  existingEmailRow?: {
    id: string;
    email: string;
    platform_role: string;
    firebase_uid: string | null;
  };
  targetRow?: { id: string; email: string; firebase_uid: string | null; platform_role?: string };
}

/**
 * Validates database Creator preconditions before prompting for passwords or calling Firebase Admin.
 */
export function assertCreatorBootstrapPreconditions(
  db: DatabaseSync,
  rawEmail: string = DEFAULT_CREATOR_EMAIL,
  resetPassword = false,
): CreatorPreconditionState {
  const email = rawEmail.trim().toLowerCase();
  if (!email || !email.includes('@')) {
    throw new Error('A valid Creator email address is required.');
  }

  const existingCreators = db
    .prepare(
      `SELECT id, email, firebase_uid FROM users WHERE platform_role IN ('CREATOR', 'PLATFORM_OWNER')`,
    )
    .all() as Array<{ id: string; email: string; firebase_uid: string | null }>;

  if (existingCreators.length > 1) {
    throw new Error(
      'Multiple CREATOR accounts exist in the database. Refusing to proceed; reconcile manually.',
    );
  }

  const existingCreator = existingCreators[0];
  const existingEmailRow = db
    .prepare(`SELECT id, email, platform_role, firebase_uid FROM users WHERE LOWER(email) = ?`)
    .get(email) as
    | { id: string; email: string; platform_role: string; firebase_uid: string | null }
    | undefined;

  const isSeedPlaceholderCreator =
    Boolean(existingCreator) &&
    !existingCreator!.firebase_uid &&
    existingCreator!.email.toLowerCase() === 'creator@auctionhub.io';

  if (existingCreator?.firebase_uid) {
    if (existingCreator.email.toLowerCase() !== email) {
      throw new Error(
        `A Creator account (${existingCreator.email}) is already initialized and linked to Firebase. Duplicate Creator creation is prohibited.`,
      );
    }
    if (!resetPassword) {
      throw new Error(
        `Creator account (${existingCreator.email}) is already initialized and linked to Firebase UID ${existingCreator.firebase_uid}. Pass --reset-password only if you intend to rotate credentials.`,
      );
    }
  } else if (existingEmailRow && existingCreator && existingEmailRow.id !== existingCreator.id) {
    if (!isSeedPlaceholderCreator) {
      throw new Error(
        `Email ${email} already belongs to a ${existingEmailRow.platform_role} account while another Creator (${existingCreator.email}) exists.`,
      );
    }
  }

  const targetRow =
    existingEmailRow && existingCreator && existingEmailRow.id !== existingCreator.id
      ? existingEmailRow
      : existingCreator ?? existingEmailRow;

  return {
    existingCreators,
    existingCreator,
    existingEmailRow,
    targetRow,
  };
}

/**
 * Safely creates or links the single AUCTION HUB Platform Owner (CREATOR)
 * using the Firebase Admin SDK and updates the authoritative SQLite record.
 * Never deletes existing users, never creates duplicate CREATOR rows, and
 * never logs or returns plaintext passwords.
 */
export async function initializeCreatorAccount(
  db: DatabaseSync,
  adminClient: FirebaseCreatorAdminClient,
  options: InitializeCreatorOptions,
): Promise<InitializeCreatorResult> {
  const email = (options.email ?? DEFAULT_CREATOR_EMAIL).trim().toLowerCase();
  const password = options.password;
  const displayName = (options.displayName ?? 'Platform Owner').trim() || 'Platform Owner';

  const { existingCreator, existingEmailRow, targetRow } = assertCreatorBootstrapPreconditions(
    db,
    email,
    Boolean(options.resetPassword),
  );

  if (!password || password.length < MIN_CREATOR_PASSWORD_LENGTH) {
    throw new Error(
      `Creator password must be at least ${MIN_CREATOR_PASSWORD_LENGTH} characters long.`,
    );
  }

  const existingFirebaseUser = await adminClient.getUserByEmail(email);
  if (
    targetRow?.firebase_uid &&
    existingFirebaseUser &&
    targetRow.firebase_uid !== existingFirebaseUser.uid
  ) {
    throw new Error(
      'Database Creator Firebase UID does not match the Firebase Authentication user UID for this email.',
    );
  }

  let firebaseUid: string;
  let syncedUser;
  if (!existingFirebaseUser) {
    syncedUser = await adminClient.createUser({
      email,
      password,
      displayName,
    });
    firebaseUid = syncedUser.uid;
  } else {
    firebaseUid = existingFirebaseUser.uid;
    syncedUser = await adminClient.updateUser(firebaseUid, {
      password,
      displayName,
      emailVerified: true,
      disabled: false,
    });
  }

  // Assign CREATOR role exclusively on the backend via Firebase Custom Claims
  await adminClient.setCustomUserClaims(firebaseUid, {
    ...(existingFirebaseUser?.customClaims ?? {}),
    role: 'CREATOR',
  });

  // Re-read Firebase user record to confirm password provider & active state
  const verifiedUser = (await adminClient.getUserByEmail(email)) ?? syncedUser;
  if (verifiedUser.disabled) {
    throw new Error('Firebase Creator account is disabled after initialization.');
  }
  if (!verifiedUser.providerIds.includes('password')) {
    throw new Error(
      `Firebase Auth account ${email} does not list 'password' in providerData (${verifiedUser.providerIds.join(', ') || 'none'}). Ensure Email/Password sign-in is enabled in Firebase Console.`,
    );
  }

  const now = new Date().toISOString();
  const passwordHash = hashPassword(password);
  let userId: string;
  let action: InitializeCreatorResult['action'];

  runInTransaction(db, () => {
    if (existingCreator && existingEmailRow && existingEmailRow.id !== existingCreator.id) {
      // Non-destructively demote the unlinked seed placeholder (never delete users),
      // then promote & link the existing target email row to CREATOR.
      db.prepare(
        `UPDATE users SET platform_role = 'USER', updated_at = ? WHERE id = ?`,
      ).run(now, existingCreator.id);

      userId = existingEmailRow.id;
      action = 'linked';
      db.prepare(
        `UPDATE users
         SET email = ?, firebase_uid = ?, password_hash = ?, display_name = ?, platform_role = 'CREATOR', status = 'ACTIVE', updated_at = ?
         WHERE id = ?`,
      ).run(email, firebaseUid, passwordHash, displayName, now, userId);
    } else if (targetRow) {
      userId = targetRow.id;
      action = targetRow.firebase_uid ? 'updated' : 'linked';
      db.prepare(
        `UPDATE users
         SET email = ?, firebase_uid = ?, password_hash = ?, display_name = ?, platform_role = 'CREATOR', status = 'ACTIVE', updated_at = ?
         WHERE id = ?`,
      ).run(email, firebaseUid, passwordHash, displayName, now, userId);
    } else {
      userId = `usr_creator_${crypto.randomUUID()}`;
      action = 'created';
      db.prepare(
        `INSERT INTO users (id, email, password_hash, firebase_uid, display_name, platform_role, status, preferred_theme, reduced_motion, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'CREATOR', 'ACTIVE', 'dark', 0, ?, ?)`,
      ).run(userId, email, passwordHash, firebaseUid, displayName, now, now);
    }
  });

  return {
    action: action!,
    userId: userId!,
    email,
    firebaseUid,
    platformRole: 'CREATOR',
    firebaseProviderIds: verifiedUser.providerIds,
    firebaseEmailVerified: verifiedUser.emailVerified,
    firebaseDisabled: verifiedUser.disabled,
  };
}
