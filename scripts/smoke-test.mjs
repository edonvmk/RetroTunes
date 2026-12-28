import assert from 'assert';
import { spawn, spawnSync } from 'child_process';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';

const require = createRequire(path.resolve('package.json'));

// Re-exec under Electron's Node runtime (ELECTRON_RUN_AS_NODE=1) so better-sqlite3 matches ABI
if (process.env.RTUNES_SMOKE_INNER !== '1') {
  const electronBinary = require('electron');
  const res = spawnSync(electronBinary, [path.resolve('scripts/smoke-test.mjs')], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      RTUNES_SMOKE_INNER: '1',
    },
    stdio: 'inherit',
  });
  process.exit(res.status ?? 1);
}

const Database = require('better-sqlite3');
const CLI_PATH = path.resolve('dist-electron/cli.js');
const ELECTRON_BIN = process.execPath;

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rtunes-smoke-suite-'));
const serverDataDir = path.join(tmpRoot, 'server-data');
const serverMediaDir = path.join(tmpRoot, 'server-media');
const clientDataDir = path.join(tmpRoot, 'client-data');
const clientMediaDir = path.join(tmpRoot, 'client-media');
fs.mkdirSync(serverDataDir, { recursive: true });
fs.mkdirSync(serverMediaDir, { recursive: true });
fs.mkdirSync(clientDataDir, { recursive: true });
fs.mkdirSync(clientMediaDir, { recursive: true });

const activeChildren = new Set();

function spawnCli(args, dataDir, mediaDir) {
  const child = spawn(ELECTRON_BIN, [CLI_PATH, ...args], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      RTUNES_DATA_DIR: dataDir,
      RTUNES_MEDIA_DIR: mediaDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  activeChildren.add(child);
  child.once('exit', () => activeChildren.delete(child));
  return child;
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
    }, 3000);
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

function logPass(name) {
  console.log(`PASS: ${name}`);
}

