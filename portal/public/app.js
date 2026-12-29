import {createDeviceControls} from './device-controls.js';
import {createRecordings} from './recordings.js';
import {createVideoSecurity} from './video-security.js';
import {createGoogleSetup} from './setup.js';
import {createPhotoSelection} from './photo-selection.js';
import {connectionProblem,createHub} from './hub.js';

const $ = id => document.getElementById(id);
let setup=false, checking=false, retryTimer, noticeTimer, pairingGeneration=0, sessionEpoch=0;
let status, reconnecting=false, restartTimer, lastCheck=0, refreshId=0;
const views=['login','dashboard','google','settings','recordingLibrary','recordingSettings'];

function notice(text){
  clearTimeout(noticeTimer);
  $('notice').textContent=text;
  $('notice').hidden=false;
  noticeTimer=setTimeout(()=>$('notice').hidden=true,8000);
}
async function action(button,work){
  if(button.disabled)return;
  button.disabled=true;
  try {await work();} catch(error) {notice(error.message);}
  finally {button.disabled=false;}
}
function showConnection(hint='Looking for your hub on this network.'){
  document.body.classList.add('checking-access');
  $('connectionGate').hidden=false;
  $('connectionHint').textContent=hint;
  $('connectionRetry').hidden=true;
}
function finishConnection(){
  document.body.classList.remove('checking-access');
  $('connectionGate').hidden=true;
  clearTimeout(retryTimer);
}
function scheduleRecheck(){
  clearTimeout(retryTimer);
  retryTimer=setTimeout(()=>void recheckAccess(),3500);
}
async function request(path,method='GET',body,allowUnlock=true){
  if(path.startsWith('media/'))await videoSecurity.ensureUnlocked();
  const epoch=sessionEpoch;
  let response;
  try {
    response=await fetch('/api/'+path,{
      method, headers:body===undefined?{}:{'Content-Type':'application/json'},
      body:body===undefined?undefined:JSON.stringify(body)
    });
  } catch {
    $('localState').textContent='Hub unreachable';
    if(epoch===sessionEpoch && !$('dashboard').hidden){
      clearPairing();
      $('bridgeState').textContent='Hub unreachable';
      $('bridgeHint').textContent='Check your local connection, then refresh.';
      $('checked').textContent='Refresh';
      lastCheck=0;
    }
    throw Error('The hub could not be reached. Check your home network and try again.');
  }
  $('localState').textContent='Local access';
  if(response.ok&&response.headers?.get('Content-Type')==='application/octet-stream')return response.blob();
  const data=await response.json();
  if(response.ok)return data;
  if(response.status===423 && allowUnlock && !path.startsWith('video-security/')){
    await videoSecurity.ensureUnlocked(true);
    return request(path,method,body,false);
  }
  if(response.status===401 && !checking && epoch===sessionEpoch && !['login','setup'].includes(path)
      && !path.startsWith('video-security/')){
    clearPrivateViews();
    showConnection('Rechecking access to your hub.');
    scheduleRecheck();
  }
  throw Object.assign(Error(data.error||'Please try again.'),{status:response.status});
}

