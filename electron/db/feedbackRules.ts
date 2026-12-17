import { getUsersDb } from './open';
import { getSettings } from '../settings';
import { logger } from '../logger';

export interface FeedbackRules {
  autoStarOnLove: number | null;
  autoStarOnDislike: number | null;
  autoLoveOnStarMin: number | null;
  autoDislikeOnStarMax: number | null;
  overwriteExistingRating: boolean;
}

export const DEFAULT_FEEDBACK_RULES: FeedbackRules = {
  autoStarOnLove: null,
  autoStarOnDislike: null,
  autoLoveOnStarMin: null,
  autoDislikeOnStarMax: null,
  overwriteExistingRating: false,
};

export interface ResolveFeedbackInput {
  userId: number | null;
  currentRating: number;
  currentLoved: number;
  explicitRating?: number;
  explicitLoved?: -1 | 0 | 1;
  /** When true (e.g. OpenSubsonic unstar), explicitly unloving resets star rating to 0. */
  resetRatingOnUnlove?: boolean;
  /** Optional pre-loaded rules; if omitted, loaded via getUserFeedbackRules(userId). */
  rules?: FeedbackRules;
}

export interface ResolveFeedbackResult {
  rating: number;
  loved: -1 | 0 | 1;
  ratingChanged: boolean;
  lovedChanged: boolean;
  rulesApplied: string[];
}

function normalizeStarThreshold(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.max(0.5, Math.min(5, Math.round(num * 2) / 2));
}

function normalizeLovedState(val: number): -1 | 0 | 1 {
  if (val > 0) return 1;
  if (val < 0) return -1;
  return 0;
}

/**
 * Normalizes a raw JSON string or partial object into a validated FeedbackRules struct.
 * @param raw Raw JSON string or partial object from `users.sqlite` or RPC input.
 * @returns Normalized FeedbackRules with clamped half-star thresholds.
 * @calledBy getUserFeedbackRules, saveUserFeedbackRules
 */
export function normalizeFeedbackRules(raw: unknown): FeedbackRules {
  let obj: Record<string, unknown> = {};
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          obj = parsed as Record<string, unknown>;
        }
      } catch {
        obj = {};
      }
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  }

  return {
    autoStarOnLove: normalizeStarThreshold(obj.autoStarOnLove),
    autoStarOnDislike: normalizeStarThreshold(obj.autoStarOnDislike),
    autoLoveOnStarMin: normalizeStarThreshold(obj.autoLoveOnStarMin),
    autoDislikeOnStarMax: normalizeStarThreshold(obj.autoDislikeOnStarMax),
    overwriteExistingRating: Boolean(obj.overwriteExistingRating),
  };
}

/**
 * Reads per-user Feedback & Rating Rules from `users.sqlite -> users.feedback_rules_json`,
 * falling back to global `AppSettings` when the user has not saved custom rules or is `local-owner`.
 * @param userId Authenticated user ID, or `null` for local-owner / anonymous context.
 * @returns Resolved FeedbackRules for the caller.
 * @calledBy resolveFeedbackAndRating, electron/rpc/uac.ts, electron/api/opensubsonic/annotation.ts
 * @calls getUsersDb, getSettings, normalizeFeedbackRules
 */
export function getUserFeedbackRules(userId: number | null | undefined): FeedbackRules {
  const settings = getSettings();
  const globalFallback = normalizeFeedbackRules({
    autoStarOnLove: settings.autoStarOnLove ?? null,
    autoStarOnDislike: settings.autoStarOnDislike ?? null,
    autoLoveOnStarMin: settings.autoLoveOnStarMin ?? null,
    autoDislikeOnStarMax: settings.autoDislikeOnStarMax ?? null,
    overwriteExistingRating: (settings as unknown as Record<string, unknown>).overwriteExistingRating ?? false,
  });

  if (userId === null || userId === undefined || userId <= 0) {
    return globalFallback;
  }

  try {
    const row = getUsersDb()
      .prepare('SELECT feedback_rules_json FROM users WHERE id = ?')
      .get(userId) as { feedback_rules_json?: string | null } | undefined;
    const rawJson = typeof row?.feedback_rules_json === 'string' ? row.feedback_rules_json.trim() : '';
    if (!rawJson) {
      return globalFallback;
    }
    return normalizeFeedbackRules(rawJson);
  } catch (err) {
    logger.warn(
      'DB',
      'Failed to read per-user feedback rules; using global fallback',
      { userId, error: String(err) },
      undefined,
      'feedbackRules'
    );
    return globalFallback;
  }
}

