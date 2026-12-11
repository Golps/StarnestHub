import {createDeviceControls} from './device-controls.js';
import {createRecordings} from './recordings.js?v=3';
import {createVideoSecurity} from './video-security.js?v=4';
const $=id=>document.getElementById(id);let setup=false,timer,reconnectingDevices=false,deviceControls,recordingsUI,videoSecurity,checkingAccess=false,recheckTimer;
function notice(message){$('notice').textContent=message;$('notice').hidden=false;clearTimeout(timer);timer=setTimeout(()=>$('notice').hidden=true,10000);}
async function request(path,method='GET',body){
 const accessProbe=checkingAccess;
 if(path.startsWith('media/')&&videoSecurity)await videoSecurity.ensureUnlocked();
 let r;try{r=await fetch('/api/'+path,{method,headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});}catch(e){$('localState').textContent='Hub unreachable';$('localState').classList.remove('up');$('bridgeState').textContent='Status unavailable';$('bridgeState').classList.remove('up');$('bridgeHint').textContent='The hub could not be reached for a current status check.';showConnection('The hub could not be reached. Rechecking your connection…');scheduleRecheck();throw Error('The hub could not be reached. Check your home-network connection.');}
 $('localState').textContent='Connected locally';$('localState').classList.add('up');
 const data=await r.json();if(!r.ok){if(r.status===423&&videoSecurity&&!path.startsWith('video-security/')){await videoSecurity.ensureUnlocked(true);return request(path,method,body);}if(r.status===401&&!accessProbe&&!['login','setup'].includes(path)){showConnection('Rechecking access to your home hub…');scheduleRecheck();}throw Object.assign(Error(data.error||'Please try again.'),{status:r.status});}return data;
}
let pairingGeneration=0;
function clearPairing(){
 pairingGeneration++;
 $('pairing').replaceChildren();$('pairing').hidden=true;
 $('pairButton').setAttribute('aria-expanded','false');$('pairButton').textContent='Show pairing details';
}
function showLogin(){resetDeviceAccess();finishConnection();videoSecurity?.reset();clearPairing();deviceControls.reset();recordingsUI.reset();$('login').hidden=false;$('dashboard').hidden=true;$('google').hidden=true;$('logout').hidden=true;$('ownerSignIn').hidden=true;$('settingsButton').hidden=true;$('recordingsButton').hidden=true;$('settings').hidden=true;void request('video-security/status').then(updateSignInMethods).catch(()=>{});}
async function refresh(){
 const [s,access]=await Promise.all([request('status'),request('settings')]);$('login').hidden=true;$('dashboard').hidden=!$('settings').hidden||!$('google').hidden||!$('recordingSettings').hidden||!$('recordingLibrary').hidden;$('logout').hidden=!access.passwordRequired&&!access.ownerAuthenticated;$('ownerSignIn').hidden=access.ownerAuthenticated===true;$('settingsButton').hidden=false;$('recordingsButton').hidden=false;
 if(!reconnectingDevices){$('bridgeState').textContent=s.bridge==='up'?'Running':s.bridge==='pending'?'Starting':s.bridge==='down'?'Needs attention':'Status unavailable';$('bridgeState').classList.toggle('up',s.bridge==='up');$('bridgeHint').textContent=s.bridge==='unknown'?'The bridge status could not be determined.':s.bridge!=='up'?'Check the bridge and refresh its status.':s.accountSaved?'Nest account configured.':'Connect Google to discover accessories.';}
 if(!access.ownerAuthenticated&&!$('pairing').hidden)clearPairing();
 const sdm=s.provider==='sdm', existing=s.provider==='existing';
 $('accountState').textContent=sdm?'Google Device Access is configured on this hub.':existing?'Your existing Nest connection is configured.':'Connect supported Nest devices using Google Device Access.';
 $('accountButton').textContent=existing?'Connection details':sdm?'Manage connection':'Connect account';
 $('existingConnection').hidden=!existing;$('sdmSetup').hidden=existing;
 $('selectionHint').textContent=sdm?'Choose which devices to share in Google’s Partner Connections Manager.':'Choose what appears in Apple Home. Switches save automatically; your devices reconnect briefly after a change.';
 $('selectionStatus').hidden=sdm;$('deviceFilters').parentElement.hidden=sdm;
 $('sdmPermissions').hidden=!sdm;
 $('recordingSettingsButton').hidden=!existing;$('recordingsButton').hidden=!existing;
 deviceControls.render(s.accessories);finishConnection();return s;
}

