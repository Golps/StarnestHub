const repo = 'https://github.com/Golps/StarnestHub'
const api = 'https://api.github.com/repos/Golps/StarnestHub'
const stable = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/
const digestPattern = /^[a-f0-9]{64}$/
const text = new TextDecoder()
const encode = new TextEncoder()
const MiB = 1024 * 1024

export function compare(a, b) {
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
}

export async function candidates(current, request = fetch) {
  const versions = new Set()
  for (let page = 1; ; page++) {
    const response = await request(`${api}/releases?per_page=100&page=${page}`, {
      headers: {'User-Agent': 'Starnest-release-channel', Accept: 'application/vnd.github+json'},
      signal: AbortSignal.timeout(20000)
    })
    // Unauthenticated API limits are shared by edge egress IPs. GitHub also
    // publishes its latest stable release via a public, token-free redirect.
    if (response.status === 403 || response.status === 429) {
      const latest = await request(repo + '/releases/latest', {redirect: 'manual',
        headers: {'User-Agent': 'Starnest-release-channel'}, signal: AbortSignal.timeout(20000)})
      const location = new URL(latest.headers.get('location') || '/', repo)
      const prefix = repo + '/releases/tag/'
      const version = location.href.startsWith(prefix) ? location.href.slice(prefix.length) : ''
      if (latest.status < 300 || latest.status >= 400 || !stable.test(version)) {
        throw Error('Stable release redirect HTTP ' + latest.status)
      }
      if (compare(version, '0.7.1') >= 0 && (!current || compare(version, current) > 0)) versions.add(version)
      break
    }
    if (!response.ok) throw Error('GitHub release listing HTTP ' + response.status)
    const releases = await response.json()
    for (const {draft, prerelease, tag_name: version} of releases) {
      if (!draft && !prerelease && stable.test(version) && compare(version, '0.7.1') >= 0 &&
          (!current || compare(version, current) > 0)) versions.add(version)
    }
    if (!response.headers.get('link')?.includes('rel="next"')) break
  }
  return [...versions].sort((a, b) => compare(b, a))
}

async function download(url, limit, request) {
  const response = await request(url, {headers: {'User-Agent': 'Starnest-release-channel'},
    signal: AbortSignal.timeout(45000)})
  const size = Number(response.headers.get('content-length'))
  if (!response.ok) throw Error('Release asset HTTP ' + response.status)
  if (size > limit) throw Error('Release asset too large')
  // Fill a single buffer for known-length binary assets. Enforce the limit on
  // streamed bytes as well because chunked or encoded responses can omit a size.
  const exact = size > 0 && !response.headers.get('content-encoding') ? new Uint8Array(size) : null
  const reader = response.body.getReader()
  const chunks = []
  let count = 0
  try {
    for (;;) {
      const {done, value} = await reader.read()
      if (done) break
      count += value.length
      if (count > limit) throw Error('Release asset too large')
      if (exact) {
        if (count > exact.length) throw Error('Invalid release asset length')
        exact.set(value, count - value.length)
      } else chunks.push(value)
    }
  } finally {
    await reader.cancel()
  }
  if (exact) {
    if (count !== size) throw Error('Incomplete release asset')
    return exact
  }
  const data = new Uint8Array(count)
  let offset = 0
  for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length }
  return data
}

export async function sha256(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('')
}

