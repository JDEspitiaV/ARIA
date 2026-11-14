import dotenv from 'dotenv';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import appletConfig from '../firebase-applet-config.json';
import {
  assertEncryptionConfigured,
  encryptMessageContent,
  isEncrypted
} from '../src/services/pqcEncryption';

dotenv.config();

interface BackfillOptions {
  userId?: string;
  confirm: boolean;
}

function parseArgs(argv: string[]): BackfillOptions {
  let userId: string | undefined;
  let confirm = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--user') {
      userId = argv[++i];
      if (!userId) throw new Error('Missing value for --user');
    } else if (arg === '--confirm') {
      confirm = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: npx tsx scripts/encryptLegacyMessages.ts [--user <uid>] [--confirm]');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { userId, confirm };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { activeVersion } = assertEncryptionConfigured();

  const projectId = process.env.VITE_FIREBASE_PROJECT_ID || appletConfig.projectId;
  const dbId = process.env.FIRESTORE_DATABASE_ID || (appletConfig as any).firestoreDatabaseId || '(default)';
  const app = !getApps().length ? initializeApp({ projectId }) : getApp();
  const db = dbId && dbId !== '(default)' ? getFirestore(app, dbId) : getFirestore(app);

  console.log(
    `[encryptLegacyMessages] Mode: ${opts.confirm ? 'LIVE WRITE (--confirm)' : 'DRY-RUN (pass --confirm to persist)'} | activeKey=v${activeVersion}`
  );

  const userRefs: FirebaseFirestore.DocumentReference[] = [];
  if (opts.userId) {
    userRefs.push(db.collection('users').doc(opts.userId));
  } else {
    const usersSnap = await db.collection('users').listDocuments();
    userRefs.push(...usersSnap);
  }

  let usersScanned = 0;
  let threadsScanned = 0;
  let threadsEncrypted = 0;
  let messagesScanned = 0;
  let messagesEncrypted = 0;

  for (const userRef of userRefs) {
    usersScanned++;

    // 1. Thread docs + thread subcollection messages
    const threadsSnap = await userRef.collection('chatThreads').get();
    for (const threadDoc of threadsSnap.docs) {
      threadsScanned++;
      const tData = threadDoc.data() || {};
      const threadUpdates: Record<string, string> = {};

      if (typeof tData.lastMessagePreview === 'string' && tData.lastMessagePreview.length > 0 && !isEncrypted(tData.lastMessagePreview)) {
        threadUpdates.lastMessagePreview = encryptMessageContent(tData.lastMessagePreview);
      }
      if (typeof tData.keyFactSummary === 'string' && tData.keyFactSummary.length > 0 && !isEncrypted(tData.keyFactSummary)) {
        threadUpdates.keyFactSummary = encryptMessageContent(tData.keyFactSummary);
      }
      if (Object.keys(threadUpdates).length > 0) {
        threadsEncrypted++;
        if (opts.confirm) {
          await threadDoc.ref.set(threadUpdates, { merge: true });
        }
      }

      const msgsSnap = await threadDoc.ref.collection('messages').get();
      for (const msgDoc of msgsSnap.docs) {
        messagesScanned++;
        const mData = msgDoc.data() || {};
        if (typeof mData.content === 'string' && !isEncrypted(mData.content)) {
          messagesEncrypted++;
          if (opts.confirm) {
            await msgDoc.ref.set({ content: encryptMessageContent(mData.content) }, { merge: true });
          }
        }
      }
    }

    // 2. Legacy top-level user messages subcollection
    const legacyMsgsSnap = await userRef.collection('messages').get();
    for (const msgDoc of legacyMsgsSnap.docs) {
      messagesScanned++;
      const mData = msgDoc.data() || {};
      if (typeof mData.content === 'string' && !isEncrypted(mData.content)) {
        messagesEncrypted++;
        if (opts.confirm) {
          await msgDoc.ref.set({ content: encryptMessageContent(mData.content) }, { merge: true });
        }
      }
    }

    if (usersScanned % 50 === 0) {
      console.log(
        `[encryptLegacyMessages] Progress: ${usersScanned}/${userRefs.length} users | threads=${threadsEncrypted}/${threadsScanned} | messages=${messagesEncrypted}/${messagesScanned}`
      );
    }
  }

  console.log(
    `[encryptLegacyMessages] Done (${opts.confirm ? 'COMMITTED' : 'DRY-RUN'}). Users=${usersScanned}, ThreadsUpdated=${threadsEncrypted}/${threadsScanned}, MessagesEncrypted=${messagesEncrypted}/${messagesScanned}`
  );
}

main().catch((err) => {
  console.error('[encryptLegacyMessages] ERROR:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
