import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {certificateNotice, connectionProblem, trustSteps, updateView} from '../portal/public/hub.js';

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

test('the certificate is only mentioned when the owner has something to do', () => {
  const day = 86400000, notice = (expires, previous) => certificateNotice({certificateExpires:now + expires*day, previousTrustExpires:previous && now + previous*day}, now);
  assert.equal(notice(50), null);
  assert.match(notice(10), /renew its certificate, which expires on/);
  assert.match(notice(-1), /which expired on/);
  assert.equal(notice(300, 200), null);
  assert.match(notice(300, 20), /do it once more before/);
  assert.equal(notice(300, -1), null);
  assert.equal(certificateNotice({}, now), null);
});

test('the steps for the device in use are opened', () => {
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15';
  assert.equal(trustSteps({userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X)'}), 'trustPhone');
  assert.equal(trustSteps({userAgent:mac, maxTouchPoints:5}), 'trustPhone');
  assert.equal(trustSteps({userAgent:mac, maxTouchPoints:0}), 'trustMac');
  assert.equal(trustSteps({userAgent:'Mozilla/5.0 (Windows NT 10.0)'}), 'trustOther');
});

test('an update names its step and explains why the hub is quiet', () => {
  const view = (step, offline, version='1.3.0') => updateView({progress:step && {state:'working', step, version, elapsed:190}, offline});
  assert.equal(view().title, 'Starting the update');
  assert.equal(view('download', null, null).title, 'Starting the update');
  assert.deepEqual(['download', 'install', 'restart', 'restore'].map(step => view(step).step), [0, 1, 2, null]);
  assert.match(view('download').title, /^Downloading Starnest 1\.3\.0/);
  assert.match(view('install').title, /^Installing/);
  assert.match(view('install').hint, /3 min ago/);
  // Losing the portal while it installs means the restart began. Losing it during the download doesn't.
  assert.equal(view('install', 2000).step, 2);
  assert.equal(view('download', 2000).step, 0);
  assert.match(view('restart', 2000).text, /expected while it restarts/);
  assert.equal(view('restart', 2000).button, null);
  assert.equal(view('restart', 400000).button, 'Reload page');
});

test('every way an update can end is explained', () => {
  const end = (state, reason) => updateView({progress:{state, version:'1.3.0'}, reason});
  assert.equal(end('done').title, 'Starnest 1.3.0 is installed');
  assert.equal(end('failed', 'Free at least 1 GB on the hub before updating.').text, 'Free at least 1 GB on the hub before updating.');
  for (const state of ['done', 'failed', 'current', 'lost']) assert.equal(end(state).button, 'Continue');
});
