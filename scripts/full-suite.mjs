import assert from 'assert';
import { spawn, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';

const require = createRequire(path.resolve('package.json'));

if (process.env.RTUNES_FULL_SUITE_INNER !== '1') {
  const electronBinary = require('electron');
  const res = spawnSync(electronBinary, [path.resolve('scripts/full-suite.mjs')], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      RTUNES_FULL_SUITE_INNER: '1',
    },
    stdio: 'inherit',
  });
  process.exit(res.status ?? 1);
}

const Database = require('better-sqlite3');
const CLI_PATH = path.resolve('dist-electron/cli.js');
const ELECTRON_BIN = process.execPath;

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rtunes-full-suite-'));
const activeChildren = new Set();

function logPass(name) {
  console.log(`PASS: ${name}`);
}

function createWavBuffer(durationSec = 1, freqHz = 440) {
  const sampleRate = 22050;
  const numSamples = Math.floor(sampleRate * durationSec);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * 16000);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

// Minimal valid 1x1 PNG
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

function spawnCliWithLogs(args, dataDir, mediaDir) {
  const logs = { stdout: '', stderr: '' };
  const child = spawn(ELECTRON_BIN, [CLI_PATH, ...args], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      RTUNES_DATA_DIR: dataDir,
      RTUNES_MEDIA_DIR: mediaDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => {
    logs.stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    logs.stderr += chunk.toString();
  });
  activeChildren.add(child);
  child.once('exit', () => activeChildren.delete(child));
  return { child, logs };
}

function runCliSync(args, dataDir, mediaDir) {
  return spawnSync(ELECTRON_BIN, [CLI_PATH, ...args], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      RTUNES_DATA_DIR: dataDir,
      RTUNES_MEDIA_DIR: mediaDir,
    },
    encoding: 'utf8',
  });
}

async function stopChild(child) {
  if (!child || child.killed || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    const t = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
      resolve();
    }, 4000);
    child.once('exit', () => {
      clearTimeout(t);
      resolve();
    });
  });
}

async function waitForHealth(baseUrl, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return await res.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Health check timed out for ${baseUrl}`);
}

async function rpc(baseUrl, channel, args = [], token = '') {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}/rpc`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ channel, args }),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, ...json };
}

async function login(baseUrl, username, password) {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const json = await res.json();
  assert.strictEqual(res.ok, true, `Login failed for ${username}: ${JSON.stringify(json)}`);
  return json.token;
}

function assertCleanLogs(label, logs) {
  const combined = `${logs.stdout}\n${logs.stderr}`;
  assert.ok(
    !/uncaughtException|unhandledRejection/i.test(combined),
    `${label} logged uncaughtException/unhandledRejection:\n${combined}`
  );
}

