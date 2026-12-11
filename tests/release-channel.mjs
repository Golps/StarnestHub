import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {generateKeyPairSync, sign, createHash} from 'node:crypto'
import {gzipSync} from 'node:zlib'
import {candidates, launcher, promoteIfNewer, reconcile, verify} from '../scripts/release-channel/verify.mjs'

const file = name => readFile(new URL('../' + name, import.meta.url))
const python = (await file('scripts/install.py')).toString()
const trusted = (await file('security/release-signing.pub')).toString()
const original = await file('release/starnest.tar.gz')
const version = JSON.parse(await file('release/release.json')).version
const assets = {gz: original, sig: await file('release/starnest.sig'), sha256: await file('release/starnest.sha256')}
const serve = data => async url => {
  const bytes = data[url.split('.').pop()]
  return bytes ? new Response(bytes) : new Response(null, {status: 404})
}

test('the production bundle, embedded verifier and checksum agree', async () => {
  const record = await verify(version, trusted, serve(assets))
  const script = await launcher(record, python, trusted)
  assert.ok(script.includes('Verified Starnest ' + version))
  const embedded = script.split("<<'STARNEST_INSTALLER'\n")[1].split('STARNEST_INSTALLER\n')[0]
  assert.ok(embedded.includes(trusted.trim()))
  assert.ok(embedded.includes('DIGEST = "' + record.digest + '"'))
  assert.ok(script.includes(createHash('sha256').update(embedded).digest('hex')))
})

test('reject malformed, absent, altered and relabeled signed assets', async () => {
  for (const patch of [{gz: null}, {sha256: '0'.repeat(64) + '  starnest.tar.gz'}, {sig: Buffer.alloc(64).toString('base64')},
    {sig: 'invalid'}, {sha256: assets.sha256.toString().replace('starnest.tar.gz', 'other.gz')}]) {
    await assert.rejects(verify(version, trusted, serve({...assets, ...patch})))
  }
  await assert.rejects(verify('9.8.7', trusted, serve(assets)), /manifest version/)
})

test('stable releases are deduplicated, paginated, and sorted numerically', async () => {
  const list = versions => versions.map(tag_name => ({tag_name}))
  const pages = [new Response(JSON.stringify([...list(['0.8.0','0.7.1','0.9.0-alpha']), {tag_name:'2.0.0',draft:true}]),
    {headers:{link:'<next>; rel="next"'}}), new Response(JSON.stringify([...list(['0.10.0','0.8.0']), {tag_name:'3.0.0',prerelease:true}]))]
  assert.deepEqual(await candidates('0.7.1', async () => pages.shift()), ['0.10.0','0.8.0'])
})

test('a signed next version promotes once; failures, replay and races preserve the last good selection', async () => {
  const {privateKey, publicKey} = generateKeyPairSync('ed25519')
  const key = publicKey.export({type:'spki',format:'pem'})
  const next = '9.8.7'
  const manifest = Buffer.from(JSON.stringify({version: next}))
  const header = Buffer.alloc(512)
  header.write('release.json')
  header.write(manifest.length.toString(8).padStart(11, '0'), 124)
  header[156] = 48
  header.fill(32, 148, 156)
  header.write(header.reduce((sum, n) => sum + n, 0).toString(8).padStart(6, '0') + '\0 ', 148)
  const gz = gzipSync(Buffer.concat([header, manifest, Buffer.alloc(1536 - manifest.length)]))
  const digest = createHash('sha256').update(gz).digest('hex')
  const fixture = {gz, sha256:digest + '  starnest.tar.gz\n', sig:sign(null, gz, privateKey).toString('base64')}
  let value = {version, digest:'0'.repeat(64)}
  const storage = {transaction: fn => fn({get:async()=>value,put:async(_,v)=>{value=v}})}
  const promote = record => promoteIfNewer(storage, record)
  const rejected = []
  const update = (list, inspect) => reconcile({current:value,list,inspect,promote,rejected:v=>rejected.push(v)})
  await update(async()=>['9.9.9'], v=>verify(v,key,serve(fixture)))
  assert.equal(value.version, version)
  await update(async()=>['9.9.9',next], v=>verify(v,key,serve(fixture)))
  assert.deepEqual(value,{version:next,digest})
  await promote({version, digest:'1'.repeat(64)})
  await promote({version:next, digest:'2'.repeat(64)})
  await assert.rejects(update(async()=>{throw Error('offline')},()=>{}))
  assert.deepEqual(value,{version:next,digest})
  assert.deepEqual(rejected,['9.9.9','9.9.9'])
  const script = await launcher(value, python.replace(trusted.trim(),key.trim()),key)
  assert.ok(script.includes('VERSION = "9.8.7"'))
  assert.ok(script.includes('DIGEST = "' + digest + '"'))
})

test('rate-limited discovery accepts only the official stable-tag redirect', async () => {
  const list = location => candidates('0.7.1', async url => url.endsWith('latest')
    ? new Response(null,{status:302, headers:{location}}) : new Response(null,{status:403}))
  assert.deepEqual(await list('/Golps/StarnestHub/releases/tag/1.2.3'), ['1.2.3'])
  await assert.rejects(list('https://example.org/releases/tag/1.2.3'))
  await assert.rejects(list('/Golps/StarnestHub/releases/tag/1.2.3-rc1'))
})
