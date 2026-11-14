import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import dotenv from 'dotenv';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import appletConfig from '../firebase-applet-config.json';

dotenv.config();

interface ExportOptions {
  userId?: string;
  all: boolean;
  outputPath: string;
}

function parseArgs(argv: string[]): ExportOptions {
  let userId: string | undefined;
  let all = false;
  let outputPath = '';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--user') {
      userId = argv[++i];
      if (!userId) throw new Error('Missing value for --user');
    } else if (arg === '--all') {
      all = true;
    } else if (arg === '--output') {
      outputPath = argv[++i];
      if (!outputPath) throw new Error('Missing value for --output');
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage:\n  npx tsx scripts/exportBackup.ts --user <uid> --output <path.json>\n  npx tsx scripts/exportBackup.ts --all --output <dir/>');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!userId && !all) {
    throw new Error('Specify either --user <uid> or --all');
  }
  if (userId && all) {
    throw new Error('Specify only one of --user <uid> or --all');
  }
  if (!outputPath) {
    throw new Error('Missing required --output argument');
  }

  return { userId, all, outputPath };
}

function resolveOutputFilePath(outputArg: string, isAll: boolean, userId?: string): string {
  const isDirHint =
    outputArg.endsWith('/') ||
    outputArg.endsWith(path.sep) ||
    (!outputArg.toLowerCase().endsWith('.json') &&
      ((fs.existsSync(outputArg) && fs.statSync(outputArg).isDirectory()) || isAll));

  if (isDirHint) {
    fs.mkdirSync(outputArg, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = isAll ? `strides-backup-all-${stamp}.json` : `strides-backup-${userId}-${stamp}.json`;
    return path.join(outputArg, filename);
  }

  fs.mkdirSync(path.dirname(path.resolve(outputArg)), { recursive: true });
  return outputArg;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const projectId = process.env.VITE_FIREBASE_PROJECT_ID || appletConfig.projectId;
  const dbId = process.env.FIRESTORE_DATABASE_ID || (appletConfig as any).firestoreDatabaseId || '(default)';

  const app = !getApps().length ? initializeApp({ projectId }) : getApp();
  const db = dbId && dbId !== '(default)' ? getFirestore(app, dbId) : getFirestore(app);

  const users: Array<{ uid: string; data: Record<string, unknown> }> = [];

  if (opts.userId) {
    const snap = await db.collection('users').doc(opts.userId).get();
    if (!snap.exists) {
      throw new Error(`User document users/${opts.userId} does not exist`);
    }
    users.push({ uid: snap.id, data: snap.data() as Record<string, unknown> });
  } else {
    const snap = await db.collection('users').get();
    for (const docSnap of snap.docs) {
      users.push({ uid: docSnap.id, data: docSnap.data() as Record<string, unknown> });
    }
  }

  const payload = {
    exportedAt: new Date().toISOString(),
    projectId,
    dbId,
    users
  };

  const outFile = resolveOutputFilePath(opts.outputPath, opts.all, opts.userId);
  const serialized = JSON.stringify(payload, null, 2) + '\n';
  fs.writeFileSync(outFile, serialized, 'utf8');

  const sha256 = crypto.createHash('sha256').update(serialized, 'utf8').digest('hex');
  const shaFile = `${outFile}.sha256`;
  fs.writeFileSync(shaFile, `${sha256}  ${path.basename(outFile)}\n`, 'utf8');

  console.log(`[exportBackup] Exported ${users.length} user(s) -> ${outFile}`);
  console.log(`[exportBackup] SHA-256 checksum written -> ${shaFile} (${sha256})`);
}

main().catch((err) => {
  console.error('[exportBackup] ERROR:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
