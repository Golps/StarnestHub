import {verifyGuard} from './guard.mjs';
import {join} from 'node:path';
import {mkdtemp, writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';

const base = process.cwd();
const beta = process.argv[2] === 'beta';
const rows = [];
const seen = new Set();
const describe = e => String(e.stack ?? e).replaceAll(base,'<lab>').slice(0,1300);

async function check(id,title,test,expectedBeta) {
  assert.ok(id && title && !seen.has(id), 'Missing or duplicate test ID: ' + id);
  seen.add(id);
  const expected = beta && expectedBeta;
  let status = 'pass', detail;
  try {
    await test();
    if (expected) {
      status = 'xpass';
      detail = 'Expected incompatibility disappeared; review the probe';
    }
  } catch (error) {
    if (expected && error.code === 'ERR_ASSERTION' && error.message === expected) {
      status = 'blocked';
      detail = expected;
    } else {
      status = 'fail';
      detail = describe(error);
    }
  }
  rows.push({id,title,status,detail});
}

for (const suite of ['portal','google-session','google-devices','pilot-checks','camera','stream','recorder','tls','pairing']) {
  const prior = rows.length;
  try {
    const {run} = await import('./' + suite + '.mjs');
    const root = await mkdtemp(join(base,suite+'-'));
    await run({root, plugin:join(base,'plugin'), starnest:join(base,'starnest'), beta, check});
    assert.ok(rows.length > prior, 'Suite registered no tests');
  } catch (e) {
    rows.push({id:suite+'.setup',title:'Initialize and complete '+suite,status:'fail',detail:describe(e)});
  }
}
await check('safety.io','Network and subprocess tripwires stayed clear',verifyGuard);
await writeFile('rows.json',JSON.stringify(rows),{flag:'wx'});