async function action(button,fn){button.disabled=true;try{await fn();}catch(e){notice(e.message);}finally{button.disabled=false;}}
deviceControls=createDeviceControls({container:$('devices'),status:$('selectionStatus'),filters:$('deviceFilters'),save:selections=>request('devices','POST',{selections}),refresh,notify:notice,setReconnecting:(value,bridge)=>{reconnectingDevices=value;if(!value&&bridge){$('bridgeState').textContent=bridge==='up'?'Running':'Status unavailable';$('bridgeState').classList.toggle('up',bridge==='up');$('bridgeHint').textContent=bridge==='up'?'Nest account configured.':'Refresh to check the bridge connection.';}if(value){$('bridgeState').textContent='Reconnecting';$('bridgeState').classList.remove('up');$('bridgeHint').textContent='Your HomeKit changes are saved. Devices will reconnect shortly.';}}});
videoSecurity=createVideoSecurity({request,notice,onUnlock:()=>{$('ownerSignIn').hidden=true;$('logout').hidden=false;},onLock:()=>{clearPairing();const viewing=!$('recordingLibrary').hidden||!$('recordingSettings').hidden;recordingsUI?.reset();if(viewing)$('dashboard').hidden=false;void refresh().catch(()=>{});notice('Owner access locked. Sign in again to manage settings or view private video.');}});
recordingsUI=createRecordings({request,notice,showDashboard:()=>{$('recordingLibrary').hidden=true;$('recordingSettings').hidden=true;$('dashboard').hidden=false;}});
$('loginform').addEventListener('submit',e=>{e.preventDefault();action($('loginbutton'),async()=>{const f=new FormData(e.target);await request(setup?'setup':'login','POST',{username:f.get('username'),password:f.get('password'),remember:f.get('remember')==='on'});e.target.reset();setup=false;$('logintitle').textContent='Sign in';$('loginhint').textContent='Sign in to manage your home connection.';$('loginbutton').textContent='Sign in';$('loginform').elements.password.autocomplete='current-password';videoSecurity.syncSession(await request('video-security/status'));await refresh();});});
$('firstPasskey').onclick=()=>action($('firstPasskey'),async()=>{const value=await request('setup-passkey','POST',{});setup=false;videoSecurity.acceptRecovery(value);await refresh();$('videoSecurityButton').click();notice('Create a passkey to finish setup.');});
$('recoverForm').onsubmit=event=>{event.preventDefault();const form=event.target;action(form.querySelector('button'),async()=>{try{const value=await request('video-security/recover','POST',{code:new FormData(form).get('code')});form.reset();videoSecurity.acceptRecovery(value);await refresh();$('videoSecurityButton').click();notice('Recovery verified. Add a new passkey now.');}catch(e){$('recoverState').textContent=e.message;}});};
$('ownerSignIn').onclick=$('loginPasskey').onclick=()=>action($('ownerSignIn'),async()=>{await videoSecurity.ensureUnlocked();await refresh();});
$('logout').onclick=()=>action($('logout'),async()=>{await request('logout','POST',{});showLogin();});
$('refresh').onclick=()=>action($('refresh'),refresh);
$('accountButton').onclick=()=>{$('dashboard').hidden=true;$('google').hidden=false;};
function resetDeviceAccess(){
 $('googleform').reset();$('sdmFinish').reset();$('sdmConsent').removeAttribute('href');
 $('googleform').hidden=false;$('sdmAuthorize').hidden=true;$('sdmFeedback').textContent='';
}
$('closeGoogle').onclick=()=>{resetDeviceAccess();$('google').hidden=true;$('dashboard').hidden=false;};
$('sdmAgain').onclick=()=>{resetDeviceAccess();$('googleform').elements.projectId.focus();};
$('googleform').onsubmit=e=>{
 e.preventDefault();const form=e.currentTarget;
 action(form.querySelector('button'),async()=>{
  const inputs=Object.fromEntries([...new FormData(form)].map(([key,value])=>[key,value.trim()]));
  const result=await request('device-access/start','POST',inputs);
  form.reset();form.hidden=true;$('sdmGuide').open=false;$('sdmConsent').href=result.url;
  $('sdmFeedback').textContent='';$('sdmAuthorize').hidden=false;$('sdmConsent').focus();
 });
};
$('sdmFinish').onsubmit=e=>{
 e.preventDefault();const form=e.currentTarget;
 action(form.querySelector('button'),async()=>{
  const returnUrl=form.elements.returnUrl.value.trim();form.reset();
  try{
   const saved=await request('device-access/finish','POST',{returnUrl});
   resetDeviceAccess();$('google').hidden=true;await refresh();
   notice('Google authorized '+saved.devices+' device'+(saved.devices===1?'':'s')+'. Restart the bridge below to load the connection.');
  }catch(error){$('sdmFeedback').textContent=error.message;throw error;}
 });
};
$('restart').onclick=()=>{if(confirm('Restart the Nest connection? Accessories may be unavailable briefly.'))action($('restart'),async()=>{await request('restart','POST',{});notice('Restarting the connection. Allow a minute, then refresh.');setTimeout(()=>refresh().catch(()=>{}),15000);});};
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
 target.hidden=false;$('pairButton').textContent='Hide pairing details';$('pairButton').setAttribute('aria-expanded','true');
});
function updateSignInMethods(security){const hasPasskeys=Object.values(security.providers).some(Boolean);$('loginPasskey').hidden=!hasPasskeys;$('firstPasskey').hidden=!setup;$('localLoginFields').hidden=setup||!security.passwordFallback;$('loginbutton').classList.toggle('secondary',hasPasskeys);if(hasPasskeys)$('loginform').insertBefore($('loginPasskey'),$('localLoginFields'));}
function showConnection(hint='Confirming access to your home hub.') {document.body.classList.add('checking-access');$('connectionGate').hidden=false;$('connectionHint').textContent=hint;$('connectionRetry').hidden=true;}
function finishConnection(){document.body.classList.remove('checking-access');$('connectionGate').hidden=true;clearTimeout(recheckTimer);}
function scheduleRecheck(){clearTimeout(recheckTimer);recheckTimer=setTimeout(()=>void recheckAccess(),3000);}
async function recheckAccess(){if(checkingAccess)return;checkingAccess=true;showConnection();try{const b=await request('bootstrap');setup=b.setup;const security=await request('video-security/status');updateSignInMethods(security);videoSecurity.syncSession(security);if(setup){$('logintitle').textContent='Set up Starnest';$('loginhint').textContent='Create a passkey to protect your hub. Use the trusted local address on your setup computer.';$('loginbutton').textContent='Create account';$('loginform').elements.password.autocomplete='new-password';$('loginform').elements.password.minLength=1;showLogin();}else{try{await refresh();}catch(e){if(e.status===401&&b.passwordRequired)showLogin();else throw e;}}}catch(e){showConnection('Waiting for your home hub. We’ll check again shortly.');$('connectionRetry').hidden=false;scheduleRecheck();}finally{checkingAccess=false;}}
$('connectionRetry').onclick=()=>void recheckAccess();window.addEventListener('online',()=>{if(!$('connectionGate').hidden)void recheckAccess();});void recheckAccess();

