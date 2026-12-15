import { emitRendererEvent } from '../runtimeBus';
import {
  getDb,
  applyPlaybackDeltaSync,
  getLibraryRevision,
  PlaybackDeltaUpdate,
  TrackRow,
} from '../db';
import { getSettings, resolveEffectiveRemoteServerUrl } from '../settings';
import { getCallerContext } from '../auth/callerContext';
import { recordUserPlay, submitNowPlaying } from '../scrobbler';
import { hydrateTrackMetadata } from '../indexer';
import { queueTrackCache } from '../cacheTranscoder';
import { remoteServerProvider } from '../providers/remoteServer';
import { RpcRegisterFn } from './permissions';

/**
 * Registers playback tracking, scrobbling now-playing, and playback delta sync RPC channels.
 * @calledBy electron/rpc/index.ts
 * @calls recordUserPlay, submitNowPlaying, applyPlaybackDeltaSync, remoteServerProvider
 */
export function registerPlaybackRpcHandlers(registerChannel: RpcRegisterFn): void {
  registerChannel('tracks:recordPlay', async (trackId: number) => {
    const db = getDb();
    const caller = getCallerContext();
    db.prepare("UPDATE tracks SET play_count = play_count + 1, last_played = datetime('now') WHERE id = ?").run(
      trackId
    );
    const tRow = db
      .prepare('SELECT id, track_uid, artist, title, album, mbid_recording, duration FROM tracks WHERE id = ?')
      .get(trackId) as TrackRow | undefined;

    if (caller.userId !== null && tRow?.track_uid) {
      db.prepare(`
        INSERT INTO user_track_state (user_id, track_uid, play_count, last_played_at)
        VALUES (?, ?, 1, datetime('now'))
        ON CONFLICT(user_id, track_uid) DO UPDATE SET
          play_count = user_track_state.play_count + 1,
          last_played_at = datetime('now')
      `).run(caller.userId, tRow.track_uid);
    }
    if (tRow) {
      void recordUserPlay(caller, tRow);
    }
    if (getSettings().autoCachePlayback) {
      queueTrackCache(trackId, true);
    }
    emitRendererEvent('library:updated', {
      current_rev: getLibraryRevision(),
      source: 'local-track-state',
    });
    return await hydrateTrackMetadata(trackId, true);
  });

  registerChannel('tracks:nowPlaying', async (trackIdOrTrack: number | Partial<TrackRow>) => {
    const caller = getCallerContext();
    if (typeof trackIdOrTrack === 'number') {
      const db = getDb();
      const row = db
        .prepare('SELECT id, track_uid, artist, title, album, mbid_recording, duration FROM tracks WHERE id = ?')
        .get(trackIdOrTrack) as TrackRow | undefined;
      if (!row) return { ok: false, sent: false };
      return submitNowPlaying(caller, row);
    }
    if (trackIdOrTrack && typeof trackIdOrTrack === 'object' && trackIdOrTrack.title) {
      return submitNowPlaying(caller, {
        track_uid: trackIdOrTrack.track_uid || '',
        artist: trackIdOrTrack.artist || 'Unknown Artist',
        title: trackIdOrTrack.title || 'Unknown Track',
        album: trackIdOrTrack.album || '',
        mbid_recording: trackIdOrTrack.mbid_recording || '',
        duration: trackIdOrTrack.duration || 0,
      });
    }
    return { ok: false, sent: false };
  });

  registerChannel('sync:playback', (updates: PlaybackDeltaUpdate[], remoteServerUrl?: string) => {
    if (remoteServerUrl) {
      return remoteServerProvider.pushPlaybackToRemoteServer(
        remoteServerUrl,
        Array.isArray(updates) ? updates : []
      );
    }
    return applyPlaybackDeltaSync(Array.isArray(updates) ? updates : [], getCallerContext());
  });
  registerChannel('sync:remoteDelta', (serverUrl?: string, authToken?: string, forceFull?: boolean) => {
    const url = resolveEffectiveRemoteServerUrl(serverUrl);
    if (!url) return { ok: false, skipped: true };
    return remoteServerProvider.syncDeltaFromRemoteServer(url, authToken, {
      forceFull: Boolean(forceFull),
    });
  });
}
