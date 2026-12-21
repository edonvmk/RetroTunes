#!/usr/bin/env node
/**
 * Non-destructive live QA probe for RetroTunes (rTunes) servers.
 * Reads RTUNES_QA_URL, RTUNES_QA_USER, RTUNES_QA_PASS from OS env or gitignored `.env.qa`.
 * NEVER prints passwords, session tokens, cookies, or raw Authorization headers.
 *
 * Checks:
 *  1. Unauthenticated `/api/auth/me` & `/rpc` auth gate (SPEC-004 / BUG-013)
 *  2. `@AGY` login (`POST /api/auth/login`) & authenticated `/api/auth/me`
 *  3. Secret-leakage scan on returned JSON payloads
 *  4. OpenSubsonic `/rest/ping.view` & `/rest/getGenres.view` read-only check
 *  5. Static CLI subcommand inventory from `electron/cli/` vs `docs/CLI_REFERENCE.md`
 *  6. Optional cleanup logout (`POST /api/auth/logout`)
 */
import fs from 'node:fs';
import path from 'node:path';

function loadEnvQa(cwd) {
  const envPath = path.join(cwd, '.env.qa');
  const fileVars = {};
  if (fs.existsSync(envPath)) {
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      fileVars[key] = val;
    }
  }
  const get = (k) => (process.env[k] || fileVars[k] || '').trim();
  return {
    url: get('RTUNES_QA_URL').replace(/\/+$/, ''),
    user: get('RTUNES_QA_USER'),
    pass: get('RTUNES_QA_PASS'),
    dockerHost: get('RTUNES_QA_DOCKER_HOST'),
    dockerContainer: get('RTUNES_QA_DOCKER_CONTAINER'),
    envFilePresent: fs.existsSync(envPath),
  };
}

const SECRET_FIELD_RE = /(api[_-]?key|token|secret|password|hash|cookie)/i;

function findLeakedSecrets(obj, prefix = '', hits = []) {
  if (!obj || typeof obj !== 'object') return hits;
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => findLeakedSecrets(v, `${prefix}[${i}]`, hits));
    return hits;
  }
  for (const [k, v] of Object.entries(obj)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (
      SECRET_FIELD_RE.test(k) &&
      typeof v === 'string' &&
      v.length > 0 &&
      !/^(\*+|\[?redacted\]?|•+)$/i.test(v)
    ) {
      hits.push(p);
    } else if (v && typeof v === 'object') {
      findLeakedSecrets(v, p, hits);
    }
  }
  return hits;
}

function scanCliInventory(cwd) {
  const cliDir = path.join(cwd, 'electron', 'cli');
  const docPath = path.join(cwd, 'docs', 'CLI_REFERENCE.md');
  const files = fs.existsSync(cliDir)
    ? fs.readdirSync(cliDir).filter((f) => f.endsWith('.ts')).sort()
    : [];
  const docText = fs.existsSync(docPath) ? fs.readFileSync(docPath, 'utf8') : '';
  const commands = [];
  for (const file of files) {
    const content = fs.readFileSync(path.join(cliDir, file), 'utf8');
    const matches = [...content.matchAll(/(?:sub|cmd|subcmd)\s*===\s*['"]([a-z0-9:_-]+)['"]/gi)];
    for (const m of matches) {
      commands.push({ file, command: m[1], documented: docText.includes(m[1]) });
    }
  }
  return commands;
}

async function fetchJson(url, opts = {}) {
  const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(10000) });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, ok: res.ok, json, setCookie: res.headers.get('set-cookie') || '' };
}

