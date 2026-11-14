import { gcm } from '@noble/ciphers/aes.js';
import { randomBytes } from '@noble/ciphers/utils.js';

export const ENCRYPTION_PREFIX = 'enc:';

export const SENSITIVE_FIELDS: readonly string[] = [
  'clinicalHistory',
  'geneticPredispositions',
  'femaleHealth',
  'injuryHistory',
  'kineticDeficiencies',
  'goals',
  'videoAnalyses',
  'bodyComposition',
  'bodyMeasurements',
  'yearsOfExperience'
] as const;

const AES_GCM_IV_BYTES = 12;
const AES_GCM_TAG_BYTES = 16;
const AES_256_KEY_BYTES = 32;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

function decodeKeyBase64(raw: string | undefined, envVarName: string): Buffer {
  if (!raw || !raw.trim()) {
    throw new Error(`FATAL: Missing encryption key env var ${envVarName} — server cannot start`);
  }
  const buf = Buffer.from(raw.trim(), 'base64');
  if (buf.length !== AES_256_KEY_BYTES) {
    throw new Error(
      `FATAL: Invalid key length for ${envVarName} — expected ${AES_256_KEY_BYTES} bytes (256-bit base64), got ${buf.length} bytes`
    );
  }
  return buf;
}

export function getAvailableKeyVersions(): number[] {
  const versions: number[] = [];
  for (const [k, v] of Object.entries(process.env)) {
    const match = k.match(/^ARIA_ENCRYPTION_KEY_V(\d+)$/);
    if (match && v && v.trim().length > 0) {
      const ver = parseInt(match[1], 10);
      if (Number.isInteger(ver) && ver >= 1) {
        versions.push(ver);
      }
    }
  }
  return versions.sort((a, b) => a - b);
}

export function loadDataKey(version: number): Buffer {
  if (!Number.isInteger(version) || version < 1) {
    throw new Error(`FATAL: Invalid encryption key version "${version}"`);
  }
  const envName = `ARIA_ENCRYPTION_KEY_V${version}`;
  return decodeKeyBase64(process.env[envName], envName);
}

export function loadMasterKey(): Buffer {
  return decodeKeyBase64(process.env.ARIA_ENCRYPTION_KEY_MASTER, 'ARIA_ENCRYPTION_KEY_MASTER');
}

export function getActiveVersion(): number {
  const rawActive = process.env.ARIA_ENCRYPTION_ACTIVE_VERSION;
  if (rawActive && rawActive.trim().length > 0) {
    const parsed = Number(rawActive.trim());
    if (!Number.isInteger(parsed) || parsed < 1) {
      throw new Error(
        `FATAL: Invalid ARIA_ENCRYPTION_ACTIVE_VERSION="${rawActive}" — must be a positive integer`
      );
    }
    return parsed;
  }

  const available = getAvailableKeyVersions();
  if (available.length === 0) {
    throw new Error(
      'FATAL: encryption key missing — server cannot start (missing ARIA_ENCRYPTION_KEY_V1 / ARIA_ENCRYPTION_KEY_V*)'
    );
  }
  return available[available.length - 1];
}

export function assertEncryptionConfigured(): { activeVersion: number; availableVersions: number[] } {
  const availableVersions = getAvailableKeyVersions();
  if (availableVersions.length === 0) {
    throw new Error(
      'FATAL: encryption key missing — server cannot start (no ARIA_ENCRYPTION_KEY_V* environment variable configured)'
    );
  }

  const activeVersion = getActiveVersion();
  // Fail fast if ARIA_ENCRYPTION_ACTIVE_VERSION points to a missing or malformed key
  loadDataKey(activeVersion);

  // Validate all configured versioned keys and optional master key
  for (const ver of availableVersions) {
    loadDataKey(ver);
  }
  if (process.env.ARIA_ENCRYPTION_KEY_MASTER && process.env.ARIA_ENCRYPTION_KEY_MASTER.trim().length > 0) {
    loadMasterKey();
  }

  return { activeVersion, availableVersions };
}

export function isEncrypted(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith('enc:v');
}

export function encryptFieldWithKey(
  plaintext: unknown,
  version: number,
  key: Uint8Array | Buffer
): string {
  if (plaintext === null || plaintext === undefined) {
    return '';
  }
  if (key.length !== AES_256_KEY_BYTES) {
    throw new Error(`Invalid AES-256 key length: expected ${AES_256_KEY_BYTES}, got ${key.length}`);
  }

  const serialized = JSON.stringify(plaintext);
  if (serialized === undefined) {
    return '';
  }

  const iv = randomBytes(AES_GCM_IV_BYTES);
  const ptBytes = textEncoder.encode(serialized);
  const sealed = gcm(key, iv).encrypt(ptBytes);
  const ct = sealed.subarray(0, sealed.length - AES_GCM_TAG_BYTES);
  const tag = sealed.subarray(sealed.length - AES_GCM_TAG_BYTES);

  return `enc:v${version}:${Buffer.from(iv).toString('base64')}:${Buffer.from(ct).toString('base64')}:${Buffer.from(tag).toString('base64')}`;
}

