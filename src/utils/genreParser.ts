/**
 * Pure, zero-dependency genre tag parser for RetroTunes (`rTunes`) renderer.
 *
 * Parse-at-boundary design (BUG-018):
 * - NEVER mutates `tracks.genre` in SQLite or audio file tags.
 * - Splits strictly on `;`, `,`, and `|` (ignores `/` so genres like `R&B/Soul` stay intact).
 * - Deduplicates case-insensitively while preserving the first seen display casing.
 *
 * Keep logic aligned with `electron/genreParser.ts`.
 */

const GENRE_SPLIT_RE = /[;,|]+/;

/**
 * Splits a raw genre tag string into deduplicated display-cased genre tokens.
 * Splits on `;`, `,`, and `|` only (never `/`).
 *
 * @param raw - Raw `track.genre` string.
 * @returns Deduplicated array of trimmed genre tokens preserving display casing.
 * @calledBy src/App.tsx, src/components/media/VirtualizedTrackTable.tsx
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
 * Formats parsed genre tokens as a clean comma-separated display string.
 *
 * @param raw - Raw `track.genre` string.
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
 * @param raw - Raw `track.genre` string.
 * @param target - Genre token to match against parsed tokens.
 * @returns `true` if `target` matches any parsed genre token.
 * @calledBy src/App.tsx
 * @calls parseGenres
 */
export function hasGenre(raw: string | null | undefined, target: string): boolean {
  const needle = String(target || '').trim().toLowerCase();
  if (!needle || !raw) return false;
  return parseGenres(raw).some((g) => g.toLowerCase() === needle);
}
