import http from 'node:http';
import { loadOptionalEnvFile, resolveServerConfig } from './config.js';
import {
  createFirebaseCustomTokenCreator,
  createFirebaseIdTokenVerifier,
} from './auth/firebaseAdmin.js';
import { createAdminFirestore } from './db/firestoreClient.js';
import { createMemoryFirestore } from './db/memoryFirestore.js';
import { seedInitialData } from './db/seed.js';
import { createApp } from './app.js';
import {
  createCloudinaryMediaStorage,
  createFirebaseMediaStorage,
  createLocalMediaStorage,
} from './media/mediaStorage.js';
import { RealtimeHub } from './realtime/hub.js';
import { publishEventSync } from './realtime/eventSync.js';
import { processAllExpiredDeadlines } from './engine/auctionService.js';

loadOptionalEnvFile();

async function startServer() {
  let config;
  try {
    config = resolveServerConfig(process.env, process.cwd());
  } catch (err) {
    console.error(err instanceof Error ? err.message : 'Invalid server configuration.');
    process.exit(1);
  }

  if (config.usedEphemeralJwtSecret) {
    console.warn(
      '[AUCTION HUB] JWT_SECRET is not set; using an ephemeral development secret for this session.',
    );
  }

  const useAdminFirestore =
    config.isProduction ||
    process.env.DB_BACKEND === 'firestore' ||
    Boolean(process.env.FIRESTORE_EMULATOR_HOST) ||
    process.env.FIREBASE_USE_ADC === 'true' ||
    Boolean(config.firebaseServiceAccountJson);

  const db = useAdminFirestore
    ? createAdminFirestore({
        projectId: config.firebaseProjectId,
        serviceAccountJson: config.firebaseServiceAccountJson,
      })
    : createMemoryFirestore(config.mediaDir);

  await seedInitialData(db, config.mediaDir, {
    includeDemoData: config.seedDemoData,
    bootstrapCreator: config.bootstrapCreator,
  });

  const verifyFirebaseToken = createFirebaseIdTokenVerifier({
    projectId: config.firebaseProjectId,
    serviceAccountJson: config.firebaseServiceAccountJson,
  });
  const createFirebaseCustomToken = createFirebaseCustomTokenCreator({
    projectId: config.firebaseProjectId,
    serviceAccountJson: config.firebaseServiceAccountJson,
  });

  const mediaStorage =
    config.mediaStorageProvider === 'cloudinary' &&
    config.cloudinaryCloudName &&
    config.cloudinaryApiKey &&
    config.cloudinaryApiSecret
      ? createCloudinaryMediaStorage({
          cloudName: config.cloudinaryCloudName,
          apiKey: config.cloudinaryApiKey,
          apiSecret: config.cloudinaryApiSecret,
          folder: config.cloudinaryFolder,
          mediaDir: config.mediaDir,
        })
      : config.mediaStorageProvider === 'firebase' && config.firebaseStorageBucket
        ? createFirebaseMediaStorage({
            bucketName: config.firebaseStorageBucket,
            mediaDir: config.mediaDir,
            projectId: config.firebaseProjectId,
            serviceAccountJson: config.firebaseServiceAccountJson,
            useApplicationDefault: true,
          })
        : createLocalMediaStorage(config.mediaDir);

  const hub = new RealtimeHub();
  const app = createApp({
    db,
    jwtSecret: config.jwtSecret,
    hub,
    mediaDir: config.mediaDir,
    mediaStorage,
    corsOrigins: config.corsOrigins,
    trustProxy: config.trustProxy,
    verifyFirebaseToken,
    createFirebaseCustomToken,
  });
  const server = http.createServer(app);
  hub.attach(server, {
    db,
    jwtSecret: config.jwtSecret,
    corsOrigins: config.corsOrigins,
  });

  const sweepTimer = setInterval(() => {
    void processAllExpiredDeadlines(db, async (eventId) => {
      await publishEventSync(db, eventId, 'ANSWER_TIMEOUT', hub);
    }).catch(() => {
      // ignore transient sweep errors
    });
  }, 1000);
  sweepTimer.unref();

  server.listen(config.port, () => {
    console.log(
      `[AUCTION HUB] Server running at http://localhost:${config.port} (db: ${
        useAdminFirestore ? 'firestore' : 'memory-firestore'
      }, media: ${mediaStorage.provider})`,
    );
  });

  let shuttingDown = false;
  async function shutdown(signal: string) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[AUCTION HUB] Received ${signal}; shutting down cleanly...`);
    clearInterval(sweepTimer);
    try {
      await hub.close();
    } catch {
      // ignore ws close error
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    process.exit(0);
  }

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

void startServer();
