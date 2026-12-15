import { getVideoDb } from '../db';
import { getSettings } from '../settings';
import { logger } from '../logger';

export async function syncAudiobookshelfProgress(): Promise<{
  audiobookshelfSynced: number;
}> {
  const settings = getSettings();
  const db = getVideoDb();
  let audiobookshelfSynced = 0;

  if (settings.audiobookshelfUrl && settings.audiobookshelfToken) {
    try {
      const base = settings.audiobookshelfUrl.replace(/\/+$/, '');
      const res = await fetch(`${base}/api/me`, {
        headers: {
          Authorization: `Bearer ${settings.audiobookshelfToken.trim()}`,
          Accept: 'application/json',
        },
      });
      if (res.ok) {
        const data = (await res.json()) as {
          mediaProgress?: {
            id: string;
            libraryItemId: string;
            currentTime?: number;
            duration?: number;
            isFinished?: boolean;
          }[];
        };
        const updAb = db.prepare(
          'UPDATE audiobooks SET current_time_sec = ?, duration = COALESCE(NULLIF(?, 0), duration), is_finished = ? WHERE abs_item_id = ?'
        );
        for (const mp of data.mediaProgress || []) {
          const info = updAb.run(
            mp.currentTime || 0,
            mp.duration || 0,
            mp.isFinished ? 1 : 0,
            mp.libraryItemId
          );
          audiobookshelfSynced += info.changes;
        }
      }
    } catch (err) {
      logger.debug('LIBRARY', 'Audiobookshelf progress sync skipped', { error: String(err) }, undefined, 'scanner');
    }
  }

  return { audiobookshelfSynced };
}

export async function updateVideoPlaybackProgress(
  videoId: number,
  viewOffsetMs: number,
  watched: boolean
): Promise<void> {
  const db = getVideoDb();
  const safeOffset = Math.max(0, Math.round(viewOffsetMs));
  const safeWatched = watched ? 1 : 0;
  db.prepare(
    'UPDATE videos SET view_offset_ms = ?, watched = ?, play_count = CASE WHEN ? = 1 AND watched = 0 THEN COALESCE(play_count, 0) + 1 ELSE play_count END WHERE id = ?'
  ).run(safeOffset, safeWatched, safeWatched, videoId);
  db.prepare(
    `INSERT INTO watch_progress (video_id, view_offset_ms, watched, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(video_id) DO UPDATE SET
       view_offset_ms = excluded.view_offset_ms,
       watched = excluded.watched,
       updated_at = datetime('now')`
  ).run(videoId, safeOffset, safeWatched);
}

export async function updateAudiobookPlaybackProgress(
  audiobookId: number,
  currentTimeSec: number,
  isFinished: boolean
): Promise<void> {
  const db = getVideoDb();
  db.prepare(
    'UPDATE audiobooks SET current_time_sec = ?, is_finished = ? WHERE id = ?'
  ).run(Math.max(0, currentTimeSec), isFinished ? 1 : 0, audiobookId);
}