async function main() {
  const cwd = process.cwd();
  const cfg = loadEnvQa(cwd);
  const report = {
    envFilePresent: cfg.envFilePresent,
    serverConfigured: Boolean(cfg.url),
    dockerConfigured: Boolean(cfg.dockerHost),
    dockerContainerConfigured: Boolean(cfg.dockerContainer),
    checks: {},
    cliInventory: scanCliInventory(cwd),
    secretLeakPaths: [],
  };

  if (!cfg.url) {
    console.log(JSON.stringify({ ...report, error: 'Missing RTUNES_QA_URL in .env.qa or env.' }, null, 2));
    process.exitCode = 1;
    return;
  }

  // 1. Unauthenticated /api/auth/me & /rpc gate
  const unauthMe = await fetchJson(`${cfg.url}/api/auth/me`);
  report.checks.unauthAuthMe = {
    status: unauthMe.status,
    authenticated: Boolean(unauthMe.json?.authenticated),
    authSource: unauthMe.json?.authSource ?? null,
    isSuperAdmin: Boolean(unauthMe.json?.isSuperAdmin),
    leakedLocalOwner: unauthMe.json?.authSource === 'local-owner' || unauthMe.json?.username === 'local-owner',
  };

  const unauthRpc = await fetchJson(`${cfg.url}/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel: 'tracks:list', args: [] }),
  });
  report.checks.unauthRpcTracksList = {
    status: unauthRpc.status,
    blocked: unauthRpc.status === 401 || unauthRpc.status === 403,
  };

  // 2. Login as QA account (never prints token/cookie/password)
  if (cfg.user && cfg.pass) {
    const login = await fetchJson(`${cfg.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: cfg.user, password: cfg.pass }),
    });
    const hasHttpOnlyCookie = /rtunes_session=/i.test(login.setCookie) && /httponly/i.test(login.setCookie);
    const token = typeof login.json?.token === 'string' ? login.json.token : '';
    report.checks.login = {
      status: login.status,
      ok: Boolean(login.ok && login.json?.ok),
      hasHttpOnlySessionCookie: hasHttpOnlyCookie,
      returnedTokenBoolean: Boolean(token),
      username: login.json?.user?.username ?? null,
      roles: Array.isArray(login.json?.user?.roles)
        ? login.json.user.roles.map((r) => (typeof r === 'string' ? r : r?.name))
        : [],
    };

    if (token) {
      const authMe = await fetchJson(`${cfg.url}/api/auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      report.checks.authMe = {
        status: authMe.status,
        authenticated: Boolean(authMe.json?.authenticated),
        username: authMe.json?.username ?? authMe.json?.user?.username ?? null,
        isSuperAdmin: Boolean(authMe.json?.isSuperAdmin),
      };
      report.secretLeakPaths.push(...findLeakedSecrets(authMe.json, 'authMe'));

      // Check redacted settings fetch (skip loudly if 403 for non-admin QA role)
      const settingsRes = await fetchJson(`${cfg.url}/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ channel: 'settings:get', args: [] }),
      });
      report.checks.settingsGet = { status: settingsRes.status };
      if (settingsRes.ok && settingsRes.json) {
        report.secretLeakPaths.push(...findLeakedSecrets(settingsRes.json, 'settings:get'));
      }

      // OpenSubsonic ping & genres (password auth, read-only)
      const subParams = new URLSearchParams({
        u: cfg.user,
        p: cfg.pass,
        v: '1.16.1',
        c: 'retrotunes-live-qa',
        f: 'json',
      });
      const ping = await fetchJson(`${cfg.url}/rest/ping.view?${subParams.toString()}`);
      report.checks.openSubsonicPing = {
        httpStatus: ping.status,
        subsonicStatus: ping.json?.['subsonic-response']?.status ?? null,
        serverVersion: ping.json?.['subsonic-response']?.serverVersion ?? null,
        type: ping.json?.['subsonic-response']?.type ?? null,
      };

      const genres = await fetchJson(`${cfg.url}/rest/getGenres.view?${subParams.toString()}`);
      const genreList = genres.json?.['subsonic-response']?.genres?.genre || [];
      const semicolonGenres = Array.isArray(genreList)
        ? genreList.filter((g) => typeof g?.value === 'string' && g.value.includes(';')).length
        : 0;
      report.checks.openSubsonicGenres = {
        httpStatus: genres.status,
        totalGenres: Array.isArray(genreList) ? genreList.length : 0,
        semicolonJoinedCount: semicolonGenres,
      };

      // Logout cleanup so we don't litter QA sessions
      await fetchJson(`${cfg.url}/api/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      report.checks.logoutCleanup = { ok: true };
    }
  } else {
    report.checks.login = { skipped: true, reason: 'RTUNES_QA_USER or RTUNES_QA_PASS not set' };
  }

  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }));
  process.exit(1);
});