async function main() {
  const serverPort = 21000 + Math.floor(Math.random() * 5000);
  const serverUrl = `http://127.0.0.1:${serverPort}`;

  // 1. 5-DB Doctor check
  const docRes = runCliSync(['doctor', '--json'], serverDataDir, serverMediaDir);
  assert.strictEqual(docRes.status, 0, `doctor failed: ${docRes.stderr}`);
  const docJson = JSON.parse(docRes.stdout.slice(docRes.stdout.indexOf('{')));
  assert.strictEqual(docJson.ok, true, 'doctor ok should be true');
  assert.strictEqual(docJson.databases.length, 5, 'Expected 5 domain databases');
  for (const dbInfo of docJson.databases) {
    assert.strictEqual(dbInfo.ok, true, `DB ${dbInfo.fileName} failed integrity check`);
  }
  logPass('1. 5-DB integrity check (cli.js doctor --json)');

  // 2. Start headless-server, setup Label, test 401/403, Highest Access Wins, and Vault
  let serverChild = spawnCli(
    ['--headless-server', '--host', '127.0.0.1', '--port', String(serverPort), '--no-open-browser', '--no-web-ui'],
    serverDataDir,
    serverMediaDir
  );
  await waitForHealth(serverUrl);

  const setupRes = await fetch(`${serverUrl}/api/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'labeladmin', password: 'password123', displayName: 'Label Admin' }),
  });
  const setupJson = await setupRes.json();
  assert.strictEqual(setupRes.ok, true, 'First-run Label setup failed');
  const labelToken = setupJson.token;

  const saveCfgRes = await rpc(
    serverUrl,
    'settings:save',
    [
      {
        authMode: 'local-accounts',
        authGateEnabled: true,
        lidarrApiKey: 'smoke-lidarr-secret',
        listenbrainzToken: 'smoke-server-lb-token',
        listenbrainzUsername: 'server-hydrator',
      },
    ],
    labelToken
  );
  assert.strictEqual(saveCfgRes.ok, true, 'Failed to save server secrets');

  // Verify 401 when unauthenticated
  const unauthRpc = await rpc(serverUrl, 'uac:listRoles', []);
  assert.strictEqual(unauthRpc.status, 401, 'Unauthenticated RPC should return 401');

  const rolesRes = await rpc(serverUrl, 'uac:listRoles', [], labelToken);
  const roles = rolesRes.data || [];
  const roleByName = Object.fromEntries(roles.map((r) => [r.name, r]));
  assert.ok(roleByName.Label && roleByName.Manager && roleByName.Band && roleByName.Roadie, 'Expected 4 default roles');

  // Create Manager, Band, Roadie, and Dual-role (Band + Manager) users
  const createUser = async (username, roleIds) => {
    const r = await rpc(
      serverUrl,
      'uac:createUser',
      [{ username, displayName: username, password: 'password123', roleIds }],
      labelToken
    );
    assert.strictEqual(r.ok, true, `createUser ${username} failed: ${JSON.stringify(r)}`);
    return r.data;
  };

  await createUser('manager1', [roleByName.Manager.id]);
  await createUser('band1', [roleByName.Band.id]);
  await createUser('roadie1', [roleByName.Roadie.id]);
  await createUser('dual1', [roleByName.Band.id, roleByName.Manager.id]);

  const managerToken = await login(serverUrl, 'manager1', 'password123');
  const bandToken = await login(serverUrl, 'band1', 'password123');
  const roadieToken = await login(serverUrl, 'roadie1', 'password123');
  const dualToken = await login(serverUrl, 'dual1', 'password123');

  // RBAC 403 checks
  const roadieStoreReq = await rpc(
    serverUrl,
    'store:request',
    [{ id: 'alb-1', mediaType: 'album', title: 'Test', subtitle: 'Artist', year: 2020, genre: 'Rock', overview: '', posterUrl: null, foreignId: '' }],
    roadieToken
  );
  assert.strictEqual(roadieStoreReq.status, 403, 'Roadie store:request should return 403');

  const managerListRoles = await rpc(serverUrl, 'uac:listRoles', [], managerToken);
  assert.strictEqual(managerListRoles.status, 403, 'Manager remote uac:listRoles should return 403 (viewRemoteRbac=0)');

  const dualMe = await rpc(serverUrl, 'uac:getMe', [], dualToken);
  assert.strictEqual(dualMe.data?.permissions?.approveStore, 1, 'Highest Access Wins should grant Band+Manager approveStore=1');
  assert.strictEqual(dualMe.data?.permissions?.storeRequest, 2, 'Highest Access Wins should grant Band+Manager storeRequest=2');
  logPass('2. Setup, 401/403 RBAC enforcement, and Highest Access Wins');

  // 3. Staged Upload & Store Request Approval Workflows + Live SSE Events
  const sseController = new AbortController();
  const receivedSseChannels = new Set();
  const ssePromise = fetch(`${serverUrl}/events?token=${encodeURIComponent(labelToken)}`, {
    signal: sseController.signal,
  }).then(async (res) => {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      for (const line of buf.split('\n')) {
        if (line.startsWith('data: ')) {
          try {
            const parsed = JSON.parse(line.slice(6));
            if (parsed.channel) receivedSseChannels.add(parsed.channel);
          } catch {}
        }
      }
    }
  }).catch(() => {});

  // Wait briefly for SSE connection
  await new Promise((r) => setTimeout(r, 300));

  const bandStoreReq = await rpc(
    serverUrl,
    'store:request',
    [{ id: 'alb-2', mediaType: 'album', title: 'Band Album', subtitle: 'Band Artist', year: 2022, genre: 'Rock', overview: '', posterUrl: null, foreignId: '' }],
    bandToken
  );
  assert.strictEqual(bandStoreReq.ok, true, 'Band store:request should succeed');
  assert.strictEqual(bandStoreReq.data?.queuedForApproval, true, 'Band store:request should stage for approval');

  const sampleUploadFile = path.join(tmpRoot, 'sample.mp3');
  fs.writeFileSync(sampleUploadFile, 'fake-mp3-data');
  const bandUploadReq = await rpc(
    serverUrl,
    'upload:execute',
    [
      {
        mediaType: 'music',
        sourceFiles: [sampleUploadFile],
        targetRootDir: serverMediaDir,
        match: { id: 'm1', title: 'Band Song', subtitle: 'Band Artist' },
        plan: { mediaType: 'music', targetRootDir: serverMediaDir, items: [{ sourcePath: sampleUploadFile, destinationPath: path.join(serverMediaDir, 'Band Song.mp3') }] },
      },
    ],
    bandToken
  );
  assert.strictEqual(bandUploadReq.ok, true, `Band upload:execute failed: ${JSON.stringify(bandUploadReq)}`);
  assert.strictEqual(bandUploadReq.data?.queuedForApproval, true, 'Band upload should stage for approval');

  const pendingRes = await rpc(serverUrl, 'uac:listPendingApprovals', [], managerToken);
  assert.strictEqual(pendingRes.ok, true, 'Manager should list pending approvals');
  assert.ok(pendingRes.data.storeRequests.length >= 1, 'Pending storeRequests should be >= 1');
  assert.ok(pendingRes.data.uploads.length >= 1, 'Pending uploads should be >= 1');

  // Trigger uac:permissions-updated via role update
  const roleUpdRes = await rpc(
    serverUrl,
    'uac:updateRole',
    [roleByName.Band.id, { description: 'Band contributor' }],
    labelToken
  );
  assert.strictEqual(roleUpdRes.ok, true, 'Label uac:updateRole should succeed');

  await new Promise((r) => setTimeout(r, 400));
  sseController.abort();
  await ssePromise;
  assert.ok(receivedSseChannels.has('uac:approvals-updated'), 'Expected uac:approvals-updated SSE event');
  assert.ok(receivedSseChannels.has('uac:permissions-updated'), 'Expected uac:permissions-updated SSE event');
  logPass('3. Staged approvals & live SSE events');

  // 4. Personal ListenBrainz Isolation + AES-256-GCM Vault + Restart Decryption
  const labelProfRes = await rpc(
    serverUrl,
    'uac:updateMyProfile',
    [{ listenbrainzToken: 'label-personal-lb-secret', listenbrainzUsername: 'label_personal' }],
    labelToken
  );
  assert.strictEqual(labelProfRes.ok, true, 'Label updateMyProfile failed');

  const roadieTestLb = await rpc(serverUrl, 'uac:testMyListenBrainzToken', [''], roadieToken);
  assert.strictEqual(roadieTestLb.status, 200, 'Roadie uac:testMyListenBrainzToken should not 403');

  await stopChild(serverChild);
  serverChild = null;

  const coreDb = new Database(path.join(serverDataDir, 'core.sqlite'));
  const usersDb = new Database(path.join(serverDataDir, 'users.sqlite'));
  const rawSettings = Object.fromEntries(
    coreDb.prepare("SELECT key, value FROM settings WHERE key IN ('lidarrApiKey', 'listenbrainzToken', 'listenbrainzUsername')").all().map((r) => {
      let v = r.value;
      try { v = JSON.parse(v); } catch {}
      return [r.key, v];
    })
  );
  const labelRow = usersDb.prepare("SELECT listenbrainz_token FROM users WHERE username = 'labeladmin'").get();
  assert.ok(String(rawSettings.lidarrApiKey || '').startsWith('enc:v1:'), 'lidarrApiKey must be enc:v1:');
  assert.ok(String(rawSettings.listenbrainzToken || '').startsWith('enc:v1:'), 'server listenbrainzToken must be enc:v1:');
  assert.ok(String(labelRow?.listenbrainz_token || '').startsWith('enc:v1:'), 'user listenbrainz_token must be enc:v1:');
  assert.strictEqual(rawSettings.listenbrainzUsername, 'server-hydrator', 'Personal profile save must not overwrite server hydration username');

  const trackUid = 'smoke-track-uid-1';
  const ins = coreDb.prepare(`
    INSERT INTO tracks (track_uid, title, artist, album, remote_nfs_path, format, duration, sync_rev)
    VALUES (?, 'Smoke Song', 'Smoke Artist', 'Smoke Album', '/media/smoke.flac', 'FLAC', 180, 1)
  `).run(trackUid);
  const trackId = Number(ins.lastInsertRowid);
  coreDb.close();
  usersDb.close();

  // Restart server and verify decryption
  serverChild = spawnCli(
    ['--headless-server', '--host', '127.0.0.1', '--port', String(serverPort), '--no-open-browser', '--no-web-ui'],
    serverDataDir,
    serverMediaDir
  );
  await waitForHealth(serverUrl);

  const afterRestartCfg = await rpc(serverUrl, 'settings:get', [], labelToken);
  assert.strictEqual(afterRestartCfg.data?.lidarrApiKey, 'smoke-lidarr-secret', 'lidarrApiKey must decrypt after restart');
  assert.strictEqual(afterRestartCfg.data?.listenbrainzToken, 'smoke-server-lb-token', 'server listenbrainzToken must decrypt after restart');
  logPass('4. AES-256-GCM vault at-rest encryption, restart decryption, & key isolation');

  // 5. Deferred scrobble queue & POST /api/sync/playback
  const recPlay = await rpc(serverUrl, 'tracks:recordPlay', [trackId], roadieToken);
  assert.strictEqual(recPlay.ok, true, 'Roadie tracks:recordPlay failed');

  const syncPlayRes = await fetch(`${serverUrl}/api/sync/playback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${roadieToken}` },
    body: JSON.stringify({
      updates: [{ track_uid: trackUid, play_count_delta: 2, rating: 5, loved: 1, last_played_at: new Date().toISOString() }],
    }),
  });
  assert.strictEqual(syncPlayRes.ok, true, 'POST /api/sync/playback failed');

  const qStats = await rpc(serverUrl, 'uac:getScrobbleQueueStats', [], roadieToken);
  assert.ok((qStats.data?.pendingCount || 0) >= 1, 'Expected pending unscrobbled plays in user_play_history');
  logPass('5. Deferred scrobble queue & POST /api/sync/playback');

  // 6. headless-client Web UI (200) vs --no-web-ui (404), 127.0.0.1-only bind, /rpc + /api/auth/* + /events proxy & cli.js client sync
  const hcPort1 = serverPort + 1;
  const hcChild1 = spawnCli(['--headless-client', '--host', '127.0.0.1', '--port', String(hcPort1), '--no-open-browser'], clientDataDir, clientMediaDir);
  await waitForHealth(`http://127.0.0.1:${hcPort1}`);
  const webRes1 = await fetch(`http://127.0.0.1:${hcPort1}/`);
  assert.strictEqual(webRes1.status, 200, 'headless-client should serve Web UI (200)');

  // Verify 127.0.0.1-only bind: connecting via any non-loopback LAN IPv4 address must fail
  const lanIp = Object.values(os.networkInterfaces())
    .flat()
    .find((iface) => iface && iface.family === 'IPv4' && !iface.internal)?.address;
  if (lanIp) {
    let lanBindFailed = false;
    try {
      await fetch(`http://${lanIp}:${hcPort1}/api/health`, { signal: AbortSignal.timeout(1500) });
    } catch {
      lanBindFailed = true;
    }
    assert.strictEqual(lanBindFailed, true, `headless-client should not be reachable on LAN IP ${lanIp}`);
  }
  await stopChild(hcChild1);

  const hcPort2 = serverPort + 2;
  const hcChild2 = spawnCli(['--headless-client', '--host', '127.0.0.1', '--port', String(hcPort2), '--no-open-browser', '--no-web-ui'], clientDataDir, clientMediaDir);
  await waitForHealth(`http://127.0.0.1:${hcPort2}`);
  const webRes2 = await fetch(`http://127.0.0.1:${hcPort2}/`);
  assert.strictEqual(webRes2.status, 404, 'headless-client --no-web-ui should return 404 on /');
  await stopChild(hcChild2);

  // Stub upstream server to verify headless-client /rpc, /api/auth/*, and SSE /events proxying
  let recordedRpcAuth = null;
  let recordedRpcBody = null;
  const stubServer = http.createServer((req, res) => {
    if (req.url === '/rpc' && req.method === 'POST') {
      recordedRpcAuth = req.headers.authorization || null;
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        try { recordedRpcBody = JSON.parse(raw); } catch { recordedRpcBody = raw; }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, data: { stubbed: true } }));
      });
      return;
    }
    if (req.url?.startsWith('/api/auth/')) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    if (req.url === '/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write('event: ping\ndata: {"ok":true}\n\n');
      return;
    }
    if (req.url?.startsWith('/artwork') || req.url?.startsWith('/track')) {
      res.writeHead(200, {
        'Content-Type': req.url.startsWith('/artwork') ? 'image/png' : 'audio/mpeg',
        'Accept-Ranges': 'bytes',
      });
      res.end(Buffer.from('stub-media-bytes'));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => stubServer.listen(0, '127.0.0.1', resolve));
  const stubPort = stubServer.address().port;

  const hcPort3 = serverPort + 3;
  const hcChild3 = spawnCli(
    ['--headless-client', '--host', '127.0.0.1', '--port', String(hcPort3), '--no-open-browser', '--server', `http://127.0.0.1:${stubPort}`],
    clientDataDir,
    clientMediaDir
  );
  try {
    await waitForHealth(`http://127.0.0.1:${hcPort3}`);

    const proxyRpcRes = await fetch(`http://127.0.0.1:${hcPort3}/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer stub-bearer-token' },
      body: JSON.stringify({ channel: 'system:ping', args: [] }),
    });
    assert.strictEqual(proxyRpcRes.status, 200, 'headless-client /rpc proxy should return 200');
    const proxyRpcJson = await proxyRpcRes.json();
    assert.strictEqual(proxyRpcJson?.data?.stubbed, true, 'headless-client /rpc should proxy response from RTUNES_SERVER_URL');
    assert.strictEqual(recordedRpcAuth, 'Bearer stub-bearer-token', 'headless-client /rpc should forward Bearer token');
    assert.strictEqual(recordedRpcBody?.channel, 'system:ping', 'headless-client /rpc should forward RPC payload');

    const proxyArtworkRes = await fetch(`http://127.0.0.1:${hcPort3}/artwork?path=stub.png`);
    assert.strictEqual(proxyArtworkRes.status, 200, 'headless-client /artwork proxy should return 200');
    const proxyArtworkBuf = Buffer.from(await proxyArtworkRes.arrayBuffer());
    assert.strictEqual(proxyArtworkBuf.toString('utf8'), 'stub-media-bytes', 'headless-client /artwork proxy should relay binary bytes');

    const proxyAuthRes = await fetch(`http://127.0.0.1:${hcPort3}/api/auth/me`);
    assert.strictEqual(proxyAuthRes.status, 401, 'headless-client /api/auth/* proxy should surface upstream 401');

    const sseCtrl = new AbortController();
    const sseRes = await fetch(`http://127.0.0.1:${hcPort3}/events`, { signal: sseCtrl.signal });
    assert.strictEqual(sseRes.status, 200, 'headless-client /events SSE proxy should return 200');
    const reader = sseRes.body.getReader();
    const { value } = await reader.read();
    const sseText = new TextDecoder().decode(value);
    assert.ok(sseText.includes('event: ping'), `headless-client /events should relay upstream SSE event, got: ${sseText}`);
    sseCtrl.abort();
  } finally {
    await stopChild(hcChild3);
    await new Promise((resolve) => stubServer.close(resolve));
  }

  const loginCli = runCliSync(['client', 'login', '--server', serverUrl, '--username', 'roadie1', '--password', 'password123'], clientDataDir, clientMediaDir);
  assert.strictEqual(loginCli.status, 0, `cli client login failed: ${loginCli.stderr}`);
  const syncCli = runCliSync(['client', 'sync'], clientDataDir, clientMediaDir);
  assert.strictEqual(syncCli.status, 0, `cli client sync failed: ${syncCli.stderr}`);
  logPass('6. headless-client Web UI, 127.0.0.1 bind, /rpc + /api/auth/* + /events proxy & cli.js client sync');

  // 7. Sonic & Listener Schema + Graceful rtunes-sonic Fallback
  await stopChild(serverChild);
  serverChild = null;

  const coreDb3 = new Database(path.join(serverDataDir, 'core.sqlite'));
  const usersDb3 = new Database(path.join(serverDataDir, 'users.sqlite'));
  const trackColNames = coreDb3.prepare("PRAGMA table_info('tracks')").all().map((c) => c.name);
  for (const col of [
    'lb_unique_listeners',
    'audiodb_listeners',
    'artist_top_track_plays',
    'artist_total_plays',
    'sonic_dna',
    'sonic_zorder',
    'sonic_features_json',
    'csls_r_k',
    'sonic_analyzed_at',
  ]) {
    assert.ok(trackColNames.includes(col), `tracks missing Pass 6A column: ${col}`);
  }
  const hasUserEgeniusProfiles = Boolean(
    usersDb3.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='user_egenius_profiles'").get()
  );
  assert.strictEqual(hasUserEgeniusProfiles, true, 'users.sqlite missing user_egenius_profiles table');

  // Seed additional tracks with Sonic DNA & genres for Pass 6A AST + taste_likeliness verification
  const seedTrack2Uid = 'smoke-sonic-rock-1';
  const seedTrack3Uid = 'smoke-sonic-pop-dislike';
  const seedTrack4Uid = 'smoke-sonic-rock-cand';
  const insTrack = coreDb3.prepare(`
    INSERT INTO tracks (
      track_uid, title, artist, album, genre, year, duration,
      remote_nfs_path, format, sync_rev,
      sonic_dna, sonic_zorder, sonic_features_json, csls_r_k,
      global_listen_count, lb_unique_listeners, combined_global_plays,
      artist_top_track_plays, artist_total_plays, artist_relative_popularity_score
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'FLAC', 10, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const idSeed = Number(
    insTrack.run(
      seedTrack2Uid,
      'Iron Riff',
      'Anchor Band',
      'Heavy Vol 1',
      'Alternative Rock; Post-Grunge',
      2005,
      240,
      '/media/anchor_iron.flac',
      'C9B8A798',
      2863311530,
      JSON.stringify({ v: [0.8, 0.6, 0.7, 0.5, 0.65, 0.45, 0.6, 0.55], bpm: 132, lufs: -9 }),
      0.72,
      40000,
      5000,
      40000,
      120000,
      450000,
      68.0
    ).lastInsertRowid
  );
  const idDisliked = Number(
    insTrack.run(
      seedTrack3Uid,
      'Skip Pop',
      'Anchor Band',
      'Heavy Vol 2',
      'Alternative Rock',
      2006,
      220,
      '/media/anchor_skip.flac',
      '22222222',
      572662306,
      JSON.stringify({ v: [0.15, 0.2, 0.1, 0.2, 0.15, 0.2, 0.15, 0.15], bpm: 78, lufs: -18 }),
      0.4,
      10000,
      2000,
      10000,
      120000,
      450000,
      42.0
    ).lastInsertRowid
  );
  const idMatch = Number(
    insTrack.run(
      seedTrack4Uid,
      'Steel Echo',
      'Kindred Band',
      'Riffs Vol 1',
      'Alternative Rock; Post-Grunge',
      2006,
      235,
      '/media/kindred_steel.flac',
      'C9B8A790',
      2863311520,
      JSON.stringify({ v: [0.81, 0.61, 0.69, 0.52, 0.64, 0.46, 0.59, 0.56], bpm: 134, lufs: -8.8 }),
      0.73,
      35000,
      4100,
      35000,
      90000,
      260000,
      72.0
    ).lastInsertRowid
  );
  coreDb3.close();
  usersDb3.close();

  serverChild = spawnCli(
    ['--headless-server', '--host', '127.0.0.1', '--port', String(serverPort), '--no-open-browser', '--no-web-ui'],
    serverDataDir,
    serverMediaDir
  );
  await waitForHealth(serverUrl);

  const sonicStatsRes = await rpc(serverUrl, 'indexer:getSonicStats', [], labelToken);
  assert.strictEqual(sonicStatsRes.ok, true, 'indexer:getSonicStats failed');
  assert.strictEqual(typeof sonicStatsRes.data?.workerLimit, 'number', 'sonicStats must include workerLimit');
  assert.ok((sonicStatsRes.data?.maxWorkers || 0) >= 1, 'sonicStats must include maxWorkers');
  assert.ok((sonicStatsRes.data?.totalCpus || 0) >= 1, 'sonicStats must include totalCpus');
  assert.ok(Array.isArray(sonicStatsRes.data?.activeTracks), 'sonicStats must include activeTracks array');
  const clampWorkersRes = await rpc(serverUrl, 'settings:save', [{ sonicWorkerCount: 999 }], labelToken);
  assert.strictEqual(clampWorkersRes.ok, true, 'Label saving sonicWorkerCount failed');
  assert.strictEqual(
    clampWorkersRes.data?.sonicWorkerCount,
    sonicStatsRes.data?.maxWorkers,
    'sonicWorkerCount must clamp to maxWorkers (CPU cores - 1)'
  );
  const bandStopDeny = await rpc(serverUrl, 'indexer:stopSonic', [], bandToken);
  assert.strictEqual(bandStopDeny.status, 403, 'Band must receive 403 on indexer:stopSonic');
  const labelStopRes = await rpc(serverUrl, 'indexer:stopSonic', [], labelToken);
  assert.strictEqual(labelStopRes.ok, true, 'Label indexer:stopSonic failed');
  const sonicRunRes = await rpc(serverUrl, 'indexer:analyzeSonic', [{ limit: 5 }], labelToken);
  assert.strictEqual(sonicRunRes.ok, true, 'indexer:analyzeSonic should degrade cleanly if binary missing');
  logPass('7. Pass 6A/Sonic tracks schema, CPU limiter clamp (0..80), & graceful analyzer fallback');

  // 8. Zero-eval Sandbox AST Evaluator (valid formula + script + security + step guards)
  const validFormula = await rpc(
    serverUrl,
    'egenius:validateExpression',
    [{ mode: 'expression', code: 'sonic.csls * 0.4 + genre.asym_cosine * 0.3 + pop.log_ratio * 0.3' }],
    bandToken
  );
  assert.strictEqual(validFormula.ok, true);
  assert.strictEqual(validFormula.data?.valid, true, `Formula should validate: ${JSON.stringify(validFormula)}`);
  assert.ok(typeof validFormula.data?.sampleOutput === 'number' && validFormula.data.sampleOutput > 0.5);

  const validScript = await rpc(
    serverUrl,
    'egenius:validateExpression',
    [
      {
        mode: 'script',
        code: 'let base = sonic.sim * 0.5 + user.taste_likeliness * 0.5;\nif (user.loved == 1) { base = base + 0.25; }\nreturn clamp(base, 0, 1);',
      },
    ],
    bandToken
  );
  assert.strictEqual(validScript.data?.valid, true, `Script should validate: ${JSON.stringify(validScript)}`);

  const blockedProcess = await rpc(
    serverUrl,
    'egenius:validateExpression',
    [{ mode: 'expression', code: 'process.exit(1)' }],
    bandToken
  );
  assert.strictEqual(blockedProcess.data?.valid, false, 'process.exit(1) must be blocked');

  const blockedRequire = await rpc(
    serverUrl,
    'egenius:validateExpression',
    [{ mode: 'script', code: 'let x = require(1); return x;' }],
    bandToken
  );
  assert.strictEqual(blockedRequire.data?.valid, false, 'require() must be blocked');

  const blockedProto = await rpc(
    serverUrl,
    'egenius:validateExpression',
    [{ mode: 'expression', code: 'sonic.__proto__' }],
    bandToken
  );
  assert.strictEqual(blockedProto.data?.valid, false, '__proto__ must be blocked');

  const hugeExpr = Array.from({ length: 260 }, () => '1').join(' + ');
  const blockedOversized = await rpc(
    serverUrl,
    'egenius:validateExpression',
    [{ mode: 'expression', code: hugeExpr }],
    bandToken
  );
  assert.strictEqual(blockedOversized.data?.valid, false, 'Oversized AST (>500 nodes) must trip step/node limit');

  const scriptMixRes = await rpc(
    serverUrl,
    'egenius:createPlaylist',
    [
      {
        trackId: idSeed,
        limit: 25,
        profile: {
          tier: 'script',
          script: {
            code: 'let base = sonic.csls * 0.5 + user.taste_likeliness * 0.5;\nif (user.loved == 1) { base = base + 0.2; }\nreturn clamp(base, 0, 1);',
          },
        },
      },
    ],
    bandToken
  );
  assert.strictEqual(scriptMixRes.ok, true, `egenius:createPlaylist with script failed: ${JSON.stringify(scriptMixRes)}`);
  assert.ok(scriptMixRes.data?.mix?.tracks?.length >= 2, 'Script mix should include matching candidates');
  logPass('8. Zero-eval sandbox AST validator & execution guards');

  // 9. 3-state tracks:rate (loved = -1 Dislike), taste_likeliness, & per-user eGenius profile CRUD isolation
  const rateLikeRes = await rpc(serverUrl, 'tracks:rate', [idMatch, null, 1], bandToken);
  assert.strictEqual(rateLikeRes.ok, true, 'Rate loved=1 failed');
  const rateDislikeRes = await rpc(serverUrl, 'tracks:rate', [idDisliked, null, -1], bandToken);
  assert.strictEqual(rateDislikeRes.ok, true, 'Rate loved=-1 failed');

  const explainLiked = await rpc(
    serverUrl,
    'egenius:explainTrack',
    [{ seedTrackId: idSeed, candidateTrackId: idMatch, mode: 'balanced' }],
    bandToken
  );
  assert.strictEqual(explainLiked.ok, true, 'explainTrack for liked match failed');
  assert.ok(
    (explainLiked.data?.breakdown?.tasteScore || 0) > 0.5,
    `Expected positive tasteScore (>0.5) for liked rock track, got ${explainLiked.data?.breakdown?.tasteScore}`
  );

  const mixAfterDislike = await rpc(
    serverUrl,
    'egenius:createPlaylist',
    [{ trackId: idSeed, limit: 25, mode: 'balanced' }],
    bandToken
  );
  assert.strictEqual(mixAfterDislike.ok, true);
  const returnedTrackIds = new Set((mixAfterDislike.data?.mix?.tracks || []).map((t) => t.id));
  assert.strictEqual(returnedTrackIds.has(idDisliked), false, 'Disliked track (loved=-1) must be excluded from eGenius mix');

  const bandSaveProf = await rpc(
    serverUrl,
    'egenius:saveProfile',
    [
      {
        name: 'Band Custom Formula',
        description: 'Test per-user profile',
        isDefault: true,
        config: {
          tier: 'formula',
          formula: { score: 'sonic.csls * 0.6 + user.taste_likeliness * 0.4' },
        },
      },
    ],
    bandToken
  );
  assert.strictEqual(bandSaveProf.ok, true, 'band1 saveProfile failed');
  const bandProfId = bandSaveProf.data?.id;
  assert.ok(bandProfId > 0);

  // 10. Pass 6B end-to-end 3-tier eGenius createPlaylist + explainTrack & 3-state playback loved=-1 sync
  const basicMix = await rpc(
    serverUrl,
    'egenius:createPlaylist',
    [
      {
        trackId: idSeed,
        limit: 25,
        mode: 'balanced',
        profile: {
          tier: 'basic',
          basic: {
            sonicSimilarity: 80,
            genreCohesion: 65,
            sceneDiscovery: 60,
            popularityBias: 35,
            eraProximity: 45,
            personalTaste: 75,
          },
        },
      },
    ],
    bandToken
  );
  assert.strictEqual(basicMix.ok, true, 'Basic tier createPlaylist failed');
  assert.strictEqual(basicMix.data?.mix?.profileTier, 'basic');
  const basicIds = new Set((basicMix.data?.mix?.tracks || []).map((t) => t.id));
  assert.strictEqual(basicIds.has(idDisliked), false, 'Basic tier must exclude loved=-1 track');

  const explainSeedSelf = await rpc(
    serverUrl,
    'egenius:explainTrack',
    [{ seedTrackId: idSeed, candidateTrackId: idSeed, mode: 'balanced' }],
    bandToken
  );
  assert.strictEqual(explainSeedSelf.ok, true, 'explainTrack on seed track itself failed');
  assert.strictEqual(explainSeedSelf.data?.breakdown?.contributions?.sonic, 1);

  const advProfile = {
    tier: 'advanced',
    advanced: {
      wSonic: 0.4,
      wGenre: 0.2,
      wScene: 0.15,
      wPopularity: 0.1,
      wEra: 0.05,
      wTaste: 0.1,
      wVariant: 0.05,
      alpha: 0.65,
      useCsls: true,
      genreMode: 'pmi',
      popMode: 'log_ratio',
      normalization: 'relative',
      minArtistGap: 4,
      maxPerAlbum: 2,
      excludeLive: true,
      excludeInstrumental: true,
    },
  };
  const advMix = await rpc(
    serverUrl,
    'egenius:createPlaylist',
    [{ trackId: idSeed, limit: 25, profile: advProfile }],
    bandToken
  );
  assert.strictEqual(advMix.ok, true, 'Advanced tier createPlaylist failed');
  assert.strictEqual(advMix.data?.mix?.profileTier, 'advanced');
  const advExplain = await rpc(
    serverUrl,
    'egenius:explainTrack',
    [{ seedTrackId: idSeed, candidateTrackId: idMatch, profile: advProfile }],
    bandToken
  );
  assert.strictEqual(advExplain.ok, true, 'Advanced tier explainTrack failed');
  assert.ok(typeof advExplain.data?.breakdown?.contributions?.sonic === 'number');

  const formulaProfile = {
    tier: 'formula',
    formula: {
      filter: 'user.loved != -1 && track.is_live == 0',
      score: 'sonic.csls * 0.5 + genre.asym_cosine * 0.3 + user.taste_likeliness * 0.2',
    },
  };
  const formulaMix = await rpc(
    serverUrl,
    'egenius:createPlaylist',
    [{ trackId: idSeed, limit: 25, profile: formulaProfile }],
    bandToken
  );
  assert.strictEqual(formulaMix.ok, true, 'Formula tier createPlaylist failed');
  assert.strictEqual(formulaMix.data?.mix?.profileTier, 'formula');
  const formulaExplain = await rpc(
    serverUrl,
    'egenius:explainTrack',
    [{ seedTrackId: idSeed, candidateTrackId: idMatch, profile: formulaProfile }],
    bandToken
  );
  assert.strictEqual(formulaExplain.ok, true, 'Formula tier explainTrack failed');
  assert.ok((formulaExplain.data?.breakdown?.compositeScore || 0) > 0);

  const scriptProfile = {
    tier: 'script',
    script: {
      code: 'if (user.loved == -1) { return 0; }\nlet s = sonic.csls * 0.6 + user.taste_likeliness * 0.4;\nreturn clamp(s, 0, 1);',
    },
  };
  const scriptExplain = await rpc(
    serverUrl,
    'egenius:explainTrack',
    [{ seedTrackId: idSeed, candidateTrackId: idMatch, profile: scriptProfile }],
    bandToken
  );
  assert.strictEqual(scriptExplain.ok, true, 'Script tier explainTrack failed');
  assert.ok((scriptExplain.data?.breakdown?.compositeScore || 0) > 0);

  // Verify POST /api/sync/playback preserves numeric loved=-1 instead of flattening to 0
  const syncDislikeRes = await fetch(`${serverUrl}/api/sync/playback`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${labelToken}`,
    },
    body: JSON.stringify({
      updates: [{ track_uid: seedTrack4Uid, play_count_delta: 0, rating: 1.5, loved: -1 }],
    }),
  });
  assert.strictEqual(syncDislikeRes.status, 200, 'POST /api/sync/playback loved=-1 failed');

  const roadieProfs = await rpc(serverUrl, 'egenius:listProfiles', [], roadieToken);
  assert.strictEqual(
    (roadieProfs.data || []).some((p) => p.id === bandProfId),
    false,
    'roadie1 must not see band1 private eGenius profile'
  );
  const roadieDelBandProf = await rpc(serverUrl, 'egenius:deleteProfile', [bandProfId], roadieToken);
  assert.strictEqual(roadieDelBandProf.ok, false, 'roadie1 must not be able to delete band1 eGenius profile');

  // 11. Pass 6C Multi-Engine, Arbitrary Limits (10/75/135), Persisted Scores, Preview Sidebar, & Profile Resolution
  const mix10 = await rpc(
    serverUrl,
    'egenius:createPlaylist',
    [{ trackId: idSeed, limit: 10, mode: 'balanced' }],
    bandToken
  );
  assert.strictEqual(mix10.ok, true, 'createPlaylist limit=10 failed');
  assert.strictEqual(mix10.data?.mix?.limit, 10);

  const mix75 = await rpc(
    serverUrl,
    'egenius:createPlaylist',
    [{ trackId: idSeed, limit: 75, mode: 'balanced' }],
    bandToken
  );
  assert.strictEqual(mix75.ok, true, 'createPlaylist limit=75 failed');
  assert.strictEqual(mix75.data?.mix?.limit, 75);

  const mix135 = await rpc(
    serverUrl,
    'egenius:createPlaylist',
    [{ trackId: idSeed, limit: 135, mode: 'balanced' }],
    bandToken
  );
  assert.strictEqual(mix135.ok, true, 'createPlaylist custom limit=135 failed');
  assert.strictEqual(mix135.data?.mix?.limit, 135);

  const persistedTracksRes = await rpc(
    serverUrl,
    'playlists:getTracks',
    [mix135.data.playlistId],
    bandToken
  );
  assert.strictEqual(persistedTracksRes.ok, true, 'playlists:getTracks failed');
  const persistedTracks = persistedTracksRes.data || [];
  assert.ok(persistedTracks.length >= 2, 'Expected persisted eGenius playlist tracks');
  const persistedCandidate = persistedTracks.find((t) => t.id !== idSeed);
  assert.ok(persistedCandidate, 'Expected non-seed candidate in persisted eGenius playlist');
  assert.ok(
    typeof persistedCandidate.egenius_score === 'number' &&
      typeof persistedCandidate.egenius_reason === 'string' &&
      persistedCandidate.egenius_reason.length > 0 &&
      typeof persistedCandidate.egenius_breakdown_json === 'string',
    'playlist_tracks must persist & return egenius_score, egenius_reason, and egenius_breakdown_json'
  );

  // All 3 engines
  const blissEuclideanMix = await rpc(
    serverUrl,
    'egenius:createPlaylist',
    [
      {
        trackId: idSeed,
        limit: 15,
        profile: {
          tier: 'basic',
          engine: 'bliss_acoustic',
          blissMode: 'seed_anchored',
          blissMetric: 'euclidean',
          limit: 15,
        },
      },
    ],
    bandToken
  );
  assert.strictEqual(blissEuclideanMix.ok, true, 'bliss_acoustic seed_anchored failed');
  assert.strictEqual(blissEuclideanMix.data?.mix?.engine, 'bliss_acoustic');

  const blissChainedMix = await rpc(
    serverUrl,
    'egenius:createPlaylist',
    [
      {
        trackId: idSeed,
        limit: 15,
        profile: {
          tier: 'basic',
          engine: 'bliss_acoustic',
          blissMode: 'chained_path',
          blissMetric: 'cosine',
          limit: 15,
        },
      },
    ],
    bandToken
  );
  assert.strictEqual(blissChainedMix.ok, true, 'bliss_acoustic chained_path failed');
  assert.strictEqual(blissChainedMix.data?.mix?.engine, 'bliss_acoustic');

  const lbRadioMix = await rpc(
    serverUrl,
    'egenius:createPlaylist',
    [
      {
        trackId: idSeed,
        limit: 15,
        profile: {
          tier: 'basic',
          engine: 'listenbrainz_radio',
          lbRadioMode: 'medium',
          limit: 15,
        },
      },
    ],
    bandToken
  );
  assert.strictEqual(lbRadioMix.ok, true, 'listenbrainz_radio createPlaylist failed');
  assert.strictEqual(lbRadioMix.data?.mix?.engine, 'listenbrainz_radio');

  // Tier 4 cross-engine expression + read-only egenius:previewCandidates
  const crossEngineCode =
    'if (user.loved == -1) { return 0; }\nreturn clamp(rtunes.composite * 0.4 + bliss.euclidean_sim * 0.4 + lb.radio_score * 0.2, 0, 1.5);';
  const crossVal = await rpc(
    serverUrl,
    'egenius:validateExpression',
    [{ mode: 'script', code: crossEngineCode }],
    bandToken
  );
  assert.strictEqual(crossVal.data?.valid, true, `Cross-engine script must validate: ${JSON.stringify(crossVal)}`);

  const playlistsBeforePreview = (await rpc(serverUrl, 'playlists:list', [], bandToken)).data || [];
  const previewRes = await rpc(
    serverUrl,
    'egenius:previewCandidates',
    [
      {
        seedTrackId: idSeed,
        limit: 20,
        profile: {
          tier: 'script',
          engine: 'rtunes_hybrid',
          script: { code: crossEngineCode },
        },
      },
    ],
    bandToken
  );
  assert.strictEqual(previewRes.ok, true, 'egenius:previewCandidates failed');
  assert.strictEqual(previewRes.data?.ok, true, `previewCandidates error: ${previewRes.data?.validationError}`);
  assert.ok((previewRes.data?.scored?.length || 0) >= 1, 'Expected scored tracks in previewCandidates');
  const playlistsAfterPreview = (await rpc(serverUrl, 'playlists:list', [], bandToken)).data || [];
  assert.strictEqual(
    playlistsAfterPreview.length,
    playlistsBeforePreview.length,
    'egenius:previewCandidates must be strictly read-only and create no playlists'
  );

  // Default -> Last-Used -> Built-in resolution order on labelToken
  const pickTwin = await rpc(
    serverUrl,
    'egenius:createPlaylist',
    [{ trackId: idSeed, profileId: -2 }],
    labelToken
  );
  assert.strictEqual(pickTwin.ok, true, 'Creating mix with built-in -2 failed');
  const useLastUsed = await rpc(
    serverUrl,
    'egenius:createPlaylist',
    [{ trackId: idSeed }],
    labelToken
  );
  assert.strictEqual(useLastUsed.ok, true, 'Creating mix using last_used_egenius_profile_id failed');
  assert.strictEqual(
    useLastUsed.data?.mix?.profileId,
    -2,
    'Expected last_used_egenius_profile_id (-2) when no personal default is set'
  );
  const labelDefaultProf = await rpc(
    serverUrl,
    'egenius:saveProfile',
    [
      {
        name: 'Label Studio Default',
        description: 'Smoke test default override',
        isDefault: true,
        config: { tier: 'basic', engine: 'bliss_acoustic', limit: 12 },
      },
    ],
    labelToken
  );
  assert.strictEqual(labelDefaultProf.ok, true, 'Saving personal default profile failed');
  const usePersonalDefault = await rpc(
    serverUrl,
    'egenius:createPlaylist',
    [{ trackId: idSeed }],
    labelToken
  );
  assert.strictEqual(usePersonalDefault.ok, true);
  assert.strictEqual(
    usePersonalDefault.data?.mix?.profileId,
    labelDefaultProf.data?.id,
    'Personal isDefault=true profile must take precedence over last_used_egenius_profile_id'
  );
  assert.strictEqual(
    usePersonalDefault.data?.mix?.limit,
    12,
    'Profile limit (12) should apply when caller omits limit'
  );
  logPass('11. Pass 6C Multi-Engine, Arbitrary Limits (10/75/135), Persisted Scores, Preview Sidebar, & Profile Resolution');

  // 12. Pass 6D manageServerSettings RBAC & Server Transcode Scratch Decoupling
  const allRolesRes = await rpc(serverUrl, 'uac:listRoles', [], labelToken);
  assert.strictEqual(allRolesRes.ok, true, 'uac:listRoles failed in Suite 12');
  const rByName = Object.fromEntries((allRolesRes.data || []).map((r) => [r.name, r]));
  assert.strictEqual(rByName.Label?.permissions?.manageServerSettings, 1, 'Label must default manageServerSettings=1');
  assert.strictEqual(rByName.Manager?.permissions?.manageServerSettings, 0, 'Manager must default manageServerSettings=0');
  assert.strictEqual(rByName.Band?.permissions?.manageServerSettings, 0, 'Band must default manageServerSettings=0');
  assert.strictEqual(rByName.Roadie?.permissions?.manageServerSettings, 0, 'Roadie must default manageServerSettings=0');

  for (const [roleLbl, tok] of [
    ['Manager', managerToken],
    ['Roadie', roadieToken],
  ]) {
    const sharesDeny = await rpc(serverUrl, 'shares:list', [], tok);
    assert.strictEqual(sharesDeny.status, 403, `${roleLbl} shares:list must return 403`);
    const transcoderDeny = await rpc(serverUrl, 'transcoder:checkUpdates', [], tok);
    assert.strictEqual(transcoderDeny.status, 403, `${roleLbl} transcoder:checkUpdates must return 403`);
    const scratchSaveDeny = await rpc(
      serverUrl,
      'settings:save',
      [{ serverTranscodeTempPath: '/tmp/unauthorized-scratch' }],
      tok
    );
    assert.strictEqual(
      scratchSaveDeny.status,
      403,
      `${roleLbl} settings:save serverTranscodeTempPath must return 403`
    );
  }

  const beforeScratchCfg = (await rpc(serverUrl, 'settings:get', [], labelToken)).data;
  const baselineCachePath = beforeScratchCfg?.localCachePath;
  const baselineCacheGb = beforeScratchCfg?.cacheMaxSizeGb;
  const scratchSaveRes = await rpc(
    serverUrl,
    'settings:save',
    [{ serverTranscodeTempPath: '/nvme/rtunes-scratch', serverTranscodeMaxGb: 45 }],
    labelToken
  );
  assert.strictEqual(scratchSaveRes.ok, true, 'Label saving server transcode scratch settings failed');
  const afterScratchCfg = (await rpc(serverUrl, 'settings:get', [], labelToken)).data;
  assert.strictEqual(afterScratchCfg?.serverTranscodeTempPath, '/nvme/rtunes-scratch');
  assert.strictEqual(afterScratchCfg?.serverTranscodeMaxGb, 45);
  assert.strictEqual(
    afterScratchCfg?.localCachePath,
    baselineCachePath,
    'Server transcode scratch save must not mutate client localCachePath'
  );
  assert.strictEqual(
    afterScratchCfg?.cacheMaxSizeGb,
    baselineCacheGb,
    'Server transcode scratch save must not mutate client cacheMaxSizeGb'
  );

  // Pass 8A: transcoderEnabled & sonicEnabled toggles + manageServerSettings enforcement
  const toggleOffBand = await rpc(serverUrl, 'settings:save', [{ transcoderEnabled: false, sonicEnabled: false }], bandToken);
  assert.strictEqual(toggleOffBand.status, 403, 'Band must get 403 saving transcoderEnabled/sonicEnabled');
  const toggleOffLabel = await rpc(serverUrl, 'settings:save', [{ transcoderEnabled: false, sonicEnabled: false }], labelToken);
  assert.strictEqual(toggleOffLabel.ok, true, 'Label saving transcoderEnabled/sonicEnabled failed');
  const sonicDisabledRun = await rpc(serverUrl, 'indexer:analyzeSonic', [{ continuous: true, workerCount: 1 }], labelToken);
  assert.strictEqual(sonicDisabledRun.data?.skipped, true, 'indexer:analyzeSonic must skip when sonicEnabled=false');
  await rpc(serverUrl, 'settings:save', [{ transcoderEnabled: true, sonicEnabled: true }], labelToken);

  // Pass 9B: metadata:getProviders & metadata:saveProviders RBAC
  const provList = await rpc(serverUrl, 'metadata:getProviders', [], labelToken);
  assert.strictEqual(provList.ok, true, 'metadata:getProviders failed');
  assert.ok((provList.data || []).length >= 6, 'Expected default metadata providers');
  const provBandSave = await rpc(serverUrl, 'metadata:saveProviders', [[{ id: 'lastfm', enabled: false }]], bandToken);
  assert.strictEqual(provBandSave.status, 403, 'Band must get 403 on metadata:saveProviders');
  const provLabelSave = await rpc(serverUrl, 'metadata:saveProviders', [[{ id: 'lastfm', enabled: false }]], labelToken);
  assert.strictEqual(provLabelSave.ok, true, 'Label saving metadata:saveProviders failed');
  await rpc(serverUrl, 'metadata:saveProviders', [[{ id: 'lastfm', enabled: true }]], labelToken);

  // Pass 9D: ServarrEngine dry-run, single-album albumsToMonitor, & Store Configurator RBAC isolation
  const bandStoreCfg = await rpc(serverUrl, 'store:getConfig', [], bandToken);
  assert.strictEqual(bandStoreCfg.status, 403, 'Band (manageApiKeys=0, manageServerSettings=0) must get 403 on store:getConfig');
  const labelStoreCfg = await rpc(serverUrl, 'store:getConfig', [], labelToken);
  assert.strictEqual(labelStoreCfg.ok, true, 'Label store:getConfig failed');
  const dryRunRes = await rpc(serverUrl, 'store:dryRun', [{ service: 'lidarr', roleKey: 'band', foreignId: 'alb-999' }], labelToken);
  assert.strictEqual(dryRunRes.ok, true, 'store:dryRun failed');
  assert.strictEqual(dryRunRes.data?.headers?.['X-Api-Key'], '<REDACTED>', 'store:dryRun must redact X-Api-Key');
  assert.deepStrictEqual(dryRunRes.data?.body?.addOptions?.albumsToMonitor, ['alb-999'], 'Lidarr dry-run must scope albumsToMonitor');
  const bandMyReqs = await rpc(serverUrl, 'store:listMyRequests', [], bandToken);
  assert.strictEqual(bandMyReqs.ok, true, 'Band store:listMyRequests failed');

  // Pass 9E: manageStoreConfig, dynamic @guest role, & fs:browseDirectory RBAC
  assert.strictEqual(rByName.Label?.permissions?.manageStoreConfig, 1, 'Label must default manageStoreConfig=1');
  assert.strictEqual(rByName.Manager?.permissions?.manageStoreConfig, 0, 'Manager must default manageStoreConfig=0');
  assert.strictEqual(rByName.Band?.permissions?.manageStoreConfig, 0, 'Band must default manageStoreConfig=0');
  assert.strictEqual(rByName.Roadie?.permissions?.manageStoreConfig, 0, 'Roadie must default manageStoreConfig=0');
  assert.ok(Array.isArray(labelStoreCfg.data?.roles) && labelStoreCfg.data.roles.length >= 4, 'store:getConfig must return dynamic roles');
  assert.strictEqual(typeof labelStoreCfg.data?.connections?.hasLidarrKey, 'boolean', 'store:getConfig must return masked connections');

  const bandBrowseRes = await rpc(serverUrl, 'fs:browseDirectory', [], bandToken);
  assert.strictEqual(bandBrowseRes.status, 403, 'Band (no manageServerSettings/manageStoreConfig) must get 403 on fs:browseDirectory');
  const labelBrowseRes = await rpc(serverUrl, 'fs:browseDirectory', [], labelToken);
  assert.strictEqual(labelBrowseRes.ok, true, 'Label fs:browseDirectory failed');
  assert.ok(typeof labelBrowseRes.data?.currentPath === 'string' && Array.isArray(labelBrowseRes.data?.directories), 'fs:browseDirectory must return currentPath and directories[]');

  const vipRoleRes = await rpc(
    serverUrl,
    'uac:createRole',
    [{ name: 'VIP', description: 'Pass 9E Custom Role', permissions: { storeRequest: 2, manageStoreConfig: 1 } }],
    labelToken
  );
  assert.strictEqual(vipRoleRes.ok, true, 'uac:createRole VIP failed');
  const vipDryRun = await rpc(
    serverUrl,
    'store:dryRun',
    [{ service: 'lidarr', roleKey: 'vip', foreignId: 'vip-alb-1' }],
    labelToken
  );
  assert.strictEqual(vipDryRun.ok, true, 'store:dryRun for custom role vip failed');
  await rpc(serverUrl, 'uac:deleteRole', [vipRoleRes.data.id], labelToken);

  const guestEnableRes = await rpc(
    serverUrl,
    'settings:save',
    [{ allowGuestRoadie: true, guestRoleId: rByName.Band.id, guestRoleName: 'Band', allowWanGuestRoadie: false }],
    labelToken
  );
  assert.strictEqual(guestEnableRes.ok, true, 'Failed enabling @guest with Band role');
  const guestMeRes = await fetch(`${serverUrl}/api/auth/me`);
  assert.strictEqual(guestMeRes.status, 200, 'Guest LAN GET /api/auth/me must return 200 when allowGuestRoadie=true');
  const guestMeJson = await guestMeRes.json();
  assert.strictEqual(guestMeJson.isGuest, true, 'Expected isGuest=true on unauthenticated LAN request');
  assert.ok(Array.isArray(guestMeJson.roles) && guestMeJson.roles.includes('Band'), 'Expected @guest to dynamically inherit assigned Band role');
  assert.strictEqual(guestMeJson.permissions?.storeRequest, rByName.Band.permissions.storeRequest, 'Expected @guest permissions to match assigned role');
  await rpc(
    serverUrl,
    'settings:save',
    [{ allowGuestRoadie: false, guestRoleId: null, guestRoleName: 'Roadie', allowWanGuestRoadie: false }],
    labelToken
  );

  logPass('12. Pass 6D/8A/9B/9D/9E manageServerSettings, manageStoreConfig, @guest Dynamic Role, fs:browseDirectory, & ServarrEngine');

  // 13. Pass 7A Scoped App API Keys & OpenSubsonic /rest/* Adapter
  const mintedKeyRes = await rpc(
    serverUrl,
    'apikeys:createMine',
    [{ label: 'Symfonium Smoke', scopes: ['music:read', 'music:stream', 'music:scrobble', 'opensubsonic'] }],
    labelToken
  );
  assert.strictEqual(mintedKeyRes.ok, true, 'apikeys:createMine failed');
  const rawApiKey = mintedKeyRes.data?.plaintextToken;
  const mintedKeyId = mintedKeyRes.data?.key?.id;
  assert.ok(typeof rawApiKey === 'string' && rawApiKey.startsWith('rtk_live_'), 'Expected rtk_live_ plaintext token');
  const myKeysList = await rpc(serverUrl, 'apikeys:listMine', [], labelToken);
  assert.strictEqual(myKeysList.ok, true, 'apikeys:listMine failed');
  const foundKey = (myKeysList.data || []).find((k) => k.id === mintedKeyId);
  assert.ok(foundKey, 'Minted key must appear in apikeys:listMine');
  assert.strictEqual(foundKey.keyHash, undefined, 'apikeys:listMine must never expose keyHash');

  const osGet = async (endpoint, qs = '') => {
    const res = await fetch(`${serverUrl}/rest/${endpoint}?f=json&apiKey=${encodeURIComponent(rawApiKey)}${qs}`);
    const body = await res.json();
    return { status: res.status, sub: body['subsonic-response'] };
  };

  const pingRes = await osGet('ping.view');
  assert.strictEqual(pingRes.sub?.status, 'ok', 'OpenSubsonic ping failed');
  assert.strictEqual(pingRes.sub?.openSubsonic, true, 'Expected openSubsonic: true');

  const extRes = await osGet('getOpenSubsonicExtensions');
  assert.strictEqual(extRes.sub?.status, 'ok');
  const extNames = (extRes.sub?.openSubsonicExtensions || []).map((e) => e.name);
  assert.ok(extNames.includes('apiKeyAuthentication'), 'Missing apiKeyAuthentication extension');
  assert.ok(extNames.includes('formPost'), 'Missing formPost extension');
  assert.ok(extNames.includes('sonicSimilarity'), 'Missing sonicSimilarity extension');

  const artistsRes = await osGet('getArtists');
  assert.strictEqual(artistsRes.sub?.status, 'ok');
  assert.ok(Array.isArray(artistsRes.sub?.artists?.index), 'Expected artists.index array');

  const searchRes = await osGet('search3', '&query=Iron');
  assert.strictEqual(searchRes.sub?.status, 'ok');
  assert.ok((searchRes.sub?.searchResult3?.song || []).length >= 1, 'Expected search3 song match');

  const starRes = await osGet('star', `&id=${idSeed}`);
  assert.strictEqual(starRes.sub?.status, 'ok', 'OpenSubsonic star failed');
  const scrobbleRes = await osGet('scrobble', `&id=${idSeed}&submission=true`);
  assert.strictEqual(scrobbleRes.sub?.status, 'ok', 'OpenSubsonic scrobble failed');

  const dummyAudioPath = path.join(tmpRoot, 'smoke_stream.mp3');
  fs.writeFileSync(dummyAudioPath, Buffer.alloc(64, 0xaa));
  const coreDbStream = new Database(path.join(serverDataDir, 'core.sqlite'));
  coreDbStream.prepare('UPDATE tracks SET local_cache_path = ? WHERE id = ?').run(dummyAudioPath, idSeed);
  coreDbStream.close();

  const streamRes = await fetch(
    `${serverUrl}/rest/stream?id=${idSeed}&apiKey=${encodeURIComponent(rawApiKey)}`,
    { headers: { Range: 'bytes=0-15' } }
  );
  assert.strictEqual(streamRes.status, 206, `Expected HTTP 206 Range response on /rest/stream, got ${streamRes.status}`);

  const simRes = await osGet('getSimilarSongs2', `&id=${idSeed}&count=5`);
  assert.strictEqual(simRes.sub?.status, 'ok', 'OpenSubsonic getSimilarSongs2 failed');
  assert.ok(Array.isArray(simRes.sub?.similarSongs2?.song), 'Expected similarSongs2.song array');

  // BUG-018: Verify parse-at-boundary genre splitting (;, , | only; ignore /)
  const rawGenreA = 'Alternative Metal;Rock;rock;R&B/Soul';
  const rawGenreB = 'Heavy Metal, Rock|Post-Grunge';
  const coreDbGenre = new Database(path.join(serverDataDir, 'core.sqlite'));
  const gTrackA = Number(
    coreDbGenre
      .prepare(
        `INSERT INTO tracks (track_uid, title, artist, album, genre, year, duration, remote_nfs_path, metadata_loaded)
         VALUES ('bug018-a', 'Genre Track A', 'GenreTest Band', 'Multi Genre LP', ?, 2024, 180, '/tmp/bug018_a.flac', 1)`
      )
      .run(rawGenreA).lastInsertRowid
  );
  const gTrackB = Number(
    coreDbGenre
      .prepare(
        `INSERT INTO tracks (track_uid, title, artist, album, genre, year, duration, remote_nfs_path, metadata_loaded)
         VALUES ('bug018-b', 'Genre Track B', 'GenreTest Band', 'Multi Genre LP', ?, 2024, 195, '/tmp/bug018_b.flac', 1)`
      )
      .run(rawGenreB).lastInsertRowid
  );
  coreDbGenre.close();

  const genresRes = await osGet('getGenres');
  assert.strictEqual(genresRes.sub?.status, 'ok', 'OpenSubsonic getGenres failed');
  const genreRows = genresRes.sub?.genres?.genre || [];
  assert.ok(!genreRows.some((g) => g.value.includes(';')), 'getGenres must not emit raw semicolon-joined genres');
  const rockEntry = genreRows.find((g) => g.value.toLowerCase() === 'rock');
  assert.ok(rockEntry && rockEntry.songCount >= 2, `Expected Rock songCount >= 2, got ${JSON.stringify(rockEntry)}`);
  const genreTestAlbumsRes = await osGet('getAlbumList2', '&type=byGenre&genre=Rock&size=50');
  assert.strictEqual(genreTestAlbumsRes.sub?.status, 'ok', 'getAlbumList2 byGenre failed');
  const multiAlbum = (genreTestAlbumsRes.sub?.albumList2?.album || []).find((a) => a.name === 'Multi Genre LP');
  assert.ok(multiAlbum, 'Expected Multi Genre LP in getAlbumList2?type=byGenre&genre=Rock');
  assert.ok(genreRows.some((g) => g.value === 'R&B/Soul'), 'Expected slash genre R&B/Soul to stay intact');
  assert.ok(!genreRows.some((g) => g.value === 'R&B' || g.value === 'Soul'), 'Slash must NOT split R&B/Soul');
  const gSongRes = await osGet('getSong', `&id=${gTrackA}`);
  assert.strictEqual(gSongRes.sub?.song?.genre, 'Alternative Metal', 'Legacy song.genre must be primary parsed genre');
  assert.deepStrictEqual(
    (gSongRes.sub?.song?.genres || []).map((g) => g.name),
    ['Alternative Metal', 'Rock', 'R&B/Soul'],
    'OpenSubsonic song.genres must emit deduplicated display-cased parsed genres'
  );

  // Verify raw tracks.genre in SQLite was NOT mutated
  const coreDbGenreCheck = new Database(path.join(serverDataDir, 'core.sqlite'), { readonly: true });
  const rawStoredA = coreDbGenreCheck.prepare('SELECT genre FROM tracks WHERE id = ?').get(gTrackA)?.genre;
  coreDbGenreCheck.close();
  assert.strictEqual(rawStoredA, rawGenreA, 'tracks.genre must never be mutated in SQLite');

  // Verify Smart Playlist distinct genre values & token-based is/is_not matching
  const distinctGenresRes = await rpc(serverUrl, 'playlists:getDistinctFieldValues', ['genre', ''], labelToken);
  assert.strictEqual(distinctGenresRes.ok, true, 'playlists:getDistinctFieldValues genre failed');
  assert.ok(Array.isArray(distinctGenresRes.data) && !distinctGenresRes.data.some((g) => g.includes(';')), 'Smart Playlist genre suggestions must be parsed');
  assert.ok(distinctGenresRes.data.includes('R&B/Soul'), 'Smart Playlist distinct genres must keep R&B/Soul intact');

  const spRockRes = await rpc(
    serverUrl,
    'playlists:previewSmart',
    [{ match: 'ALL', conditions: [{ field: 'genre', operator: 'is', value: 'Rock' }] }, 'tracks', 100, 'most_played'],
    labelToken
  );
  assert.strictEqual(spRockRes.ok, true, 'Smart Playlist preview genre is Rock failed');
  const spRockIds = (spRockRes.data?.tracks || []).map((t) => t.id);
  assert.ok(spRockIds.includes(gTrackA) && spRockIds.includes(gTrackB), 'Smart Playlist genre=Rock must match both multi-genre tracks');

  const spNotRnbRes = await rpc(
    serverUrl,
    'playlists:previewSmart',
    [{ match: 'ALL', conditions: [{ field: 'genre', operator: 'is_not', value: 'R&B/Soul' }] }, 'tracks', 100, 'most_played'],
    labelToken
  );
  assert.strictEqual(spNotRnbRes.ok, true, 'Smart Playlist preview genre is_not R&B/Soul failed');
  const spNotRnbIds = (spNotRnbRes.data?.tracks || []).map((t) => t.id);
  assert.ok(!spNotRnbIds.includes(gTrackA), 'Smart Playlist genre is_not R&B/Soul must exclude Track A');
  assert.ok(spNotRnbIds.includes(gTrackB), 'Smart Playlist genre is_not R&B/Soul must include Track B');

  // Verify albumCount for Rock on Multi Genre LP is 1 (not double-counted across raw genre strings)
  const coreDbCleanG = new Database(path.join(serverDataDir, 'core.sqlite'));
  const rockOnlyAlbums = coreDbCleanG
    .prepare(`SELECT COUNT(DISTINCT artist || char(0) || album) as c FROM tracks WHERE id IN (?, ?)`)
    .get(gTrackA, gTrackB).c;
  assert.strictEqual(rockOnlyAlbums, 1);
  // Check exact albumCount via a unique genre only shared by these two tracks across the smoke DB
  const sharedTagRes = await osGet('getGenres');
  const rockRowAfter = (sharedTagRes.sub?.genres?.genre || []).find((g) => g.value.toLowerCase() === 'rock');
  const expectedRockAlbums = coreDbCleanG
    .prepare(`SELECT DISTINCT artist, album, genre FROM tracks WHERE genre IS NOT NULL AND TRIM(genre) != ''`)
    .all()
    .filter((r) => String(r.genre).split(/[;,|]+/).some((p) => p.trim().toLowerCase() === 'rock'));
  const uniqueExpectedRockAlbums = new Set(expectedRockAlbums.map((r) => `${r.artist}\0${r.album}`)).size;
  assert.strictEqual(rockRowAfter?.albumCount, uniqueExpectedRockAlbums, 'getGenres albumCount must not double-count multi-genre albums');
  coreDbCleanG.prepare('DELETE FROM tracks WHERE id IN (?, ?)').run(gTrackA, gTrackB);
  coreDbCleanG.close();

  // Revoke key -> immediate Subsonic error 40
  const revokeRes = await rpc(serverUrl, 'apikeys:revokeMine', [mintedKeyId], labelToken);
  assert.strictEqual(revokeRes.ok, true, 'apikeys:revokeMine failed');
  const revokedPing = await osGet('ping');
  assert.strictEqual(revokedPing.sub?.status, 'failed');
  assert.strictEqual(revokedPing.sub?.error?.code, 40, 'Revoked API key must return Subsonic error 40');

  // Disable openSubsonicEnabled -> blocked (404 + Subsonic error 0)
  const disableOs = await rpc(serverUrl, 'settings:save', [{ openSubsonicEnabled: false }], labelToken);
  assert.strictEqual(disableOs.ok, true);
  const disabledPing = await osGet('ping');
  assert.strictEqual(disabledPing.status, 404, 'Disabled OpenSubsonic must return 404');
  assert.strictEqual(disabledPing.sub?.error?.code, 0, 'Disabled OpenSubsonic must return Subsonic error 0');
  await rpc(serverUrl, 'settings:save', [{ openSubsonicEnabled: true }], labelToken);
  logPass('13. Pass 7A Scoped API Keys & OpenSubsonic /rest/* (ping, extensions, browse, star, scrobble, 206 stream, sonicSimilarity, revoke)');

  // Verify uac:deleteUser cleans up user_egenius_profiles
  const usersListNow = (await rpc(serverUrl, 'uac:listUsers', [], labelToken)).data;
  const bandUserObj = usersListNow.find((u) => u.username === 'band1');
  const labelUserObj = usersListNow.find((u) => u.username === 'admin');
  assert.ok(bandUserObj?.id > 0);
  const delBandUser = await rpc(serverUrl, 'uac:deleteUser', [bandUserObj.id], labelToken);
  assert.strictEqual(delBandUser.ok, true, 'uac:deleteUser band1 failed');

  await stopChild(serverChild);
  serverChild = null;
  const usersDb4 = new Database(path.join(serverDataDir, 'users.sqlite'), { readonly: true });
  const leftoverProfs = usersDb4
    .prepare('SELECT COUNT(*) as c FROM user_egenius_profiles WHERE user_id = ?')
    .get(bandUserObj.id);
  const coreDb4 = new Database(path.join(serverDataDir, 'core.sqlite'), { readonly: true });
  const dislikedRow = coreDb4
    .prepare('SELECT loved FROM user_track_state WHERE user_id = ? AND track_uid = ?')
    .get(bandUserObj.id, seedTrack3Uid);
  const syncedDislikeTrackRow = coreDb4
    .prepare('SELECT is_loved, local_star_rating FROM tracks WHERE track_uid = ?')
    .get(seedTrack4Uid);
  const syncedDislikeUserRow = labelUserObj?.id
    ? coreDb4
        .prepare('SELECT loved, rating FROM user_track_state WHERE user_id = ? AND track_uid = ?')
        .get(labelUserObj.id, seedTrack4Uid)
    : null;
  coreDb4.close();
  usersDb4.close();

  assert.strictEqual(dislikedRow?.loved, -1, 'Expected loved = -1 persisted in user_track_state');
  assert.strictEqual(syncedDislikeTrackRow?.is_loved, -1, 'POST /api/sync/playback must preserve is_loved = -1');
  assert.strictEqual(syncedDislikeTrackRow?.local_star_rating, 1.5, 'POST /api/sync/playback must preserve 1.5 half-star');
  if (syncedDislikeUserRow) {
    assert.strictEqual(syncedDislikeUserRow.loved, -1, 'POST /api/sync/playback must preserve user_track_state.loved = -1');
  }
  assert.strictEqual(Number(leftoverProfs?.c || 0), 0, 'deleteUser must clean up user_egenius_profiles');
  logPass('9. 3-state tracks:rate (loved=-1), taste_likeliness, & per-user eGenius profile cleanup');
  logPass('10. Pass 6B 3-tier eGenius explainTrack/createPlaylist & 3-state playback loved=-1 sync');

  console.log('\nALL SMOKE TESTS PASSED.');
}

main()
  .catch((err) => {
    console.error('SMOKE TEST FAILED:', err);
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
