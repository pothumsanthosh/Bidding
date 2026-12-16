import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function loadOptionalEnvFile(cwd: string = process.cwd()): void {
  const candidates = [
    path.resolve(cwd, '.env'),
    path.resolve(cwd, '..', '..', '.env'),
  ];
  for (const envPath of candidates) {
    if (!fs.existsSync(envPath)) continue;
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let value = trimmed.slice(eqIdx + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
  }
}

export const INSECURE_PLACEHOLDER_SECRETS = new Set([
  'auction-hub-dev-secret-change-in-prod',
  'replace-with-at-least-32-character-random-secret',
  'changeme',
  'secret',
]);

export interface BootstrapCreatorConfig {
  email: string;
  password: string;
  displayName: string;
}

export type TrustProxySetting = boolean | number | string | string[];

export function parseTrustProxy(
  rawValue: string | undefined,
  isProduction: boolean,
): TrustProxySetting {
  const trimmed = rawValue?.trim() ?? '';
  if (!trimmed) {
    // In production behind a reverse proxy, trust 1 immediate proxy hop rather than arbitrary proxies.
    return isProduction ? 1 : false;
  }

  const lower = trimmed.toLowerCase();
  if (lower === 'true') {
    throw new Error(
      'FATAL: TRUST_PROXY=true blindly trusts arbitrary proxy headers and is prohibited. Use a hop count (e.g. 1), "loopback", "uniquelocal", or trusted IP/CIDR subnets.',
    );
  }
  if (lower === 'false' || trimmed === '0') {
    return false;
  }
  if (/^\d+$/.test(trimmed)) {
    const hops = Number(trimmed);
    if (hops < 1 || hops > 10) {
      throw new Error(`Invalid TRUST_PROXY hop count (${trimmed}); expected 1-10.`);
    }
    return hops;
  }

  const parts = trimmed
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length === 1 ? parts[0]! : parts;
}

export interface ServerConfig {
  nodeEnv: string;
  isProduction: boolean;
  port: number;
  dbPath: string;
  mediaDir: string;
  jwtSecret: string;
  usedEphemeralJwtSecret: boolean;
  seedDemoData: boolean;
  bootstrapCreator?: BootstrapCreatorConfig;
  corsOrigins: string[] | true;
  trustProxy: TrustProxySetting;
  firebaseProjectId?: string;
  firebaseServiceAccountJson?: string;
  mediaStorageProvider: 'local' | 'cloudinary' | 'firebase';
  firebaseStorageBucket?: string;
  cloudinaryCloudName?: string;
  cloudinaryApiKey?: string;
  cloudinaryApiSecret?: string;
  cloudinaryFolder: string;
}

/**
 * Resolves runtime configuration and enforces strict security invariants when
 * running in production (`NODE_ENV === 'production'`).
 */
export function resolveServerConfig(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): ServerConfig {
  const nodeEnv = (env.NODE_ENV ?? 'development').trim() || 'development';
  const isProduction = nodeEnv === 'production';

  const port = Number(env.PORT ?? 4000);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid PORT value: ${env.PORT}`);
  }

  const dbPath = env.DB_PATH?.trim() || path.resolve(cwd, 'data', 'auction-hub.sqlite');
  const mediaDir = env.MEDIA_DIR?.trim() || path.resolve(path.dirname(dbPath), 'media');

  const rawSecret = env.JWT_SECRET?.trim() ?? '';
  let jwtSecret: string;
  let usedEphemeralJwtSecret = false;

  if (isProduction) {
    if (!rawSecret) {
      throw new Error(
        'FATAL: JWT_SECRET environment variable is required in production (NODE_ENV=production).',
      );
    }
    if (rawSecret.length < 32) {
      throw new Error(
        'FATAL: JWT_SECRET must be at least 32 characters long in production.',
      );
    }
    if (INSECURE_PLACEHOLDER_SECRETS.has(rawSecret)) {
      throw new Error(
        'FATAL: JWT_SECRET cannot use a known placeholder or example secret in production.',
      );
    }
    jwtSecret = rawSecret;
  } else if (rawSecret) {
    jwtSecret = rawSecret;
  } else {
    jwtSecret = crypto.randomBytes(32).toString('hex');
    usedEphemeralJwtSecret = true;
  }

  // Demo users and preset credentials must never be seeded in production.
  const seedDemoData = !isProduction && env.SEED_DEMO_DATA !== 'false';

  const bootstrapEmail = env.BOOTSTRAP_CREATOR_EMAIL?.trim();
  const bootstrapPassword = env.BOOTSTRAP_CREATOR_PASSWORD;
  const bootstrapName = env.BOOTSTRAP_CREATOR_NAME?.trim() || 'Platform Owner';

  let bootstrapCreator: BootstrapCreatorConfig | undefined;
  if (bootstrapEmail || bootstrapPassword) {
    if (!bootstrapEmail || !bootstrapPassword) {
      throw new Error(
        'FATAL: Both BOOTSTRAP_CREATOR_EMAIL and BOOTSTRAP_CREATOR_PASSWORD must be provided together.',
      );
    }
    if (bootstrapPassword.length < 8) {
      throw new Error(
        'FATAL: BOOTSTRAP_CREATOR_PASSWORD must be at least 8 characters long.',
      );
    }
    bootstrapCreator = {
      email: bootstrapEmail,
      password: bootstrapPassword,
      displayName: bootstrapName,
    };
  }

  const rawCorsOrigin = env.CORS_ORIGIN?.trim() ?? '';
  const corsOrigins = rawCorsOrigin
    ? rawCorsOrigin
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean)
    : (true as const);

  const trustProxy = parseTrustProxy(env.TRUST_PROXY, isProduction);

  const firebaseProjectId =
    env.FIREBASE_PROJECT_ID?.trim() || env.VITE_FIREBASE_PROJECT_ID?.trim() || undefined;
  const firebaseServiceAccountJson = env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim() || undefined;
  const rawStorageProvider = (env.MEDIA_STORAGE_PROVIDER?.trim() || 'local').toLowerCase();
  if (
    rawStorageProvider !== 'local' &&
    rawStorageProvider !== 'cloudinary' &&
    rawStorageProvider !== 'firebase'
  ) {
    throw new Error(`Invalid MEDIA_STORAGE_PROVIDER: ${env.MEDIA_STORAGE_PROVIDER}`);
  }
  const firebaseStorageBucket =
    env.FIREBASE_STORAGE_BUCKET?.trim() || env.VITE_FIREBASE_STORAGE_BUCKET?.trim() || undefined;
  if (rawStorageProvider === 'firebase' && !firebaseStorageBucket) {
    throw new Error(
      'FATAL: FIREBASE_STORAGE_BUCKET is required when MEDIA_STORAGE_PROVIDER=firebase.',
    );
  }

  const cloudinaryCloudName = env.CLOUDINARY_CLOUD_NAME?.trim() || undefined;
  const cloudinaryApiKey = env.CLOUDINARY_API_KEY?.trim() || undefined;
  const cloudinaryApiSecret = env.CLOUDINARY_API_SECRET?.trim() || undefined;
  const cloudinaryFolder = (env.CLOUDINARY_FOLDER?.trim() || 'auction-hub').replace(
    /^\/+|\/+$/g,
    '',
  );

  if (
    rawStorageProvider === 'cloudinary' &&
    (!cloudinaryCloudName || !cloudinaryApiKey || !cloudinaryApiSecret)
  ) {
    throw new Error(
      'FATAL: CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET are required when MEDIA_STORAGE_PROVIDER=cloudinary.',
    );
  }

  return {
    nodeEnv,
    isProduction,
    port,
    dbPath,
    mediaDir,
    jwtSecret,
    usedEphemeralJwtSecret,
    seedDemoData,
    bootstrapCreator,
    corsOrigins,
    trustProxy,
    firebaseProjectId,
    firebaseServiceAccountJson,
    mediaStorageProvider: rawStorageProvider,
    firebaseStorageBucket,
    cloudinaryCloudName,
    cloudinaryApiKey,
    cloudinaryApiSecret,
    cloudinaryFolder,
  };
}
