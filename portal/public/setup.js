// The only wizard state kept across a reload is a step number. Project data
// stays in the current form. Google authorization is bound to a server cookie.
const progressKey = 'starnest.device-access.step';
const redirect = 'https://www.google.com';
// The fields each reconnect form sends for an existing Accfactory account.
const renewals = {homeForm:['refreshToken','deviceId'], renewForm:['issueToken','cookie']};
const clientPattern = /^[a-zA-Z0-9-]{1,180}\.apps\.googleusercontent\.com$/;

export function parseOAuthFile(text) {
  let web;
  try { web = JSON.parse(text)?.web; } catch { /* Never display file contents. */ }
  if (!web || typeof web.client_id !== 'string' || !clientPattern.test(web.client_id) ||
      typeof web.client_secret !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(web.client_secret))
    throw Error('Choose a Web application credentials JSON file from Google Cloud or enter both values manually.');
  if (!Array.isArray(web.redirect_uris) || !web.redirect_uris.includes(redirect))
    throw Error('Add https://www.google.com as an authorized redirect URI, then download the updated credentials.');
  return {clientId:web.client_id, clientSecret:web.client_secret};
}

function remember(step) {
  try {
    if (step > 0) sessionStorage.setItem(progressKey, String(step));
    else sessionStorage.removeItem(progressKey);
  } catch { /* Setup also works without browser storage. */ }
}
function resume() {
  try {
    const value = Number(sessionStorage.getItem(progressKey));
    return Number.isInteger(value) && value > 0 && value <= 7 ? value : 0;
  } catch { return 0; }
}

