// Connection problems, certificate trust, updates and backups.
const day = 24 * 60 * 60 * 1000;

const offline = {
  title: 'No internet connection', account: 'Hub offline',
  text: 'The hub is on your home network but can’t reach the internet. Check your router. Your devices reconnect by themselves.',
};
const waiting = {
  title: 'Waiting for Google', account: 'Reconnecting', patient: true,
  text: 'Google isn’t answering this hub’s requests. Starnest keeps trying, and your devices return by themselves.',
};
const problems = {
  'google-signin-needed': {
    title: 'Google sign-in needed', account: 'Sign-in needed', action: 'Reconnect Google',
    text: 'Google ended this hub’s access. Reconnect to bring your devices back.',
    sdm: 'Google ended this hub’s access. Reconnect to bring your devices back. If your Google Cloud project is still in Testing, access ends every seven days until you switch it to In production.',
  },
  'google-access-denied': {
    title: 'Google isn’t sharing your devices', account: 'Access refused', action: 'Check connection',
    text: 'Your sign-in works, but Google refused access to your devices. Check which devices you share with this hub.',
  },
  'google-devices-waiting': waiting,
  'google-refresh-failing': waiting,
  'google-unreachable': {...waiting, text: 'The hub has a network connection but can’t reach Google. Starnest keeps trying, and your devices return by themselves.'},
  'dns-unavailable': offline, 'no-route': offline, 'gateway-unreachable': offline,
  'link-down': offline, 'link-unavailable': offline, 'no-interface': offline,
};

// Only a running bridge can have a connection problem worth explaining. A single
// failed check that Starnest is already retrying is not worth an alarm.
export function connectionProblem({bridge, accountSaved, provider, health}, now = Date.now()) {
  const problem = accountSaved && bridge === 'up' && problems[health?.condition];
  if (!problem || problem.patient && !(now - health.since >= 2 * 60 * 1000)) return null;
  return {title: problem.title, account: problem.account, action: problem.action,
    text: provider === 'sdm' && problem.sdm || problem.text, since: health.since};
}

// The hub renews its certificate two months ahead, so a certificate about to expire means that failed.
// Devices that trusted the hub before it had its own authority need to trust it once more in time.
export function certificateNotice({certificateExpires: expires, previousTrustExpires: previous}, now = Date.now()) {
  const date = time => new Date(time).toLocaleDateString(undefined, {dateStyle: 'long'});
  if (expires && expires - now < 14 * day) {
    return 'The hub hasn’t been able to renew its certificate, which ' + (expires > now ? 'expires' : 'expired') + ' on ' + date(expires) +
      '. Unplug the hub, plug it back in and give it five minutes.';
  }
  if (previous && previous > now && previous - now < 30 * day) {
    return 'If you set up a device to skip the browser warning before Starnest 1.2.5, do it once more before ' + date(previous) +
      '. The steps are in Settings.';
  }
  return null;
}

// Opens the steps for the device in use. An iPad can say it is a Mac, but only an iPad has a touch screen.
export function trustSteps({userAgent, maxTouchPoints = 0}) {
  if (/iPhone|iPad/.test(userAgent) || /Macintosh/.test(userAgent) && maxTouchPoints > 1) return 'trustPhone';
  return /Macintosh/.test(userAgent) ? 'trustMac' : 'trustOther';
}

