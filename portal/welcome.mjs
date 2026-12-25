// http://starnest.local shows what to expect from the browser before it opens the
// portal. It has no API, cookies or certificate: anything sent here would be readable.
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {limitConnections} from './request-limits.mjs';
const page = await readFile(new URL('./public/welcome.html', import.meta.url), 'utf8');
export function serveWelcome({knownHost, port = 80, retry = 5000}) {
  const server = http.createServer((req, res) => {
    const name = (req.headers.host || '').replace(/:\d+$/, '');
    const target = 'https://' + (knownHost(name) ? name : 'starnest.local') + '/';
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    );
    if (!['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(405);
      return res.end();
    }
    // Anyone on the network can send this. Parsing it as a URL could throw and stop the portal.
    if (req.url.split('?')[0] !== '/') {
      res.writeHead(302, {Location: '/'});
      return res.end();
    }
    res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
    res.end(req.method === 'HEAD' ? undefined : page.replaceAll('{{portal}}', target));
  });
  limitConnections(server);
  server.requestTimeout = 10000;
  server.headersTimeout = 5000;
  server.keepAliveTimeout = 2000;
  const listen = () => server.listen(port, '0.0.0.0');
  // The first-start page holds this port until the installation is done. Another
  // program may own it for good, and the portal works without it.
  server.on('error', () => {
    setTimeout(listen, retry);
  });
  listen();
  return server;
}
