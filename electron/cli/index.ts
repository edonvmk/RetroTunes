import {
  initDatabase,
  getCoreDb,
  getVideoDb,
  getDatabaseDiagnostics,
  rebuildMediaDatabase,
} from '../db';
import { getSettings } from '../settings';
import { platformDriver } from '../platform';
import {
  getRegisteredDevicesAsync,
  listMountedVolumes,
  refreshMtpState,
  syncDevice,
} from '../deviceSync';
import { deduplicateLibraryTracks, pruneOutOfScopeLibraryItems, runLibraryScan, syncListenBrainzPopularity } from '../indexer';
import { runBackgroundSonicAnalysis } from '../sonicAnalyzer';
import { getArrLiveQueue } from '../storeArr';
import {
  buildOutboundPayload,
  getCachedServiceMetadata,
  getStoreConfiguratorState,
  pullServiceMetadata,
  ServarrServiceId,
  StoreRoleKey,
} from '../servarrEngine';
import {
  ensureRbacSeeded,
  generateResetCodeForUsername,
  resetUserPasswordDirect,
} from '../auth/rbac';
import {
  computeGenreArtistSlice,
  generateMix,
  MixDepthMode,
  normalizeGenreTag,
  rebuildGenreMatrix,
  testArtistsAgainstGenre,
} from '../egenius';
import { out, parseArgs } from './shared';
import { cmdDoctor } from './doctor';
import { cmdStatus } from './status';
import { cmdAuthSetup } from './auth';
import { cmdClient } from './client';
import { cmdUac } from './uac';
import { cmdPlayback } from './playback';
import { cmdDbScan, cmdDbStats } from './db';

function printHelp() {
  const helpText = `RetroTunes (rTunes) Headless & SSH CLI

Usage:
  npm run cli -- <command> [options]

System & Diagnostics:
  doctor [--json]
      Verify all 5 domain SQLite databases (PRAGMA integrity_check), MTP helper, and transcoder binaries.
  status [--json]
      Report appMode, mode lock, remote server URL, 5-DB sizes/paths, user & session counts,
      pending approvals count, and transcoder / hardware encoder status.
  --help, -h
      Show this command reference and exit 0.

Headless Server & Client Daemons:
  --headless | --headless-server [--host <0.0.0.0>] [--port <3000>] [--open-browser] [--no-open-browser] [--no-web-ui]
      Boot authoritative rTunes-Server HTTP/SSE/RPC daemon (does not open browser by default unless --open-browser is passed or enabled in Preferences).
  --headless-client [--host <127.0.0.1>] [--port <3000>] [--server <url>] [--open-browser] [--no-open-browser] [--no-web-ui]
      Boot headless client daemon (does not open browser by default unless --open-browser is passed or enabled in Preferences).

Authentication & Remote Client Control:
  auth setup --username <u> --password <p> [--display-name <n>] [--email <e>] [--guest-roadie] [--json]
      Bootstrap the initial Label master admin account when users.sqlite has 0 users.
  client login --server <url> --username <u> --password <p> [--json]
      Authenticate against a remote rTunes-Server and persist dockerServerUrl + remoteServerToken.
  client logout [--json]
      Revoke and clear the stored remoteServerToken.
  client sync [--server <url>] [--token <token>] [--json]
      Pull delta library updates from a remote rTunes-Server using stored or explicit bearer token.
  reset-password <username> [--password <newpass>] [--json]
      Reset a local account password directly or generate a 30-minute one-time reset code.

User Access Control (UAC) & Approvals:
  uac users [--json]
      List all registered users, roles, status, and effective permissions.
  uac roles [--json]
      List all system and custom RBAC roles.
  uac suspend <username> [--json]
  uac activate <username> [--json]
      Suspend or re-activate a user account (revokes active sessions on suspend).
  uac approvals [--json]
      List pending staged media uploads and *arr store requests awaiting review.
  uac approve <upload|store> <id> [--json]
  uac reject <upload|store> <id> [--reason "<text>"] [--json]
      Approve or reject a staged upload or store request.

Library, Playlists, Store & Devices:
  db stats [--json]
  db scan [--path <dir>] [--json]
  db rebuild [--json]
  db update-popularity [--force] [--limit <n>] [--json]
  db analyze-sonic [--limit <n>] [--workers <n>] [--json]
  db deduplicate [--json]
  db prune-out-of-scope [--json]
  db rebuild-genre-matrix [--lastfm-weight <0-100>] [--reset-stuck] [--json]
  playlist egenius --track-id <id> [--limit 25|50] [--mode hits|balanced|deep] [--profile-id <id>] [--offline] [--explain] [--json]
  artist-map --genre "<genre>" [--min 0.55] [--artist "<name>"] [--json]
  genre-map --genre "<genre>" [--min 0.55] [--artist "<name>"] [--json]
  store queue [--json]
  device list [--json]
  device sync [--dry-run] [--uuid <id>] [--json]

Playback Controls:
  playback [status] [--json]
      Show persisted shuffleEnabled and repeatMode playback settings.
  playback shuffle [on|off|toggle] [--json]
      Get or update persisted shuffle state (shuffleEnabled).
  playback repeat [off|all|one|cycle] [--json]
      Get or update persisted repeat mode (repeatMode: off -> all -> one).`;
  console.log(helpText);
}

