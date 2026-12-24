import {randomBytes} from 'node:crypto';

export const sdmPlugin = 'homebridge-google-nest-sdm';
const redirect = 'https://www.google.com';
const scopes = ['sdm.service', 'pubsub'].map(name => 'https://www.googleapis.com/auth/' + name);
const lifetime = 15 * 60 * 1000;
const subscriptionPattern = /^projects\/([a-z][a-z0-9-]{4,28}[a-z0-9])\/subscriptions\/[A-Za-z][\w.\-~+%]{2,254}$/;
function reject(status, message) { throw Object.assign(new Error(message), {status}); }

export function hasExistingAccount(configs) {
  return configs.some(c => c.accounts?.length || c.googleAuth || c.access_token);
}
export function deviceAccessSetup({api, fetchGoogle = fetch, now = Date.now}) {
  const pending = new Map();
  let saving = false;
  function expire() {
    for (const [key, flow] of pending) if (flow.expires <= now()) pending.delete(key);
  }
  const cleanup = setInterval(expire, 60000);
  cleanup.unref();
  const configPath = '/config-editor/plugin/' + sdmPlugin;
  async function checkExisting(token) {
    const legacy = await api('/config-editor/plugin/homebridge-nest-accfactory', 'GET', undefined, token);
    if (!Array.isArray(legacy)) reject(502, 'Could not read the existing bridge configuration.');
    if (hasExistingAccount(legacy)) reject(409, 'This hub already has a Nest connection. Device Access setup is available on a separate installation.');
  }
  async function google(url, options, failure) {
    let response;
    try {
      response = await fetchGoogle(url, {...options, redirect:'error', signal:AbortSignal.timeout(8000)});
      if (response.ok) return await response.json();
    } catch { /* Keep Google responses and account-specific request details private. */ }
    reject(400, failure);
  }
  async function start(input, token, previous) {
    await checkExisting(token);
    let project = input;
    if (input.saved === true) {
      // Renewing access needs only Google's approval. The saved secret stays on the hub.
      const configs = await api(configPath, 'GET', undefined, token);
      project = Array.isArray(configs) && configs.length === 1 ? configs[0] : {};
    }
    const {clientId, clientSecret, projectId, subscriptionId} = project;
    if (typeof clientId !== 'string' || !/^[a-zA-Z0-9-]{1,180}\.apps\.googleusercontent\.com$/.test(clientId))
      reject(400, 'Enter the Web application OAuth client ID from Google Cloud.');
    if (typeof clientSecret !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(clientSecret))
      reject(400, 'Enter the OAuth client secret from Google Cloud.');
    if (typeof projectId !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(projectId))
      reject(400, 'Enter the Device Access project ID from the Device Access Console.');
    if (typeof subscriptionId !== 'string' || !subscriptionPattern.test(subscriptionId))
      reject(400, 'Enter the full pull subscription name from Google Cloud.');
    expire();
    pending.delete(previous);
    if (pending.size >= 16) reject(429, 'Too many open setup attempts. Try again in 15 minutes.');
    const key = randomBytes(32).toString('hex'), state = randomBytes(32).toString('hex');
    pending.set(key, {clientId, clientSecret, projectId, subscriptionId, state, expires:now()+lifetime});
    const url = new URL('https://nestservices.google.com/partnerconnections/' + projectId + '/auth');
    url.search = new URLSearchParams({client_id:clientId, redirect_uri:redirect, response_type:'code',
      scope:scopes.join(' '), access_type:'offline', prompt:'consent', state});
    return {key, url:url.href};
  }
  async function finish(input, key, token) {
    expire();
    const flow = pending.get(key);
    if (!flow) reject(400, 'This setup has expired. Start Google authorization again.');
    let url;
    try { url = new URL(input.returnUrl); } catch { reject(400, 'Paste the complete Google return address.'); }
    if (url.origin !== redirect || url.pathname !== '/' || url.username || url.password || url.hash ||
        url.searchParams.get('state') !== flow.state) reject(400, 'Use the return address from this setup attempt.');
    if (url.searchParams.has('error')) reject(400, 'Google access was declined. Start authorization again when ready.');
    const code = url.searchParams.get('code');
    if (!code || code.length > 4096) reject(400, 'The Google return address is missing its authorization code.');
    if (saving) reject(409, 'Another connection is being saved. Try again shortly.');
    saving = true;
    pending.delete(key);
    try {
      await checkExisting(token);
      const configs = await api(configPath, 'GET', undefined, token);
      if (!Array.isArray(configs) || configs.length > 1) reject(409, 'A single Device Access platform configuration is required.');
      const credentials = await google('https://oauth2.googleapis.com/token', {method:'POST',
        body:new URLSearchParams({client_id:flow.clientId, client_secret:flow.clientSecret,
          redirect_uri:redirect, grant_type:'authorization_code', code})},
        'Google could not exchange the code. Check the client secret and redirect URI, then start authorization again.');
      if (typeof credentials?.access_token !== 'string' || !credentials.access_token ||
          typeof credentials.refresh_token !== 'string' || !credentials.refresh_token) reject(400, 'Google did not grant offline access. Start authorization again and approve access.');
      const options = {headers:{Authorization:'Bearer ' + credentials.access_token}};
      const devices = await google('https://smartdevicemanagement.googleapis.com/v1/enterprises/' + flow.projectId + '/devices',
        options, 'Google could not list devices. Check the project, API and home permissions, then authorize again.');
      if (!Array.isArray(devices?.devices) || !devices.devices.length) reject(400, 'Google returned no devices. Select a supported home and device, then authorize again.');
      const sub = await google('https://pubsub.googleapis.com/v1/' + flow.subscriptionId.split('/').map(encodeURIComponent).join('/'),
        options, 'Could not read the event subscription. Check its name and Pub/Sub permissions, then authorize again.');
      if (sub?.name !== flow.subscriptionId || typeof sub.topic !== 'string' ||
          !/^projects\/[^/]+\/topics\/[^/]+$/.test(sub.topic) || sub.detached || sub.state === 'RESOURCE_ERROR' ||
          sub.pushConfig?.pushEndpoint || sub.bigqueryConfig || sub.cloudStorageConfig || sub.bigtableConfig)
        reject(400, 'Choose an active pull subscription for the Device Access event topic, then authorize again.');
      // Google stopped publishing to its legacy Device Access topics on November 30, 2026.
      if (sub.topic.startsWith('projects/sdm-prod/topics/enterprise-'))
        reject(400, 'This event topic is retired. Link your own Pub/Sub topic in Device Access, then authorize with its pull subscription.');
      const config = {...configs[0], platform:sdmPlugin, clientId:flow.clientId, clientSecret:flow.clientSecret,
        projectId:flow.projectId, subscriptionId:flow.subscriptionId, gcpProjectId:flow.subscriptionId.split('/')[1],
        refreshToken:credentials.refresh_token, vEncoder:configs[0]?.vEncoder || 'copy'};
      await api(configPath, 'POST', [config], token);
      return {devices:devices.devices.length};
    } finally { saving = false; }
  }
  return {start, finish};
}
