import { getAuth } from 'firebase/auth';
import { DEFAULT_FETCH_TIMEOUT_MS, fetchWithTimeout } from './fetchTimeout';

export type AuthFetchInit = RequestInit & {
  timeoutMs?: number;
};

/**
 * fetch() wrapper for our own /api routes. Attaches the signed-in user's Firebase ID token
 * as `Authorization: Bearer <token>`, which the server's authMiddleware verifies.
 * Enforces a 15s default timeout unless the caller supplies an AbortSignal (e.g. /api/chat SSE) or custom timeoutMs.
 */
export async function authFetch(input: RequestInfo | URL, init: AuthFetchInit = {}): Promise<Response> {
  const headers = new Headers(init.headers || {});
  // Resolved lazily at call time; the Firebase app is initialised in ./firebase before any request is made.
  try {
    const user = getAuth().currentUser;
    if (user) {
      const token = await user.getIdToken();
      headers.set('Authorization', `Bearer ${token}`);
    }
  } catch (authErr) {
    console.warn('[authFetch] Could not retrieve auth token:', authErr);
  }
  return fetchWithTimeout(input, { ...init, headers }, DEFAULT_FETCH_TIMEOUT_MS);
}
