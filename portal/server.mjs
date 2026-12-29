import https from 'node:https';
import {productPhotos} from './product-photos.mjs';
import {requestGuard, limitConnections} from './request-limits.mjs';
import {readBridgeToken} from './bridge-auth.mjs';
import {createVideoSecurity} from './video-security.mjs';
import {mediaRoute} from './media.mjs';
import {readJson} from '../runtime/media-common.mjs';
import {deviceInventory} from './devices.mjs';
import {deviceAccessSetup, hasExistingAccount, sdmPlugin} from './device-access.mjs';
import {pairingDetails} from './pairing.mjs';
import {photoSelection} from './photo-selection.mjs';
import {bridgeState, devicePhotos} from './accessories.mjs';
import {readRebuildable, writeState} from './state-file.mjs';
import {hubHealth, certificateDetails, updateProgress} from './hub-health.mjs';
import {sealBackup, validPassphrase} from './backup.mjs';
import {access, readFile, readdir, mkdir, rm, writeFile} from 'node:fs/promises';
import {pipeline} from 'node:stream/promises';
import {networkInterfaces} from 'node:os';
import {dirname, extname, join} from 'node:path';
import {serveWelcome} from './welcome.mjs';
import {randomBytes, createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const root = fileURLToPath(new URL('./public/', import.meta.url));
const contentTypes = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

// Only files that exist at startup are served, so a request can never name another path.
// They stay in memory, because an update replaces them while this version is still running.
// The welcome page belongs to http://starnest.local and is a template.
const publicFiles = new Map();
for (const name of await readdir(root, {recursive: true}))
  if (contentTypes[extname(name)] && name !== 'welcome.html') publicFiles.set(name, await readFile(root + name));
const upstream = 'http://127.0.0.1:8581/api';
const {version} = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'));
const tlsPaths = {
  tlsKey: process.env.STARNEST_TLS_KEY || '/etc/starnest/tls/key.pem',
  tlsCert: process.env.STARNEST_TLS_CERT || '/etc/starnest/tls/cert.pem',
};
const [tlsKey, tlsCert] = await Promise.all([readFile(tlsPaths.tlsKey), readFile(tlsPaths.tlsCert)]);
// Devices trust the authority behind the certificate. Hubs that keep their first certificate have none.
const trustedCert = await readFile(join(dirname(tlsPaths.tlsCert), 'authority.pem')).catch(error => {
  if (error.code === 'ENOENT') return tlsCert;
  throw error;
});
const certificate = certificateDetails(tlsCert, trustedCert);
const sessions = new Map(),
  attempts = new Map();
const guard = requestGuard();
function pruneSessions() {
  for (const [key, value] of sessions) if (value.expires <= Date.now()) sessions.delete(key);
  while (sessions.size >= 256) sessions.delete(sessions.keys().next().value);
}
const rememberedAge = 30 * 24 * 60 * 60;
const stateDir = process.env.STARNEST_STATE_DIR || '/var/lib/starnest-portal';
const getProductPhoto = productPhotos(join(stateDir, 'product-photos'));
const statePath = join(stateDir, 'sessions.json');
await mkdir(stateDir, {recursive: true, mode: 0o700});
for (const row of await readRebuildable(statePath, [])) {
  const [key, value] = Array.isArray(row) ? row : [];
  if (
    /^[a-f0-9]{64}$/.test(key) &&
    value?.remember &&
    typeof value.token === 'string' &&
    Number.isFinite(value.expires) &&
    value.expires > Date.now()
  ) {
    pruneSessions();
    sessions.set(key, value);
  }
}
let saveChain = Promise.resolve();
function saveSessions() {
  saveChain = saveChain
    .catch(() => {})
    .then(async () => {
      const data = JSON.stringify([...sessions].filter(([, v]) => v.remember && v.expires > Date.now()));
      await writeState(statePath, data);
    });
  return saveChain;
}
const sessionKey = id => createHash('sha256').update(id).digest('hex');
function isLocalPeer(req) {
  const peer = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  if (peer === '127.0.0.1' || peer === '::1') return true;
  const ipNumber = ip => ip.split('.').reduce((n, v) => (n * 256 + Number(v)) >>> 0, 0);
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(peer) || peer.split('.').some(n => Number(n) > 255)) return false;
  const p = ipNumber(peer);
  return Object.values(networkInterfaces())
    .flat()
    .some(
      i =>
        i.family === 'IPv4' && !i.internal && (p & ipNumber(i.netmask)) === (ipNumber(i.address) & ipNumber(i.netmask)),
    );
}

