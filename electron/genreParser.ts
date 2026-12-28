/**
 * Pure, zero-dependency genre tag parser for RetroTunes (`rTunes`).
 *
 * Parse-at-boundary design (BUG-018):
 * - NEVER mutates `tracks.genre` in SQLite or embedded audio file tags.
 * - Splits strictly on `;`, `,`, and `|` (ignores `/` so genres like `R&B/Soul` stay intact).
 * - Deduplicates case-insensitively while preserving the first seen display casing.
 *
 * Keep logic aligned with `src/utils/genreParser.ts`.
 * LogSubsystem: none (pure utility).
 */

const GENRE_SPLIT_RE = /[;,|]+/;

/**
 * Splits a raw genre tag string into deduplicated display-cased genre tokens.
 * Splits on `;`, `,`, and `|` only (never `/`).
 *
 * @param raw - Raw `tracks.genre` string.
 * @returns Deduplicated array of trimmed genre tokens preserving display casing.
 * @calledBy electron/api/opensubsonic/format.ts, electron/api/opensubsonic/browsing.ts, electron/smartPlaylists.ts
 * @calls none
 */
export function parseGenres(raw?: string | null): string[] {
  if (!raw) return [];
  const parts = String(raw).split(GENRE_SPLIT_RE);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

/**
 * Returns the primary (first) parsed genre token for legacy single-value API fields.
 *
 * @param raw - Raw `tracks.genre` string.
 * @returns Primary genre token, or `undefined` when empty.
 * @calledBy electron/api/opensubsonic/format.ts
 * @calls parseGenres
 */
export function getPrimaryGenre(raw?: string | null): string | undefined {
  const parsed = parseGenres(raw);
  return parsed.length > 0 ? parsed[0] : undefined;
}

/**
 * Formats parsed genre tokens as a clean comma-separated display string.
 *
 * @param raw - Raw `tracks.genre` string.
 * @returns Formatted string (e.g. `"Alternative Metal, Heavy Metal, Rock"`).
 * @calledBy src/components/media/VirtualizedTrackTable.tsx
 * @calls parseGenres
 */
export function formatGenresDisplay(raw?: string | null): string {
  return parseGenres(raw).join(', ');
}

/**
 * Checks whether a raw genre tag string contains a specific genre token (case-insensitive).
 *
 * @param raw - Raw `tracks.genre` string.
 * @param target - Genre token to match against parsed tokens.
 * @returns `true` if `target` matches any parsed genre token.
 * @calledBy electron/api/opensubsonic/browsing.ts, electron/smartPlaylists.ts
 * @calls parseGenres
 */
export function hasGenre(raw: string | null | undefined, target: string): boolean {
  const needle = String(target || '').trim().toLowerCase();
  if (!needle || !raw) return false;
  return parseGenres(raw).some((g) => g.toLowerCase() === needle);
}

/**
 * Filters a list of distinct raw `tracks.genre` values to those containing any target genre token.
 *
 * @param distinctRawGenres - Distinct raw `tracks.genre` values from SQLite.
 * @param targets - Target genre tokens (case-insensitive).
 * @returns Matching raw `tracks.genre` strings suitable for SQL `json_each(?)` matching.
 * @calledBy electron/api/opensubsonic/browsing.ts, electron/smartPlaylists.ts
 * @calls parseGenres
 */
export function matchRawGenresForTokens(
  distinctRawGenres: string[],
  targets: string[]
): string[] {
  const needles = new Set(
    targets.map((t) => String(t || '').trim().toLowerCase()).filter(Boolean)
  );
  if (needles.size === 0 || distinctRawGenres.length === 0) return [];
  const matched: string[] = [];
  for (const raw of distinctRawGenres) {
    if (!raw) continue;
    if (parseGenres(raw).some((g) => needles.has(g.toLowerCase()))) {
      matched.push(raw);
    }
  }
  return matched;
}
