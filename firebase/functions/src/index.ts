import os from 'node:os';
import path from 'node:path';
import { onRequest } from 'firebase-functions/v2/https';
import { setGlobalOptions } from 'firebase-functions/v2/options';
import { defineSecret } from 'firebase-functions/params';
import {
  createFirebaseCustomTokenCreator,
  createFirebaseIdTokenVerifier,
} from '../../../apps/server/src/auth/firebaseAdmin.js';
import { createApp } from '../../../apps/server/src/app.js';
import { resolveServerConfig } from '../../../apps/server/src/config.js';
import { createAdminFirestore } from '../../../apps/server/src/db/firestoreClient.js';
import { seedInitialData } from '../../../apps/server/src/db/seed.js';
import {
  createCloudinaryMediaStorage,
  createLocalMediaStorage,
} from '../../../apps/server/src/media/mediaStorage.js';

setGlobalOptions({
  region: 'us-central1',
  memory: '512MiB',
  timeoutSeconds: 60,
  maxInstances: 10,
});

const jwtSecretParam = defineSecret('JWT_SECRET');
const cloudinaryCloudNameParam = defineSecret('CLOUDINARY_CLOUD_NAME');
const cloudinaryApiKeyParam = defineSecret('CLOUDINARY_API_KEY');
const cloudinaryApiSecretParam = defineSecret('CLOUDINARY_API_SECRET');

type HttpHandler = (req: any, res: any) => void;

let cachedAppPromise: Promise<HttpHandler> | null = null;

async function buildProductionApp(): Promise<HttpHandler> {
  const isEmulator = Boolean(process.env.FUNCTIONS_EMULATOR || process.env.FIRESTORE_EMULATOR_HOST);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: process.env.NODE_ENV || (isEmulator ? 'development' : 'production'),
    FIREBASE_PROJECT_ID: process.env.FIREBASE_PROJECT_ID || 'bidding-68450',
    FIREBASE_USE_ADC: process.env.FIREBASE_USE_ADC || 'true',
    TRUST_PROXY: process.env.TRUST_PROXY || '1',
    CORS_ORIGIN:
      process.env.CORS_ORIGIN ||
      'https://bidding-68450.web.app,https://bidding-68450.firebaseapp.com',
    MEDIA_STORAGE_PROVIDER: process.env.MEDIA_STORAGE_PROVIDER || 'cloudinary',
    CLOUDINARY_FOLDER: process.env.CLOUDINARY_FOLDER || 'auction-hub',
    JWT_SECRET: jwtSecretParam.value() || process.env.JWT_SECRET,
    CLOUDINARY_CLOUD_NAME: cloudinaryCloudNameParam.value() || process.env.CLOUDINARY_CLOUD_NAME,
    CLOUDINARY_API_KEY: cloudinaryApiKeyParam.value() || process.env.CLOUDINARY_API_KEY,
    CLOUDINARY_API_SECRET: cloudinaryApiSecretParam.value() || process.env.CLOUDINARY_API_SECRET,
    MEDIA_DIR: process.env.MEDIA_DIR || path.join(os.tmpdir(), 'auction-hub-media'),
  };

  const config = resolveServerConfig(env, process.cwd());
  const projectId =
    config.firebaseProjectId || process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || 'bidding-68450';

  const db = createAdminFirestore({
    projectId,
    serviceAccountJson: config.firebaseServiceAccountJson,
    useApplicationDefault: true,
  });

  // Never seed demo accounts in production; only ensures platformSettings/default exists if empty.
  await seedInitialData(db, config.mediaDir, {
    includeDemoData: isEmulator ? config.seedDemoData : false,
    bootstrapCreator: config.bootstrapCreator,
  });

  const verifyFirebaseToken = createFirebaseIdTokenVerifier({
    projectId,
    serviceAccountJson: config.firebaseServiceAccountJson,
    useApplicationDefault: true,
  });
  const createFirebaseCustomToken = createFirebaseCustomTokenCreator({
    projectId,
    serviceAccountJson: config.firebaseServiceAccountJson,
    useApplicationDefault: true,
  });

  const mediaStorage =
    config.cloudinaryCloudName && config.cloudinaryApiKey && config.cloudinaryApiSecret
      ? createCloudinaryMediaStorage({
          cloudName: config.cloudinaryCloudName,
          apiKey: config.cloudinaryApiKey,
          apiSecret: config.cloudinaryApiSecret,
          folder: config.cloudinaryFolder,
          mediaDir: config.mediaDir,
        })
      : createLocalMediaStorage(config.mediaDir);

  const app = createApp({
    db,
    jwtSecret: config.jwtSecret,
    mediaDir: config.mediaDir,
    mediaStorage,
    corsOrigins: config.corsOrigins,
    trustProxy: config.trustProxy,
    verifyFirebaseToken,
    createFirebaseCustomToken,
  });
  return app as unknown as HttpHandler;
}

export async function getCloudFunctionApp(): Promise<HttpHandler> {
  if (!cachedAppPromise) {
    cachedAppPromise = buildProductionApp().catch((err) => {
      cachedAppPromise = null;
      throw err;
    });
  }
  return cachedAppPromise;
}

export const api = onRequest(
  {
    region: 'us-central1',
    memory: '512MiB',
    timeoutSeconds: 60,
    cors: false,
    secrets: [
      jwtSecretParam,
      cloudinaryCloudNameParam,
      cloudinaryApiKeyParam,
      cloudinaryApiSecretParam,
    ],
  },
  async (req, res) => {
    const app = await getCloudFunctionApp();
    app(req, res);
  },
);
