/**
 * Resilient fetch timeout utilities ("Firewall-Proof" & "Service-Failure Proof").
 * Ensures no non-streaming API call hangs indefinitely when a firewall (e.g. FortiGuard)
 * drops packets silently or an upstream service stalls.
 */

export const DEFAULT_FETCH_TIMEOUT_MS = 15000;

function resolveUrlString(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  if (typeof Request !== 'undefined' && input instanceof Request) return input.url;
  return String(input || '');
}

function resolveRouteTimeoutMs(url: string, defaultMs: number): number | null {
  // Never truncate SSE streams or Firestore long-polling channels at 15s
  if (
    url.includes('/api/chat') ||
    url.includes('firestore.googleapis.com') ||
    url.includes('/Listen/channel')
  ) {
    return null;
  }
  if (url.includes('/api/aria/athlete-hud')) {
    return 95000;
  }
  if (url.includes('/api/aria/posture-diagnosis')) {
    return 35000;
  }
  if (url.includes('/api/upload')) {
    return 30000;
  }
  return defaultMs;
}

export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit & { timeoutMs?: number } = {},
  defaultTimeoutMs = DEFAULT_FETCH_TIMEOUT_MS
): Promise<Response> {
  const { timeoutMs: explicitTimeoutMs, ...fetchInit } = init;
  const effectiveTimeout =
    typeof explicitTimeoutMs === 'number' && Number.isFinite(explicitTimeoutMs) && explicitTimeoutMs > 0
      ? explicitTimeoutMs
      : defaultTimeoutMs;

  // Respect caller-provided AbortSignal unless an explicit timeoutMs was also passed
  if (fetchInit.signal && typeof explicitTimeoutMs !== 'number') {
    return fetch(input, fetchInit);
  }

  const controller = new AbortController();
  const callerSignal = fetchInit.signal;

  const onCallerAbort = () => {
    try {
      controller.abort((callerSignal as any)?.reason || new Error('Request aborted'));
    } catch {
      controller.abort();
    }
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      onCallerAbort();
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  let timedOut = false;
  const timerId = setTimeout(() => {
    timedOut = true;
    try {
      controller.abort(new Error(`Request timeout after ${effectiveTimeout}ms`));
    } catch {
      controller.abort();
    }
  }, effectiveTimeout);

  try {
    return await fetch(input, { ...fetchInit, signal: controller.signal });
  } catch (err: any) {
    if (timedOut) {
      const timeoutError: any = new Error(`Network request timed out after ${Math.round(effectiveTimeout / 1000)}s`);
      timeoutError.name = 'TimeoutError';
      timeoutError.isTimeout = true;
      throw timeoutError;
    }
    throw err;
  } finally {
    clearTimeout(timerId);
    if (callerSignal) {
      callerSignal.removeEventListener('abort', onCallerAbort);
    }
  }
}

let globalFetchInstalled = false;

/**
 * Installs a global window.fetch timeout wrapper (15s default for unguarded requests).
 * Preserves SSE streams, Firestore real-time channels, and caller-supplied AbortSignals.
 */
export function installGlobalFetchTimeout(defaultTimeoutMs = DEFAULT_FETCH_TIMEOUT_MS): void {
  if (globalFetchInstalled || typeof window === 'undefined' || typeof window.fetch !== 'function') {
    return;
  }
  globalFetchInstalled = true;
  const nativeFetch = window.fetch.bind(window);

  const wrappedFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (init?.signal) {
      return nativeFetch(input, init);
    }
    const url = resolveUrlString(input);
    const timeoutMs = resolveRouteTimeoutMs(url, defaultTimeoutMs);
    if (timeoutMs === null) {
      return nativeFetch(input, init);
    }

    const controller = new AbortController();
    let timedOut = false;
    const timerId = setTimeout(() => {
      timedOut = true;
      try {
        controller.abort(new Error(`Global fetch timeout after ${timeoutMs}ms`));
      } catch {
        controller.abort();
      }
    }, timeoutMs);

    try {
      return await nativeFetch(input, { ...(init || {}), signal: controller.signal });
    } catch (err: any) {
      if (timedOut) {
        const timeoutError: any = new Error(`Network request timed out after ${Math.round(timeoutMs / 1000)}s`);
        timeoutError.name = 'TimeoutError';
        timeoutError.isTimeout = true;
        throw timeoutError;
      }
      throw err;
    } finally {
      clearTimeout(timerId);
    }
  };

  try {
    const ownDesc = Object.getOwnPropertyDescriptor(window, 'fetch');
    const protoDesc = !ownDesc ? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(window) || {}, 'fetch') : undefined;
    const desc = ownDesc || protoDesc;

    if (desc && desc.configurable === false && !desc.writable && !desc.set) {
      return;
    }

    if (ownDesc && ownDesc.get && !ownDesc.set && ownDesc.configurable) {
      Object.defineProperty(window, 'fetch', {
        value: wrappedFetch,
        configurable: true,
        writable: true,
      });
      return;
    }

    if (ownDesc && !ownDesc.writable && ownDesc.configurable) {
      Object.defineProperty(window, 'fetch', {
        value: wrappedFetch,
        configurable: true,
        writable: true,
      });
      return;
    }

    Object.defineProperty(window, 'fetch', {
      value: wrappedFetch,
      configurable: true,
      writable: true,
    });
  } catch (err) {
    console.warn('[fetchTimeout] Skipping global window.fetch override (non-configurable getter):', err);
  }
}