async function cmdDeviceList(asJson: boolean) {
  initDatabase();
  const mtp = await refreshMtpState(true);
  const volumes = listMountedVolumes();
  const devices = await getRegisteredDevicesAsync();

  const payload = {
    mtpConnected: mtp.connected,
    mtpFriendlyName: mtp.friendlyName || null,
    mtpSerial: mtp.serial || null,
    mtpStorages: (mtp.storages || []).map((s) => ({
      storageId: s.storageId,
      description: s.description,
      maxCapacity: s.maxCapacity,
      freeSpaceInBytes: s.freeSpaceInBytes,
      hasManifest: Boolean(s.hasManifest),
    })),
    umsVolumes: volumes,
    registeredDevices: devices.map((d) => ({
      uuid: d.uuid,
      name: d.name,
      transportMode: d.transport_mode,
      mountPath: d.mount_path,
      mtpSerial: d.mtp_serial,
      mounted: d.storage.mounted,
      totalBytes: d.storage.totalBytes,
      freeBytes: d.storage.freeBytes,
      storages: d.mtp_storages || [],
    })),
  };

  if (asJson) {
    out(payload, true);
  } else {
    console.log(`MTP Connected: ${payload.mtpConnected} (${payload.mtpFriendlyName || 'none'})`);
    for (const s of payload.mtpStorages) {
      console.log(`  - MTP Storage [${s.storageId}] ${s.description}: free=${s.freeSpaceInBytes} / total=${s.maxCapacity} manifest=${s.hasManifest}`);
    }
    console.log(`Registered Devices (${payload.registeredDevices.length}):`);
    for (const d of payload.registeredDevices) {
      console.log(`  - ${d.name} (${d.uuid}) [${d.transportMode}] ${d.mountPath} mounted=${d.mounted} free=${d.freeBytes}/${d.totalBytes}`);
    }
  }
  return 0;
}