export function createGoogleSetup({request, refresh, notice, close, onRestart}) {
  const $ = id => document.getElementById(id);
  const details = $('googleform'), finish = $('sdmFinish'), consent = $('sdmConsent');
  const feedback = $('sdmFeedback');
  const steps = ['sdmRegistration','sdmCloud','sdmClient','sdmProject','sdmEvents',
    'sdmDetails','sdmAuthorize','sdmComplete'];
  const editable = ['sdmReconnect','sdmChange','sdmStart','sdmSave','sdmAgain','sdmGuide','sdmImport','sdmRestart','closeGoogle'];
  let step = 0, provider, epoch = 0, busy = false;

  function setBusy(active) {
    busy = active;
    for (const id of editable) $(id).disabled = active;
    $('sdmSetup').setAttribute('aria-busy',String(active));
  }
  function message(text='', error=false) {
    feedback.textContent = text;
    if (error) {
      feedback.setAttribute('data-error','');
      feedback.focus();
    } else feedback.removeAttribute('data-error');
  }
  function reset() {
    epoch++;
    setBusy(false);
    for (const id in renewals) $(id).reset();
    $('renewState').textContent = '';
    details.reset();
    finish.reset();
    consent.removeAttribute('href');
    $('sdmImportState').textContent = 'Optional. Your browser reads the file locally.';
    $('sdmCount').textContent = '';
    message();
  }
  function leave() {
    reset();
    close();
  }
  function show(index) {
    step = index;
    remember(step);
    message();
    $('sdmManage').hidden = true;
    $('sdmSetup').hidden = false;
    for (const [i,id] of steps.entries()) $(id).hidden = step !== i;
    $('setupSequence').hidden = provider === 'sdm' && step !== 7;
    const current = step === 7 ? 'setupBridgeStep' : 'setupGoogleStep';
    for (const id of ['setupBridgeStep','setupGoogleStep']) {
      if (id === current) $(id).setAttribute('aria-current','step');
      else $(id).removeAttribute('aria-current');
    }
    $('setupProgress').hidden = step === 7 || provider === 'sdm' && step === 6;
    $('stepCount').textContent = (step + 1) + ' of 7';
    $('setupMeter').value = Math.min(step+1,7);
    $('sdmNavigation').hidden = step >= 5;
    $('sdmBack').hidden = step === 0;
    $('sdmSkip').hidden = step !== 0;
    $('sdmReplacing').hidden = provider !== 'sdm';
    $('sdmNext').textContent = step === 4 ? 'Enter project details' : 'Continue';
    if (step === 6) {
      consent.hidden = !consent.hasAttribute('href');
      $('sdmConsentHint').textContent = consent.hidden
        ? 'If you already approved access in another tab, paste the return address below. Otherwise start authorization again.'
        : 'Select your home and supported devices in the new tab. Approve both device and Pub/Sub access.';
    }
    $(steps[step]).querySelector('h2').focus();
  }
  function open(reconnect = false) {
    reset();
    const legacy = provider === 'existing', saved = provider === 'sdm';
    const last = resume();
    $('googleTitle').textContent = legacy ? 'Nest account' : saved ? 'Manage connection' : 'Connect Google';
    $('setupKicker').textContent = legacy || saved ? 'Connections' : 'Set up Starnest';
    $('existingConnection').hidden = !legacy;
    $('sdmManage').hidden = !saved;
    $('setupSequence').hidden = legacy || saved;
    $('sdmSetup').hidden = true;
    $('renewGoogle').open = legacy && reconnect;
    if (reconnect && saved && last < 6) return renew();
    if (legacy) remember(0);
    if (!legacy && (!saved || last >= 6)) {
      if (saved && last === 7) $('sdmCount').textContent = 'Google connection saved.';
      show(saved || last < 7 ? last : 0);
    } else $('googleTitle').focus();
  }
  async function submit(work) {
    if (busy) return;
    const current = epoch;
    setBusy(true);
    try { await work(() => current === epoch); }
    catch (error) { if (current === epoch) message(error.message || 'Please try again.', true); }
    finally { if (current === epoch) setBusy(false); }
  }
  function authorize(result) {
    const url = new URL(result.url);
    if (url.origin !== 'https://nestservices.google.com' || url.username || url.password)
      throw Error('The authorization link could not be verified. Try again.');
    consent.href = url.href;
    show(6);
  }
  // A saved project needs only Google's approval, not its details again.
  function renew() {
    return submit(async active => {
      try {
        const result = await request('device-access/start','POST',{saved:true});
        if (active()) authorize(result);
      } catch (error) {
        if (!active()) return;
        show(5);
        throw error;
      }
    });
  }
  function copy(button, target) {
    $(button).onclick = async () => {
      const current = epoch, start = step;
      try {
        await navigator.clipboard.writeText($(target).textContent);
        if (current === epoch && step === start) message('Copied.');
      } catch {
        if (current === epoch && step === start) message('Select the text and use Copy on your device.');
      }
    };
  }

  $('closeGoogle').onclick = $('sdmOverview').onclick = async () => {
    const postponed = step === 7 && !$('sdmSetup').hidden;
    leave();
    if (postponed) {
      remember(0);
      try { await refresh(); }
      catch { notice('Google saved. Refresh the overview when the hub is reachable.'); return; }
      notice('Google saved. Restart the bridge to load accessories.');
    }
  };
  $('sdmBack').onclick = () => show(step-1);
  $('sdmNext').onclick = () => show(step+1);
  $('sdmSkip').onclick = $('sdmChange').onclick = () => show(5);
  $('sdmReconnect').onclick = renew;
  $('sdmGuide').onclick = () => {
    details.elements.clientSecret.value = '';
    $('sdmImportState').textContent = 'Optional. Your browser reads the file locally.';
    show(0);
  };
  copy('copyRedirect','sdmRedirect');
  copy('copyPublisher','sdmPublisher');
  $('sdmImport').onclick = () => $('sdmFile').click();
  $('sdmFile').onchange = event => {
    const file = event.currentTarget.files[0];
    event.currentTarget.value = '';
    if (!file) return;
    return submit(async active => {
      message();
      if (file.size > 65536) throw Error('Select just the Web application credentials JSON file.');
      const values = parseOAuthFile(await file.text());
      if (!active()) return;
      details.elements.clientId.value = values.clientId;
      details.elements.clientSecret.value = values.clientSecret;
      $('sdmImportState').textContent = 'Client ID and secret filled from the file.';
    });
  };
  details.onsubmit = event => {
    event.preventDefault();
    return submit(async active => {
      message('Checking project details…');
      const fields = ['projectId','clientId','clientSecret','subscriptionId'];
      const input = Object.fromEntries(fields.map(key => [key,details.elements[key].value.trim()]));
      const result = await request('device-access/start','POST',input);
      if (!active()) return;
      details.elements.clientSecret.value = '';
      $('sdmImportState').textContent = 'Optional. Your browser reads the file locally.';
      authorize(result);
    });
  };
  $('sdmAgain').onclick = () => {
    finish.reset();
    consent.removeAttribute('href');
    if (provider === 'sdm') return renew();
    show(5);
    message('Enter the client secret again or import your OAuth JSON to start a new attempt.');
  };
  finish.onsubmit = event => {
    event.preventDefault();
    return submit(async active => {
      const returnUrl = finish.elements.returnUrl.value.trim();
      finish.reset();
      message('Checking devices and the event subscription…');
      const saved = await request('device-access/finish','POST',{returnUrl});
      if (!active()) return;
      consent.removeAttribute('href');
      details.reset();
      $('sdmCount').textContent = 'Google authorized ' + saved.devices +
        (saved.devices === 1 ? ' device.' : ' devices.');
      provider = 'sdm';
      show(7);
    });
  };
  $('sdmRestart').onclick = () => {
    if (!confirm('Restart the bridge now? Accessories may be unavailable briefly.')) return;
    return submit(async active => {
      message('Restarting the bridge…');
      await request('restart','POST',{});
      if (!active()) return;
      remember(0);
      leave();
      try { await (onRestart ? onRestart() : refresh()); }
      catch { notice('Restart requested. Refresh the overview to check the bridge.'); }
    });
  };
  // Both ways to reconnect replace the same saved account.
  function renewal(id, button, progress) {
    const form = $(id);
    form.onsubmit = async event => {
      event.preventDefault();
      if (busy) return;
      const current = epoch;
      const session = {};
      for (const name of renewals[id]) session[name] = form.elements[name].value.trim();
      busy = $(button).disabled = true;
      $('renewState').textContent = progress;
      try {
        await request('google','POST',session);
        await request('restart','POST',{});
        if (current !== epoch) return;
        leave();
        await onRestart?.();
      } catch (error) {
        if (current === epoch) $('renewState').textContent = error.message;
      } finally {
        busy = $(button).disabled = false;
      }
    };
  }
  renewal('homeForm','homeSave','Checking with Google…');
  renewal('renewForm','renewSave','Saving…');
  window.addEventListener('pagehide',reset);
  return {open, reset, sync(value) { provider = value; }};
}
