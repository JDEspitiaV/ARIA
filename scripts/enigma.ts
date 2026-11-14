import fs from 'node:fs';
import { decryptFieldWithKeyResolver, ENCRYPTION_PREFIX } from '../src/services/pqcEncryption';

interface CliOptions {
  defaultKey: Buffer | null;
  versionKeys: Map<number, Buffer>;
  inputPath: string;
  outputPath: string;
  pretty: boolean;
  filter: Set<string> | null;
}

function decodeBase64Key(raw: string, label: string): Buffer {
  const cleaned = raw.trim();
  const buf = Buffer.from(cleaned, 'base64');
  if (buf.length !== 32) {
    throw new Error(`Invalid key length for ${label}: expected 32 bytes (base64), got ${buf.length} bytes`);
  }
  return buf;
}

function parseVersionKeyEntry(entry: string, versionKeys: Map<number, Buffer>): boolean {
  const m = entry.trim().match(/^v(\d+)=(.+)$/i);
  if (!m) return false;
  const ver = parseInt(m[1], 10);
  versionKeys.set(ver, decodeBase64Key(m[2], `v${ver}`));
  return true;
}

function parseArgs(argv: string[]): CliOptions {
  let defaultKey: Buffer | null = null;
  const versionKeys = new Map<number, Buffer>();
  let inputPath = '';
  let outputPath = '-';
  let pretty = false;
  let filter: Set<string> | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--key') {
      const val = argv[++i];
      if (!val) throw new Error('Missing value for --key');
      defaultKey = decodeBase64Key(val, '--key');
    } else if (arg === '--key-file') {
      const filePath = argv[++i];
      if (!filePath) throw new Error('Missing value for --key-file');
      const content = fs.readFileSync(filePath, 'utf8').trim();
      const lines = content.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
      if (lines.length === 1 && !/^v\d+=/i.test(lines[0])) {
        defaultKey = decodeBase64Key(lines[0], filePath);
      } else {
        for (const line of lines) {
          if (!parseVersionKeyEntry(line, versionKeys)) {
            defaultKey = decodeBase64Key(line, filePath);
          }
        }
      }
    } else if (arg === '--keys') {
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        const token = argv[++i];
        for (const part of token.split(',')) {
          if (!part.trim()) continue;
          if (!parseVersionKeyEntry(part, versionKeys)) {
            throw new Error(`Invalid --keys entry "${part}". Expected v<N>=<base64>`);
          }
        }
      }
    } else if (arg === '--input') {
      const val = argv[++i];
      if (!val) throw new Error('Missing value for --input');
      inputPath = val;
    } else if (arg === '--output') {
      const val = argv[++i];
      if (!val) throw new Error('Missing value for --output');
      outputPath = val;
    } else if (arg === '--pretty') {
      pretty = true;
    } else if (arg === '--filter') {
      const val = argv[++i];
      if (!val) throw new Error('Missing value for --filter');
      filter = new Set(val.split(',').map(s => s.trim()).filter(Boolean));
    } else if (arg === '--help' || arg === '-h') {
      console.error(
        'Usage: npx tsx scripts/enigma.ts --key <base64> | --keys v1=<b64>,v2=<b64> | --key-file <path> --input <in.json|-> [--output <out.json|->] [--pretty] [--filter a,b,c]'
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!inputPath) {
    throw new Error('Missing required --input argument');
  }
  if (!defaultKey && versionKeys.size === 0) {
    throw new Error('Missing decryption key: provide --key, --key-file, or --keys');
  }

  return { defaultKey, versionKeys, inputPath, outputPath, pretty, filter };
}

function readInput(inputPath: string): string {
  if (inputPath === '-') {
    return fs.readFileSync(0, 'utf8');
  }
  return fs.readFileSync(inputPath, 'utf8');
}

function writeOutput(outputPath: string, content: string): void {
  if (outputPath === '-') {
    process.stdout.write(content + '\n');
  } else {
    fs.writeFileSync(outputPath, content + '\n', 'utf8');
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const rawText = readInput(opts.inputPath);
  const parsed = JSON.parse(rawText);

  let decryptedCount = 0;
  const resolveKey = (version: number): Buffer => {
    const versioned = opts.versionKeys.get(version);
    if (versioned) return versioned;
    if (opts.defaultKey) return opts.defaultKey;
    throw new Error(`No key supplied for ciphertext version v${version}`);
  };

  function walk(node: unknown, depth: number, inBackupData: boolean): unknown {
    if (typeof node === 'string') {
      if (node.startsWith(ENCRYPTION_PREFIX) && /^enc:v\d+:/.test(node)) {
        const plain = decryptFieldWithKeyResolver(node, resolveKey);
        decryptedCount++;
        return plain;
      }
      return node;
    }

    if (Array.isArray(node)) {
      return node.map((item) => walk(item, depth + 1, inBackupData));
    }

    if (node && typeof node === 'object') {
      const obj = node as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        const atFilterScope = depth === 0 || (inBackupData && depth === 3);
        if (opts.filter && atFilterScope) {
          // Always recurse into backup envelope container keys so --filter works on backups too
          if (depth === 0 && k === 'users' && Array.isArray(v)) {
            out[k] = v.map((entry) => {
              if (entry && typeof entry === 'object' && 'data' in (entry as any)) {
                const rec = entry as Record<string, unknown>;
                return { ...rec, data: walk(rec.data, 3, true) };
              }
              return entry;
            });
            continue;
          }
          if (!opts.filter.has(k)) {
            out[k] = v;
            continue;
          }
        }
        out[k] = walk(v, depth + 1, inBackupData);
      }
      return out;
    }

    return node;
  }

  const decrypted = walk(parsed, 0, false);
  const serialized = opts.pretty ? JSON.stringify(decrypted, null, 2) : JSON.stringify(decrypted);
  writeOutput(opts.outputPath, serialized);
  console.error(`[enigma] decrypted ${decryptedCount} field(s)`);
}

try {
  main();
} catch (err) {
  console.error('[enigma] ERROR:', err instanceof Error ? err.message : String(err));
  process.exit(1);
}
