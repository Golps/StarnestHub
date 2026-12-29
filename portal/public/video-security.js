const names={icloud:'iCloud Keychain',google:'Google Password Manager','security-key':'Hardware security key'};
const from64=value=>Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
const to64=value=>btoa(String.fromCharCode(...new Uint8Array(value))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
function creation(options){return {...options,challenge:from64(options.challenge),user:{...options.user,id:from64(options.user.id)},excludeCredentials:options.excludeCredentials?.map(c=>({...c,id:from64(c.id)}))};}
function assertion(options){return {...options,challenge:from64(options.challenge),allowCredentials:options.allowCredentials?.map(c=>({...c,id:from64(c.id)}))};}
function responseJSON(credential){const r=credential.response;return {id:credential.id,rawId:to64(credential.rawId),type:credential.type,authenticatorAttachment:credential.authenticatorAttachment,clientExtensionResults:credential.getClientExtensionResults(),response:{clientDataJSON:to64(r.clientDataJSON),...(r.attestationObject?{attestationObject:to64(r.attestationObject),transports:r.getTransports?.()||[]}:{}),...(r.authenticatorData?{authenticatorData:to64(r.authenticatorData),signature:to64(r.signature),userHandle:r.userHandle?to64(r.userHandle):null}:{})}};}

// Keep enrollment and the browser credential prompt separate. Safari needs a
// fresh user gesture after the asynchronous options request.
export function createVideoSecurity({request,notice,onLock,onUnlock,onContinue}){
 const $=id=>document.getElementById(id);
 const settings=$('videoSecurityPanel'),unlock=$('videoUnlock');
 const feedback=$('videoSecurityState'),unlockFeedback=$('videoUnlockState');
 let state,expiry,pending,resolveUnlock,rejectUnlock,unlockAbort,loginAbort,enrollment,mode='';
 const hasKeys=value=>Object.values(value.providers).some(Boolean);
 const needsKey=value=>value.passkeyFirst&&!hasKeys(value)&&!value.passwordFallback;
 const post=(action,body={})=>request('video-security/'+action,'POST',body);
 function arm(value){
  state=value;
  clearTimeout(expiry);
  if(!value.locked&&value.expiresAt)expiry=setTimeout(markLocked,Math.max(0,value.expiresAt-Date.now()));
 }
 function markLocked(){
  arm({...state,locked:true,credentials:[]});
  mode='';
  cancelEnrollment();
  if(settings.open)settings.close();
  onLock?.();
 }
 function message(error){
  if(error?.name==='SecurityError')return 'Check that your browser trusts the hub certificate at '+(state?.passkeyAddress||'https://starnest.local')+'.';
  if(error?.name==='NotAllowedError')return 'Passkey request cancelled or timed out. Try again with your device unlocked.';
  if(error?.name==='InvalidStateError')return 'A passkey is already registered here. Try a different device or security key.';
  return error?.message||'Please try again.';
 }
 function passkeyReady(target,value){
  target.replaceChildren();
  target.hidden=false;
  if(location.hostname!==value.rpID){
   const link=document.createElement('a');
   link.href=value.passkeyAddress;
   link.textContent=value.rpID;
   target.append(document.createTextNode('Open '),link,document.createTextNode(' to use passkeys or recover access.'));
  }else if(!window.isSecureContext){
   target.textContent='Trust the hub’s HTTPS certificate before using a passkey.';
  }else if(!window.PublicKeyCredential||!navigator.credentials?.create||!navigator.credentials?.get){
   target.textContent='Use a browser and device that support passkeys.';
  }else target.hidden=true;
  return target.hidden;
 }
 function needField(id,needed){
  $(id).hidden=!needed;
  $(id).querySelector('input').disabled=!needed;
 }
 function configureLogin(value,setup){
  const keys=hasKeys(value),ready=passkeyReady($('loginAddress'),value);
  $('logintitle').textContent=setup?'Set up Starnest':'Sign in to Starnest';
  $('loginhint').textContent=setup?'Choose a password for your hub. You’ll connect Google next.':
   needsKey(value)?'Passkey setup wasn’t finished. Use a recovery code to continue.':
   keys?'Use a passkey saved on your device or security key.':'Use the account you chose when you set up this hub.';
  $('loginPasskey').hidden=setup||!keys;
  $('loginPasskey').disabled=!ready;
  const fields=$('localLoginFields');
  fields.hidden=fields.disabled=!setup&&!value.passwordFallback;
  const {username,password}=$('loginform').elements;
  if(setup&&!username.value)username.value='owner';
  password.minLength=setup?8:1;
  password.autocomplete=setup?'new-password':'current-password';
  needField('repeatPassword',setup);
  $('loginbutton').classList.toggle('secondary',keys);
  $('loginbutton').textContent=setup?'Create account':keys?'Sign in with password':'Sign in';
  $('recoverAccess').hidden=setup||!value.passwordFallback&&location.hostname!==value.rpID;
  needField('recoveryPassword',!setup&&value.passwordFallback);
  $('trustHub').hidden=setup;
  if(!setup&&needsKey(value))$('recoverAccess').open=true;
  if(!keys&&value.passwordFallback)$('loginAddress').hidden=true;
 }
 function finish(value){
  arm(value);
  const done=resolveUnlock;
  resolveUnlock=rejectUnlock=undefined;
  unlock.close();
  onUnlock?.();
  done?.();
 }
 // One request covers every enrolled passkey, so the browser finds the right one.
 async function usePasskey(signal){
  const challenge=await post('authenticate/options');
  if(signal.aborted)return;
  const credential=await navigator.credentials.get({publicKey:assertion(challenge.options),signal});
  if(signal.aborted)return;
  if(!credential)throw Error('No passkey was returned.');
  return post('authenticate/verify',{challengeId:challenge.challengeId,response:responseJSON(credential)});
 }
 // Resolves to true once signed in. Problems stay on the sign-in page.
 async function signInWithPasskey(){
  if(loginAbort)return false;
  const controller=new AbortController();
  loginAbort=controller;
  $('loginState').textContent='Follow the prompt on your device.';
  try{
   const value=await usePasskey(controller.signal);
   if(controller.signal.aborted)return false;
   arm(value);
   onUnlock?.();
   $('loginState').textContent='';
   return true;
  }catch(e){
   if(!controller.signal.aborted)$('loginState').textContent=message(e);
   return false;
  }finally{
   if(loginAbort===controller)loginAbort=undefined;
  }
 }
 function cancelPasskey(){
  loginAbort?.abort();
  loginAbort=undefined;
  $('loginState').textContent='';
 }
 function showUnlockPasskey(){
  $('unlockPasskey').hidden=true;
  $('unlockIntro').textContent='Sign in to manage this hub.';
  if(needsKey(state))$('unlockIntro').textContent='Use Recover access on the sign-in page to finish setting up your passkey.';
  if(!hasKeys(state)||!passkeyReady($('unlockIntro'),state))return;
  $('unlockIntro').hidden=false;
  $('unlockIntro').textContent='Sign in to manage this hub.';
  $('unlockPasskey').hidden=false;
 }
 async function tryUnlock(fn){
  if(unlockAbort)return;
  const controller=new AbortController();
  unlockAbort=controller;
  const controls=unlock.querySelectorAll('button:not(#closeVideoUnlock)');
  for(const button of controls)button.disabled=true;
  unlockFeedback.textContent='Verifying owner access…';
  try{
   const value=await fn(controller.signal);
   if(!controller.signal.aborted&&unlock.open)finish(value);
  }catch(e){
   if(!controller.signal.aborted)unlockFeedback.textContent=message(e);
  }finally{
   if(unlockAbort===controller)unlockAbort=undefined;
   for(const button of controls)button.disabled=false;
  }
 }
 function ensureUnlocked(force=false){
  if(pending)return pending;
  if(!force&&state&&!state.locked&&state.expiresAt>Date.now())return Promise.resolve();
  pending=(async()=>{
   const value=await request('video-security/status');
   arm(value);
   if(!force&&!value.locked)return;
   state={...value,locked:true};
   showUnlockPasskey();
   $('passwordSignIn').hidden=!state.passwordFallback;
   $('passwordSignIn').open=state.passwordFallback&&!hasKeys(state);
   unlockFeedback.textContent='';
   document.body.classList.add('video-unlocking');
   return new Promise((resolve,reject)=>{
    resolveUnlock=resolve;
    rejectUnlock=reject;
    unlock.showModal();
   });
  })().finally(()=>{pending=undefined;});
  return pending;
 }
 $('videoUnlockForm').onsubmit=event=>{
  event.preventDefault();
  const data=Object.fromEntries(new FormData(event.currentTarget));
  event.currentTarget.reset();
  return tryUnlock(()=>post('unlock',data));
 };
 $('unlockPasskey').onclick=()=>tryUnlock(usePasskey);
 $('closeVideoUnlock').onclick=()=>unlock.close();
 unlock.addEventListener('close',()=>{
  unlockAbort?.abort();
  document.body.classList.remove('video-unlocking');
  $('videoUnlockForm').reset();
  rejectUnlock?.(Error('Owner sign-in cancelled. Protected controls remain locked.'));
  resolveUnlock=rejectUnlock=undefined;
 });
 async function secured(fn){
  await ensureUnlocked();
  try{return await fn();}catch(e){
   if(e.status!==423)throw e;
   if(needsKey(state))throw Error('Setup expired. Lock owner access and use Recover access to create a new passkey.');
   await ensureUnlocked(true);
   return fn();
  }
 }
 function clearBackup(){
  $('verifyBackup').reset();
  $('verifyBackup').hidden=true;
 }
 function cancelEnrollment(){
  enrollment?.controller.abort();
  enrollment=undefined;
  $('ownerApproval').hidden=true;
 }
 async function refreshSecurity(){
  const value=await request('video-security/status');
  arm(value);
  if(value.locked){markLocked();return;}
  renderSecurity();
 }
 function setFeedback(text){
  if(mode==='setup'&&text.startsWith('Setup expired'))$('lockVideosNow').hidden=false;
  feedback.textContent=text;
  if(text)feedback.scrollIntoView?.({block:'nearest'});
 }
 async function chooseProvider(provider){
  if(enrollment)return;
  const task={provider,controller:new AbortController()};
  enrollment=task;
  feedback.textContent='';
  clearBackup();
  $('videoSecurityProviders').hidden=true;
  $('fallbackSettings').hidden=true;
  $('ownerApproval').hidden=false;
  $('ownerIntro').textContent=names[provider];
  $('approvalText').textContent='Preparing your passkey…';
  $('createPasskey').disabled=true;
  try{
   const challenge=await secured(()=>post('register/options',{provider}));
   if(enrollment!==task)return;
   task.challenge=challenge;
   $('approvalText').textContent=provider==='security-key'?'Connect your security key. Follow the prompt to verify with its PIN or biometric sensor.':'Approve the prompt on your device. Your browser chooses which password manager offers to save the passkey.';
   $('createPasskey').disabled=false;
   $('createPasskey').focus();
  }catch(e){
   if(enrollment!==task)return;
   cancelEnrollment();
   renderSecurity();
   setFeedback(message(e));
  }
 }
 $('cancelEnrollment').onclick=()=>{
  const provider=enrollment?.provider;
  cancelEnrollment();
  renderSecurity();
  settings.querySelector('[data-provider="'+provider+'"]')?.focus();
 };
 $('createPasskey').onclick=async()=>{
  const task=enrollment;
  if(!task?.challenge)return;
  const {controller,challenge}=task;
  $('createPasskey').disabled=true;
  $('approvalText').textContent='Follow the prompt on your device.';
  try{
   const credential=await navigator.credentials.create({publicKey:creation(challenge.options),signal:controller.signal});
   if(enrollment!==task)return;
   if(!credential)throw Error('No passkey was created.');
   $('cancelEnrollment').disabled=true;
   const value=await post('register/verify',{challengeId:challenge.challengeId,response:responseJSON(credential)});
   if(enrollment!==task)return;
   cancelEnrollment();
   arm(value);
   if(mode){
    $('ownerTitle').textContent='Passkey saved';
    $('ownerIntro').textContent='You can sign in with '+names[task.provider]+'. Add a second passkey later in Sign-in & recovery.';
    $('ownerContinue').hidden=false;
    $('closeVideoSecurity').hidden=false;
    $('ownerContinue').focus();
   }else{
    renderSecurity();
    setFeedback('Passkey added to '+names[task.provider]+'.');
   }
  }catch(e){
   if(enrollment!==task)return;
   cancelEnrollment();
   renderSecurity();
   setFeedback(e.status===423&&needsKey(state)?'Setup expired. Lock owner access and use Recover access.':message(e));
  }finally{$('cancelEnrollment').disabled=false;}
 };

 async function editMethod(control,action){
  control.disabled=true;
  feedback.textContent='';
  try{
   await secured(action);
   await refreshSecurity();
  }catch(error){
   if(state&&!state.locked)renderSecurity();
   setFeedback(message(error));
  }finally{control.disabled=false;}
 }
 function renderProvider(provider,name,ready){
  const credentials=(state.credentials||[]).filter(c=>c.provider===provider);
  const group=document.createElement('article');
  group.className='securityprovider';
  if(credentials.length){
   const row=document.createElement('label');
   row.className='switchrow';
   const toggle=document.createElement('input');
   toggle.type='checkbox';
   toggle.className='switch';
   toggle.setAttribute('role','switch');
   toggle.checked=state.providers[provider];
   toggle.onchange=()=>{
    const enabled=toggle.checked;
    return editMethod(toggle,()=>post('provider',{provider,enabled}));
   };
   row.append(document.createTextNode(name),toggle);
   group.append(row);
  }
  for(const credential of credentials){
   const line=document.createElement('div');
   line.className='securitycredential';
   const title=document.createElement('span');
   const date=credential.created?new Date(credential.created).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}):'';
   title.textContent=date?'Added '+date:credential.label;
   const remove=document.createElement('button');
   remove.type='button';
   remove.className='subtle';
   remove.textContent='Remove';
   remove.setAttribute('aria-label','Remove '+name+' '+title.textContent);
   remove.onclick=()=>{
    if(confirm('Remove this passkey from Starnest? Devices using this method will need to sign in again.')){
     return editMethod(remove,()=>post('remove',{id:credential.id}));
    }
   };
   line.append(title,remove);
   group.append(line);
  }
  const add=document.createElement('button');
  add.type='button';
  add.className='subtle addpasskey';
  add.dataset.provider=provider;
  add.textContent=credentials.length?'Add another':name;
  add.setAttribute('aria-label','Add '+name+' passkey');
  add.disabled=!ready;
  add.onclick=()=>chooseProvider(provider);
  group.append(add);
  $('videoSecurityProviders').append(group);
 }
 function renderSecurity(){
  clearBackup();
  $('ownerTitle').textContent=mode==='setup'?'Create your passkey':mode==='recovery'?'Add a new passkey':'Sign-in & recovery';
  $('ownerIntro').textContent=mode==='setup'?'Choose where to save your passkey. Finish within five minutes to keep access to this hub.':
   mode==='recovery'?'Choose a sign-in method you can still use. Remove lost passkeys after you test the new one.':
   hasKeys(state)?'Add and test a second passkey. If you lose access, you’ll need an administrator terminal on the hub.':
   'Add a passkey to sign in without your password.';
  $('closeVideoSecurity').hidden=mode==='setup';
  $('ownerContinue').hidden=true;
  $('lockVideosNow').hidden=!!mode;
  $('fallbackSettings').hidden=state.passkeyFirst===true||!!mode;
  $('videoPasswordFallback').checked=state.passwordFallback;
  $('fallbackHint').textContent=state.passwordFallback?'Sign in with a passkey before turning off password backup.':'Verify your local administrator login to turn this on.';
  const ready=passkeyReady($('passkeyAddressHint'),state);
  const target=$('videoSecurityProviders');
  target.replaceChildren();
  target.hidden=false;
  for(const [provider,name] of Object.entries(names))renderProvider(provider,name,ready);
  if(mode==='setup'&&state.expiresAt-Date.now()<=600000){
   target.hidden=true;
   $('ownerIntro').textContent='Setup expired. Lock owner access, then use Recover access on the sign-in page.';
   $('lockVideosNow').hidden=false;
  }
 }
 const fallback=$('videoPasswordFallback');
 fallback.onchange=async()=>{
  if(fallback.checked){
   fallback.checked=false;
   $('verifyBackup').hidden=false;
   $('verifyBackup').elements.username.focus();
   return;
  }
  if(!confirm('Turn off password backup? Test a second passkey first. If you lose all passkeys, recovery requires administrator access to the hub’s terminal.')){
   fallback.checked=state.passwordFallback;
   return;
  }
  await editMethod(fallback,()=>post('password-fallback',{enabled:false}));
 };
 $('cancelBackup').onclick=clearBackup;
 $('verifyBackup').onsubmit=async event=>{
  event.preventDefault();
  const form=event.currentTarget;
  const data=Object.fromEntries(new FormData(form));
  form.reset();
  await editMethod(form.querySelector('button'),()=>post('password-fallback',{enabled:true,...data}));
  if(state?.passwordFallback&&!state.locked)setFeedback('Password backup verified and enabled.');
 };
 async function openSecurity(intent=''){
  if(settings.open)return;
  await ensureUnlocked();
  mode=intent;
  if(!intent){
   await refreshSecurity();
   if(!state||state.locked)return;
  }else renderSecurity();
  feedback.textContent='';
  settings.showModal();
 }
 $('videoSecurityButton').onclick=()=>openSecurity().catch(e=>notice(message(e)));
 $('ownerContinue').onclick=()=>{
  mode='';
  settings.close();
  onContinue?.();
 };
 $('closeVideoSecurity').onclick=()=>settings.close();
 settings.addEventListener('cancel',event=>{
  if(mode==='setup'&&needsKey(state))event.preventDefault();
 });
 settings.addEventListener('close',()=>{
  clearBackup();
  cancelEnrollment();
  if(mode==='setup'&&state&&!state.locked&&needsKey(state)){
   renderSecurity();
   settings.showModal();
   return;
  }
  mode='';
  $('videoSecurityProviders').replaceChildren();
 });
 $('lockVideosNow').onclick=async()=>{
  try{await post('lock');markLocked();}catch(e){setFeedback(message(e));}
 };
 return {
  ensureUnlocked,signInWithPasskey,markLocked,configureLogin,openSecurity,
  resumeSetup(value){if(!value.locked&&needsKey(value))return openSecurity('setup');},
  syncSession(value){cancelPasskey();arm(value);},
  async extend(){
   if(state&&!state.locked&&!pending&&!enrollment)arm(await post('extend'));
  },
  acceptRecovery(value){cancelPasskey();arm(value);},
  reset(){
   state=undefined;
   mode='';
   clearTimeout(expiry);
   cancelPasskey();
   cancelEnrollment();
   if(unlock.open)unlock.close();
   if(settings.open)settings.close();
   $('recoverForm').reset();
   $('recoverAccess').open=false;
   $('recoverState').textContent='';
   $('loginform').reset();
  }
 };
}

