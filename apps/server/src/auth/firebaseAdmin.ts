import { applicationDefault, cert, getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

export interface VerifiedFirebaseClaims {
  uid: string;
  email: string;
  emailVerified: boolean;
  signInProvider?: string;
  displayName?: string;
  picture?: string | null;
}

export type FirebaseTokenVerifier = (idToken: string) => Promise<VerifiedFirebaseClaims>;
export type FirebaseCustomTokenCreator = (
  uid: string,
  claims?: Record<string, unknown>,
) => Promise<string | null>;

export function createFirebaseCustomTokenCreator(
  options: FirebaseAdminVerifierOptions = {},
): FirebaseCustomTokenCreator {
  return async (uid: string, claims?: Record<string, unknown>) => {
    try {
      const { app, hasExplicitCredential } = getOrInitFirebaseAdminApp(options);
      if (!hasExplicitCredential && !process.env.K_SERVICE && !process.env.FUNCTION_TARGET) {
        return null;
      }
      return await getAuth(app).createCustomToken(uid, claims);
    } catch {
      return null;
    }
  };
}

export interface FirebaseAdminVerifierOptions {
  projectId?: string;
  serviceAccountJson?: string;
  storageBucket?: string;
  useApplicationDefault?: boolean;
}

export function getOrInitFirebaseAdminApp(options: FirebaseAdminVerifierOptions = {}): {
  app: App;
  projectId: string;
  hasExplicitCredential: boolean;
} {
  let parsedServiceAccount: Record<string, unknown> | null = null;
  if (options.serviceAccountJson?.trim()) {
    parsedServiceAccount = JSON.parse(options.serviceAccountJson) as Record<string, unknown>;
  }

  const projectId =
    options.projectId?.trim() ||
    (typeof parsedServiceAccount?.project_id === 'string'
      ? parsedServiceAccount.project_id.trim()
      : '') ||
    process.env.GOOGLE_CLOUD_PROJECT?.trim() ||
    'bidding-68450';

  const hasExplicitCredential = Boolean(
    parsedServiceAccount ||
      process.env.GOOGLE_APPLICATION_CREDENTIALS ||
      options.useApplicationDefault ||
      process.env.FIREBASE_USE_ADC === 'true',
  );

  const bucketSuffix = options.storageBucket ? `-${options.storageBucket}` : '';
  const appName = `auction-hub-admin-${projectId}${bucketSuffix}`;
  const existing = getApps().find((candidate) => candidate.name === appName);
  if (existing) {
    return { app: existing, projectId, hasExplicitCredential };
  }

  if (parsedServiceAccount) {
    return {
      app: initializeApp(
        {
          credential: cert(parsedServiceAccount as Parameters<typeof cert>[0]),
          projectId,
          ...(options.storageBucket ? { storageBucket: options.storageBucket } : {}),
        },
        appName,
      ),
      projectId,
      hasExplicitCredential: true,
    };
  }

  if (hasExplicitCredential) {
    return {
      app: initializeApp(
        {
          credential: applicationDefault(),
          projectId,
          ...(options.storageBucket ? { storageBucket: options.storageBucket } : {}),
        },
        appName,
      ),
      projectId,
      hasExplicitCredential: true,
    };
  }

  return {
    app: initializeApp(
      {
        projectId,
        ...(options.storageBucket ? { storageBucket: options.storageBucket } : {}),
      },
      appName,
    ),
    projectId,
    hasExplicitCredential: false,
  };
}

/**
 * Creates a server-side Firebase ID token verifier using `firebase-admin`.
 * When explicit service-account credentials are not supplied, `projectId`
 * allows verifying Firebase RS256 ID tokens against Google's public certs
 * without embedding private keys in the environment.
 */
export function createFirebaseIdTokenVerifier(
  options: FirebaseAdminVerifierOptions = {},
): FirebaseTokenVerifier | undefined {
  const configuredProject =
    options.projectId?.trim() ||
    options.serviceAccountJson?.trim() ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS ||
    process.env.GOOGLE_CLOUD_PROJECT?.trim();

  if (!configuredProject) {
    return undefined;
  }

  return async (idToken: string): Promise<VerifiedFirebaseClaims> => {
    const { app, hasExplicitCredential } = getOrInitFirebaseAdminApp(options);
    const decoded = await getAuth(app).verifyIdToken(idToken, hasExplicitCredential);
    const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
    if (!decoded.uid || !email) {
      throw new Error('Firebase token is missing uid or email.');
    }

    const signInProvider =
      typeof decoded.firebase?.sign_in_provider === 'string'
        ? decoded.firebase.sign_in_provider
        : undefined;

    return {
      uid: decoded.uid,
      email,
      emailVerified: Boolean(decoded.email_verified),
      signInProvider,
      displayName: typeof decoded.name === 'string' ? decoded.name.trim() : undefined,
      picture: typeof decoded.picture === 'string' ? decoded.picture : null,
    };
  };
}

export interface FirebaseAdminUserSummary {
  uid: string;
  email?: string;
  emailVerified: boolean;
  disabled: boolean;
  providerIds: string[];
  customClaims?: Record<string, unknown>;
}

export interface FirebaseCreatorAdminClient {
  getUserByEmail(email: string): Promise<FirebaseAdminUserSummary | null>;
  createUser(input: {
    email: string;
    password: string;
    displayName: string;
  }): Promise<FirebaseAdminUserSummary>;
  updateUser(
    uid: string,
    input: { password: string; displayName: string; emailVerified: boolean; disabled?: boolean },
  ): Promise<FirebaseAdminUserSummary>;
  setCustomUserClaims(uid: string, claims: Record<string, unknown>): Promise<void>;
}

/**
 * Creates an authenticated Firebase Admin Auth client for privileged server-side
 * Creator initialization (`createUser`, `setCustomUserClaims`). Requires service-account
 * credentials via `FIREBASE_SERVICE_ACCOUNT_JSON` or `GOOGLE_APPLICATION_CREDENTIALS`.
 */
export function createFirebaseAdminCreatorClient(
  options: FirebaseAdminVerifierOptions = {},
): FirebaseCreatorAdminClient {
  const canUseAdc = Boolean(
    options.serviceAccountJson?.trim() ||
      process.env.GOOGLE_APPLICATION_CREDENTIALS ||
      options.useApplicationDefault ||
      process.env.FIREBASE_USE_ADC === 'true',
  );
  if (!canUseAdc) {
    throw new Error(
      'Firebase Admin credentials are required. Set GOOGLE_APPLICATION_CREDENTIALS, FIREBASE_SERVICE_ACCOUNT_JSON, or FIREBASE_USE_ADC=true (on GCE/GCP attached service identity).',
    );
  }

  const { app } = getOrInitFirebaseAdminApp({ ...options, useApplicationDefault: true });
  const auth = getAuth(app);

  const toSummary = (record: Awaited<ReturnType<typeof auth.getUserByEmail>>): FirebaseAdminUserSummary => ({
    uid: record.uid,
    email: record.email,
    emailVerified: Boolean(record.emailVerified),
    disabled: Boolean(record.disabled),
    providerIds: record.providerData.map((p) => p.providerId),
    customClaims: record.customClaims,
  });

  return {
    async getUserByEmail(email) {
      try {
        const record = await auth.getUserByEmail(email);
        return toSummary(record);
      } catch (err) {
        const code = (err as { code?: string })?.code;
        if (code === 'auth/user-not-found') {
          return null;
        }
        throw err;
      }
    },
    async createUser(input) {
      const created = await auth.createUser({
        email: input.email,
        password: input.password,
        displayName: input.displayName,
        emailVerified: true,
        disabled: false,
      });
      return toSummary(created);
    },
    async updateUser(uid, input) {
      const updated = await auth.updateUser(uid, {
        password: input.password,
        displayName: input.displayName,
        emailVerified: input.emailVerified,
        disabled: input.disabled ?? false,
      });
      return toSummary(updated);
    },
    async setCustomUserClaims(uid, claims) {
      await auth.setCustomUserClaims(uid, claims);
    },
  };
}
