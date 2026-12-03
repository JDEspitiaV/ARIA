/**
 * Time & Athletic Mark Formatting Utilities
 * Handles track race times (SS.ms vs M:SS.ms for distances >= 400m)
 * while preserving field event (meters) and combined event (points) formatting.
 */

const FIELD_EVENT_KEYWORDS = [
  'long jump',
  'triple jump',
  'high jump',
  'pole vault',
  'shot put',
  'discus',
  'hammer',
  'javelin',
  'salto largo',
  'salto de longitud',
  'salto triple',
  'salto alto',
  'salto de altura',
  'garrocha',
  'pértiga',
  'pertiga',
  'bala',
  'peso',
  'disco',
  'martillo',
  'jabalina'
];

const COMBINED_EVENT_KEYWORDS = ['decathlon', 'heptathlon', 'pentathlon'];

export function isFieldEvent(eventName: string): boolean {
  const lower = (eventName || '').trim().toLowerCase();
  if (!lower) return false;
  return FIELD_EVENT_KEYWORDS.some((kw) => lower.includes(kw));
}

export function isCombinedEvent(eventName: string): boolean {
  const lower = (eventName || '').trim().toLowerCase();
  if (!lower) return false;
  return COMBINED_EVENT_KEYWORDS.some((kw) => lower.includes(kw));
}

/**
 * Extracts race distance in meters from standard track event strings
 * (e.g. "100m" -> 100, "400mH" -> 400, "3000mSC" -> 3000).
 */
export function extractDistanceMeters(eventName: string): number | null {
  if (!eventName || isFieldEvent(eventName) || isCombinedEvent(eventName)) {
    return null;
  }
  const match = eventName.trim().match(/^(\d{2,5})\s*m(?:h|sc)?$/i);
  if (match) {
    const dist = parseInt(match[1], 10);
    return Number.isFinite(dist) && dist > 0 ? dist : null;
  }
  const fallbackMatch = eventName.trim().match(/(\d{2,5})\s*m/i);
  if (fallbackMatch) {
    const dist = parseInt(fallbackMatch[1], 10);
    return Number.isFinite(dist) && dist > 0 ? dist : null;
  }
  return null;
}

/**
 * Formats race time in seconds:
 * - distance >= 400 -> "M:SS.ms" (e.g. "1:52.40", "0:46.50")
 * - distance < 400  -> "SS.ms" with "s" suffix (e.g. "10.45s")
 */
export function formatRaceTime(seconds: number, distance: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';

  const totalCentis = Math.round(seconds * 100);
  if (distance >= 400) {
    const mins = Math.floor(totalCentis / 6000);
    const remCentis = totalCentis % 6000;
    const secsStr = (remCentis / 100).toFixed(2).padStart(5, '0');
    return `${mins}:${secsStr}`;
  }

  return `${(totalCentis / 100).toFixed(2)}s`;
}

/**
 * Parses either "M:SS.ms" or "SS.ms" / "SS.mss" into total seconds.
 * Returns null if unparseable or non-positive.
 */
export function parseTime(input: string | number): number | null {
  if (typeof input === 'number') {
    return Number.isFinite(input) && input > 0 ? input : null;
  }
  if (typeof input !== 'string') return null;

  const trimmed = input.trim();
  if (!trimmed) return null;

  // Match M:SS.ms or MM:SS.ms (optionally with trailing 's' / 'sec')
  const clockMatch = trimmed.match(/^(\d{1,3}):(\d{1,2}(?:[.,]\d+)?)\s*(?:s|sec|seg)?$/i);
  if (clockMatch) {
    const mins = parseInt(clockMatch[1], 10);
    const secs = parseFloat(clockMatch[2].replace(',', '.'));
    if (Number.isFinite(mins) && Number.isFinite(secs) && secs >= 0 && secs < 60) {
      const total = mins * 60 + secs;
      return total > 0 ? total : null;
    }
  }

  // Match SS.ms (optionally with trailing 's' / 'sec')
  const secMatch = trimmed.match(/^(\d+(?:[.,]\d+)?)\s*(?:s|sec|seg)?$/i);
  if (secMatch) {
    const secs = parseFloat(secMatch[1].replace(',', '.'));
    return Number.isFinite(secs) && secs > 0 ? secs : null;
  }

  return null;
}

/**
 * Formats any PB mark according to its event type:
 * - Field events -> meters ("7.92m")
 * - Combined events -> points (preserved)
 * - Track events -> formatRaceTime(seconds, distance)
 */
export function formatPbMark(eventName: string, rawMark: string): string {
  const trimmed = (rawMark || '').trim();
  if (!trimmed) return '';

  if (isFieldEvent(eventName)) {
    const metersMatch = trimmed.match(/^(\d+(?:[.,]\d+)?)\s*(?:m|mts|meters)?$/i);
    if (metersMatch) {
      const val = parseFloat(metersMatch[1].replace(',', '.'));
      if (Number.isFinite(val) && val > 0) {
        return `${val.toFixed(2)}m`;
      }
    }
    return trimmed;
  }

  if (isCombinedEvent(eventName)) {
    return trimmed;
  }

  const distance = extractDistanceMeters(eventName);
  const seconds = parseTime(trimmed);
  if (distance !== null && seconds !== null) {
    return formatRaceTime(seconds, distance);
  }

  return trimmed;
}
