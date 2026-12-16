import crypto from 'node:crypto';
import path from 'node:path';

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
  };
}
