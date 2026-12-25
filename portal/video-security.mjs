import {consumeRecoveryCode} from './recovery.mjs';
import {randomBytes, createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {writeState} from './state-file.mjs';
import {join} from 'node:path';
import {isIP} from 'node:net';
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from './vendor/webauthn.mjs';
const providers = ['icloud', 'google', 'security-key'];
const digest = value => createHash('sha256').update(value).digest('hex');
// Ownership lasts while someone is using the portal. Security changes still need
// a sign-in from the last five minutes, which activity never extends.
const lifetime = 15 * 60 * 1000,
  longest = 8 * 60 * 60 * 1000,
  freshness = 5 * 60 * 1000;
const fail = (status, message) => {
  throw Object.assign(Error(message), {status});
};

export async function createVideoSecurity({
  stateDir,
  api,
  bridgeToken,
  now = Date.now,
  rpID = process.env.STARNEST_PASSKEY_RPID || 'starnest.local',
  originScheme = 'https',
}) {
  if (originScheme !== 'https' && !(originScheme === 'http' && rpID === 'localhost'))
    throw Error('Passkeys require HTTPS.');
  const file = join(stateDir, 'video-security.json');
  let state = {
    version: 1,
    passwordFallback: true,
    userId: randomBytes(32).toString('base64url'),
    providers: Object.fromEntries(providers.map(p => [p, false])),
    credentials: [],
  };
  try {
    const saved = JSON.parse(await readFile(file, 'utf8'));
    if (
      saved.version !== 1 ||
      typeof saved.userId !== 'string' ||
      !Array.isArray(saved.credentials) ||
      !providers.every(p => typeof saved.providers?.[p] === 'boolean')
    )
      throw Error('Invalid recording security state');
    state = {passwordFallback: true, ...saved};
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const sessions = new Map(),
    challenges = new Map(),
    attempts = new Map();
  let saves = Promise.resolve();
  async function save() {
    const data = JSON.stringify(state, null, 2) + '\n';
    saves = saves.catch(() => {}).then(() => writeState(file, data));
    return saves;
  }

  function clean() {
    for (const [key, value] of sessions) if (value.expires <= now()) sessions.delete(key);
    for (const [key, value] of challenges) if (value.expires <= now()) challenges.delete(key);
    for (const [key, value] of attempts) if (value.until <= now()) attempts.delete(key);
  }

  function owner(req) {
    clean();
    const raw = /\b__Host-sn-video=([a-f0-9]{64})\b/.exec(req.headers.cookie || '')?.[1];
    if (!raw) return null;
    const key = digest(raw),
      value = sessions.get(key);
    if (!value) return null;
    if (value.provider && !state.providers[value.provider]) {
      sessions.delete(key);
      return null;
    }
    return {...value, key};
  }

  function requireOwner(req, fresh = false) {
    const value = owner(req);
    if (!value) fail(423, 'Sign in as the owner to continue.');
    if (fresh && now() - value.created > freshness) fail(423, 'Sign in again before changing security settings.');
    return value;
  }
  const unfinished = () => state.passkeyFirst === true && !state.credentials.length;
  function extend(req) {
    const {key, ...value} = requireOwner(req);
    if (!unfinished())
      sessions.set(key, {
        ...value,
        expires: Math.max(value.expires, Math.min(now() + lifetime, value.created + longest)),
      });
    return status(req);
  }

  function setCookie(res, value) {
    const current = res.getHeader('Set-Cookie');
    res.setHeader('Set-Cookie', [...(Array.isArray(current) ? current : current ? [current] : []), value]);
  }

  function grant(req, res, provider) {
    clean();
    if (sessions.size >= 128) sessions.delete(sessions.keys().next().value);
    const raw = randomBytes(32).toString('hex');
    const value = {created: now(), expires: now() + lifetime, provider};
    sessions.set(digest(raw), value);
    req.headers.cookie =
      (req.headers.cookie || '').replace(/(?:^|;\s*)__Host-sn-video=[^;]*/g, '') + '; __Host-sn-video=' + raw;
    setCookie(res, '__Host-sn-video=' + raw + '; Path=/; HttpOnly; Secure; SameSite=Strict');
    return value;
  }

  function lock(req, res) {
    const value = owner(req);
    if (value) sessions.delete(value.key);
    setCookie(res, '__Host-sn-video=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0');
  }

  function limit(req) {
    clean();
    const key = req.socket.remoteAddress || 'unknown';
    let value = attempts.get(key);
    if (!value) {
      if (attempts.size >= 1024) fail(429, 'Try again later.');
      value = {count: 0, until: now() + 600000};
      attempts.set(key, value);
    }
    if (++value.count > 12) fail(429, 'Too many unlock attempts. Try again in ten minutes.');
  }

  function origin(req) {
    const host = req.headers.host || '';
    const hostname = host.replace(/:\d+$/, '');
    if (isIP(hostname) || hostname !== rpID) fail(400, 'Open the trusted HTTPS address ' + rpID + ' to use passkeys.');
    return originScheme + '://' + host;
  }

  function challenge(req, options, kind, extra = {}) {
    clean();
    if (challenges.size >= 128) fail(429, 'Too many pending requests. Try again shortly.');
    const id = randomBytes(32).toString('base64url');
    challenges.set(id, {
      challenge: options.challenge,
      kind,
      origin: origin(req),
      peer: req.socket.remoteAddress,
      expires: now() + 180000,
      ...extra,
    });
    return {challengeId: id, options};
  }

  function consume(req, id, kind) {
    const value = challenges.get(id);
    challenges.delete(id);
    if (
      !value ||
      value.kind !== kind ||
      value.expires <= now() ||
      value.origin !== origin(req) ||
      value.peer !== req.socket.remoteAddress
    )
      fail(403, 'Passkey request expired or was already used. Try again.');
    return value;
  }

  function status(req) {
    const value = owner(req);
    const result = {
      locked: !value,
      expiresAt: value?.expires || 0,
      rpID,
      passkeyAddress: 'https://' + rpID,
      providers: Object.fromEntries(
        providers.map(p => [p, state.providers[p] && state.credentials.some(c => c.provider === p)]),
      ),
      encryptionAtRest: null,
      passwordFallback: state.passwordFallback,
      passkeyFirst: state.passkeyFirst === true,
      unlockMethod: value?.provider || 'administrator',
    };
    if (value)
      result.credentials = state.credentials.map(c => ({
        id: c.key,
        provider: c.provider,
        label: c.label,
        created: c.created,
      }));
    return result;
  }

  async function verifyAdministrator(req, data) {
    limit(req);
    if (
      typeof data.username !== 'string' ||
      typeof data.password !== 'string' ||
      !data.username.length ||
      !data.password.length ||
      data.username.length > 64 ||
      data.password.length > 512
    )
      fail(400, 'Enter your local administrator credentials.');
    let result;
    try {
      result = await api('/auth/login', 'POST', {
        username: data.username,
        password: data.password,
        ...(typeof data.otp === 'string' && data.otp ? {otp: data.otp} : {}),
      });
    } catch {
      fail(403, 'The local administrator credentials were not accepted.');
    }
    let claims;
    try {
      claims = JSON.parse(Buffer.from(result.access_token.split('.')[1], 'base64url'));
    } catch {
      fail(403, 'Administrator verification failed.');
    }
    if (
      claims.admin !== true ||
      claims.service !== undefined ||
      claims.username !== data.username ||
      !Number.isFinite(claims.exp) ||
      claims.exp * 1000 <= now()
    )
      fail(403, 'An administrator login is required.');
  }

  async function login(req, res, data) {
    if (!state.passwordFallback) fail(403, 'Use an enrolled passkey to sign in.');
    await verifyAdministrator(req, data);
    if (!state.passwordFallback) fail(403, 'Use an enrolled passkey to sign in.');
    state.passwordVerified = true;
    grant(req, res);
    return status(req);
  }

  async function resetPassword(password) {
    const token = await bridgeToken(),
      users = await api('/users', 'GET', undefined, token),
      user = users.find(u => u.admin);
    if (!user) fail(409, 'The bridge has no administrator account.');
    await api('/users/' + user.id, 'PATCH', {name: user.name, username: user.username, admin: true, password}, token);
    return user.username;
  }

  async function route(req, res, path, data) {
    const endpoint = path.slice('/api/video-security'.length);
    if (endpoint === '/status' && req.method === 'GET') return status(req);
    if (endpoint === '/unlock' && req.method === 'POST') return login(req, res, data);
    if (endpoint === '/recover' && req.method === 'POST') {
      limit(req);
      if (state.passwordFallback) {
        if (typeof data.password !== 'string' || data.password.length < 8 || data.password.length > 512)
          fail(400, 'Choose a new password with at least 8 characters.');
      } else origin(req);
      if (!(await consumeRecoveryCode(stateDir, data.code, now()))) fail(403, 'Recovery code is invalid or expired.');
      const username = state.passwordFallback ? await resetPassword(data.password) : undefined;
      grant(req, res);
      return {...status(req), username};
    }
    if (endpoint === '/extend' && req.method === 'POST') return extend(req);
    if (endpoint === '/lock' && req.method === 'POST') {
      lock(req, res);
      return {locked: true};
    }
    if (endpoint === '/register/options' && req.method === 'POST') {
      const session = requireOwner(req, true);
      origin(req);
      if (!providers.includes(data.provider)) fail(400, 'Choose a supported sign-in option.');
      if (state.credentials.length >= 12) fail(400, 'Remove an unused passkey before adding another.');
      const options = await generateRegistrationOptions({
        rpName: 'Starnest',
        rpID,
        userName: 'Starnest owner',
        userDisplayName: 'Starnest owner',
        userID: new Uint8Array(Buffer.from(state.userId, 'base64url')),
        attestationType: 'none',
        supportedAlgorithmIDs: [-7, -257],
        excludeCredentials: state.credentials.map(c => ({id: c.id, transports: c.transports})),
        authenticatorSelection: {
          residentKey: 'required',
          userVerification: 'required',
          authenticatorAttachment: data.provider === 'security-key' ? 'cross-platform' : 'platform',
        },
      });
      return challenge(req, options, 'register', {owner: session.key, provider: data.provider});
    }
    if (endpoint === '/register/verify' && req.method === 'POST') {
      const session = requireOwner(req, true),
        pending = consume(req, data.challengeId, 'register');
      if (pending.owner !== session.key) fail(403, 'Unlock with the same owner session.');
      let result;
      try {
        result = await verifyRegistrationResponse({
          response: data.response,
          expectedChallenge: pending.challenge,
          expectedOrigin: pending.origin,
          expectedRPID: rpID,
          requireUserVerification: true,
          supportedAlgorithmIDs: [-7, -257],
        });
      } catch {
        fail(403, 'Passkey registration could not be verified.');
      }
      if (!result.verified || !result.registrationInfo?.userVerified)
        fail(403, 'Passkey registration was not verified.');
      requireOwner(req, true);
      const info = result.registrationInfo,
        credential = info.credential;
      if (state.credentials.some(c => c.id === credential.id)) fail(409, 'This passkey is already registered.');
      state.credentials.push({
        key: randomBytes(16).toString('hex'),
        provider: pending.provider,
        label:
          pending.provider === 'icloud'
            ? 'iCloud passkey'
            : pending.provider === 'google'
              ? 'Google passkey'
              : 'Security key',
        id: credential.id,
        publicKey: Buffer.from(credential.publicKey).toString('base64url'),
        counter: credential.counter,
        transports: credential.transports,
        created: now(),
      });
      state.providers[pending.provider] = true;
      await save();
      return status(req);
    }
    if (endpoint === '/authenticate/options' && req.method === 'POST') {
      limit(req);
      origin(req);
      if (!providers.includes(data.provider) || !state.providers[data.provider])
        fail(403, 'This sign-in option has not been enabled.');
      const credentials = state.credentials.filter(c => c.provider === data.provider);
      if (!credentials.length) fail(403, 'No passkey is enrolled for this option.');
      const options = await generateAuthenticationOptions({
        rpID,
        userVerification: 'required',
        allowCredentials: credentials.map(c => ({id: c.id, transports: c.transports})),
      });
      return challenge(req, options, 'authenticate', {provider: data.provider});
    }
    if (endpoint === '/authenticate/verify' && req.method === 'POST') {
      const pending = consume(req, data.challengeId, 'authenticate'),
        credential = state.credentials.find(c => c.id === data.response?.id && c.provider === pending.provider);
      if (!credential || !state.providers[pending.provider]) fail(403, 'This passkey is unavailable.');
      let result;
      try {
        result = await verifyAuthenticationResponse({
          response: data.response,
          expectedChallenge: pending.challenge,
          expectedOrigin: pending.origin,
          expectedRPID: rpID,
          requireUserVerification: true,
          credential: {
            id: credential.id,
            publicKey: new Uint8Array(Buffer.from(credential.publicKey, 'base64url')),
            counter: credential.counter,
            transports: credential.transports,
          },
        });
      } catch {
        fail(403, 'The passkey could not be verified.');
      }
      if (
        !result.verified ||
        !result.authenticationInfo.userVerified ||
        !state.providers[pending.provider] ||
        !state.credentials.includes(credential)
      )
        fail(403, 'The passkey was not accepted.');
      credential.counter = result.authenticationInfo.newCounter;
      await save();
      grant(req, res, pending.provider);
      return status(req);
    }
    if (endpoint === '/password-fallback' && req.method === 'POST') {
      const session = requireOwner(req, true);
      if (typeof data.enabled !== 'boolean') fail(400, 'Choose a valid fallback setting.');
      if (!data.enabled && (!session.provider || !state.credentials.some(c => state.providers[c.provider])))
        fail(400, 'Unlock using an enrolled passkey before turning off password fallback.');
      if (data.enabled) {
        if (state.passkeyFirst) fail(400, 'This hub was set up without a password. Add another passkey instead.');
        await verifyAdministrator(req, data);
        requireOwner(req, true);
        state.passwordVerified = true;
      }
      state.passwordFallback = data.enabled;
      await save();
      if (!data.enabled) for (const [key, value] of sessions) if (!value.provider) sessions.delete(key);
      return status(req);
    }
    if (endpoint === '/provider' && req.method === 'POST') {
      requireOwner(req, true);
      if (!providers.includes(data.provider) || typeof data.enabled !== 'boolean')
        fail(400, 'Choose a valid sign-in option.');
      if (data.enabled && !state.credentials.some(c => c.provider === data.provider))
        fail(400, 'Enroll a passkey first.');
      if (
        !data.enabled &&
        !(state.passwordFallback && state.passwordVerified) &&
        !state.credentials.some(c => c.provider !== data.provider && state.providers[c.provider])
      )
        fail(400, 'Keep an active passkey or sign in with your administrator password first.');
      state.providers[data.provider] = data.enabled;
      await save();
      for (const [key, value] of sessions) if (value.provider === data.provider) sessions.delete(key);
      return status(req);
    }
    if (endpoint === '/remove' && req.method === 'POST') {
      requireOwner(req, true);
      const credential = state.credentials.find(c => c.key === data.id);
      if (!credential) fail(404, 'Passkey not found.');
      if (
        !(state.passwordFallback && state.passwordVerified) &&
        !state.credentials.some(c => c !== credential && state.providers[c.provider])
      )
        fail(400, 'Keep an active passkey or sign in with your administrator password first.');
      state.credentials = state.credentials.filter(c => c !== credential);
      if (!state.credentials.some(c => c.provider === credential.provider))
        state.providers[credential.provider] = false;
      await save();
      for (const [key, value] of sessions) if (value.provider === credential.provider) sessions.delete(key);
      return status(req);
    }
    fail(404, 'Not found.');
  }
  return {
    route,
    requireOwner,
    status,
    lock,
    grant,
    async grantLogin(req, res, token) {
      if (!state.passwordFallback) return;
      let claims;
      try {
        claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
      } catch {
        return;
      }
      if (
        claims.admin === true &&
        claims.service === undefined &&
        Number.isFinite(claims.exp) &&
        claims.exp * 1000 > now()
      ) {
        state.passwordVerified = true;
        grant(req, res);
      }
    },
  };
}
