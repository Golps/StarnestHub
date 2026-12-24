import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {certificateNotice, connectionProblem} from '../portal/public/hub.js';

const now = Date.now(), minute = 60000;
const problem = (condition, values={}) => connectionProblem({bridge:'up', accountSaved:true, provider:'sdm',
  health:{condition, since:now - 10*minute}, ...values}, now);

test('every condition the monitor can report is explained or deliberately quiet', () => {
  const source = readFileSync(new URL('../portal/hub-health.mjs', import.meta.url), 'utf8');
  const known = [...source.match(/new Set\(\[([^\]]+)/)[1].matchAll(/'([a-z-]+)'/g)].map(match => match[1]);
  const quiet = known.filter(condition => !problem(condition));
  assert.deepEqual(quiet, ['online', 'probe-unavailable', 'bridge-disabled', 'bridge-inactive',
    'bridge-unresponsive', 'bridge-status-unavailable']);
});

test('only problems the owner can fix offer an action', () => {
  assert.equal(problem('google-signin-needed').action, 'Reconnect Google');
  assert.equal(problem('google-access-denied').action, 'Check connection');
  for (const condition of ['no-route', 'dns-unavailable', 'google-devices-waiting']) assert.equal(problem(condition).action, undefined);
  assert.match(problem('google-signin-needed').text, /seven days/);
  assert.doesNotMatch(problem('google-signin-needed', {provider:'existing'}).text, /seven days/);
});

test('a brief retry, a stopped bridge or missing monitoring does not raise an alarm', () => {
  assert.equal(problem('google-devices-waiting', {health:{condition:'google-devices-waiting', since:now - minute}}), null);
  assert.equal(problem('google-signin-needed', {bridge:'down'}), null);
  assert.equal(problem('google-signin-needed', {accountSaved:false}), null);
  assert.equal(problem('online', {health:null}), null);
});

test('certificate expiry is announced a month ahead', () => {
  const day = 86400000;
  assert.equal(certificateNotice(now + 31*day, now), null);
  assert.match(certificateNotice(now + 20*day, now), /expires on/);
  assert.match(certificateNotice(now - day, now), /expired on/);
  assert.equal(certificateNotice(undefined, now), null);
});