function navigation(section){
  const active=section==='recordingLibrary'?'recordingsButton':
    ['settings','recordingSettings'].includes(section)?'settingsButton':'overviewButton';
  for(const id of ['overviewButton','recordingsButton','settingsButton']){
    if(id===active)$(id).setAttribute('aria-current','page');
    else $(id).removeAttribute('aria-current');
  }
  $('navigation').hidden=section==='login'||section==='google';
  if(section!=='dashboard')clearPairing();
  if(section!=='google')googleSetup.reset();
  if(section==='settings')void Promise.all([readAccess(),hub.open()]).catch(error=>notice(error.message));
  window.scrollTo?.(0,0);
  $(section).querySelector('h1')?.focus({preventScroll:true});
}
function show(section){
  for(const id of views)$(id).hidden=id!==section;
  navigation(section);
}
function overview(){
  show('dashboard');
  void refresh().catch(error=>notice(error.message));
}
function clearPrivateViews(){
  sessionEpoch++;
  refreshId++;
  clearTimeout(restartTimer);
  reconnecting=false;
  clearPairing();
  photoSelection.reset();
  googleSetup.reset();
  hub.reset();
  recordingsUI.reset();
  deviceControls.reset();
  status=undefined;
  $('google').hidden=true;
  $('settings').hidden=true;
}
function showLogin(security){
  clearPrivateViews();
  videoSecurity.reset();
  $('loginform').reset();
  $('logout').hidden=$('ownerSignIn').hidden=true;
  $('providerLabel').textContent='Local administration';
  videoSecurity.configureLogin(security,setup);
  finishConnection();
  show('login');
}
function clearPairing(){
  pairingGeneration++;
  $('pairing').replaceChildren();
  $('pairing').hidden=true;
  $('pairButton').setAttribute('aria-expanded','false');
  $('pairLabel').textContent=status?.isPaired===true?'Paired':status?.isPaired===false?'Pair with Apple Home':'Show pairing details';
}
function drawStatus(){
  if(!status)return;
  const {bridge,accountSaved,accessories,provider,isPaired}=status;
  const count=accessories.length;
  const sdm=provider==='sdm';
  const problem=reconnecting?null:connectionProblem(status);
  const headings={up:'Bridge running',down:'Bridge stopped',pending:'Bridge starting',unknown:'Status unavailable'};
  $('bridgeState').dataset.state=problem?'warning':bridge;
  $('bridgeState').textContent=reconnecting?'Bridge restarting':!accountSaved?'Connect your Nest devices':problem?.title||headings[bridge]||headings.unknown;
  $('bridgeHint').textContent=reconnecting?'Your devices will reconnect shortly.':
    !accountSaved?'Connect Google first, then pair the bridge with Apple Home.':
    bridge==='down'?'Apple Home may show “No Response.”':
    bridge==='pending'?'Waiting for your accessories.':
    bridge!=='up'?'Refresh to check the bridge again.':
    problem?(problem.since?'Since '+moment(problem.since)+'. ':'')+'Apple Home may show “No Response.”':
    sdm?count+' '+(count===1?'accessory':'accessories')+' found':
    accessories.filter(d=>d.homekitEnabled!==false).length+' of '+count+' shared with Apple Home';
  $('bridgeIssue').hidden=!problem&&(reconnecting||bridge!=='down');
  $('issueText').textContent=problem?.text||'You can reach the hub. Restart the bridge to reconnect your accessories.';
  $('retryBridge').hidden=!!problem;
  $('fixConnection').hidden=!problem?.action;
  $('fixConnection').textContent=problem?.action||'';
  hub.certificateWarning(status);
  $('setupStart').hidden=accountSaved||reconnecting;
  $('connections').hidden=$('accessories').hidden=!accountSaved;
  $('accountState').textContent=!accountSaved?'Connect account':problem?.account||(status.health?.condition==='online'?'Connected':'Configured');
  $('accountState').dataset.state=problem?'warning':'';
  $('hubName').textContent=location.hostname;
  $('pairButton').dataset.ready=String(isPaired===false);
  if($('pairing').hidden)$('pairLabel').textContent=isPaired===true?'Paired':isPaired===false?'Pair with Apple Home':'Show pairing details';
  $('deviceFilters').parentElement.hidden=provider!=='existing';
  $('manageSharing').hidden=!sdm;
  $('devices').classList.toggle('managed',sdm);
  $('recordingsButton').hidden=$('recordingSettingsButton').hidden=provider!=='existing';
  $('providerLabel').textContent=sdm?'Google Device Access':provider==='existing'?'Nest connection':'Local administration';
}
function moment(time){
  const today=new Date(time).toDateString()===new Date().toDateString();
  return new Date(time).toLocaleString(undefined,today?{timeStyle:'short'}:{dateStyle:'medium',timeStyle:'short'});
}
function checkedAt(){
  if(!lastCheck)return;
  const seconds=Math.floor((Date.now()-lastCheck)/1000);
  $('checked').textContent=seconds<30?'Checked just now':seconds<60?'Checked '+seconds+'s ago':
    'Checked '+Math.floor(seconds/60)+' min ago';
}
async function refresh(){
  const id=++refreshId;
  const [s,access]=await Promise.all([request('status'),request('settings')]);
  if(id!==refreshId)return;
  status=s;
  lastCheck=Date.now();
  checkedAt();
  $('logout').hidden=!access.passwordRequired&&!access.ownerAuthenticated;
  $('ownerSignIn').hidden=access.ownerAuthenticated;
  $('settingsButton').hidden=false;
  if(!access.ownerAuthenticated&&!$('pairing').hidden)clearPairing();
  googleSetup.sync(s.provider);
  drawStatus();
  deviceControls.render(s.accessories);
  if(views.filter(v=>v!=='login').every(v=>$(v).hidden))show('dashboard');
  finishConnection();
  return s;
}
async function afterRestart(){
  clearTimeout(restartTimer);
  clearPairing();
  reconnecting=true;
  drawStatus();
  const epoch=sessionEpoch,until=Date.now()+90000;
  const poll=async()=>{
    if(epoch!==sessionEpoch)return;
    let current;
    try {current=await refresh();}catch { /* The bridge may still be starting. */ }
    if(epoch!==sessionEpoch)return;
    if(current?.bridge==='up'||Date.now()>=until){
      reconnecting=false;
      drawStatus();
      if(current?.bridge!=='up'){
        $('bridgeState').textContent='Check bridge status';
        $('bridgeHint').textContent='The restart is taking longer than expected. Refresh to check again.';
      }
      return;
    }
    restartTimer=setTimeout(poll,3500);
  };
  restartTimer=setTimeout(poll,5000);
}
const photoSelection=createPhotoSelection({request,ensureOwner:()=>videoSecurity.ensureUnlocked(),refresh,notify:notice});
const deviceControls=createDeviceControls({
  container:$('devices'),status:$('selectionStatus'),filters:$('deviceFilters'),photoSelection,
  save:selections=>request('devices','POST',{selections}),refresh,notify:notice,
  setReconnecting(value,bridge){
    reconnecting=value;
    if(status&&bridge)status.bridge=bridge;
    drawStatus();
  }
});
const hub=createHub({request,notice,onUpdating:finishConnection,ensureOwner:()=>videoSecurity.ensureUnlocked()});
const googleSetup=createGoogleSetup({request,refresh,notice,close:()=>show('dashboard'),onRestart:afterRestart});
const videoSecurity=createVideoSecurity({
  request,notice,
  onUnlock(){ $('ownerSignIn').hidden=true; $('logout').hidden=false; },
  onContinue(){
    if(status&&!status.accountSaved)$('connectStart').click();
    else overview();
  },
  onLock(){
    clearPrivateViews();
    showConnection('Owner access locked.');
    void recheckAccess();
  }
});
const recordingsUI=createRecordings({request,notice,showDashboard:overview,onView:navigation});

