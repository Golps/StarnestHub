import assert from 'node:assert/strict';
import test from 'node:test';
import {nestAccount} from '../portal/nest-account.mjs';

const path = '/config-editor/plugin/homebridge-nest-accfactory';
const home = {refreshToken:'synthetic-refresh', deviceId:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'};
const website = {issueToken:'https://accounts.google.com/o/oauth2/iframerpc', cookie:'A=1; SIDCC=synthetic'};
const google = {name:'Home', type:'google', issueToken:'old', cookie:'old', custom:true};
const signedIn = {name:'Home', type:'googlehome', ...home, custom:true};

function fixture(accounts, check = () => 'success') {
  let stored = [{platform:'NestAccfactory', accounts, devices:[{serialNumber:'SYNTHETIC1', exclude:true}]}];
  const checked = [], saves = [];
  const hub = nestAccount({
    async api(where, method, body, token) {
      assert.equal(where, path);
      assert.equal(token, 'owner');
      if (method === 'POST') saves.push(stored = structuredClone(body));
      return structuredClone(stored);
    },
    async check(account) { checked.push(account); return check(stored); },
  });
  return {checked, saves, account:() => stored[0].accounts[0], stored:() => stored, renew:input => hub.renew(input, 'owner')};
}

test('Google Home sign-in replaces the website session after Google accepts it', async () => {
  for (const account of [google, {name:'Home', type:'nest', access_token:'old', custom:true}]) {
    const hub = fixture([account]);
    assert.equal((await hub.renew(home)).ok, true);
    assert.deepEqual(hub.checked, [{type:'googlehome', ...home, fieldTest:false, useHomeGraph:false}]);
    assert.deepEqual(hub.account(), signedIn);
    assert.deepEqual(hub.stored()[0].devices, [{serialNumber:'SYNTHETIC1', exclude:true}]);
  }
});

test('a rejected or unfinished check leaves the saved connection alone and reveals nothing', async () => {
  for (const [check, status] of [
    [() => 'failed', 400], [() => 'timeout', 503], [() => { throw Error('synthetic-refresh leaked'); }, 503],
  ]) {
    const hub = fixture([google], check);
    await assert.rejects(hub.renew(home), error => error.status === status &&
      /saved connection is unchanged/.test(error.message) && !error.message.includes('synthetic'));
    assert.equal(hub.saves.length, 0);
    // A failed attempt must not block the next one.
    assert.equal((await hub.renew(website)).ok, true);
  }
});

test('a choice saved during the check is kept, and a second attempt waits', async () => {
  let finish;
  const hub = fixture([google], stored => new Promise(resolve => {
    finish = () => { stored[0].devices.push({serialNumber:'SYNTHETIC2', exclude:true}); resolve('success'); };
  }));
  const pending = hub.renew(home);
  await assert.rejects(hub.renew(website), {status:409});
  await new Promise(setImmediate);
  finish();
  await pending;
  assert.equal(hub.stored()[0].devices.length, 2);
  assert.equal(hub.account().type, 'googlehome');
});

test('an account that changed during the check is never replaced', async () => {
  const other = {name:'Cabin', type:'google', issueToken:'other', cookie:'other'};
  const edits = {
    'another account': config => { config.accounts = [other]; },
    'another account of the same name': config => { config.accounts = [{...other, name:'Home'}]; },
    'a newer sign-in': config => { config.accounts[0].cookie = 'newer'; },
    'another sign-in type': config => { config.accounts = [{name:'Home', type:'googlehome', refreshToken:'other', deviceId:home.deviceId}]; },
    'the experimental API': config => { config.accounts[0].useHomeGraph = true; },
    'the test service': config => { config.accounts[0].fieldTest = true; },
    'a disabled account': config => { config.accounts[0].exclude = true; },
    'a removed account': config => { config.accounts = []; },
    'a second account': config => { config.accounts.push(other); },
  };
  for (const [name, edit] of Object.entries(edits)) {
    const hub = fixture([structuredClone(google)], stored => { edit(stored[0]); return 'success'; });
    const expected = structuredClone(hub.stored());
    edit(expected[0]);
    await assert.rejects(hub.renew(home), {status:409}, name);
    assert.equal(hub.saves.length, 0, name);
    assert.deepEqual(hub.stored(), expected, name);
  }
});

test('renewing keeps the Google Home route, and the website session can come back', async () => {
  const hub = fixture([{...signedIn, refreshToken:'old', useHomeGraph:true}]);
  await hub.renew(home);
  assert.equal(hub.checked[0].useHomeGraph, true);
  assert.deepEqual(hub.account(), {...signedIn, useHomeGraph:true});
  await hub.renew(website);
  assert.deepEqual(hub.account(), {name:'Home', type:'google', ...website, custom:true});
  assert.equal(hub.checked.length, 1);
});

test('incomplete details and unclear accounts are refused before Google is asked', async () => {
  for (const input of [
    null, {}, {...home, refreshToken:''}, {...home, refreshToken:'two words'}, {...home, deviceId:undefined},
    {...home, deviceId:'not-a-device'}, {...website, cookie:'A=1'}, {...website, issueToken:'https://example.com/'},
  ]) {
    const hub = fixture([google]);
    await assert.rejects(hub.renew(input), {status:400});
    assert.equal(hub.checked.length + hub.saves.length, 0);
  }
  for (const [accounts, input] of [[[], home], [[google, google], home], [[{type:'nest', access_token:'old'}], website]]) {
    const hub = fixture(accounts);
    await assert.rejects(hub.renew(input), {status:409});
    assert.equal(hub.checked.length + hub.saves.length, 0);
  }
});
