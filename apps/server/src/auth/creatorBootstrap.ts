import crypto from 'node:crypto';
import { hashPassword } from './crypto.js';
import type { FirebaseCreatorAdminClient } from './firebaseAdmin.js';
import { COLLECTIONS, encodeLockPart, type FirestoreDb } from '../db/firestoreTypes.js';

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

export interface CreatorSummaryRow {
  id: string;
  email: string;
  firebase_uid: string | null;
  platform_role?: string;
}

export interface CreatorPreconditionState {
  existingCreators: CreatorSummaryRow[];
  existingCreator?: CreatorSummaryRow;
  existingEmailRow?: {
    id: string;
    email: string;
    platform_role: string;
    firebase_uid: string | null;
  };
  targetRow?: CreatorSummaryRow;
}

function toCreatorSummary(doc: Record<string, unknown>, id: string): CreatorSummaryRow {
  return {
    id: String(doc.id ?? id),
    email: String(doc.email ?? ''),
    firebase_uid: (doc.firebaseUid ?? doc.firebase_uid ?? null) as string | null,
    platform_role: String(doc.platformRole ?? doc.platform_role ?? 'USER'),
  };
}

/**
 * Validates database Creator preconditions before prompting for passwords or calling Firebase Admin.
 */
export async function assertCreatorBootstrapPreconditions(
  db: FirestoreDb,
  rawEmail: string = DEFAULT_CREATOR_EMAIL,
  resetPassword = false,
): Promise<CreatorPreconditionState> {
  const email = rawEmail.trim().toLowerCase();
  if (!email || !email.includes('@')) {
    throw new Error('A valid Creator email address is required.');
  }

  const creatorSnap = await db
    .collection(COLLECTIONS.users)
    .where('platformRole', 'in', ['CREATOR', 'PLATFORM_OWNER'])
    .get();

  const existingCreators = creatorSnap.docs.map((d) => toCreatorSummary(d.data()!, d.id));

  if (existingCreators.length > 1) {
    throw new Error(
      'Multiple CREATOR accounts exist in the database. Refusing to proceed; reconcile manually.',
    );
  }

  const existingCreator = existingCreators[0];
  const byEmailSnap = await db
    .collection(COLLECTIONS.users)
    .where('emailLower', '==', email)
    .limit(1)
    .get();
  let existingEmailDoc = byEmailSnap.docs[0]?.data();
  if (!existingEmailDoc) {
    const exactSnap = await db
      .collection(COLLECTIONS.users)
      .where('email', '==', email)
      .limit(1)
      .get();
    existingEmailDoc = exactSnap.docs[0]?.data();
  }

  const existingEmailRow = existingEmailDoc
    ? {
        id: String(existingEmailDoc.id ?? ''),
        email: String(existingEmailDoc.email ?? ''),
        platform_role: String(existingEmailDoc.platformRole ?? existingEmailDoc.platform_role ?? 'USER'),
        firebase_uid: (existingEmailDoc.firebaseUid ?? existingEmailDoc.firebase_uid ?? null) as
          | string
          | null,
      }
    : undefined;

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
 * using the Firebase Admin SDK and updates the authoritative Firestore user record.
 * Never deletes existing users, never creates duplicate CREATOR rows, and
 * never logs or returns plaintext passwords.
 */
export async function initializeCreatorAccount(
  db: FirestoreDb,
  adminClient: FirebaseCreatorAdminClient,
  options: InitializeCreatorOptions,
): Promise<InitializeCreatorResult> {
  const email = (options.email ?? DEFAULT_CREATOR_EMAIL).trim().toLowerCase();
  const password = options.password;
  const displayName = (options.displayName ?? 'Platform Owner').trim() || 'Platform Owner';

  const { existingCreator, existingEmailRow, targetRow } =
    await assertCreatorBootstrapPreconditions(db, email, Boolean(options.resetPassword));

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
  let userId!: string;
  let action!: InitializeCreatorResult['action'];

  await db.runTransaction(async (tx) => {
    const singletonRef = db.collection(COLLECTIONS.uniqueLocks).doc('creator_singleton');
    const singletonSnap = await tx.get(singletonRef);
    const emailLockRef = db
      .collection(COLLECTIONS.uniqueLocks)
      .doc(`user_email_${encodeLockPart(email)}`);

    if (existingCreator && existingEmailRow && existingEmailRow.id !== existingCreator.id) {
      userId = existingEmailRow.id;
      action = 'linked';
      const oldCreatorRef = db.collection(COLLECTIONS.users).doc(existingCreator.id);
      const targetUserRef = db.collection(COLLECTIONS.users).doc(userId);
      const [oldSnap, targetSnap] = await Promise.all([tx.get(oldCreatorRef), tx.get(targetUserRef)]);

      if (oldSnap.exists) {
        tx.update(oldCreatorRef, { platformRole: 'USER', updatedAt: now });
      }
      if (targetSnap.exists) {
        tx.update(targetUserRef, {
          email,
          emailLower: email,
          firebaseUid,
          passwordHash,
          displayName,
          platformRole: 'CREATOR',
          status: 'ACTIVE',
          updatedAt: now,
        });
      }
    } else if (targetRow) {
      userId = targetRow.id;
      action = targetRow.firebase_uid ? 'updated' : 'linked';
      const targetUserRef = db.collection(COLLECTIONS.users).doc(userId);
      await tx.get(targetUserRef);
      tx.update(targetUserRef, {
        email,
        emailLower: email,
        firebaseUid,
        passwordHash,
        displayName,
        platformRole: 'CREATOR',
        status: 'ACTIVE',
        updatedAt: now,
      });
    } else {
      if (singletonSnap.exists) {
        throw new Error('A Creator singleton lock already exists in Firestore.');
      }
      userId = `usr_creator_${crypto.randomUUID()}`;
      action = 'created';
      tx.set(db.collection(COLLECTIONS.users).doc(userId), {
        id: userId,
        email,
        emailLower: email,
        passwordHash,
        firebaseUid,
        displayName,
        avatarUrl: null,
        platformRole: 'CREATOR',
        status: 'ACTIVE',
        preferredTheme: 'dark',
        reducedMotion: false,
        createdAt: now,
        updatedAt: now,
      });
    }

    tx.set(singletonRef, {
      userId,
      email,
      firebaseUid,
      updatedAt: now,
    });
    tx.set(emailLockRef, {
      userId,
      email,
      updatedAt: now,
    });
  });

  return {
    action,
    userId,
    email,
    firebaseUid,
    platformRole: 'CREATOR',
    firebaseProviderIds: verifiedUser.providerIds,
    firebaseEmailVerified: verifiedUser.emailVerified,
    firebaseDisabled: verifiedUser.disabled,
  };
}
