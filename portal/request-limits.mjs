// Bound unauthenticated work as well as authenticated playback on small hubs.
export function requestGuard({
  now = Date.now,
  maxPeers = 1024,
  maxActive = 48,
  perPeer = 12,
  burst = 90,
  perMinute = 180,
} = {}) {
  const peers = new Map();
  let active = 0;
  const guard = (req, res) => {
    const time = now(),
      key = req.socket.remoteAddress || 'unknown';
    for (const [id, p] of peers) if (!p.active && time - p.last > 60000) peers.delete(id);
    let p = peers.get(key);
    const reject = () => {
      res.setHeader('Retry-After', '10');
      throw Object.assign(Error('Too many requests. Try again shortly.'), {status: 429});
    };
    if (!p) {
      if (peers.size >= maxPeers) return reject();
      p = {active: 0, tokens: burst, last: time};
      peers.set(key, p);
    }
    p.tokens = Math.min(burst, p.tokens + (Math.max(0, time - p.last) * perMinute) / 60000);
    p.last = time;
    if (active >= maxActive || p.active >= perPeer || p.tokens < 1) return reject();
    p.tokens--;
    p.active++;
    active++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      p.active--;
      active--;
      res.off('finish', release);
      res.off('close', release);
    };
    res.once('finish', release);
    res.once('close', release);
  };

  // A page of clips needs far more requests than the allowance for strangers.
  // Give the token back once a request proves to be the owner's. The limits on
  // simultaneous requests still apply.
  guard.refund = req => {
    const p = peers.get(req.socket.remoteAddress || 'unknown');
    if (p) p.tokens = Math.min(burst, p.tokens + 1);
  };
  return guard;
}

export function limitConnections(server, {total = 64, perPeer = 16} = {}) {
  const peers = new Map();
  let count = 0;
  server.maxConnections = total;
  server.on('connection', socket => {
    const peer = socket.remoteAddress || 'unknown',
      n = peers.get(peer) || 0;
    if (count >= total || n >= perPeer) {
      socket.destroy();
      return;
    }
    count++;
    peers.set(peer, n + 1);
    socket.once('close', () => {
      count--;
      const remaining = peers.get(peer) - 1;
      if (remaining) peers.set(peer, remaining);
      else peers.delete(peer);
    });
  });
}
