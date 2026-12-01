import assert from 'assert';
import { spawn, spawnSync } from 'child_process';
import fs from 'fs';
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

  // 6. headless-client Web UI (200) vs --no-web-ui (404) & cli.js client sync
  const hcPort1 = serverPort + 1;
  const hcChild1 = spawnCli(['--headless-client', '--host', '127.0.0.1', '--port', String(hcPort1), '--no-open-browser'], clientDataDir, clientMediaDir);
  await waitForHealth(`http://127.0.0.1:${hcPort1}`);
  const webRes1 = await fetch(`http://127.0.0.1:${hcPort1}/`);
  assert.strictEqual(webRes1.status, 200, 'headless-client should serve Web UI (200)');
  await stopChild(hcChild1);

  const hcPort2 = serverPort + 2;
  const hcChild2 = spawnCli(['--headless-client', '--host', '127.0.0.1', '--port', String(hcPort2), '--no-open-browser', '--no-web-ui'], clientDataDir, clientMediaDir);
  await waitForHealth(`http://127.0.0.1:${hcPort2}`);
  const webRes2 = await fetch(`http://127.0.0.1:${hcPort2}/`);
  assert.strictEqual(webRes2.status, 404, 'headless-client --no-web-ui should return 404 on /');
  await stopChild(hcChild2);

  const loginCli = runCliSync(['client', 'login', '--server', serverUrl, '--username', 'roadie1', '--password', 'password123'], clientDataDir, clientMediaDir);
  assert.strictEqual(loginCli.status, 0, `cli client login failed: ${loginCli.stderr}`);
  const syncCli = runCliSync(['client', 'sync'], clientDataDir, clientMediaDir);
  assert.strictEqual(syncCli.status, 0, `cli client sync failed: ${syncCli.stderr}`);
  logPass('6. headless-client Web UI (200 vs 404) & cli.js client sync');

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
