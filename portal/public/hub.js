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

export function createHub({request, notice, ensureOwner}) {
  const $ = id => document.getElementById(id);
  let epoch = 0, installing = false, version;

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
    version = hub.version;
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
  // The portal restarts during an update, so ignore requests that fail meanwhile.
  async function follow(started) {
    while (installing && Date.now() - started < 30 * 60 * 1000) {
      await new Promise(done => setTimeout(done, 5000));
      let hub;
      try { hub = await request('hub'); }
      catch (error) {
        if (error.status === 401) return location.reload();
        continue;
      }
      if (hub.version !== version) return location.reload();
      if (hub.update) showUpdate(hub.update.message);
      if (hub.update && hub.update.state !== 'working') break;
    }
    installing = false;
    $('checkUpdates').disabled = false;
  }
  async function install() {
    if (!confirm('Install the update now? Apple Home and this portal will be unavailable for a few minutes.')) return;
    await ensureOwner();
    installing = true;
    $('checkUpdates').disabled = true;
    showUpdate('Starting the update…');
    try {
      await request('updates', 'POST', {});
      void follow(Date.now());
    } catch (error) {
      installing = false;
      $('checkUpdates').disabled = false;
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
    finally { if (!installing) $(button).disabled = false; }
  };
  $('checkUpdates').onclick = once('checkUpdates', check);
  $('installUpdate').onclick = once('installUpdate', install);
  $('backupForm').onsubmit = once('saveBackup', backup);
  return {open, certificateWarning, reset() { epoch++; clearBackup(); }};
}
