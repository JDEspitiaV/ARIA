import { authFetch } from './authFetch';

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

export function isEncrypted(v: unknown): boolean {
  return typeof v === 'string' && v.startsWith('enc:v');
}

export async function decryptProfileFieldsOnServer(
  ciphertextMap: Record<string, string>
): Promise<Record<string, unknown>> {
  if (!ciphertextMap || Object.keys(ciphertextMap).length === 0) {
    return {};
  }

  try {
    const res = await authFetch('/api/decrypt-batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ciphertextMap })
    });

    if (!res.ok) {
      console.warn(`[EncryptionBridge] /api/decrypt-batch returned ${res.status}; falling back to ciphertextMap`);
      return ciphertextMap;
    }

    const data = await res.json();
    if (Array.isArray(data?.errors) && data.errors.length > 0) {
      console.warn('[EncryptionBridge] Partial field decryption errors:', data.errors);
    }

    if (data && data.plaintextMap && typeof data.plaintextMap === 'object') {
      return data.plaintextMap as Record<string, unknown>;
    }
    return ciphertextMap;
  } catch (err) {
    console.warn(
      '[EncryptionBridge] /api/decrypt-batch failed; returning ciphertextMap unchanged:',
      err instanceof Error ? err.message : String(err)
    );
    return ciphertextMap;
  }
}

export async function encryptProfileFieldsOnServer(
  plaintextMap: Record<string, unknown>
): Promise<Record<string, string>> {
  if (!plaintextMap || Object.keys(plaintextMap).length === 0) {
    return {};
  }

  const res = await authFetch('/api/encrypt-batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ plaintextMap })
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody?.error || `Encryption batch request failed with status ${res.status}`);
  }

  const data = await res.json();
  if (!data || !data.ciphertextMap || typeof data.ciphertextMap !== 'object') {
    throw new Error('Malformed response from /api/encrypt-batch');
  }

  return data.ciphertextMap as Record<string, string>;
}
