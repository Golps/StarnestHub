// Standalone loopback fixture for capture.py. Only the product catalog can use
// the network. The browser hits the real static portal, with synthetic hub data.
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import https from 'node:https';
import {join, extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {deviceAccessSetup, sdmPlugin} from '../../portal/device-access.mjs';
import {photoSelection} from '../../portal/photo-selection.mjs';
import {createVideoSecurity} from '../../portal/video-security.mjs';
import {pairingDetails} from '../../portal/pairing.mjs';
import {categories, validateSettings} from '../../runtime/media-common.mjs';
import {photos} from './photos.mjs';

const stateDir = process.argv[2];
if (!stateDir) throw Error('Temporary directory required');
const {images, devices} = await photos(process.env.STARNEST_PHOTOS || join(stateDir, 'photos'));
const accessories = devices.map((device, i) => ({
  ...device, id: String(i+1).repeat(64), homekitEnabled: true,
  capabilities: {
    motion: i !== 2, light: /floodlight/i.test(device.model), humidity: i === 2,
  },
  controls: i === 2 ? {humidity: false} :
    {motion: false, ...(/floodlight/i.test(device.model) ? {light: true} : {})},
}));
const cached = [{category:18, plugin:sdmPlugin, UUID:'fixture-uuid', displayName:'Front entry'}];
const preferences = await photoSelection({
  stateDir, fail(status, message) { throw Object.assign(Error(message), {status}); },
  api: async path => {
    if (path === '/server/cached-accessories') return cached;
    if (path === '/config-editor/plugin/' + sdmPlugin) return [{refreshToken:'synthetic'}];
    return [];
  },
});
const cameras = accessories.slice(0, 2);
const media = {
  categories, cameras, engine: {}, rtspHost: 'starnest.local', rtspPort: 8322,
  storage: {usedBytes: 0, clips: 0, freeBytes: 210e9, encryptedAtRest: true},
  settings: {
    recordingEnabled: true, rtspEnabled: false, autoOverwrite: true,
    maxStorageGB: 120, retentionDays: 7,
    cameras: cameras.map(({id}, i) => ({
      id, record: true, rtsp: false, mode: 'events', categories: i ? ['vehicle', 'person'] : ['person', 'doorbell'],
    })),
  },
};
const sdm = deviceAccessSetup({
  api: async (_path, method) => {
    if (method === 'POST') provider = 'sdm';
    return [];
  },
  fetchGoogle: async url => {
    switch (new URL(url).hostname) {
      case 'oauth2.googleapis.com': return Response.json({access_token:'synthetic', refresh_token:'synthetic'});
      case 'smartdevicemanagement.googleapis.com': return Response.json({devices});
      case 'pubsub.googleapis.com': return Response.json({
        name:'projects/example-project/subscriptions/example-events', topic:'projects/example-project/topics/example-nest',
      });
      default: throw Error('Unexpected external service');
    }
  },
});

const rpID = process.argv[3] === 'webkit' ? 'localhost' : 'starnest.local';
const owner = await createVideoSecurity({stateDir, rpID});
const certificateExpires = Date.now() + 800 * 86400000;
let scenario, provider, flowKey, setup, paired, bridge, initialized = false;
function choose(value) {
  scenario = value;
  setup = value === 'fresh' && !initialized;
  provider = value === 'existing' ? 'existing' : value === 'fresh' || value === 'connect' ? null : 'sdm';
  bridge = value === 'down' ? 'down' : 'up';
  paired = Boolean(provider);
}

async function api(req, res, path) {
  let raw = '';
  for await (const bytes of req) {
    raw += bytes;
    if (raw.length > 65536) throw Error('Oversized request');
  }
  const input = raw ? JSON.parse(raw) : {};
  if (path.startsWith('/api/video-security/')) return owner.route(req, res, path, input);
  switch (path) {
    case '/api/bootstrap':
      if (scenario !== 'fresh') owner.grant(req, res);
      return {setup, passwordRequired: true};
    case '/api/update-progress': return null;
    case '/api/setup':
      if (!setup) throw Error('Setup already completed');
      setup = false;
      initialized = true;
      owner.grant(req, res);
      return {ok:true};
  }
  if (owner.status(req).locked) throw Object.assign(Error('Please sign in.'), {status:401});
  switch (path) {
    case '/api/settings':
      return {passwordRequired:true, hasPasskeys:owner.status(req).providers.icloud, ownerAuthenticated:true};
    case '/api/status':
      return {
        bridge, provider, accountSaved:Boolean(provider), isPaired:paired, certificateExpires,
        health:{condition:scenario === 'expired' ? 'google-signin-needed' : 'online', since:Date.now() - 3600000},
        accessories:scenario === 'models' ? preferences.list(cached, true) :
          provider === 'sdm' ? devices.map(item => ({...item, managedByGoogle:true})) :
          provider === 'existing' ? accessories : [],
      };
    case '/api/hub': return {version:'1.1.0', certificate:{expires:certificateExpires, trustExpires:certificateExpires, fingerprint:'AA:'.repeat(31) + 'AA'}};
    case '/api/updates': if (req.method === 'POST') return {started:true};
      return {version:'1.1.0', latest:'1.2.0', available:true};
    case '/api/photo-selection': return preferences.save(input, 'synthetic');
    case '/api/logout':
      owner.lock(req, res);
      return {ok:true};
    case '/api/restart':
      bridge = 'up';
      return {ok:true};
    case '/api/google':
      if (input.refreshToken !== 'synthetic-refresh') throw Object.assign(Error('Google did not accept this sign-in.'), {status:400});
      return {ok:true};
    case '/api/pairing':
      return pairingDetails({pincode:'123-45-678', isPaired:paired});
    case '/api/device-access/start': {
      const flow = await sdm.start(input, 'synthetic', flowKey);
      flowKey = flow.key;
      return {url:flow.url};
    }
    case '/api/device-access/finish': return sdm.finish(input, flowKey, 'synthetic');
    case '/api/media/status': return media;
    case '/api/media/settings':
      media.settings = validateSettings(input);
      return media;
    case '/api/media/clips': return {clips:[],nextCursor:null};
    default: throw Error('Unimplemented fixture route ' + path);
  }
}

const key = join(stateDir, 'key.pem');
const cert = join(stateDir, 'cert.pem');
execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
  '-subj','/CN=' + rpID,'-addext','subjectAltName=DNS:' + rpID,
  '-keyout',key,'-out',cert], {stdio:'ignore'});
