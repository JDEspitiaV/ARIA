import fs from 'node:fs';
import crypto from 'node:crypto';
import dotenv from 'dotenv';
import { decryptFieldWithKeyResolver, ENCRYPTION_PREFIX, loadDataKey } from '../src/services/pqcEncryption';

dotenv.config();

interface VerifyOptions {
  inputPath: string;
  versionKeys: Map<number, Buffer>;
  defaultKey: Buffer | null;
}

function decodeBase64Key(raw: string, label: string): Buffer {
  const buf = Buffer.from(raw.trim(), 'base64');
  if (buf.length !== 32) {
    throw new Error(`Invalid key length for ${label}: expected 32 bytes (base64), got ${buf.length} bytes`);
  }
  return buf;
}

function parseVersionKeyEntry(entry: string, versionKeys: Map<number, Buffer>): void {
  const m = entry.trim().match(/^v(\d+)=(.+)$/i);
  if (!m) {
    throw new Error(`Invalid --keys entry "${entry}". Expected v<N>=<base64>`);
  }
  const ver = parseInt(m[1], 10);
  versionKeys.set(ver, decodeBase64Key(m[2], `v${ver}`));
}

function parseArgs(argv: string[]): VerifyOptions {
  let inputPath = '';
  const versionKeys = new Map<number, Buffer>();
  let defaultKey: Buffer | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--input') {
      inputPath = argv[++i];
      if (!inputPath) throw new Error('Missing value for --input');
    } else if (arg === '--key') {
      const val = argv[++i];
      if (!val) throw new Error('Missing value for --key');
      defaultKey = decodeBase64Key(val, '--key');
    } else if (arg === '--keys') {
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        const token = argv[++i];
        for (const part of token.split(',')) {
          if (part.trim()) parseVersionKeyEntry(part, versionKeys);
        }
      }
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: npx tsx scripts/verifyBackup.ts --input <path.json> --keys v1=<b64> v2=<b64>');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!inputPath) {
    throw new Error('Missing required --input argument');
  }

  return { inputPath, versionKeys, defaultKey };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const rawFile = fs.readFileSync(opts.inputPath, 'utf8');

  const shaPath = `${opts.inputPath}.sha256`;
  if (fs.existsSync(shaPath)) {
    const expectedLine = fs.readFileSync(shaPath, 'utf8').trim();
    const expectedHash = expectedLine.split(/\s+/)[0];
    const actualHash = crypto.createHash('sha256').update(rawFile, 'utf8').digest('hex');
    if (expectedHash && expectedHash !== actualHash) {
      console.error(`[verifyBackup] CHECKSUM MISMATCH: expected ${expectedHash}, got ${actualHash}`);
      process.exit(1);
    }
    console.log(`[verifyBackup] SHA-256 checksum verified OK (${actualHash})`);
  }

  const backup = JSON.parse(rawFile);
  const resolveKey = (version: number): Buffer => {
    const fromArg = opts.versionKeys.get(version);
    if (fromArg) return fromArg;
    if (opts.defaultKey) return opts.defaultKey;
    return loadDataKey(version);
  };

  let totalFields = 0;
  let okFields = 0;
  const failures: Array<{ uid: string; field: string; reason: string }> = [];

  function inspectNode(node: unknown, uid: string, fieldPath: string) {
    if (typeof node === 'string') {
      if (node.startsWith(ENCRYPTION_PREFIX) && /^enc:v\d+:/.test(node)) {
        totalFields++;
        try {
          decryptFieldWithKeyResolver(node, resolveKey);
          okFields++;
        } catch (err) {
          failures.push({
            uid,
            field: fieldPath || '<root>',
            reason: err instanceof Error ? err.message : String(err)
          });
        }
      }
      return;
    }

    if (Array.isArray(node)) {
      node.forEach((item, idx) => inspectNode(item, uid, `${fieldPath}[${idx}]`));
      return;
    }

    if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        const nextPath = fieldPath ? `${fieldPath}.${k}` : k;
        inspectNode(v, uid, nextPath);
      }
    }
  }

  if (Array.isArray(backup?.users)) {
    for (const userEntry of backup.users) {
      const uid = String(userEntry?.uid || 'unknown');
      inspectNode(userEntry?.data, uid, '');
    }
  } else {
    inspectNode(backup, String(backup?.id || backup?.uid || 'root'), '');
  }

  console.log(`[verifyBackup] Total ciphertext fields found: ${totalFields}`);
  console.log(`[verifyBackup] Fields decrypted OK: ${okFields}`);
  console.log(`[verifyBackup] Fields failed: ${failures.length}`);

  if (failures.length > 0) {
    for (const fail of failures) {
      console.error(`[verifyBackup] FAILED uid=${fail.uid} field=${fail.field} (${fail.reason})`);
    }
    process.exit(1);
  }

  console.log('[verifyBackup] Backup verification passed 100%.');
  process.exit(0);
}

try {
  main();
} catch (err) {
  console.error('[verifyBackup] ERROR:', err instanceof Error ? err.message : String(err));
  process.exit(1);
}
