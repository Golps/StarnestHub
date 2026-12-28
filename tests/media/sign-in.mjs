// Reconnect through the installed camera plugin's own sign-in, with invented Google replies.
import assert from 'node:assert/strict';
process.env.STARNEST_ACCFACTORY_DIR = process.argv[2];
const {nestAccount} = await import('../../portal/nest-account.mjs');

const requests = [];
let refuse = false;
globalThis.fetch = async (url, options) => {
  const {host, pathname} = new URL(url);
  requests.push(host);
  assert.equal(options.redirect, 'error');
  if (pathname === '/v1/issuetoken') return Response.json(refuse ? {error:'invalid_grant'} : {token:'synthetic-access', expiresIn:3600});
  if (pathname === '/v1/issue_jwt') return Response.json({jwt:'synthetic-jwt'});
  throw Error('Unexpected request to ' + host);
};
let saved = [{platform:'NestAccfactory', accounts:[{name:'Home', type:'google', issueToken:'old', cookie:'old'}]}];
const hub = nestAccount({api:async (path, method, body) => {
  if (method === 'POST') saved = body;
  return structuredClone(saved);
}});
const signIn = {refreshToken:'synthetic-refresh', deviceId:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'};
refuse = true;
await assert.rejects(hub.renew(signIn), {status:400});
assert.equal(saved[0].accounts[0].type, 'google');
refuse = false;
assert.equal((await hub.renew(signIn)).ok, true);
assert.deepEqual(saved[0].accounts, [{name:'Home', type:'googlehome', ...signIn}]);
// This sign-in has to keep working after Google retires home.nest.com.
assert.deepEqual([...new Set(requests)], ['oauthaccountmanager.googleapis.com', 'nestauthproxyservice-pa.googleapis.com']);
console.log('Google Home sign-in works with the installed plugin.');