const root = fileURLToPath(new URL('../../portal/public/', import.meta.url));
const mime = {
  '.js':'text/javascript', '.css':'text/css', '.svg':'image/svg+xml', '.html':'text/html',
  '.ico':'image/x-icon', '.png':'image/png', '.woff2':'font/woff2',
};
const server = https.createServer({key:await readFile(key),cert:await readFile(cert)}, async (req,res) => {
  const send = (status, type, data) => {
    res.writeHead(status, {'Content-Type':type, 'Cache-Control':'no-store',
      'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"});
    res.end(data);
  };
  try {
    const origin = 'https://' + rpID + ':' + server.address().port;
    if ('https://' + req.headers.host !== origin || (req.method !== 'GET' && req.headers.origin !== origin))
      return send(403, 'text/plain', 'Fixture requests only');
    const {pathname:path, searchParams} = new URL(req.url,origin);
    if (path.startsWith('/api/')) return send(200,'application/json',JSON.stringify(await api(req,res,path)));
    if (images.has(path)) return send(200, 'image/svg+xml', images.get(path));
    const file = path === '/' ? 'index.html' : path.slice(1);
    if (path === '/') choose(searchParams.get('case'));
    const type = mime[extname(file)];
    if (!type || !/^[a-zA-Z0-9_./-]+$/.test(file) || file.includes('..')) return send(404,'text/plain','Unknown asset');
    send(200,type,await readFile(join(root,file)));
  } catch (error) {
    if (!error.status) console.error(error.message);
    send(error.status || 500,'application/json',JSON.stringify({error:error.message}));
  }
});
server.listen(0,'127.0.0.1',() => console.log('https://' + rpID + ':' + server.address().port));
