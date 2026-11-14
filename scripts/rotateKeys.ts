import dotenv from 'dotenv';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import appletConfig from '../firebase-applet-config.json';
import {
  SENSITIVE_FIELDS,
  loadDataKey,
  loadMasterKey,
  wrapDataKey,
  unwrapDataKey,
  decryptFieldWithKeyResolver,
  encryptFieldWithKey
} from '../src/services/pqcEncryption';

dotenv.config();

interface RotateOptions {
  fromVersion: number;
  toVersion: number;
  confirm: boolean;
}

function parseArgs(argv: string[]): RotateOptions {
  let fromVersion = NaN;
  let toVersion = NaN;
  let confirm = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--from-version') {
      fromVersion = parseInt(argv[++i], 10);
    } else if (arg === '--to-version') {
      toVersion = parseInt(argv[++i], 10);
    } else if (arg === '--confirm') {
      confirm = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: npx tsx scripts/rotateKeys.ts --from-version <N> --to-version <M> [--confirm]');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!Number.isInteger(fromVersion) || fromVersion < 1) {
    throw new Error('Missing or invalid --from-version <N>');
  }
  if (!Number.isInteger(toVersion) || toVersion < 1) {
    throw new Error('Missing or invalid --to-version <M>');
  }
  if (fromVersion === toVersion) {
    throw new Error('--from-version and --to-version must be different');
  }

  return { fromVersion, toVersion, confirm };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const fromKey = loadDataKey(opts.fromVersion);
  const toKey = loadDataKey(opts.toVersion);

  // Envelope verification using master key when configured
  if (process.env.ARIA_ENCRYPTION_KEY_MASTER && process.env.ARIA_ENCRYPTION_KEY_MASTER.trim().length > 0) {
    const masterKey = loadMasterKey();
    const wrapped = wrapDataKey(toKey, masterKey);
    const unwrapped = unwrapDataKey(wrapped, masterKey);
    if (!unwrapped.equals(toKey)) {
      throw new Error('Master key envelope self-check failed');
    }
    console.log(`[rotateKeys] Master key envelope self-check OK for V${opts.toVersion}`);
  } else {
    console.warn('[rotateKeys] ARIA_ENCRYPTION_KEY_MASTER not set — proceeding with direct V-keys only');
  }

  const projectId = process.env.VITE_FIREBASE_PROJECT_ID || appletConfig.projectId;
  const dbId = process.env.FIRESTORE_DATABASE_ID || (appletConfig as any).firestoreDatabaseId || '(default)';
  const app = !getApps().length ? initializeApp({ projectId }) : getApp();
  const db = dbId && dbId !== '(default)' ? getFirestore(app, dbId) : getFirestore(app);

  console.log(
    `[rotateKeys] Mode: ${opts.confirm ? 'LIVE WRITE (--confirm)' : 'DRY-RUN (pass --confirm to persist)'} | v${opts.fromVersion} -> v${opts.toVersion}`
  );

  const snapshot = await db.collection('users').get();
  const fromPrefix = `enc:v${opts.fromVersion}:`;
  const toPrefix = `enc:v${opts.toVersion}:`;

  let usersScanned = 0;
  let usersUpdated = 0;
  let fieldsRotated = 0;
  let fieldsAlreadyTarget = 0;
  let fieldsFailed = 0;

  for (const docSnap of snapshot.docs) {
    usersScanned++;
    const data = docSnap.data() || {};
    const updates: Record<string, string> = {};

    for (const field of SENSITIVE_FIELDS) {
      const val = data[field];
      if (typeof val !== 'string') continue;

      if (val.startsWith(toPrefix)) {
        fieldsAlreadyTarget++;
        continue;
      }

      if (val.startsWith(fromPrefix)) {
        try {
          const plaintext = decryptFieldWithKeyResolver(val, (v) => {
            if (v === opts.fromVersion) return fromKey;
            throw new Error(`Unexpected version v${v}`);
          });
          updates[field] = encryptFieldWithKey(plaintext, opts.toVersion, toKey);
          fieldsRotated++;
        } catch (err) {
          fieldsFailed++;
          console.error(
            `[rotateKeys] Failed rotating uid=${docSnap.id} field=${field}:`,
            err instanceof Error ? err.message : String(err)
          );
        }
      }
    }

    if (Object.keys(updates).length > 0) {
      usersUpdated++;
      if (opts.confirm) {
        await docSnap.ref.set(updates, { merge: true });
      }
    }

    if (usersScanned % 100 === 0) {
      console.log(
        `[rotateKeys] Progress: ${usersScanned}/${snapshot.size} users scanned | ${usersUpdated} updated | ${fieldsRotated} fields rotated`
      );
    }
  }

  console.log(
    `[rotateKeys] Done (${opts.confirm ? 'COMMITTED' : 'DRY-RUN'}). Scanned=${usersScanned}, UsersAffected=${usersUpdated}, FieldsRotated=${fieldsRotated}, AlreadyV${opts.toVersion}=${fieldsAlreadyTarget}, Failed=${fieldsFailed}`
  );

  if (fieldsFailed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[rotateKeys] ERROR:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
