import http from 'node:http';
import { loadOptionalEnvFile, resolveServerConfig } from './config.js';
import { createFirebaseIdTokenVerifier } from './auth/firebaseAdmin.js';
import { createDatabase } from './db/schema.js';
import { seedInitialData } from './db/seed.js';
import { createApp } from './app.js';
import { RealtimeHub } from './realtime/hub.js';
import { processAllExpiredDeadlines } from './engine/auctionService.js';

loadOptionalEnvFile();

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

const db = createDatabase(config.dbPath);
seedInitialData(db, config.mediaDir, {
  includeDemoData: config.seedDemoData,
  bootstrapCreator: config.bootstrapCreator,
});

const verifyFirebaseToken = createFirebaseIdTokenVerifier({
  projectId: config.firebaseProjectId,
  serviceAccountJson: config.firebaseServiceAccountJson,
});

const hub = new RealtimeHub();
const app = createApp({
  db,
  jwtSecret: config.jwtSecret,
  hub,
  mediaDir: config.mediaDir,
  corsOrigins: config.corsOrigins,
  trustProxy: config.trustProxy,
  verifyFirebaseToken,
});
const server = http.createServer(app);
hub.attach(server);

const sweepTimer = setInterval(() => {
  try {
    processAllExpiredDeadlines(db, (eventId) => {
      hub.broadcastEventSync(eventId, 'ANSWER_TIMEOUT');
    });
  } catch {
    // ignore transient sweep errors
  }
}, 1000);
sweepTimer.unref();

server.listen(config.port, () => {
  console.log(`[AUCTION HUB] Server + WebSocket running at http://localhost:${config.port}`);
});