$('loginform').addEventListener('submit',event=>{
  event.preventDefault();
  const form=event.currentTarget;
  void action($('loginbutton'),async()=>{
    const f=new FormData(form);
    if(setup&&f.get('password')!==f.get('repeat'))throw Error('The passwords don’t match.');
    await request(setup?'setup':'login','POST',{username:f.get('username'),password:f.get('password'),remember:f.get('remember')==='on'});
    setup=false;
    form.reset();
    videoSecurity.syncSession(await request('video-security/status'));
    await refresh();
  });
});
$('recoverForm').onsubmit=event=>{
  event.preventDefault();
  const form=event.currentTarget;
  return action(form.querySelector('button'),async()=>{
    try{
      const value=await request('video-security/recover','POST',Object.fromEntries(new FormData(form)));
      form.reset();
      videoSecurity.acceptRecovery(value);
      if(value.username)notice('Password changed. Sign in as “'+value.username+'” next time.');
      else await videoSecurity.openSecurity('recovery');
      await refresh();
    }catch(error){$('recoverState').textContent=error.message;}
  });
};
$('ownerSignIn').onclick=()=>action($('ownerSignIn'),async()=>{await videoSecurity.ensureUnlocked();await refresh();});
$('loginPasskey').onclick=()=>action($('loginPasskey'),async()=>{
  if(await videoSecurity.signInWithPasskey())await refresh();
});
$('logout').onclick=()=>action($('logout'),async()=>{
  if(!recordingsUI.leave())return;
  await request('logout','POST',{});
  clearPrivateViews();
  videoSecurity.reset();
  showConnection();
  await recheckAccess();
});
$('refresh').onclick=()=>action($('refresh'),refresh);
for(const id of ['accountButton','connectStart','manageAccount','fixConnection']){
  $(id).onclick=()=>action($(id),async()=>{
    await videoSecurity.ensureUnlocked();
    show('google');
    googleSetup.open(id==='fixConnection'&&status?.health?.condition==='google-signin-needed');
  });
}
for(const id of ['restart','retryBridge']){
  $(id).onclick=()=>action($(id),async()=>{
    if(!confirm('Restart the bridge? Accessories may be unavailable briefly.'))return;
    await request('restart','POST',{});
    show('dashboard');
    await afterRestart();
  });
}
$('pairButton').onclick=()=>action($('pairButton'),async()=>{
 const target=$('pairing');
 if(!target.hidden){clearPairing();return;}
 const generation=pairingGeneration;
 const data=await request('pairing');
 if(generation!==pairingGeneration)return;
 const main=Array.isArray(data)?data.find(d=>d._main)??data[0]:data;
 const digits=String(main?.pincode||main?.pin||'').replace(/-/g,'');
 if(!/^\d{8}$/.test(digits))throw Error('The HomeKit setup code is not ready. Check that the bridge is running, then try again.');
 target.replaceChildren();
 const title=document.createElement('div');title.className='step';title.textContent='HOMEKIT SETUP CODE';target.append(title);
 if(typeof main.qrDataUrl==='string'&&main.qrDataUrl.startsWith('data:image/svg+xml;base64,')){const qr=document.createElement('img');qr.className='pairqr';qr.src=main.qrDataUrl;qr.alt='HomeKit pairing QR code';qr.width=232;qr.height=232;target.append(qr);}
 const code=document.createElement('div');code.className='paircode';code.textContent=digits.slice(0,3)+'-'+digits.slice(3,5)+'-'+digits.slice(5);target.append(code);
 const hint=document.createElement('p');hint.textContent=main.isPaired?'This bridge is already paired with Apple Home.':'In Apple Home, choose Add Accessory → More options → Starnest, then enter this code.';target.append(hint);
 target.hidden=false;$('pairLabel').textContent='Hide pairing details';
 target.scrollIntoView?.({block:'nearest'});$('pairButton').setAttribute('aria-expanded','true');
});