// Read the regular root release.json from the signed archive without extracting files.
async function manifestVersion(bundle) {
  let compressedOffset = 0
  const compressed = new ReadableStream({
    pull(controller) {
      if (compressedOffset === bundle.length) return controller.close()
      const end = Math.min(compressedOffset + 65536, bundle.length)
      controller.enqueue(bundle.subarray(compressedOffset, end))
      compressedOffset = end
    }
  })
  const reader = compressed.pipeThrough(new DecompressionStream('gzip')).getReader()
  let chunk = new Uint8Array()
  let remaining = 512 * MiB
  async function take(size, keep) {
    if (!Number.isSafeInteger(size) || size > remaining) throw Error('Invalid archive size')
    remaining -= size
    const result = keep ? new Uint8Array(size) : null
    for (let offset = 0; offset < size;) {
      if (!chunk.length) {
        const next = await reader.read()
        if (next.done) throw Error('Truncated release archive')
        chunk = next.value
      }
      const length = Math.min(chunk.length, size - offset)
      if (keep) result.set(chunk.subarray(0, length), offset)
      chunk = chunk.subarray(length)
      offset += length
    }
    return result
  }
  try {
    let version
    for (;;) {
      const header = await take(512, true)
      if (header.every(byte => byte === 0)) return version
      const field = (start, end) => text.decode(header.subarray(start, end)).replace(/\0.*$/s, '')
      const octal = field(124, 136).trim()
      if (!/^[0-7]+$/.test(octal)) throw Error('Invalid tar member size')
      const size = parseInt(octal, 8)
      if (field(0, 100) === 'release.json' && !field(345, 500)) {
        if (version !== undefined || size > MiB || ![0, 48].includes(header[156])) throw Error('Invalid release manifest')
        version = JSON.parse(text.decode(await take(size, true))).version
        if (!stable.test(version)) throw Error('Invalid manifest version')
        await take((512 - size % 512) % 512, false)
      } else {
        await take(Math.ceil(size / 512) * 512, false)
      }
    }
  } finally { await reader.cancel() }
}

export async function verify(version, publicKey, request = fetch) {
  if (!stable.test(version)) throw Error('Invalid stable version')
  const base = `${repo}/releases/download/${version}/starnest`
  const [checksum, signature] = await Promise.all([
    download(base + '.sha256', 256, request), download(base + '.sig', 128, request)
  ])
  const match = /^([a-f0-9]{64})[ \t]+starnest\.tar\.gz\r?\n?$/.exec(text.decode(checksum))
  const sig = text.decode(signature).trim()
  if (!match || !/^[A-Za-z0-9+/]{86}==$/.test(sig)) throw Error('Invalid checksum or signature format')
  const bundle = await download(base + '.tar.gz', 64 * MiB, request)
  if (await sha256(bundle) !== match[1]) throw Error('Bundle checksum mismatch')
  const decode64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0))
  const der = publicKey.replace(/-----[^-]+-----|\s/g, '')
  const key = await crypto.subtle.importKey('spki', decode64(der), 'Ed25519', false, ['verify'])
  if (!await crypto.subtle.verify('Ed25519', key, decode64(sig), bundle)) throw Error('Invalid bundle signature')
  if (await manifestVersion(bundle) !== version) throw Error('Tag differs from signed manifest version')
  return {version, digest: match[1]}
}

// Substitute only validated constants in the trusted installer shipped with this Worker.
export async function launcher(record, python, publicKey) {
  if (!stable.test(record.version) || !digestPattern.test(record.digest) ||
      !python.includes('PUBLIC_KEY = b"""' + publicKey.trimEnd() + '\n"""') ||
      python.split('\n').includes('STARNEST_INSTALLER')) throw Error('Invalid installer template')
  function replace(source, pattern, line) {
    if ([...source.matchAll(pattern)].length !== 1) throw Error('Missing installer pin')
    return source.replace(pattern, line)
  }
  python = replace(python, /^VERSION = "[0-9.]+"$/gm, `VERSION = "${record.version}"`)
  python = replace(python, /^DIGEST = "[a-f0-9]{64}"$/gm, `DIGEST = "${record.digest}"`).trimEnd() + '\n'
  const digest = await sha256(encode.encode(python))
  return `#!/bin/sh
# Verified Starnest ${record.version}
set -eu
umask 077
work=$(mktemp -d)
trap 'rm -f -- "$work/install.py"; rmdir -- "$work"' EXIT
trap 'exit 1' HUP INT TERM
cat > "$work/install.py" <<'STARNEST_INSTALLER'
${python}STARNEST_INSTALLER
printf '%s  %s\\n' '${digest}' "$work/install.py" | sha256sum --check --status -
python3 -I "$work/install.py" "$@"
`
}

export async function promoteIfNewer(storage, candidate) {
  await storage.transaction(async tx => {
    const previous = await tx.get('verified')
    if (!previous || compare(candidate.version, previous.version) > 0) await tx.put('verified', candidate)
  })
}

export async function reconcile({current, list, inspect, promote, rejected}) {
  let lastFailure
  for (const version of await list(current?.version)) {
    let candidate
    try { candidate = await inspect(version) }
    catch (error) { lastFailure = error; rejected(version, error); continue }
    await promote(candidate)
    return
  }
  if (!current && lastFailure) throw lastFailure
}
