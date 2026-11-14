# STRIDES - Tactical Race Insight & Data Extraction

## Administration
To grant the COACH role to a user, run the following command from the root directory:
```bash
npx tsx scripts/grantCoach.ts <user_uid>
```
Make sure `VITE_FIREBASE_PROJECT_ID` is set in your environment or `.env`.

## Encryption & Backups

ARIA encrypts sensitive athlete profile fields (`clinicalHistory`, `geneticPredispositions`, `femaleHealth`, `injuryHistory`, `kineticDeficiencies`, `goals`, `videoAnalyses`, `bodyComposition`, `bodyMeasurements`, `yearsOfExperience`) in place inside Firestore `users/{uid}` using AES-256-GCM (`enc:v<N>:<iv>:<ct>:<tag>`). Shared STRIDES fields remain plaintext so the sister app continues reading them normally.

### Required Environment Variables
- `ARIA_ENCRYPTION_KEY_MASTER` — 32-byte base64 master key used to wrap/verify versioned data keys during key rotation.
- `ARIA_ENCRYPTION_KEY_V1` — 32-byte base64 version 1 data key.
- `ARIA_ENCRYPTION_KEY_V2` — 32-byte base64 version 2 data key.
- `ARIA_ENCRYPTION_ACTIVE_VERSION` — Positive integer indicating which `ARIA_ENCRYPTION_KEY_V<N>` is used for new writes (e.g., `2`).

### Key Generation
Generate a fresh 256-bit (32-byte) base64 key with:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

### Storing Keys & Backups Safely
Store production keys and ciphertext backups in **three independent locations**:
1. Team password manager (vault entry with restricted access).
2. Encrypted offline USB drive kept in physical cold storage.
3. Access-controlled GCS bucket with versioning and object lock enabled.

Take a raw ciphertext backup (with `.sha256` integrity checksum) before rotations or major releases:
```bash
npx tsx scripts/exportBackup.ts --user <uid> --output backups/user.json
npx tsx scripts/exportBackup.ts --all --output backups/
```
Verify backup integrity against your keys:
```bash
npx tsx scripts/verifyBackup.ts --input backups/user.json --keys v1=<b64> v2=<b64>
```

### Key Rotation Procedure
1. Add the new key version (e.g., `ARIA_ENCRYPTION_KEY_V3`) to your environment while keeping previous versions (`V1`, `V2`) loaded.
2. Preview the migration with a dry-run (no writes):
   ```bash
   npx tsx scripts/rotateKeys.ts --from-version 2 --to-version 3
   ```
3. Run the live migration when ready:
   ```bash
   npx tsx scripts/rotateKeys.ts --from-version 2 --to-version 3 --confirm
   ```
4. Flip `ARIA_ENCRYPTION_ACTIVE_VERSION=3` and restart the server. Keep older `V*` keys until a backup verification confirms zero remaining legacy ciphertexts.

### Offline Recovery Procedure (`enigma` CLI)
Decrypt an exported JSON document offline without network or Firebase access:
```bash
npx tsx scripts/enigma.ts --keys v1=<b64>,v2=<b64> --input backups/user.json --output decrypted.json --pretty
npx tsx scripts/enigma.ts --key <b64> --input backups/user.json --output - --filter clinicalHistory,femaleHealth
```

### Optional Legacy Chat Message Backfill
New chat messages, `lastMessagePreview`, and `keyFactSummary` fields are encrypted automatically on write. To encrypt older plaintext messages and thread previews in place across existing documents (optional, dry-run by default):
```bash
npx tsx scripts/encryptLegacyMessages.ts                 # dry-run all users
npx tsx scripts/encryptLegacyMessages.ts --user <uid> --confirm
npx tsx scripts/encryptLegacyMessages.ts --confirm       # commit all users
```

> **WARNING:** Losing the encryption keys means permanent, unrecoverable data loss for all encrypted fields. Never discard a retired `ARIA_ENCRYPTION_KEY_V<N>` while any backup or Firestore document still references `enc:v<N>:`.

