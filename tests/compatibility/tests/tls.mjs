// Real TLS over a pair of in-memory streams. No DNS, listening port, or MediaMTX.
// A synthetic RTSP OPTIONS request proves that application bytes cross the TLS channel.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {duplexPair} from 'node:stream';
import {connect, createSecureContext, TLSSocket} from 'node:tls';
import {pathToFileURL} from 'node:url';

async function handshake({key, cert, servername, ca}) {
  const context = createSecureContext({key, cert});
  const [left, right] = duplexPair();
  const server = new TLSSocket(left, {isServer: true, secureContext: context});
  let client, deadline;
  try {
    return await new Promise((resolve, reject) => {
      deadline = setTimeout(() => reject(Error('In-memory TLS handshake timed out')), 4000);
      server.on('error', reject);
      client = connect({socket: right, servername, ca, rejectUnauthorized: true});
      client.on('error', reject);
      const request = 'OPTIONS * RTSP/1.0\r\nCSeq: 1\r\n\r\n';
      let received = '';
      server.on('data', chunk => {
        received += chunk.toString('ascii');
        if (received.length >= request.length) {
          if (received !== request || !client.authorized) return reject(Error('Unverified TLS payload'));
          resolve(client.getPeerCertificate().fingerprint256);
        }
      });
      client.once('secureConnect', () => client.write(request));
    });
  } finally {
    clearTimeout(deadline);
    client?.destroy();
    server.destroy();
    left.destroy();
    right.destroy();
  }
}

export async function run({root, starnest, check}) {
  const {MediaEngine, mtxConfig, defaults} = await import(pathToFileURL(join(starnest, 'runtime/media-engine.mjs')));
  const installer = await readFile(join(starnest, 'scripts/install-streaming-tls.sh'), 'utf8');

  async function probe(id, title, test) {
    await check(id, title, async () => {
      const tmp = await mkdtemp(join(root, 'tls-'));
      try {
        const tlsKey = join(tmp, 'key.pem'), tlsCert = join(tmp, 'cert.pem');
        const options = {tlsKey, tlsCert, test: true, stateDir: tmp, runDir: tmp, recordingsDir: tmp};
        const engine = new MediaEngine(options);
        const status = await engine.status();
        assert.equal(status.rtspScheme, 'rtsps');
        assert.equal(status.rtspHost, 'starnest.local');
        const camera = {id: 'c'.repeat(64)};
        const config = mtxConfig({
          ...options, port: engine.port, bufferRoot: engine.bufferRoot, cameras: [camera],
          credentials: {username: 'test', password: 'unused'},
          settings: {...defaults, rtspEnabled: true, cameras: [{...camera, rtsp: true}]},
        });
        assert.equal(config.rtspsAddress, '0.0.0.0:' + status.rtspPort);
        assert.equal(config.rtspServerKey, tlsKey);
        assert.equal(config.rtspServerCert, tlsCert);
        // Check the installer's literal recipe for drift. Never execute it or parse command arguments from it.
        const flags = 'req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -sha256 -nodes -days 3650';
        const subject = '/CN=starnest.local', san = 'subjectAltName=DNS:starnest.local';
        assert.ok(installer.includes("openssl " + flags + " -subj '" + subject + "' -addext '" + san + "'"),
          'Streaming certificate recipe changed');
        execFileSync('openssl', [
          ...flags.split(' '), '-subj', subject, '-addext', san,
          '-keyout', config.rtspServerKey, '-out', config.rtspServerCert,
        ], {cwd: tmp, stdio: 'pipe', timeout: 5000});
        const {pem, fingerprint} = await engine.certificate();
        const key = await readFile(config.rtspServerKey), cert = await readFile(config.rtspServerCert);
        await test({key, cert, servername: status.rtspHost, ca: pem}, fingerprint);
      } finally {
        await rm(tmp, {recursive: true, force: true});
      }
    });
  }

  await probe('tls.trusted', 'In-memory RTSPS TLS accepts the advertised host and explicit streaming certificate',
    async (options, fingerprint) => assert.equal(await handshake(options), fingerprint));
  await probe('tls.hostname', 'In-memory TLS rejects a trusted certificate for the wrong host',
    options => assert.rejects(handshake({...options, servername: 'different.invalid'}), {code: 'ERR_TLS_CERT_ALTNAME_INVALID'}));
  await probe('tls.untrusted', 'In-memory TLS rejects an untrusted streaming certificate',
    options => assert.rejects(handshake({...options, ca: []}), {code: 'DEPTH_ZERO_SELF_SIGNED_CERT'}));
}