async function cmdDeviceSync(flags: Record<string, string | boolean>, asJson: boolean) {
  initDatabase();
  const dryRun = Boolean(flags['dry-run']);
  const devices = await getRegisteredDevicesAsync();
  const targetUuid = typeof flags.uuid === 'string' ? flags.uuid : devices[0]?.uuid;

  if (!targetUuid) {
    const err = { ok: false, error: 'No registered or connected device found.' };
    out(err, asJson);
    return 1;
  }

  const target = devices.find((d) => d.uuid === targetUuid);
  if (!target) {
    out({ ok: false, error: `Device UUID ${targetUuid} not found.` }, asJson);
    return 1;
  }

  if (dryRun) {
    const mtp = await refreshMtpState(false);
    const db = getCoreDb();
    const videoDb = getVideoDb();
    const trackCount = (db.prepare('SELECT COUNT(*) as c FROM tracks').get() as { c: number }).c;
    const videoCount = (videoDb.prepare('SELECT COUNT(*) as c FROM videos').get() as { c: number }).c;
    const playlistCount = (db.prepare('SELECT COUNT(*) as c FROM playlists').get() as { c: number }).c;
    const expectedDirs = [
      '/Music',
      '/Playlists',
      '/Videos',
      '/Videos/Movies',
      '/Videos/TV Shows',
      '/Videos/Music Videos',
    ];
    const sim = {
      ok: true,
      dryRun: true,
      device: { uuid: target.uuid, name: target.name, transportMode: target.transport_mode, mountPath: target.mount_path },
      mtpConnected: mtp.connected,
      storages: mtp.storages || [],
      verifiedTargetDirs: expectedDirs,
      libraryCounts: { tracks: trackCount, videos: videoCount, playlists: playlistCount },
    };
    out(sim, asJson);
    return 0;
  }

  const progress = await syncDevice(target.uuid);
  out({ ok: true, dryRun: false, progress }, asJson);
  return 0;
}

async function cmdStoreQueue(asJson: boolean) {
  initDatabase();
  const settings = getSettings();
  const queue = await getArrLiveQueue();
  const payload = {
    ok: true,
    configured: {
      lidarr: Boolean(settings.lidarrUrl && settings.lidarrApiKey),
      radarr: Boolean(settings.radarrUrl && settings.radarrApiKey),
      sonarr: Boolean(settings.sonarrUrl && settings.sonarrApiKey),
    },
    queueCount: queue.length,
    queue,
  };
  out(payload, asJson);
  return 0;
}