$('settingsButton').onclick=()=>action($('settingsButton'),async()=>{const s=await request('settings');resetDeviceAccess();$('passwordRequired').checked=s.passwordRequired;$('passwordRequired').disabled=s.hasPasskeys;$('accessPolicyHint').textContent=s.hasPasskeys?'Passkeys are enabled, so everyone must sign in to open the portal.':'When switched off, your home network can open the dashboard overview. Changes to settings and access to recordings still require owner sign-in.';$('dashboard').hidden=true;$('google').hidden=true;$('recordingLibrary').hidden=true;$('recordingSettings').hidden=true;$('settings').hidden=false;});
$('closeSettings').onclick=()=>{$('settings').hidden=true;$('dashboard').hidden=false;};
$('settingsform').addEventListener('submit',e=>{e.preventDefault();action(e.target.querySelector('button'),async()=>{const required=$('passwordRequired').checked;await request('settings','POST',{passwordRequired:required});$('settings').hidden=true;if(required){await refresh();notice('Password protection is on. Your owner sign-in remains active.');}else{await refresh();notice('Password-free access is on for your home network.');}});});

setInterval(()=>{if(!$('dashboard').hidden&&!document.hidden)refresh().catch(()=>{});},30000);

// Dismiss only a genuine backdrop click, not a drag beginning inside a dialog.
for(const dialog of document.querySelectorAll('dialog')){let outside=false;const beyond=event=>{const r=dialog.getBoundingClientRect();return event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom;};dialog.addEventListener('pointerdown',event=>{outside=event.target===dialog&&beyond(event);});dialog.addEventListener('click',event=>{if(outside&&event.target===dialog&&beyond(event))dialog.close();outside=false;});}
