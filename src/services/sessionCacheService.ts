/**
 * Session-Level In-Memory Cache Service
 * Eliminates redundant multi-API evidence fetches for unchanging baseline athlete discipline & context
 */

interface CacheEntry<T> {
  data: T;
  timestamp: number;
}

class SessionCacheManager {
  private cache = new Map<string, CacheEntry<any>>();
  private readonly DEFAULT_TTL_MS = 15 * 60 * 1000; // 15 minutes TTL
  private readonly MAX_ENTRIES = 100;

  get<T>(key: string): T | null {
    const entry = this.cache.get(key);
    if (!entry) return null;

    if (Date.now() - entry.timestamp > this.DEFAULT_TTL_MS) {
      this.cache.delete(key);
      return null;
    }

    return entry.data as T;
  }

  getStale<T>(key: string): T | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    return entry.data as T;
  }

  set<T>(key: string, data: T): void {
    const now = Date.now();
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.MAX_ENTRIES) {
      for (const [k, entry] of this.cache.entries()) {
        if (now - entry.timestamp > this.DEFAULT_TTL_MS) {
          this.cache.delete(k);
        }
      }
      while (this.cache.size >= this.MAX_ENTRIES) {
        const oldestKey = this.cache.keys().next().value;
        if (oldestKey === undefined) break;
        this.cache.delete(oldestKey);
      }
    }

    this.cache.set(key, {
      data,
      timestamp: now
    });
  }

  has(key: string): boolean {
    return this.get(key) !== null;
  }

  clear(): void {
    this.cache.clear();
  }
}

export const sessionCache = new SessionCacheManager();