// What the update page says. The hub reports the step; "offline" is how long it hasn't answered, in milliseconds.
export function updateView({progress, reason, offline = null}) {
  const {state = 'working', step, version, elapsed} = progress || {};
  const release = version ? 'Starnest ' + version : 'Starnest';
  const end = (title, text) => ({title, text, step: null, hint: '', button: 'Continue'});
  if (state === 'done') return end(release + ' is installed', 'The hub is running again. Apple Home can take a minute to reconnect.');
  if (state === 'current') return end('Starnest is up to date', 'This hub already has the latest release.');
  if (state === 'failed') return end('The update wasn’t installed', reason || 'Sign in and open Settings to see what happened.');
  if (state !== 'working') return end('The update stopped reporting', 'The hub is running, but it didn’t say how the update ended. Open Settings to see its version.');

  const away = offline !== null;
  const minutes = Math.floor(elapsed / 60);
  const hint = (elapsed === null || elapsed === undefined ? '' : minutes ? 'Started ' + minutes + ' min ago. ' : 'Started just now. ') +
    'You can close this page. The update continues on the hub.';
  // Restarting is the step that takes the portal offline, often before the hub can say so.
  const restarting = step === 'restart' || away && step === 'install';
  const view = step === 'restore' ? {step: null, title: 'Putting the previous version back',
      text: 'The update didn’t finish, so the hub is returning to the version it had. Apple Home comes back when that’s done.'} :
    restarting ? {step: 2, title: 'Restarting with ' + release,
      text: 'The hub is starting the new version and checking that it works. Apple Home and this page go offline for a few minutes.'} :
    step === 'install' ? {step: 1, title: 'Installing ' + release,
      text: 'This is the longest part. Apple Home may show “No Response” until the update is finished.'} :
    version ? {step: 0, title: 'Downloading ' + release, text: 'Apple Home keeps working during the download.'} :
    {step: 0, title: 'Starting the update', text: 'The hub is looking for the latest release.'};
  if (offline > 5 * 60 * 1000) return {...view, hint, button: 'Reload page',
    text: 'The hub hasn’t answered for ' + Math.floor(offline / 60000) + ' minutes. Check that it has power and that this device is on your home network, then reload this page.'};
  if (away) view.text = 'The hub isn’t answering right now. That’s expected while it restarts, and this page reconnects by itself.';
  return {...view, hint, button: null};
}