/**
 * Persists per-user Feedback & Rating Rules to `users.sqlite -> users.feedback_rules_json`.
 * @param userId Target user ID in `users.sqlite`.
 * @param patch Partial or full FeedbackRules update.
 * @returns Saved and normalized FeedbackRules.
 * @calledBy electron/rpc/uac.ts
 * @calls getUsersDb, getUserFeedbackRules, normalizeFeedbackRules
 */
export function saveUserFeedbackRules(userId: number, patch: Partial<FeedbackRules>): FeedbackRules {
  const current = getUserFeedbackRules(userId);
  const merged = normalizeFeedbackRules({
    ...current,
    ...patch,
  });
  const db = getUsersDb();
  const res = db
    .prepare('UPDATE users SET feedback_rules_json = ? WHERE id = ?')
    .run(JSON.stringify(merged), userId);
  if (res.changes === 0) {
    throw new Error(`User #${userId} not found.`);
  }
  logger.info(
    'AUTH_OIDC',
    `Updated per-user feedback rules for user #${userId}`,
    { userId, rules: merged },
    undefined,
    'feedbackRules'
  );
  return merged;
}

/**
 * Resolves love/star coupling identically for OpenSubsonic (`star`, `unstar`, `setRating`)
 * and in-app `tracks:rate` using the caller's saved per-user Feedback & Rating Rules.
 * @param input Current track state, explicit user action, and optional pre-loaded rules.
 * @returns Final rating, loved state, change flags, and list of applied coupling rules.
 * @calledBy electron/api/opensubsonic/annotation.ts, electron/rpc/library.ts
 * @calls getUserFeedbackRules
 */
export function resolveFeedbackAndRating(input: ResolveFeedbackInput): ResolveFeedbackResult {
  const rules = input.rules ?? getUserFeedbackRules(input.userId);
  const baseRating = Number.isFinite(input.currentRating)
    ? Math.max(0, Math.min(5, Math.round(input.currentRating * 2) / 2))
    : 0;
  const baseLoved = normalizeLovedState(input.currentLoved);

  const explicitRating =
    input.explicitRating !== undefined && Number.isFinite(input.explicitRating)
      ? Math.max(0, Math.min(5, Math.round(input.explicitRating * 2) / 2))
      : undefined;
  const explicitLoved = input.explicitLoved;

  let nextRating = explicitRating ?? baseRating;
  let nextLoved: -1 | 0 | 1 = explicitLoved !== undefined ? explicitLoved : baseLoved;
  const rulesApplied: string[] = [];

  if (explicitLoved === 1 && explicitRating === undefined) {
    if (
      rules.autoStarOnLove != null &&
      (rules.overwriteExistingRating || baseRating === 0)
    ) {
      nextRating = rules.autoStarOnLove;
      rulesApplied.push('autoStarOnLove');
    }
  } else if (explicitLoved === 0 && explicitRating === undefined) {
    if (input.resetRatingOnUnlove && baseRating !== 0) {
      nextRating = 0;
      rulesApplied.push('unstarResetRating');
    } else if (input.resetRatingOnUnlove) {
      nextRating = 0;
    }
  } else if (explicitLoved === -1 && explicitRating === undefined) {
    if (
      rules.autoStarOnDislike != null &&
      (rules.overwriteExistingRating || baseRating === 0)
    ) {
      nextRating = rules.autoStarOnDislike;
      rulesApplied.push('autoStarOnDislike');
    }
  } else if (explicitLoved === undefined && explicitRating !== undefined) {
    if (rules.autoLoveOnStarMin != null && nextRating >= rules.autoLoveOnStarMin) {
      nextLoved = 1;
      rulesApplied.push('autoLoveOnStarMin');
    } else if (
      rules.autoDislikeOnStarMax != null &&
      nextRating > 0 &&
      nextRating <= rules.autoDislikeOnStarMax
    ) {
      nextLoved = -1;
      rulesApplied.push('autoDislikeOnStarMax');
    }
  }

  return {
    rating: nextRating,
    loved: nextLoved,
    ratingChanged: nextRating !== baseRating,
    lovedChanged: nextLoved !== baseLoved,
    rulesApplied,
  };
}