async function cmdPlaylistEgenius(flags: Record<string, string | boolean>, asJson: boolean) {
  initDatabase();
  const trackId = Number(flags['track-id'] || flags.trackId || 0);
  if (!trackId) {
    throw new Error('Missing required --track-id <id>');
  }
  const rawLimit = Number(flags.limit || 25);
  const limit = Number.isFinite(rawLimit) ? Math.max(5, Math.min(500, Math.round(rawLimit))) : 25;
  const rawMode = String(flags.mode || 'balanced').toLowerCase();
  const mode: MixDepthMode = rawMode === 'hits' || rawMode === 'deep' ? rawMode : 'balanced';
  const profileId =
    flags['profile-id'] || flags.profileId ? Number(flags['profile-id'] || flags.profileId) : undefined;

  const mix = await generateMix({
    seedTrackId: trackId,
    limit,
    mode,
    profileId,
    offlineOnly: Boolean(flags.offline),
  });

  if (asJson) {
    out(
      {
        ok: true,
        seedTrack: {
          id: mix.seedTrack.id,
          title: mix.seedTrack.title,
          artist: mix.seedTrack.artist,
          album: mix.seedTrack.album,
          year: mix.seedTrack.year,
          variant: mix.seedVariant,
        },
        mode: mix.mode,
        limit: mix.limit,
        count: mix.tracks.length,
        distinctArtists: mix.distinctArtists,
        hop1Count: mix.hop1Count,
        hop2Count: mix.hop2Count,
        cacheHit: mix.cacheHit,
        elapsedMs: mix.elapsedMs,
        tracks: mix.tracks.map((t, i) => {
          const scoredMatch = mix.scored.find((s) => s.track.id === t.id);
          return {
            pos: i + 1,
            id: t.id,
            title: t.title,
            artist: t.artist,
            album: t.album,
            year: t.year,
            duration: t.duration,
            relScore: t.artist_relative_popularity_score,
            ...(flags.explain && scoredMatch
              ? { breakdown: scoredMatch.breakdown }
              : {}),
          };
        }),
      },
      true
    );
  } else {
    console.log(
      `eGenius Mix from "${mix.seedTrack.title}" by ${mix.seedTrack.artist} (${mix.seedVariant}) — ${mix.tracks.length} tracks, ${mix.distinctArtists} distinct artists, ${mix.elapsedMs}ms [mode=${mix.mode}, cacheHit=${mix.cacheHit}]`
    );
    mix.tracks.forEach((t, i) => {
      console.log(
        `  ${String(i + 1).padStart(2, ' ')}. ${t.artist} — ${t.title} (${t.album || '—'}, ${t.year || '—'}, rel=${(t.artist_relative_popularity_score || 0).toFixed(2)}x)`
      );
    });
  }
  return 0;
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const asJson = Boolean(flags.json);
  const [group, sub, ...restPositional] = positional;

  if (flags.help || group === 'help') {
    printHelp();
    process.exitCode = 0;
    return;
  }

  const isHeadlessBoot =
    positional.length === 0 &&
    Boolean(
      flags.headless ||
        flags['headless-server'] ||
        flags['headless-client'] ||
        process.env.RTUNES_MODE === 'headless-server' ||
        process.env.RTUNES_MODE === 'headless-client'
    );

  if (isHeadlessBoot) {
    const { bootHeadlessServer } = await import('../server');
    await bootHeadlessServer();
    return;
  }

  try {
    if (group === 'doctor') {
      process.exitCode = await cmdDoctor(asJson);
      return;
    }
    if (group === 'status') {
      process.exitCode = await cmdStatus(asJson);
      return;
    }
    if (group === 'auth' && sub === 'setup') {
      process.exitCode = await cmdAuthSetup(flags, asJson);
      return;
    }
    if (group === 'client') {
      process.exitCode = await cmdClient(sub, flags, asJson);
      return;
    }
    if (group === 'uac') {
      process.exitCode = await cmdUac(sub, restPositional, flags, asJson);
      return;
    }
    if (group === 'playback') {
      process.exitCode = await cmdPlayback(sub, restPositional, asJson);
      return;
    }
    if (group === 'device' && sub === 'list') {
      process.exitCode = await cmdDeviceList(asJson);
      return;
    }
    if (group === 'device' && sub === 'sync') {
      process.exitCode = await cmdDeviceSync(flags, asJson);
      return;
    }
    if (group === 'db' && sub === 'stats') {
      process.exitCode = await cmdDbStats(asJson);
      return;
    }
    if (group === 'db' && sub === 'scan') {
      process.exitCode = await cmdDbScan(flags, asJson);
      return;
    }
    if (group === 'db' && sub === 'rebuild') {
      initDatabase();
      rebuildMediaDatabase();
      await runLibraryScan();
      const diag = getDatabaseDiagnostics();
      out({ ok: true, rebuilt: true, ...diag }, asJson);
      process.exitCode = 0;
      return;
    }
    if (group === 'db' && sub === 'update-popularity') {
      initDatabase();
      const force = Boolean(flags.force);
      const limit = flags.limit ? Number(flags.limit) : 120;
      const res = await syncListenBrainzPopularity({ force, limit });
      out({ ok: true, ...res }, asJson);
      process.exitCode = 0;
      return;
    }
    if (group === 'db' && sub === 'analyze-sonic') {
      initDatabase();
      const limit = flags.limit ? Number(flags.limit) : 250;
      const availableCores = platformDriver.getAvailableCpuCores();
      const maxWorkers = Math.max(1, availableCores - 1);
      const rawWorkers =
        flags.workers !== undefined
          ? Number(flags.workers)
          : getSettings().sonicWorkerCount ?? Math.min(2, maxWorkers);
      const workerCount = Number.isFinite(rawWorkers)
        ? Math.max(1, Math.min(maxWorkers, Math.round(rawWorkers)))
        : Math.min(2, maxWorkers);
      const res = await runBackgroundSonicAnalysis({ limit, workerCount });
      out({ ...res, workerCount, availableCores }, asJson);
      process.exitCode = res.ok ? 0 : 1;
      return;
    }
    if (group === 'db' && sub === 'deduplicate') {
      initDatabase();
      const res = deduplicateLibraryTracks();
      out({ ok: true, ...res }, asJson);
      process.exitCode = 0;
      return;
    }
    if (group === 'db' && sub === 'prune-out-of-scope') {
      initDatabase();
      const res = pruneOutOfScopeLibraryItems();
      out({ ok: true, ...res }, asJson);
      process.exitCode = 0;
      return;
    }
    if (group === 'db' && sub === 'rebuild-genre-matrix') {
      initDatabase();
      const lfmWeight =
        typeof flags['lastfm-weight'] === 'string'
          ? Number(flags['lastfm-weight'])
          : undefined;
      const res = rebuildGenreMatrix({
        useLastfm: lfmWeight !== undefined ? lfmWeight > 0 : undefined,
        lastfmWeight: lfmWeight,
        resetStuckMetadata: Boolean(flags['reset-stuck']),
      });
      out({ ok: true, ...res }, asJson);
      process.exitCode = 0;
      return;
    }
    if (group === 'artist-map') {
      initDatabase();
      const genreRaw = typeof flags.genre === 'string' ? flags.genre : '';
      if (!genreRaw.trim()) {
        console.error('Usage: npm run cli -- artist-map --genre "<genre>" [--min 0.550] [--artist "<name>"] [--lastfm-weight <0-100>] [--json]');
        process.exitCode = 1;
        return;
      }
      const minThreshold = typeof flags.min === 'string' ? Number(flags.min) : 0.55;
      const artistFilter = typeof flags.artist === 'string' ? flags.artist : '';
      const lfmWeight =
        typeof flags['lastfm-weight'] === 'string'
          ? Number(flags['lastfm-weight'])
          : undefined;
      const slice = computeGenreArtistSlice({
        targetGenre: genreRaw,
        minThreshold,
        artistFilter,
        useLastfm: lfmWeight !== undefined ? lfmWeight > 0 : undefined,
        lastfmWeight: lfmWeight,
      });
      out(
        {
          ok: true,
          targetGenre: slice.targetGenre,
          minThreshold: slice.minThreshold,
          effectiveLastfmWeight: slice.effectiveLastfmWeight,
          hasLastfmApiKey: slice.hasLastfmApiKey,
          totalMatchedArtists: slice.totalMatchedArtists,
          elapsedMs: slice.elapsedMs,
          artists: slice.artists.slice(0, 25),
          sampleMatrixRows: slice.artists.slice(0, 10).map((a, i) => ({
            artist: a.artistName,
            sceneScore: a.sceneScore,
            topPeerScores: slice.artists
              .slice(0, 10)
              .map((b, j) => ({ peer: b.artistName, combined: slice.combinedMatrix[i][j], local: slice.localMatrix[i][j], lastfm: slice.lastfmMatrix[i][j] })),
          })),
        },
        asJson
      );
      process.exitCode = 0;
      return;
    }
    if (group === 'genre-map') {
      initDatabase();
      const genreRaw = typeof flags.genre === 'string' ? flags.genre : '';
      if (!genreRaw.trim()) {
        console.error('Usage: npm run cli -- genre-map --genre <name> [--min 0.550] [--artist <name>] [--json]');
        process.exitCode = 1;
        return;
      }
      const targetGenre = normalizeGenreTag(genreRaw) || genreRaw.trim().toLowerCase();
      const minScore = typeof flags.min === 'string' ? Number(flags.min) : 0.55;
      const artistQuery = typeof flags.artist === 'string' ? flags.artist : '';
      const db = getCoreDb();
      const matrixCells = db
        .prepare(
          `SELECT genre_x as genreX, genre_y as genreY, similarity, is_user_locked as isUserLocked
           FROM subgenre_affinity_matrix
           WHERE genre_x = ? AND similarity >= ?
           ORDER BY similarity DESC`
        )
        .all(targetGenre, minScore) as { genreX: string; genreY: string; similarity: number; isUserLocked: number }[];
      const matchingArtists = testArtistsAgainstGenre(targetGenre, {
        artistQuery,
        minScore: artistQuery ? 0 : minScore,
        limit: 50,
      });
      out(
        {
          ok: true,
          genre: targetGenre,
          minScore,
          adjacentSubgenres: matrixCells,
          matchingArtists,
        },
        asJson
      );
      process.exitCode = 0;
      return;
    }
    if (group === 'store' && sub === 'queue') {
      process.exitCode = await cmdStoreQueue(asJson);
      return;
    }
    if (group === 'store' && sub === 'config') {
      initDatabase();
      const action = restPositional[0] || 'status';
      if (action === 'pull') {
        const svcFlag = String(flags.service || 'all').toLowerCase();
        const targets: ServarrServiceId[] =
          svcFlag === 'lidarr' || svcFlag === 'radarr' || svcFlag === 'sonarr'
            ? [svcFlag]
            : ['lidarr', 'radarr', 'sonarr'];
        const results: Record<string, unknown> = {};
        for (const s of targets) {
          try {
            results[s] = await pullServiceMetadata(s);
          } catch (err) {
            results[s] = { ok: false, error: err instanceof Error ? err.message : String(err) };
          }
        }
        out({ ok: true, results }, asJson);
        return;
      }
      const cfg = getStoreConfiguratorState();
      const cached = {
        lidarr: getCachedServiceMetadata('lidarr'),
        radarr: getCachedServiceMetadata('radarr'),
        sonarr: getCachedServiceMetadata('sonarr'),
      };
      out({ ok: true, config: cfg, cached }, asJson);
      return;
    }
    if (group === 'store' && sub === 'dry-run') {
      initDatabase();
      const service = String(flags.service || 'lidarr').toLowerCase() as ServarrServiceId;
      const roleKey = String(flags.role || 'band').toLowerCase() as StoreRoleKey;
      const foreignId = String(flags['foreign-id'] || flags.foreignId || 'sample-id-123');
      const payload = buildOutboundPayload(service, roleKey, foreignId, null);
      out(payload, asJson);
      return;
    }
    if ((group === 'playlist' && sub === 'egenius') || group === 'egenius') {
      process.exitCode = await cmdPlaylistEgenius(flags, asJson);
      return;
    }
    if (group === 'reset-password') {
      const targetUser = (sub || (typeof flags.username === 'string' ? flags.username : '')).trim();
      if (!targetUser) {
        console.error('Usage: npm run cli -- reset-password <username> [--password <newpass>] [--json]');
        process.exitCode = 1;
        return;
      }
      initDatabase();
      ensureRbacSeeded();
      const directPass = typeof flags.password === 'string' ? flags.password : '';
      if (directPass) {
        if (directPass.length < 4) {
          throw new Error('Password must be at least 4 characters.');
        }
        const user = await resetUserPasswordDirect(targetUser, directPass);
        out(
          { ok: true, mode: 'direct', username: user.username, message: `Password updated for "${user.username}".` },
          asJson
        );
      } else {
        const res = generateResetCodeForUsername(targetUser);
        out(
          {
            ok: true,
            mode: 'reset-code',
            username: res.username,
            code: res.code,
            expiresAt: new Date(res.expiresAt).toISOString(),
            message: `One-time reset code generated for "${res.username}": ${res.code} (valid 30 min)`,
          },
          asJson
        );
      }
      process.exitCode = 0;
      return;
    }

    console.error(
      'Usage: npm run cli -- <--help | doctor | status | auth setup ... | client <login|logout|sync> | uac <users|roles|suspend|activate|approvals|approve|reject> | playback <status|shuffle|repeat> | device <list|sync> | db <stats|scan|rebuild|update-popularity|analyze-sonic|deduplicate|prune-out-of-scope|rebuild-genre-matrix> | store queue | playlist egenius ... | reset-password <username> [--password <newpass>]> [--json]'
    );
    process.exitCode = 1;
  } catch (err) {
    if (asJson) {
      console.error(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    } else {
      console.error('CLI error:', err instanceof Error ? err.message : String(err));
    }
    process.exitCode = 1;
  }
}

void main();
