import { getFirestore } from 'firebase-admin/firestore';
import { getOrInitFirebaseAdminApp, type FirebaseAdminVerifierOptions } from '../auth/firebaseAdmin.js';
import type { FirestoreDb } from './firestoreTypes.js';

export function createAdminFirestore(options: FirebaseAdminVerifierOptions = {}): FirestoreDb {
  const { app } = getOrInitFirebaseAdminApp({
    ...options,
    useApplicationDefault:
      options.useApplicationDefault ??
      (process.env.FIREBASE_USE_ADC === 'true' || Boolean(process.env.K_SERVICE || process.env.FUNCTION_TARGET)),
  });
  const firestore = getFirestore(app);
  try {
    firestore.settings({ ignoreUndefinedProperties: true });
  } catch {
    // ignore if settings already initialized on reused Admin app
  }
  return firestore as unknown as FirestoreDb;
}
