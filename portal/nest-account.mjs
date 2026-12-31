import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';

const plugin = 'homebridge-nest-accfactory';
const configPath = '/config-editor/plugin/' + plugin;
const signInFields = ['issueToken', 'cookie', 'access_token', 'refreshToken', 'deviceId'];
function reject(status, message) { throw Object.assign(new Error(message), {status}); }

// Uses the camera plugin's own sign-in, so the check stays right when an update
// changes how the plugin talks to Google. It returns success, failed or timeout.
async function checkWithPlugin(account) {
  const root = process.env.STARNEST_ACCFACTORY_DIR || '/var/lib/homebridge/node_modules/' + plugin;
  const {default:session} = await import(pathToFileURL(root + '/dist/accounts/accountsession.js').href);
  return session.testConnection(account);
}

function websiteSession({issueToken, cookie}) {
  let url;
  try { url = new URL(issueToken); } catch { reject(400, 'Invalid Google request address.'); }
  if (url.origin !== 'https://accounts.google.com' || url.username || url.password ||
      typeof cookie !== 'string' || !/(?:^|;\s*)SIDCC=/.test(cookie)) reject(400, 'Invalid Google session details.');
  return {type:'google', issueToken, cookie};
}
function googleHome({refreshToken, deviceId}) {
  if (typeof refreshToken !== 'string' || !/^[\x21-\x7e]{1,8192}$/.test(refreshToken))
    reject(400, 'Paste the complete refresh token from the sign-in tool.');
  if (typeof deviceId !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(deviceId))
    reject(400, 'Paste the device ID that came with the refresh token.');
  return {type:'googlehome', refreshToken, deviceId};
}

// Renews the sign-in of a hub that connects to Nest through Accfactory.
export function nestAccount({api, check = checkWithPlugin}) {
  let saving = false;
  async function current(token, replacement) {
    const configs = await api(configPath, 'GET', undefined, token);
    if (!Array.isArray(configs)) reject(502, 'Could not read the existing bridge configuration.');
    // An unmigrated Nest account has no Google session to renew, but it can move to Google Home.
    const types = replacement === 'googlehome' ? ['google', 'googlehome', 'nest'] : ['google', 'googlehome'];
    const accounts = configs.flatMap(config => config.accounts || []).filter(account => types.includes(account.type));
    if (accounts.length !== 1) reject(409, 'This hub needs exactly one saved Google account to reconnect.');
    return {configs, account:accounts[0]};
  }
  async function renew(input, token) {
    if (!input || typeof input !== 'object') reject(400, 'Enter the sign-in details.');
    const signIn = input.refreshToken === undefined ? websiteSession(input) : googleHome(input);
    if (saving) reject(409, 'Another connection is being saved. Try again shortly.');
    saving = true;
    try {
      let {configs, account} = await current(token, signIn.type);
      if (signIn.type === 'googlehome') {
        let result;
        try {
          result = await check({...signIn, fieldTest:account.fieldTest === true, useHomeGraph:account.useHomeGraph === true});
        } catch { /* Keep sign-in details out of logs and replies. */ }
        if (result === 'failed') reject(400, 'Google did not accept this sign-in. Run the sign-in tool again and paste both new values. Your saved connection is unchanged.');
        if (result !== 'success') reject(503, 'Could not check this sign-in with Google. Try again shortly. Your saved connection is unchanged.');
        // The check takes a while. Keep any device choice that was saved in the meantime,
        // but never replace an account that is no longer the one this check was for.
        const before = account;
        ({configs, account} = await current(token, signIn.type));
        if (!isDeepStrictEqual(account, before))
          reject(409, 'The saved Google account changed during the check, so nothing was replaced. Try again.');
      }
      for (const field of signInFields) delete account[field];
      if (signIn.type === 'google') delete account.useHomeGraph;
      Object.assign(account, signIn);
      await api(configPath, 'POST', configs, token);
      return {ok:true, message:'Connection saved. Restart the bridge to apply it.'};
    } finally { saving = false; }
  }
  return {renew};
}
