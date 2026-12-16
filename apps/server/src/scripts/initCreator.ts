import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadOptionalEnvFile } from '../config.js';
import { createDatabase } from '../db/schema.js';
import {
  DEFAULT_CREATOR_EMAIL,
  MIN_CREATOR_PASSWORD_LENGTH,
  assertCreatorBootstrapPreconditions,
  initializeCreatorAccount,
} from '../auth/creatorBootstrap.js';
import { createFirebaseAdminCreatorClient } from '../auth/firebaseAdmin.js';

/**
 * Strips ANSI escape sequences (including Windows Terminal bracketed paste markers
 * like `\x1b[200~` / `\x1b[201~` and arrow keys) so hidden password entry never
 * embeds terminal control codes into the saved password.
 */
export function sanitizeTerminalPasswordChunk(chunk: string): string {
  return chunk.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1bO[A-Z]/g, '');
}

export interface CreatorCliOptions {
  email: string;
  displayName: string;
  resetPassword: boolean;
}

/**
 * Parses CLI flags reliably across direct node/tsx invocation, npm workspace
 * forwarding (`npm_config_reset_password`), or explicit env opt-in.
 */
export function parseCreatorCliOptions(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): CreatorCliOptions {
  const normalizedArgs = new Set(argv.map((arg) => arg.trim()));
  const resetFromArgs =
    normalizedArgs.has('--reset-password') || normalizedArgs.has('reset-password');
  const resetFromNpm = env.npm_config_reset_password === 'true';
  const resetFromEnv = env.CREATOR_RESET_PASSWORD === 'true';

  const emailIdx = argv.findIndex((arg) => arg === '--email');
  const argEmail =
    emailIdx >= 0 && argv[emailIdx + 1]
      ? argv[emailIdx + 1]
      : argv.find((arg) => arg.startsWith('--email='))?.slice('--email='.length);

  return {
    email: (argEmail ?? env.CREATOR_INIT_EMAIL ?? DEFAULT_CREATOR_EMAIL).trim().toLowerCase(),
    displayName: (env.CREATOR_INIT_NAME ?? 'Platform Owner').trim() || 'Platform Owner',
    resetPassword: resetFromArgs || resetFromNpm || resetFromEnv,
  };
}

function promptHidden(promptText: string): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      reject(
        new Error(
          'No interactive terminal detected and CREATOR_INIT_PASSWORD / BOOTSTRAP_CREATOR_PASSWORD is not set.',
        ),
      );
      return;
    }

    process.stdout.write(promptText);
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let value = '';
    const onData = (rawChunk: string) => {
      const cleaned = sanitizeTerminalPasswordChunk(rawChunk);
      for (const ch of cleaned) {
        const code = ch.charCodeAt(0);
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(Boolean(wasRaw));
          stdin.pause();
          stdin.removeListener('data', onData);
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          stdin.setRawMode(Boolean(wasRaw));
          stdin.pause();
          stdin.removeListener('data', onData);
          process.stdout.write('\n');
          reject(new Error('Aborted by user.'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value.length > 0) {
            value = value.slice(0, -1);
          }
        } else if (code >= 32) {
          value += ch;
        }
      }
    };

    stdin.on('data', onData);
  });
}

export async function verifyFirebasePasswordSignIn(
  apiKey: string,
  email: string,
  password: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ verified: boolean; code?: string }> {
  if (!apiKey.trim()) {
    return { verified: false, code: 'MISSING_API_KEY' };
  }
  const res = await fetchImpl(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: false }),
    },
  );
  if (res.ok) {
    return { verified: true };
  }
  const errBody = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
  return {
    verified: false,
    code: errBody.error?.message || `HTTP_${res.status}`,
  };
}

async function main() {
  loadOptionalEnvFile();

  const { email, displayName, resetPassword } = parseCreatorCliOptions(
    process.argv.slice(2),
    process.env,
  );
  const backendProjectId = (process.env.FIREBASE_PROJECT_ID ?? '').trim();
  const frontendProjectId = (process.env.VITE_FIREBASE_PROJECT_ID ?? '').trim();

  if (backendProjectId && frontendProjectId && backendProjectId !== frontendProjectId) {
    throw new Error(
      `Firebase project mismatch: FIREBASE_PROJECT_ID (${backendProjectId}) != VITE_FIREBASE_PROJECT_ID (${frontendProjectId}).`,
    );
  }
  const projectId = backendProjectId || frontendProjectId || 'bidding-68450';

  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const defaultDbPath = path.resolve(scriptDir, '../../data/auction-hub.sqlite');
  const dbPath = process.env.DB_PATH?.trim() || defaultDbPath;

  const db = createDatabase(dbPath);
  try {
    // Check DB preconditions & Firebase Admin credentials BEFORE prompting for passwords
    assertCreatorBootstrapPreconditions(db, email, resetPassword);

    const adminClient = createFirebaseAdminCreatorClient({
      projectId,
      serviceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
    });

    let password =
      process.env.CREATOR_INIT_PASSWORD ?? process.env.BOOTSTRAP_CREATOR_PASSWORD ?? '';
    if (!password) {
      password = await promptHidden(
        `Enter secure password for Creator (${email}, min ${MIN_CREATOR_PASSWORD_LENGTH} chars, hidden): `,
      );
      if (password.length < MIN_CREATOR_PASSWORD_LENGTH) {
        throw new Error(
          `Creator password must be at least ${MIN_CREATOR_PASSWORD_LENGTH} characters long.`,
        );
      }
      const confirm = await promptHidden('Confirm Creator password (hidden): ');
      if (password !== confirm) {
        throw new Error('Passwords do not match.');
      }
    }

    if (password !== password.trim()) {
      console.warn(
        '[AUCTION HUB] Warning: leading or trailing whitespace was detected in the supplied password.',
      );
    }

    const result = await initializeCreatorAccount(db, adminClient, {
      email,
      password,
      displayName,
      resetPassword,
    });

    const webApiKey = process.env.VITE_FIREBASE_API_KEY?.trim() ?? '';
    const firebasePasswordCheck = webApiKey
      ? await verifyFirebasePasswordSignIn(webApiKey, email, password)
      : ({ verified: false, code: 'MISSING_VITE_FIREBASE_API_KEY' } as const);

    password = '';
    console.log(
      JSON.stringify(
        {
          ok: firebasePasswordCheck.verified,
          action: result.action,
          firebaseProjectId: projectId,
          userId: result.userId,
          email: result.email,
          firebaseUid: result.firebaseUid,
          platformRole: result.platformRole,
          firebaseProviderIds: result.firebaseProviderIds,
          firebaseEmailVerified: result.firebaseEmailVerified,
          firebaseDisabled: result.firebaseDisabled,
          firebasePasswordSignInCheck: firebasePasswordCheck,
          databasePath: dbPath,
        },
        null,
        2,
      ),
    );

    if (!firebasePasswordCheck.verified) {
      throw new Error(
        `Firebase Email/Password verification failed after update (${firebasePasswordCheck.code}). Verify VITE_FIREBASE_API_KEY and Email/Password sign-in provider in Firebase Console (${projectId}).`,
      );
    }
  } finally {
    db.close();
  }
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : 'Creator initialization failed.');
    process.exit(1);
  });
}