async function recheckAccess(){
  if(checking)return;
  checking=true;
  showConnection();
  try{
    if(await hub.followUpdate())return;
    const bootstrap=await request('bootstrap');
    setup=bootstrap.setup;
    const security=await request('video-security/status');
    if(setup){showLogin(security);return;}
    videoSecurity.syncSession(security);
    try{
      await refresh();
      await videoSecurity.resumeSetup(security);
    }catch(error){
      if(error.status===401 && bootstrap.passwordRequired)showLogin(security);
      else throw error;
    }
  }catch{
    showConnection('Waiting for the hub. We’ll check again shortly.');
    $('connectionRetry').hidden=false;
    scheduleRecheck();
  }finally{checking=false;}
}
$('connectionRetry').onclick=recheckAccess;
window.addEventListener('online',()=>{if(!$('connectionGate').hidden)void recheckAccess();});

async function readAccess(){
  const input=$('passwordRequired');
  input.disabled=true;
  $('saveAccess').hidden=true;
  const access=await request('settings');
  input.checked=access.passwordRequired;
  input.disabled=access.hasPasskeys;
  $('saveAccess').hidden=access.hasPasskeys;
  $('accessPolicyHint').textContent=access.hasPasskeys?'Passkeys are enabled. Everyone must sign in to open the portal.':
    'When off, anyone on your home network can see the overview. Changes and recordings still require owner sign-in.';
}
$('settingsButton').onclick=()=>{if(recordingsUI.leave())show('settings');};
$('overviewButton').onclick=()=>{if(recordingsUI.leave())overview();};
$('brand').onclick=event=>{
  event.preventDefault();
  if($('google').hidden&&$('login').hidden&&$('connectionGate').hidden)$('overviewButton').click();
};
$('closeSettings').onclick=overview;
$('settingsform').addEventListener('submit',event=>{
  event.preventDefault();
  void action($('saveAccess'),async()=>{
    const required=$('passwordRequired').checked;
    await request('settings','POST',{passwordRequired:required});
    await refresh();
    notice(required?'Sign-in is required to open the portal.':'Your home network can now see the overview.');
  });
});
setInterval(()=>{
  checkedAt();
  if(!$('dashboard').hidden&&!document.hidden&&!reconnecting)void refresh().catch(()=>{
    $('checked').textContent='Refresh';
    lastCheck=0;
    $('bridgeState').textContent='Status unavailable';
    $('bridgeHint').textContent='Refresh to check the bridge again.';
    // Someone may have started an update on another device.
    void hub.followUpdate().catch(()=>{});
  });
},30000);
// Keep the owner signed in while they are here or watching a clip.
let active=false;
for(const type of ['pointerdown','keydown','wheel','touchmove'])window.addEventListener(type,()=>{active=true;},{passive:true});
setInterval(()=>{
  const watching=$('clipViewer').open&&!$('clipVideo').paused;
  if(active||watching)void videoSecurity.extend().catch(()=>{});
  active=false;
},60000);
window.addEventListener('pagehide',()=>{clearPairing();photoSelection.reset();});
window.addEventListener('pageshow',event=>{if(event.persisted){clearPrivateViews();void recheckAccess();}});

// Dismiss only a genuine backdrop click, not a drag beginning inside a dialog.
for(const dialog of document.querySelectorAll('dialog')){let outside=false;const beyond=event=>{const r=dialog.getBoundingClientRect();return event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom;};dialog.addEventListener('pointerdown',event=>{outside=event.target===dialog&&beyond(event);});dialog.addEventListener('click',event=>{if(outside&&event.target===dialog&&beyond(event))dialog.close();outside=false;});}

void recheckAccess();