async function passwordFreeToken() {
  try {
    return (await api('/auth/noauth', 'POST', {})).access_token;
  } catch (e) {
    if (e.status === 401 || e.status === 403) return null;
    throw e;
  }
}
const videoSecurity = await createVideoSecurity({stateDir, api, bridgeToken: readBridgeToken});
const inventory = await deviceInventory({stateDir, api, fail});
const photoChoices = await photoSelection({stateDir, api, fail});
const allowed = new Set((process.env.STARNEST_HOSTS || 'starnest.local,localhost').split(','));
// The router may give the hub a new address, so its current ones are always accepted.
const knownHost = name =>
  allowed.has(name) ||
  Object.values(networkInterfaces())
    .flat()
    .some(i => i.address === name);
const plugin = 'homebridge-nest-accfactory';
const deviceAccess = deviceAccessSetup({api});
function fail(status, message) {
  throw Object.assign(new Error(message), {status});
}

async function api(path, method = 'GET', body, token, timeout = 20000) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(upstream + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  let data;
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok)
    fail(
      response.status,
      response.status === 401 ? 'Please sign in again.' : 'The bridge could not complete this request.',
    );
  return data;
}

async function session(req) {
  if (!isLocalPeer(req)) fail(403, 'This portal is available only on the home network.');
  const id = /\bsn-session=([a-f0-9]{64})\b/.exec(req.headers.cookie || '')?.[1];
  const key = id ? sessionKey(id) : null;
  const s = key ? sessions.get(key) : null;
  const ownerStatus = videoSecurity.status(req);
  if (!ownerStatus.locked) {
    try {
      return {token: await readBridgeToken(), owner: true, ...(s ? {id: key} : {})};
    } catch {
      if (!(s && s.expires > Date.now())) fail(503, 'The local bridge authorization is starting. Try again shortly.');
    }
  }
  if (!ownerStatus.passwordFallback) fail(401, 'Sign in with an approved passkey.');
  if (s && s.expires > Date.now()) return {...s, id: key};
  if (key && sessions.delete(key)) await saveSessions();
  if (Object.values(ownerStatus.providers).some(Boolean)) fail(401, 'Please sign in.');
  const token = await passwordFreeToken();
  if (token) return {token, anonymous: true};
  fail(401, 'Please sign in.');
}

function cookie(id, remember = false, clear = false) {
  return `sn-session=${id}; Path=/; HttpOnly; Secure; SameSite=Strict${clear ? '; Max-Age=0' : remember ? `; Max-Age=${rememberedAge}` : ''}`;
}

function rate(req) {
  const key = req.socket.remoteAddress;
  const now = Date.now();
  let a = attempts.get(key);
  if (!a || now - a.start > 600000) {
    for (const [k, v] of attempts) if (now - v.start > 600000) attempts.delete(k);
    if (!attempts.has(key) && attempts.size >= 1024) fail(429, 'Too many sign-in requests. Try again shortly.');
    a = {start: now, count: 0};
    attempts.set(key, a);
  }
  if (++a.count > 12) fail(429, 'Too many attempts. Try again in ten minutes.');
}

// Release information is requested only when the owner asks for it.
async function latestRelease() {
  try {
    const response = await fetch('https://api.github.com/repos/Golps/StarnestHub/releases/latest', {
      headers: {'User-Agent': 'Starnest', Accept: 'application/vnd.github+json'},
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    const tag = response.ok && (await response.json()).tag_name;
    if (/^\d+\.\d+\.\d+$/.test(tag)) return tag;
  } catch {
    /* Report one plain message for every kind of failure. */
  }
  fail(503, 'Could not check for a new release. Try again when the hub is online.');
}

// The portal cannot install anything. It leaves a request for starnest-update.path.
async function startUpdate() {
  if ((await updateProgress())?.state === 'working') return {started: true};
  const request = join(stateDir, 'update-requested');
  await writeFile(request, '', {mode: 0o600});
  for (let n = 0; n < 20; n++) {
    await new Promise(done => setTimeout(done, 250));
    try {
      await access(request);
    } catch {
      return {started: true};
    }
  }
  await rm(request, {force: true});
  fail(
    503,
    'The hub did not start the update. Run this on the hub instead: sudo python3 -I /opt/starnest/scripts/update.py',
  );
}
const newer = (a, b) => a.localeCompare(b, 'en', {numeric: true}) > 0;
async function sendBackup(req, res, token) {
  videoSecurity.requireOwner(req, true);
  const {passphrase} = await readJson(req);
  if (!validPassphrase(passphrase)) fail(400, 'Use a passphrase of at least 12 characters.');
  // Copying the bridge state can take a while on a memory card.
  req.setTimeout(180000);
  const response = await fetch(upstream + '/backup/download', {
    headers: {Authorization: 'Bearer ' + token},
    signal: AbortSignal.timeout(180000),
  });
  if (!response.ok || !response.body) fail(503, 'The bridge could not prepare a backup. Try again shortly.');
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': 'attachment; filename="starnest-' + new Date().toISOString().slice(0, 10) + '.backup"',
  });
  await pipeline(sealBackup({passphrase, version, stateDir, ...tlsPaths, archive: response.body}), res);
}