export function decryptFieldWithKeyResolver(
  ciphertext: string,
  resolveKey: (version: number) => Uint8Array | Buffer
): unknown {
  if (typeof ciphertext !== 'string' || !ciphertext.startsWith(ENCRYPTION_PREFIX)) {
    return ciphertext;
  }

  const parts = ciphertext.split(':');
  const verMatch = parts[1]?.match(/^v(\d+)$/);
  const versionLabel = verMatch ? verMatch[1] : 'unknown';

  if (parts.length !== 5 || parts[0] !== 'enc' || !verMatch) {
    throw new Error(`DECRYPT_INTEGRITY_FAIL for version ${versionLabel}`);
  }

  const version = parseInt(verMatch[1], 10);
  const key = resolveKey(version);
  if (!key || key.length !== AES_256_KEY_BYTES) {
    throw new Error(`DECRYPT_INTEGRITY_FAIL for version ${version}`);
  }

  const iv = Buffer.from(parts[2], 'base64');
  const ct = Buffer.from(parts[3], 'base64');
  const tag = Buffer.from(parts[4], 'base64');

  if (iv.length !== AES_GCM_IV_BYTES || tag.length !== AES_GCM_TAG_BYTES) {
    throw new Error(`DECRYPT_INTEGRITY_FAIL for version ${version}`);
  }

  try {
    const sealed = Buffer.concat([ct, tag]);
    const ptBytes = gcm(key, iv).decrypt(sealed);
    const jsonStr = textDecoder.decode(ptBytes);
    return JSON.parse(jsonStr);
  } catch {
    throw new Error(`DECRYPT_INTEGRITY_FAIL for version ${version}`);
  }
}

export function encryptField(plaintext: unknown): string {
  if (plaintext === null || plaintext === undefined) {
    return '';
  }
  const version = getActiveVersion();
  const key = loadDataKey(version);
  return encryptFieldWithKey(plaintext, version, key);
}

export function decryptField(ciphertext: string): unknown {
  if (typeof ciphertext !== 'string' || !ciphertext.startsWith(ENCRYPTION_PREFIX)) {
    return ciphertext;
  }
  return decryptFieldWithKeyResolver(ciphertext, loadDataKey);
}

export function encryptProfileFields(profile: Record<string, any>): Record<string, any> {
  const copy: Record<string, any> = { ...profile };
  for (const key of SENSITIVE_FIELDS) {
    if (key in copy && copy[key] !== undefined && copy[key] !== '' && !isEncrypted(copy[key])) {
      copy[key] = encryptField(copy[key]);
    }
  }
  return copy;
}

export function decryptProfileFields(profile: Record<string, any>): Record<string, any> {
  const copy: Record<string, any> = { ...profile };
  const decryptionErrors: string[] = [];

  for (const key of SENSITIVE_FIELDS) {
    const value = copy[key];
    if (typeof value === 'string' && value.startsWith(ENCRYPTION_PREFIX)) {
      try {
        copy[key] = decryptField(value);
      } catch (err) {
        console.warn(
          `[Encryption] Failed to decrypt sensitive field "${key}":`,
          err instanceof Error ? err.message : String(err)
        );
        decryptionErrors.push(key);
      }
    }
  }

  if (decryptionErrors.length > 0) {
    copy._decryptionErrors = decryptionErrors;
  }

  return copy;
}

export function encryptMessageContent(content: string): string {
  if (typeof content !== 'string') {
    return '';
  }
  if (isEncrypted(content)) {
    return content;
  }
  return encryptField(content);
}

export function decryptMessageContent(ciphertext: string): string {
  if (typeof ciphertext !== 'string' || !ciphertext.startsWith(ENCRYPTION_PREFIX)) {
    return ciphertext;
  }
  try {
    const plain = decryptField(ciphertext);
    return typeof plain === 'string' ? plain : JSON.stringify(plain);
  } catch (err) {
    console.warn(
      '[Encryption] Failed to decrypt message content:',
      err instanceof Error ? err.message : String(err)
    );
    return ciphertext;
  }
}

/**
 * Envelope encryption helpers: wraps/unwraps a 32-byte versioned data key using the master key.
 */
export function wrapDataKey(dataKey: Uint8Array | Buffer, masterKey?: Uint8Array | Buffer): string {
  const kek = masterKey || loadMasterKey();
  if (dataKey.length !== AES_256_KEY_BYTES || kek.length !== AES_256_KEY_BYTES) {
    throw new Error('Both data key and master key must be 32 bytes for envelope wrapping');
  }
  const iv = randomBytes(AES_GCM_IV_BYTES);
  const sealed = gcm(kek, iv).encrypt(dataKey);
  const ct = sealed.subarray(0, sealed.length - AES_GCM_TAG_BYTES);
  const tag = sealed.subarray(sealed.length - AES_GCM_TAG_BYTES);
  return `wrap:v1:${Buffer.from(iv).toString('base64')}:${Buffer.from(ct).toString('base64')}:${Buffer.from(tag).toString('base64')}`;
}

export function unwrapDataKey(wrapped: string, masterKey?: Uint8Array | Buffer): Buffer {
  const kek = masterKey || loadMasterKey();
  const parts = wrapped.split(':');
  if (parts.length !== 5 || parts[0] !== 'wrap' || parts[1] !== 'v1') {
    throw new Error('DECRYPT_INTEGRITY_FAIL for wrapped data key');
  }
  const iv = Buffer.from(parts[2], 'base64');
  const ct = Buffer.from(parts[3], 'base64');
  const tag = Buffer.from(parts[4], 'base64');
  if (iv.length !== AES_GCM_IV_BYTES || tag.length !== AES_GCM_TAG_BYTES) {
    throw new Error('DECRYPT_INTEGRITY_FAIL for wrapped data key');
  }
  try {
    const plain = gcm(kek, iv).decrypt(Buffer.concat([ct, tag]));
    return Buffer.from(plain);
  } catch {
    throw new Error('DECRYPT_INTEGRITY_FAIL for wrapped data key');
  }
}