export function createHub({request, notice, ensureOwner, onUpdating}) {
  const $ = id => document.getElementById(id);
  let epoch = 0, installing = false;

  function showUpdate(text, latest) {
    $('updateState').textContent = text;
    $('updateState').hidden = !text;
    $('installUpdate').hidden = $('releaseNotes').hidden = !latest;
    if (latest) $('releaseNotes').href = 'https://github.com/Golps/StarnestHub/releases/tag/' + latest;
  }
  async function open() {
    const current = ++epoch;
    clearBackup();
    if (!installing) showUpdate('');
    const hub = await request('hub');
    if (current !== epoch) return;
    $('hubVersion').textContent = $('footerVersion').textContent = 'Starnest ' + hub.version;
    $('hubFingerprint').textContent = hub.certificate.fingerprint.replaceAll(':', ' ');
    $('hubExpiry').textContent = 'Valid until ' + new Date(hub.certificate.trustExpires).toLocaleDateString(undefined, {dateStyle: 'long'}) + '.';
    $(trustSteps(navigator)).open = true;
    if (hub.update && hub.update.state !== 'current' && !installing) showUpdate(hub.update.message);
  }
  async function check() {
    showUpdate('Checking…');
    try {
      const {latest, available} = await request('updates');
      showUpdate(available ? 'Starnest ' + latest + ' is available.' : 'This is the latest release.', available && latest);
    } catch (error) {
      showUpdate(error.message);
    }
  }
  async function progress() {
    const response = await fetch('/api/update-progress', {signal: AbortSignal.timeout(8000)});
    // An older portal, still running while its files are replaced, doesn't know this address.
    return response.ok ? response.json() : null;
  }
  async function failureReason() {
    try {
      const response = await fetch('/api/hub', {signal: AbortSignal.timeout(8000)});
      return response.ok ? (await response.json()).update?.message : null;
    } catch { return null; }
  }
  function draw(view) {
    // Unchanged text stays untouched, so a screen reader doesn't repeat it.
    for (const [id, text] of [['updateTitle', view.title], ['updateText', view.text], ['updateHint', view.hint]])
      if ($(id).textContent !== text) $(id).textContent = text;
    $('updateSteps').hidden = view.step === null;
    [...$('updateSteps').children].forEach((item, i) => {
      item.dataset.state = i < view.step ? 'done' : i === view.step ? 'active' : 'waiting';
      if (i === view.step) item.setAttribute('aria-current', 'step');
      else item.removeAttribute('aria-current');
    });
    $('updateContinue').hidden = !view.button;
    $('updateContinue').textContent = view.button || '';
  }
  // Takes over the page until the update ends. The portal goes offline on the way,
  // so an unanswered request is part of the update and not an error.
  async function follow(earlier) {
    installing = true;
    document.body.classList.add('updating');
    $('updateProgress').hidden = false;
    onUpdating();
    draw(updateView({}));
    $('updateTitle').focus();
    let latest, offlineSince = null, answered = Date.now();
    for (;;) {
      let failed = false;
      try {
        const current = await progress();
        offlineSince = null;
        // The result of an earlier update stays on the hub until this one reports.
        if (current && current.reported !== earlier) {
          latest = current;
          answered = Date.now();
        } else if (Date.now() - answered > 2 * 60 * 1000) latest = {state: 'lost'};
      } catch {
        offlineSince ??= Date.now();
        answered = Date.now();
        failed = true;
      }
      const ended = !failed && latest && latest.state !== 'working';
      const reason = ended && latest.state === 'failed' ? await failureReason() : null;
      draw(updateView({progress: latest, reason, offline: offlineSince === null ? null : Date.now() - offlineSince}));
      if (ended) return;
      await new Promise(done => setTimeout(done, 2000));
    }
  }
  // Shows an update that is already running, whoever started it.
  async function followUpdate() {
    if (installing) return true;
    if ((await progress())?.state !== 'working') return false;
    if (!installing) void follow();
    return true;
  }
  async function install() {
    if (!confirm('Install the update now? It takes several minutes, and Apple Home and this portal go offline for part of it.')) return;
    await ensureOwner();
    const earlier = await progress().catch(() => null);
    showUpdate('Starting the update…');
    try {
      await request('updates', 'POST', {});
      if (!installing) void follow(earlier?.state === 'working' ? undefined : earlier?.reported);
    } catch (error) {
      showUpdate(error.message);
    }
  }
  function clearBackup() {
    $('backupForm').reset();
    $('backupState').textContent = '';
  }
  async function backup() {
    const {passphrase, again} = $('backupForm').elements;
    if (passphrase.value !== again.value) {
      $('backupState').textContent = 'The passphrases don’t match.';
      again.focus();
      return;
    }
    $('backupState').textContent = 'Preparing your backup…';
    try {
      const file = await request('backup', 'POST', {passphrase: passphrase.value});
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file);
      link.download = 'starnest-' + new Date().toISOString().slice(0, 10) + '.backup';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      $('backupForm').reset();
      $('backupState').textContent = 'Backup downloaded. Store its passphrase safely. Starnest can’t recover it.';
    } catch (error) {
      $('backupState').textContent = error.message;
    }
  }
  function certificateWarning(status) {
    const text = certificateNotice(status);
    $('certificateNotice').hidden = !text;
    $('certificateNotice').textContent = text || '';
  }
  const once = (button, work) => async event => {
    event?.preventDefault?.();
    if ($(button).disabled) return;
    $(button).disabled = true;
    try { await work(); } catch (error) { notice(error.message); }
    finally { $(button).disabled = false; }
  };
  $('checkUpdates').onclick = once('checkUpdates', check);
  $('installUpdate').onclick = once('installUpdate', install);
  // The new version brings its own page, so always load it again.
  $('updateContinue').onclick = () => location.reload();
  $('backupForm').onsubmit = once('saveBackup', backup);
  return {open, followUpdate, certificateWarning, reset() { epoch++; clearBackup(); }};
}