async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  );
  const json = (data, status = 200) => {
    res.writeHead(status, {'Content-Type': 'application/json'});
    res.end(JSON.stringify(data));
  };
  try {
    guard(req, res);
    if (!isLocalPeer(req)) fail(403, 'This portal is available only on the home network.');
    const host = req.headers.host || '';
    const hostname = host.replace(/:\d+$/, '');
    if (!knownHost(hostname)) fail(403, 'Unrecognized portal address.');
    const path = new URL(req.url, `https://${host}`).pathname;
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin !== `https://${host}`)
      fail(403, 'Open this request from the portal.');
    if (path.startsWith('/api/video-security/')) {
      const result = await videoSecurity.route(req, res, path, req.method === 'POST' ? await readJson(req) : undefined);
      return json(result);
    }
    if (path.startsWith('/api/media/')) {
      videoSecurity.requireOwner(req);
      guard.refund(req);
      if (await mediaRoute(req, res, path)) return;
      fail(404, 'Not found.');
    }
    if (path === '/api/bootstrap' && req.method === 'GET') {
      let setup = false;
      try {
        await api('/setup-wizard/get-setup-wizard-token');
        setup = true;
      } catch (e) {
        if (e.status !== 403) throw e;
      }
      const security = videoSecurity.status(req);
      return json({
        setup,
        passwordRequired:
          setup ||
          !security.passwordFallback ||
          Object.values(security.providers).some(Boolean) ||
          !(await passwordFreeToken()),
      });
    }
    // Everyone at home can see why the hub is busy, even while sign-in and the bridge are down.
    // The message can name files on the hub, so it stays behind sign-in.
    if (path === '/api/update-progress' && req.method === 'GET') {
      const progress = await updateProgress({running: version});
      if (progress) delete progress.message;
      return json(progress);
    }
    if ((path === '/api/login' || path === '/api/setup') && req.method === 'POST') {
      rate(req);
      if (path === '/api/login' && !videoSecurity.status(req).passwordFallback)
        fail(403, 'Sign in with an approved passkey.');
      const b = await readJson(req);
      if (
        typeof b.username !== 'string' ||
        typeof b.password !== 'string' ||
        !b.username.length ||
        !b.password.length ||
        b.username.length > 64 ||
        b.password.length > 512
      )
        fail(400, 'Enter a username and password.');
      if (path === '/api/setup') {
        // Like any new device, the hub belongs to the first person at home who sets it up.
        if (b.password.length < 8) fail(400, 'Choose a password with at least 8 characters.');
        try {
          await api('/setup-wizard/get-setup-wizard-token');
        } catch (e) {
          fail(
            e.status === 403 ? 403 : 503,
            e.status === 403
              ? 'This hub already has an owner. Reload the page to sign in.'
              : 'The bridge is still starting. Try again shortly.',
          );
        }
        await api('/setup-wizard/create-first-user', 'POST', {
          name: 'Starnest administrator',
          username: b.username,
          password: b.password,
          admin: true,
        });
      }
      let data;
      try {
        data = await api('/auth/login', 'POST', {username: b.username, password: b.password});
      } catch (e) {
        if (e.status !== 401 && e.status !== 403) throw e;
        fail(401, 'That username or password isn’t right.');
      }
      if (typeof data.access_token !== 'string') fail(502, 'Bridge login did not return a session.');
      const id = randomBytes(32).toString('hex');
      const remember = b.remember === true;
      let expires = Date.now() + (remember ? rememberedAge * 1000 : 1800000);
      try {
        const payload = JSON.parse(Buffer.from(data.access_token.split('.')[1], 'base64url'));
        if (Number.isFinite(payload.exp)) expires = Math.min(expires, payload.exp * 1000);
      } catch {}
      pruneSessions();
      sessions.set(sessionKey(id), {token: data.access_token, expires, remember});
      // A full or worn card must not keep the owner out. The session then lasts until a restart.
      if (remember) await saveSessions().catch(() => console.warn('Could not save the remembered sign-in.'));
      res.setHeader('Set-Cookie', cookie(id, remember));
      await videoSecurity.grantLogin(req, res, data.access_token);
      return json({ok: true});
    }
    if (path === '/api/logout' && req.method === 'POST') {
      const s = await session(req);
      if (s.id) {
        sessions.delete(s.id);
        await saveSessions();
      }
      res.setHeader('Set-Cookie', cookie('', false, true));
      videoSecurity.lock(req, res);
      return json({ok: true});
    }
    if (path.startsWith('/api/')) {
      const s = await session(req);
      if (path === '/api/settings' && req.method === 'GET') {
        const security = videoSecurity.status(req);
        const hasPasskeys = Object.values(security.providers).some(Boolean);
        return json({
          passwordRequired: hasPasskeys || !(await passwordFreeToken()),
          hasPasskeys,
          rememberDays: 30,
          ownerAuthenticated: !security.locked,
        });
      }
      if (!['GET', 'HEAD'].includes(req.method)) videoSecurity.requireOwner(req);
      if (path === '/api/photo-selection' && req.method === 'POST')
        return json(await photoChoices.save(await readJson(req), s.token));
      if (path === '/api/settings' && req.method === 'POST') {
        const b = await readJson(req);
        if (typeof b.passwordRequired !== 'boolean') fail(400, 'Choose an access setting.');
        if (!b.passwordRequired && Object.values(videoSecurity.status(req).providers).some(Boolean))
          fail(400, 'The dashboard requires sign-in while passkeys are enabled.');
        await api('/config-editor/ui', 'PUT', {key: 'auth', value: b.passwordRequired ? 'form' : 'none'}, s.token);
        const activeFree = !!(await passwordFreeToken());
        if (activeFree === b.passwordRequired) fail(503, 'The bridge has not applied the access setting yet.');
        if (b.passwordRequired) {
          sessions.clear();
          await saveSessions();
          res.setHeader('Set-Cookie', cookie('', false, true));
        }
        return json({ok: true, passwordRequired: b.passwordRequired});
      }
      if (path === '/api/hub' && req.method === 'GET')
        return json({version, certificate, update: await updateProgress({running: version})});
      if (path === '/api/updates' && req.method === 'GET') {
        videoSecurity.requireOwner(req);
        const latest = await latestRelease();
        return json({version, latest, available: newer(latest, version)});
      }
      if (path === '/api/updates' && req.method === 'POST') {
        videoSecurity.requireOwner(req, true);
        await readJson(req);
        return json(await startUpdate());
      }
      if (path === '/api/backup' && req.method === 'POST') return await sendBackup(req, res, s.token);
      if (path === '/api/status' && req.method === 'GET') {
        const [status, blocks, accessories, health] = await Promise.all([
          api('/status/homebridge', 'GET', undefined, s.token),
          api(`/config-editor/plugin/${plugin}`, 'GET', undefined, s.token),
          api('/server/cached-accessories', 'GET', undefined, s.token),
          hubHealth(),
        ]);
        const configs = Array.isArray(blocks) ? blocks : [];
        const legacy = hasExistingAccount(configs);
        const sdm = legacy ? [] : await api('/config-editor/plugin/' + sdmPlugin, 'GET', undefined, s.token);
        const provider = legacy ? 'existing' : sdm.some(c => c.refreshToken) ? 'sdm' : null;
        const cached = Array.isArray(accessories) ? accessories : [];
        const owner = !videoSecurity.status(req).locked;
        const devices = provider === 'sdm' ? photoChoices.list(cached, owner) : await inventory.list(cached, configs);
        // Never include a PIN or setup URI in the overview. A pairing API outage
        // must not make a healthy bridge appear to be offline.
        let isPaired = null;
        if (owner && bridgeState(status.status) === 'up') {
          try {
            const value = await api('/server/pairing', 'GET', undefined, s.token, 2500);
            const main = Array.isArray(value) ? (value.find(d => d?._main) ?? value[0]) : value;
            if (typeof main?.isPaired === 'boolean') isPaired = main.isPaired;
          } catch {
            /* The explicit owner action can retry later. */
          }
        }
        return json({
          bridge: bridgeState(status.status),
          provider,
          accountSaved: !!provider,
          accessories: devices,
          isPaired,
          health,
          certificateExpires: certificate.expires,
          previousTrustExpires: certificate.previousExpires,
        });
      }
      if (path === '/api/devices' && req.method === 'POST') {
        const b = await readJson(req);
        return json(await inventory.apply(b.selections, s.token));
      }
      if (path === '/api/pairing' && req.method === 'GET') {
        videoSecurity.requireOwner(req);
        return json(pairingDetails(await api('/server/pairing', 'GET', undefined, s.token)));
      }
      // Renews the session of a hub that still uses a Nest account through Accfactory.
      if (path === '/api/google' && req.method === 'POST') {
        const input = await readJson(req);
        const path = '/config-editor/plugin/' + plugin;
        const configs = await api(path, 'GET', undefined, s.token);
        const accounts = configs.flatMap(config => config.accounts || []).filter(account => account.type === 'google');
        if (accounts.length !== 1) fail(409, 'Use Device Access for a new connection.');
        let url;
        try {
          url = new URL(input.issueToken);
        } catch {
          fail(400, 'Invalid Google request address.');
        }
        if (
          url.origin !== 'https://accounts.google.com' ||
          url.username ||
          url.password ||
          typeof input.cookie !== 'string' ||
          !/(?:^|;\s*)SIDCC=/.test(input.cookie)
        )
          fail(400, 'Invalid Google session details.');
        Object.assign(accounts[0], {issueToken: input.issueToken, cookie: input.cookie});
        await api(path, 'POST', configs, s.token);
        return json({ok: true, message: 'Connection saved. Restart the bridge to apply it.'});
      }
      if (path.startsWith('/api/device-access/') && req.method === 'POST') {
        const key = /\b__Host-sn-google=([a-f0-9]{64})\b/.exec(req.headers.cookie || '')?.[1];
        const input = await readJson(req);
        if (!input || typeof input !== 'object') fail(400, 'Enter the project details.');
        if (path === '/api/device-access/start') {
          const flow = await deviceAccess.start(input, s.token, key);
          res.setHeader(
            'Set-Cookie',
            `__Host-sn-google=${flow.key}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=900`,
          );
          return json({url: flow.url});
        }
        if (path === '/api/device-access/finish') {
          // Three Google checks in a row can outlast the default connection timeout.
          req.setTimeout(60000);
          const result = await deviceAccess.finish(input, key, s.token);
          res.setHeader('Set-Cookie', '__Host-sn-google=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0');
          return json(result);
        }
      }
      if (path === '/api/restart' && req.method === 'POST') {
        await readJson(req);
        await api('/server/restart', 'PUT', {}, s.token);
        return json({ok: true});
      }
      fail(404, 'Not found.');
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') fail(405, 'Method not allowed.');
    // This is public. A phone needs the file before it can trust the hub.
    if (path === '/starnest-local.crt') {
      res.writeHead(200, {'Content-Type': 'application/x-x509-ca-cert'});
      return res.end(req.method === 'HEAD' ? undefined : trustedCert);
    }
    const device = path.startsWith('/devices/') ? path.slice(9) : '';
    if (devicePhotos.has(device)) {
      let image;
      try {
        image = await getProductPhoto(devicePhotos.get(device));
        res.setHeader('Cache-Control', 'private, max-age=86400');
      } catch {
        fail(503, 'Product photo unavailable.');
      }
      res.writeHead(200, {'Content-Type': 'image/svg+xml'});
      res.end(req.method === 'HEAD' ? undefined : image);
      return;
    }
    const file = path === '/' ? 'index.html' : path.slice(1);
    if (!publicFiles.has(file)) fail(404, 'Not found.');
    if (file.startsWith('fonts/')) res.setHeader('Cache-Control', 'private, max-age=86400');
    res.writeHead(200, {'Content-Type': contentTypes[extname(file)]});
    res.end(req.method === 'HEAD' ? undefined : publicFiles.get(file));
  } catch (e) {
    if (!res.headersSent)
      json(
        {error: e.status ? e.message : 'The bridge is temporarily unavailable. Try again shortly.'},
        e.status || 503,
      );
    else res.end();
  }
}
setInterval(() => {
  const now = Date.now();
  let changed = false;
  for (const [k, s] of sessions)
    if (s.expires < now) {
      sessions.delete(k);
      changed = true;
    }
  if (changed) saveSessions().catch(() => {});
  for (const [k, a] of attempts) if (now - a.start > 600000) attempts.delete(k);
}, 60000).unref();
const server = https.createServer({key: tlsKey, cert: tlsCert, minVersion: 'TLSv1.2'}, handler);
limitConnections(server);
server.requestTimeout = 30000;
server.headersTimeout = 10000;
server.keepAliveTimeout = 5000;
server.maxRequestsPerSocket = 100;
server.setTimeout(20000, socket => socket.destroy());
server.listen(Number(process.env.PORT || 443), '0.0.0.0', () => console.log('Starnest local portal started.'));
if (!process.env.PORT) serveWelcome({knownHost});