async function main() {
  // =========================================================================
  // 1. Multi-Mode Headless CLI Boot Matrix
  // =========================================================================
  const profiles = ['headless-server', 'headless-client', 'desktop-server'];
  let basePort = 26500 + Math.floor(Math.random() * 2000);

  for (const profile of profiles) {
    const pPort = basePort++;
    const pData = path.join(tmpRoot, `boot-${profile}-data`);
    const pMedia = path.join(tmpRoot, `boot-${profile}-media`);
    fs.mkdirSync(pData, { recursive: true });
    fs.mkdirSync(pMedia, { recursive: true });

    const modeFlag =
      profile === 'headless-client'
        ? '--headless-client'
        : profile === 'headless-server'
        ? '--headless-server'
        : '--headless';

    const { child, logs } = spawnCliWithLogs(
      [modeFlag, '--port', String(pPort), '--host', '127.0.0.1', '--no-open-browser'],
      pData,
      pMedia
    );
    const health = await waitForHealth(`http://127.0.0.1:${pPort}`);
    assert.strictEqual(health.ok, true, `${profile} health check failed`);
    if (profile === 'headless-client') {
      assert.strictEqual(health.appMode, 'headless-client', 'Expected appMode=headless-client');
    } else {
      assert.ok(
        health.appMode === 'headless-server' || health.appMode === 'desktop-server',
        `Expected server appMode, got ${health.appMode}`
      );
    }
    await stopChild(child);
    assertCleanLogs(profile, logs);

    // Verify zero locked SQLite files after SIGTERM via doctor --json
    const doc = runCliSync(['doctor', '--json'], pData, pMedia);
    assert.strictEqual(doc.status, 0, `${profile} post-shutdown doctor failed: ${doc.stderr}`);
    const docJson = JSON.parse(doc.stdout.slice(doc.stdout.indexOf('{')));
    assert.strictEqual(docJson.ok, true, `${profile} post-shutdown DB integrity failed`);
  }
  logPass('1. Multi-Mode Headless CLI Boot Matrix (headless-server, headless-client, desktop-server + clean SIGTERM + doctor)');

  // =========================================================================
  // 2. Main Server Sandbox: Setup, Synthetic Media Indexing, Sonic Pool, & eGenius
  // =========================================================================
  const serverPort = basePort + 10;
  const serverUrl = `http://127.0.0.1:${serverPort}`;
  const serverDataDir = path.join(tmpRoot, 'main-server-data');
  const serverMediaDir = path.join(tmpRoot, 'main-server-media');
  fs.mkdirSync(serverDataDir, { recursive: true });
  fs.mkdirSync(serverMediaDir, { recursive: true });

  // Populate synthetic WAV fixtures + cover art in serverMediaDir
  const albums = [
    { artist: 'Synth Wave Collective', album: 'Neon Horizons', freq: 440, tracks: ['Midnight Drive', 'Laser Grid', 'Chrome Sunset'] },
    { artist: 'Acoustic Pines', album: 'Cedar Morning', freq: 330, tracks: ['River Mist', 'Timber Trail', 'Moss & Stone'] },
  ];
  for (const alb of albums) {
    const albDir = path.join(serverMediaDir, alb.artist, alb.album);
    fs.mkdirSync(albDir, { recursive: true });
    fs.writeFileSync(path.join(albDir, 'cover.png'), TINY_PNG);
    alb.tracks.forEach((title, idx) => {
      const fname = `${String(idx + 1).padStart(2, '0')} - ${title}.wav`;
      fs.writeFileSync(path.join(albDir, fname), createWavBuffer(1, alb.freq + idx * 40));
    });
  }

  const { child: srvChild, logs: srvLogs } = spawnCliWithLogs(
    ['--headless-server', '--port', String(serverPort), '--host', '127.0.0.1', '--no-open-browser'],
    serverDataDir,
    serverMediaDir
  );
  await waitForHealth(serverUrl);

  // Setup master Label user
  const setupRes = await fetch(`${serverUrl}/api/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'labeladmin',
      displayName: 'Label Admin',
      password: 'Password123!',
      accessMode: 'local-accounts',
      allowGuestRoadie: false,
    }),
  });
  assert.strictEqual(setupRes.ok, true, 'Master setup failed');
  const setupJson = await setupRes.json();
  const labelToken = setupJson.token;
  assert.ok(labelToken, 'Expected master setup token');

  // Configure musicRootPath & run library scan
  const saveRoot = await rpc(
    serverUrl,
    'settings:save',
    [{ musicRootPath: serverMediaDir, sonicWorkerCount: 999 }],
    labelToken
  );
  assert.strictEqual(saveRoot.ok, true, 'Saving musicRootPath failed');

  const scanRes = await rpc(serverUrl, 'indexer:scan', [[serverMediaDir]], labelToken);
  assert.strictEqual(scanRes.ok, true, `indexer:scan failed: ${JSON.stringify(scanRes)}`);

  const tracksRes = await rpc(serverUrl, 'tracks:search', ['Neon Horizons', 100], labelToken);
  const tracksRes2 = await rpc(serverUrl, 'tracks:search', ['Cedar Morning', 100], labelToken);
  assert.strictEqual(tracksRes.ok, true);
  assert.strictEqual(tracksRes2.ok, true);
  const scannedTracks = [...(tracksRes.data || []), ...(tracksRes2.data || [])];
  assert.strictEqual(scannedTracks.length, 6, `Expected 6 scanned WAV tracks, got ${scannedTracks.length}`);

  // HTTP /track byte-range streaming (206 Partial Content) + tracks:nowPlaying
  const firstTrack = scannedTracks[0];
  const nowPlayingRes = await rpc(serverUrl, 'tracks:nowPlaying', [firstTrack.id], labelToken);
  assert.strictEqual(nowPlayingRes.ok, true, 'tracks:nowPlaying RPC failed');
  const rangeRes = await fetch(`${serverUrl}/track?id=${firstTrack.id}`, {
    headers: { Authorization: `Bearer ${labelToken}`, Range: 'bytes=0-31' },
  });
  assert.strictEqual(rangeRes.status, 206, `Expected HTTP 206 on /track, got ${rangeRes.status}`);

  // Sonic worker count clamping & stats
  const sonicStats = (await rpc(serverUrl, 'indexer:getSonicStats', [], labelToken)).data;
  assert.ok(sonicStats.maxWorkers >= 1, 'Expected maxWorkers >= 1');
  assert.strictEqual(
    sonicStats.workerLimit,
    sonicStats.maxWorkers,
    'Expected sonicWorkerCount=999 to clamp to maxWorkers'
  );
  assert.ok(Array.isArray(sonicStats.activeTracks), 'Expected activeTracks array');

  // Seed Sonic DNA vectors on scanned tracks so eGenius & sonicSimilarity work deterministically
  const coreDbSeed = new Database(path.join(serverDataDir, 'core.sqlite'));
  const updSonic = coreDbSeed.prepare(
    'UPDATE tracks SET sonic_dna = ?, sonic_zorder = ?, sonic_features_json = ?, csls_r_k = ?, genre = ?, year = ? WHERE id = ?'
  );
  scannedTracks.forEach((t, idx) => {
    const vec = [0.7, 0.5, 0.6, 0.4, 0.5, 0.6, 0.3, 0.5].map((v, j) =>
      Number((v + ((idx + j) % 3) * 0.05).toFixed(3))
    );
    updSonic.run(
      'A1B2C3D4',
      123456 + idx,
      JSON.stringify({ v: vec, bpm: 118 + idx * 4, lufs: -11 }),
      0.25,
      idx < 3 ? 'Synthwave' : 'Indie Folk',
      2020 + idx,
      t.id
    );
  });
  coreDbSeed.close();

  // Exercise eGenius across all 3 engines, custom limits (10, 75, 135), & Tier 4 DSP AST formula
  for (const engine of ['rtunes_hybrid', 'bliss_acoustic', 'listenbrainz_radio']) {
    const gen = await rpc(
      serverUrl,
      'egenius:createPlaylist',
      [{ trackId: firstTrack.id, limit: 10, profile: { tier: 'basic', engine } }],
      labelToken
    );
    assert.strictEqual(gen.ok, true, `eGenius ${engine} failed: ${JSON.stringify(gen)}`);
  }
  for (const customLimit of [10, 75, 135]) {
    const limGen = await rpc(
      serverUrl,
      'egenius:createPlaylist',
      [{ trackId: firstTrack.id, limit: customLimit }],
      labelToken
    );
    assert.strictEqual(limGen.ok, true, `eGenius limit=${customLimit} failed`);
    assert.strictEqual(limGen.data?.mix?.limit, customLimit, `Expected persisted mix.limit=${customLimit}`);
  }
  const astFormulaRes = await rpc(
    serverUrl,
    'egenius:previewCandidates',
    [
      {
        seedTrackId: firstTrack.id,
        limit: 10,
        profile: {
          tier: 'script',
          engine: 'rtunes_hybrid',
          script: { code: 'return rtunes.sonicSimilarity * 0.7 + bliss.danceability * 0.3;' },
        },
      },
    ],
    labelToken
  );
  assert.strictEqual(astFormulaRes.ok, true, 'Tier 4 AST previewCandidates failed');
  assert.strictEqual(astFormulaRes.data?.ok, true, `Tier 4 AST validation failed: ${astFormulaRes.data?.validationError}`);
  logPass('2. Synthetic Media Indexing, /track 206 Range, Sonic Pool Clamping, & 3-Engine + Tier 4 AST eGenius');

  // =========================================================================
  // 3. 4-Tier RBAC, Secret Vault, & ListenBrainz Key Isolation Audit
  // =========================================================================
  const roles = (await rpc(serverUrl, 'uac:listRoles', [], labelToken)).data || [];
  const roleMap = Object.fromEntries(roles.map((r) => [r.name, r]));
  assert.strictEqual(roleMap.Label?.permissions?.manageServerSettings, 1);
  assert.strictEqual(roleMap.Manager?.permissions?.manageServerSettings, 0);
  assert.strictEqual(roleMap.Band?.permissions?.manageServerSettings, 0);
  assert.strictEqual(roleMap.Roadie?.permissions?.manageServerSettings, 0);

  for (const [uname, roleName] of [
    ['mgr1', 'Manager'],
    ['band1', 'Band'],
    ['roadie1', 'Roadie'],
  ]) {
    const cu = await rpc(
      serverUrl,
      'uac:createUser',
      [{ username: uname, displayName: uname, password: 'Password123!', roleIds: [roleMap[roleName].id] }],
      labelToken
    );
    assert.strictEqual(cu.ok, true, `Failed creating ${uname}`);
  }
  const mgrToken = await login(serverUrl, 'mgr1', 'Password123!');
  const bandToken = await login(serverUrl, 'band1', 'Password123!');
  const roadieToken = await login(serverUrl, 'roadie1', 'Password123!');

  // Non-Label users must get 403 on host/server RPCs
  for (const [tokName, tok] of [
    ['Manager', mgrToken],
    ['Band', bandToken],
    ['Roadie', roadieToken],
  ]) {
    for (const [ch, args] of [
      ['shares:list', []],
      ['transcoder:checkUpdates', []],
      ['indexer:analyzeSonic', [{ continuous: true }]],
      ['indexer:stopSonic', []],
      ['indexer:cleanAllTitles', []],
      ['settings:save', [{ lanServerPort: 3999 }]],
    ]) {
      const r = await rpc(serverUrl, ch, args, tok);
      assert.strictEqual(r.status, 403, `Expected 403 for ${tokName} on ${ch}, got ${r.status}`);
    }
  }

  // Save server hydration secret + personal user token, verify AES-256-GCM at rest + zero leakage
  const saveSecret = await rpc(
    serverUrl,
    'settings:save',
    [{ listenbrainzToken: 'srv-secret-hydration-token' }],
    labelToken
  );
  assert.strictEqual(saveSecret.ok, true);
  const updPersonal = await rpc(
    serverUrl,
    'uac:updateMyProfile',
    [{ listenbrainzToken: 'band-personal-lb-token', listenbrainzUsername: 'band_lb' }],
    bandToken
  );
  assert.strictEqual(updPersonal.ok, true);

  for (const tok of [mgrToken, bandToken, roadieToken]) {
    const cfg = (await rpc(serverUrl, 'settings:get', [], tok)).data || {};
    assert.strictEqual(cfg.listenbrainzToken || '', '', 'Server hydration key leaked in settings:get');
  }
  const bandMe = (await rpc(serverUrl, 'uac:getMe', [], bandToken)).data;
  assert.strictEqual(bandMe.hasPersonalListenbrainzToken, true);
  assert.strictEqual(bandMe.personalListenbrainzUsername, 'band_lb');

  // Verify encrypted at rest in SQLite
  const coreVaultDb = new Database(path.join(serverDataDir, 'core.sqlite'), { readonly: true });
  const srvSecretRow = coreVaultDb
    .prepare("SELECT value FROM settings WHERE key = 'app_settings_v1'")
    .get();
  coreVaultDb.close();
  assert.ok(!String(srvSecretRow?.value || '').includes('srv-secret-hydration-token'), 'Server token must be encrypted in SQLite');

  const usersVaultDb = new Database(path.join(serverDataDir, 'users.sqlite'), { readonly: true });
  const bandRow = usersVaultDb
    .prepare("SELECT listenbrainz_token FROM users WHERE username = 'band1'")
    .get();
  usersVaultDb.close();
  assert.ok(String(bandRow?.listenbrainz_token || '').startsWith('enc:v1:'), 'Personal token must be AES-256-GCM enc:v1 in SQLite');
  logPass('3. 4-Tier RBAC, manageServerSettings 403s, AES-256-GCM Vault, & Key Isolation Audit');

  // =========================================================================
  // 4. OpenSubsonic /rest/* & Scoped API Key Compliance (Symfonium Simulation)
  // =========================================================================
  const mintRes = await rpc(
    serverUrl,
    'apikeys:createMine',
    [{ label: 'Symfonium Full', scopes: ['music:read', 'music:stream', 'music:scrobble', 'opensubsonic'] }],
    bandToken
  );
  assert.strictEqual(mintRes.ok, true);
  const rawApiKey = mintRes.data.plaintextToken;
  const keyId = mintRes.data.key.id;

  // Verify SHA-256 hash-only storage (plaintext token must NOT appear in users.sqlite)
  const keyDb = new Database(path.join(serverDataDir, 'users.sqlite'), { readonly: true });
  const keyRow = keyDb.prepare('SELECT key_hash, key_prefix FROM user_api_keys WHERE id = ?').get(keyId);
  keyDb.close();
  assert.ok(keyRow?.key_hash && keyRow.key_hash !== rawApiKey && keyRow.key_hash.length === 64, 'Expected SHA-256 hash in user_api_keys');

  const osGet = async (ep, qs = '') => {
    const res = await fetch(`${serverUrl}/rest/${ep}?f=json&apiKey=${encodeURIComponent(rawApiKey)}${qs}`);
    return { status: res.status, sub: (await res.json())['subsonic-response'] };
  };
  const osPost = async (ep, form) => {
    const body = new URLSearchParams({ f: 'json', apiKey: rawApiKey, ...form });
    const res = await fetch(`${serverUrl}/rest/${ep}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    return { status: res.status, sub: (await res.json())['subsonic-response'] };
  };

  assert.strictEqual((await osGet('ping')).sub?.status, 'ok');
  const extNames = ((await osGet('getOpenSubsonicExtensions')).sub?.openSubsonicExtensions || []).map((e) => e.name);
  assert.ok(extNames.includes('apiKeyAuthentication') && extNames.includes('formPost') && extNames.includes('sonicSimilarity'));
  assert.strictEqual((await osPost('getArtists.view', {})).sub?.status, 'ok', 'formPost getArtists.view failed');
  assert.ok((await osGet('getAlbumList2', '&type=alphabeticalByName&size=10')).sub?.albumList2?.album?.length >= 2);
  assert.ok((await osGet('search3', '&query=Neon')).sub?.searchResult3?.album?.length >= 1);
  assert.strictEqual((await osGet('star', `&id=${firstTrack.id}`)).sub?.status, 'ok');
  assert.strictEqual((await osGet('unstar', `&id=${firstTrack.id}`)).sub?.status, 'ok');
  assert.strictEqual((await osGet('setRating', `&id=${firstTrack.id}&rating=5`)).sub?.status, 'ok');
  const secNow = Math.floor(Date.now() / 1000);
  assert.strictEqual((await osGet('scrobble.view', `&id=${firstTrack.id}&time=${secNow}`)).sub?.status, 'ok');

  // Verify Smart Playlist "last_played in_last 1 day" includes the scrobbled track
  const recentPlRes = await rpc(
    serverUrl,
    'playlists:save',
    [
      {
        name: 'Recent Plays Smoke',
        isSmart: true,
        mediaType: 'music',
        smartRules: {
          id: 'root',
          logic: 'AND',
          conditions: [{ id: 'c1', field: 'last_played', operator: 'in_last', value: 1 }],
        },
      },
    ],
    bandToken
  );
  assert.strictEqual(recentPlRes.ok, true, 'Creating recent-plays smart playlist failed');
  const recentPlId = Number(recentPlRes.data);
  await rpc(serverUrl, 'playlists:regenerate', [recentPlId], bandToken);
  const recentTracksRes = await rpc(serverUrl, 'playlists:getTracks', [recentPlId], bandToken);
  assert.ok(
    (recentTracksRes.data || []).some((t) => t.id === firstTrack.id),
    'Smart Playlist last_played in_last 1 day must include Symfonium-scrobbled track'
  );
  assert.ok(
    srvLogs.stdout.includes('[opensubsonic]') && !srvLogs.stdout.includes(rawApiKey),
    'API [opensubsonic] logs must be emitted and redact rawApiKey'
  );

  // Pass 9A: OpenSubsonic Bookmarks & Symfonium Completed-Play Scrobble Inference + Dedupe
  const secondTrack = scannedTracks[1];
  assert.strictEqual((await osGet('createBookmark.view', `&id=${secondTrack.id}&position=120000&comment=symfonium`)).sub?.status, 'ok');
  const bmList = await osGet('getBookmarks.view');
  assert.strictEqual(bmList.sub?.status, 'ok');
  assert.ok((bmList.sub?.bookmarks?.bookmark || []).some((b) => String(b.entry?.id) === String(secondTrack.id)), 'Expected bookmark in getBookmarks.view');
  assert.strictEqual((await osGet('deleteBookmark.view', `&id=${secondTrack.id}`)).sub?.status, 'ok');

  // Verify inferred scrobble incremented play_count and appears in recentPlId Smart Playlist
  await rpc(serverUrl, 'playlists:regenerate', [recentPlId], bandToken);
  const recentAfterBm = await rpc(serverUrl, 'playlists:getTracks', [recentPlId], bandToken);
  assert.ok((recentAfterBm.data || []).some((t) => t.id === secondTrack.id), 'Inferred scrobble from deleteBookmark must appear in recent-plays Smart Playlist');

  // Duplicate scrobble within 120s dedupe window must NOT double-count
  const songBeforeDup = (await osGet('getSong', `&id=${secondTrack.id}`)).sub?.song;
  assert.strictEqual((await osGet('scrobble.view', `&id=${secondTrack.id}&submission=true`)).sub?.status, 'ok');
  const songAfterDup = (await osGet('getSong', `&id=${secondTrack.id}`)).sub?.song;
  assert.strictEqual(songAfterDup?.playCount, songBeforeDup?.playCount, 'Duplicate scrobble within dedupe window must not double-count');

  const osStream = await fetch(`${serverUrl}/rest/stream?id=${firstTrack.id}&apiKey=${encodeURIComponent(rawApiKey)}`, {
    headers: { Range: 'bytes=0-31' },
  });
  assert.strictEqual(osStream.status, 206, 'Expected HTTP 206 from /rest/stream');

  const osArt = await fetch(`${serverUrl}/rest/getCoverArt?id=${firstTrack.id}&apiKey=${encodeURIComponent(rawApiKey)}`);
  assert.strictEqual(osArt.status, 200, 'Expected HTTP 200 from /rest/getCoverArt');

  const osSim = await osGet('getSimilarSongs2', `&id=${firstTrack.id}&count=5`);
  assert.strictEqual(osSim.sub?.status, 'ok');
  assert.ok((osSim.sub?.similarSongs2?.song || []).length >= 1, 'Expected similarSongs2 results');

  // Revocation & toggle off
  assert.strictEqual((await rpc(serverUrl, 'apikeys:revokeMine', [keyId], bandToken)).ok, true);
  assert.strictEqual((await osGet('ping')).sub?.error?.code, 40, 'Revoked key must return Subsonic error 40');

  assert.strictEqual((await rpc(serverUrl, 'settings:save', [{ openSubsonicEnabled: false }], labelToken)).ok, true);
  const offRes = await osGet('ping');
  assert.strictEqual(offRes.status, 404);
  assert.strictEqual(offRes.sub?.error?.code, 0);
  logPass('4. OpenSubsonic /rest/* & Scoped API Key Compliance (formPost, browse, feedback, 206 stream, art, sonicSimilarity, revoke)');

  await stopChild(srvChild);
  assertCleanLogs('main-headless-server', srvLogs);

  // =========================================================================
  // 5. Pass 8A: Split-Port Mode (apiPort !== httpPort) & LAN-Only Web UI Gate
  // =========================================================================
  const splitUiPort = basePort + 20;
  const splitApiPort = basePort + 21;
  const splitDataDir = path.join(tmpRoot, 'split-server-data');
  const splitMediaDir = path.join(tmpRoot, 'split-server-media');
  fs.mkdirSync(splitDataDir, { recursive: true });
  fs.mkdirSync(splitMediaDir, { recursive: true });
  const splitLogs = { stdout: '', stderr: '' };
  const splitChild = spawn(
    ELECTRON_BIN,
    [CLI_PATH, '--headless-server', '--port', String(splitUiPort), '--host', '127.0.0.1', '--no-open-browser'],
    {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        RTUNES_DATA_DIR: splitDataDir,
        RTUNES_MEDIA_DIR: splitMediaDir,
        RTUNES_API_PORT: String(splitApiPort),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  splitChild.stdout.on('data', (c) => (splitLogs.stdout += c.toString()));
  splitChild.stderr.on('data', (c) => (splitLogs.stderr += c.toString()));
  activeChildren.add(splitChild);
  splitChild.once('exit', () => activeChildren.delete(splitChild));

  await waitForHealth(`http://127.0.0.1:${splitUiPort}`);
  const splitSetup = await fetch(`http://127.0.0.1:${splitUiPort}/api/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'splitadmin', password: 'Password123!', accessMode: 'local-accounts' }),
  });
  const splitToken = (await splitSetup.json()).token;
  await rpc(`http://127.0.0.1:${splitUiPort}`, 'settings:save', [{ restrictUiToLan: true }], splitToken);
  const apiHealth = await fetch(`http://127.0.0.1:${splitApiPort}/api/health`);
  assert.strictEqual(apiHealth.status, 200, 'apiPort must serve /api/health');
  const apiRoot = await fetch(`http://127.0.0.1:${splitApiPort}/`);
  assert.strictEqual(apiRoot.status, 404, 'apiPort must return 404 for /');
  const apiRpc = await fetch(`http://127.0.0.1:${splitApiPort}/rpc`, { method: 'POST' });
  assert.strictEqual(apiRpc.status, 404, 'apiPort must return 404 for /rpc');
  const wanUiRes = await fetch(`http://127.0.0.1:${splitUiPort}/`, {
    headers: { 'X-Forwarded-For': '8.8.8.8' },
  });
  assert.strictEqual(wanUiRes.status, 403, 'restrictUiToLan=true must return 403 for WAN X-Forwarded-For on /');

  // Guest Roadie LAN-only enforcement & login rate limiting
  await rpc(
    `http://127.0.0.1:${splitUiPort}`,
    'settings:save',
    [{ allowGuestRoadie: true, allowWanGuestRoadie: false }],
    splitToken
  );
  const lanGuestMe = await fetch(`http://127.0.0.1:${splitUiPort}/api/auth/me`);
  assert.strictEqual(lanGuestMe.status, 200, 'LAN unauthenticated request must succeed as Guest Roadie');
  const wanGuestMe = await fetch(`http://127.0.0.1:${splitUiPort}/api/auth/me`, {
    headers: { 'X-Forwarded-For': '8.8.8.8' },
  });
  assert.strictEqual(wanGuestMe.status, 401, 'WAN unauthenticated request must be denied (401) when allowWanGuestRoadie=false');

  let got429 = false;
  for (let i = 0; i < 12; i++) {
    const lr = await fetch(`http://127.0.0.1:${splitUiPort}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.77' },
      body: JSON.stringify({ username: 'splitadmin', password: 'wrong-password' }),
    });
    if (lr.status === 429) {
      got429 = true;
      break;
    }
  }
  assert.strictEqual(got429, true, 'Expected 429 rate-limit response after repeated failed /api/auth/login attempts');

  await stopChild(splitChild);
  assertCleanLogs('split-port-server', splitLogs);
  logPass('5. Pass 8A Split-Port Mode (apiPort !== httpPort) & LAN-Only Web UI Gate (403 on WAN)');

  console.log('\nFULL HEADLESS SUITE PASSED.');
}

main()
  .catch((err) => {
    console.error('FULL SUITE FAILED:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    for (const child of Array.from(activeChildren)) {
      await stopChild(child);
    }
    await new Promise((r) => setTimeout(r, 250));
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    } catch {}
  });
