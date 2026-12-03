import dotenv from 'dotenv';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import appletConfig from '../firebase-applet-config.json';

dotenv.config();

async function clearCorruptedFields(userId?: string) {
  if (!userId || userId === '--help' || userId === '-h') {
    console.error('Usage: npx tsx scripts/clearCorruptedFields.ts <userId>');
    process.exit(userId ? 0 : 1);
  }

  const projectId = process.env.VITE_FIREBASE_PROJECT_ID || appletConfig.projectId;
  const dbId = process.env.FIRESTORE_DATABASE_ID || (appletConfig as any).firestoreDatabaseId || '(default)';

  const app = !getApps().length ? initializeApp({ projectId }) : getApp();
  const db = dbId && dbId !== '(default)' ? getFirestore(app, dbId) : getFirestore(app);

  const userRef = db.collection('users').doc(userId);
  const snap = await userRef.get();

  if (!snap.exists) {
    console.error(`[clearCorruptedFields] User document users/${userId} not found in database ${dbId}.`);
    process.exit(1);
  }

  await userRef.set(
    {
      geneticPredispositions: [],
      videoAnalyses: [],
      updatedAt: new Date().toISOString()
    },
    { merge: true }
  );

  console.log(
    `[clearCorruptedFields] Cleared geneticPredispositions and videoAnalyses for user ${userId} (db: ${dbId}).`
  );
}

clearCorruptedFields(process.argv[2]).catch((err) => {
  console.error('[clearCorruptedFields] ERROR:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
