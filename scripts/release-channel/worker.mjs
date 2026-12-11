import {DurableObject} from 'cloudflare:workers'
import python from './install.txt'
import key from './key.txt'
import {candidates, launcher, promoteIfNewer, reconcile, verify} from './verify.mjs'

export class Channel extends DurableObject {
  async read() {
    return this.ctx.storage.get('verified')
  }
  async promote(candidate) {
    await promoteIfNewer(this.ctx.storage, candidate)
  }
}

async function refresh(pointer, current) {
  await reconcile({
    current, list: candidates,
    inspect: version => verify(version, key),
    rejected: (version, error) => console.error('Release skipped', version, error.message),
    promote: async candidate => {
      await launcher(candidate, python, key)
      await pointer.promote(candidate)
    }
  })
}

function channel(env) {
  return env.CHANNEL.get(env.CHANNEL.idFromName('stable'))
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== '/pi') return new Response(null, {status: 404})
    if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, {status: 405})
    try {
      const pointer = channel(env)
      let record = await pointer.read()
      if (!record) {
        await refresh(pointer, null)
        record = await pointer.read()
      }
      if (!record) throw Error('No verified release yet')
      const script = await launcher(record, python, key)
      return new Response(request.method === 'HEAD' ? null : script, {headers: {
        'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff'
      }})
    } catch (error) {
      console.error('Installer unavailable', error.message)
      const message = /^(GitHub release listing HTTP \d{3}|Stable release redirect HTTP \d{3}|Release asset HTTP \d{3}|Invalid [a-zA-Z ]+|Bundle checksum mismatch|Tag differs from signed manifest version|No verified release yet)$/.test(error.message)
        ? error.message : 'Check release channel logs'
      return new Response('Verified installer temporarily unavailable. ' + message, {status: 503, headers: {'cache-control': 'no-store'}})
    }
  },
  async scheduled(event, env) {
    const pointer = channel(env)
    await refresh(pointer, await pointer.read())
  }
}
