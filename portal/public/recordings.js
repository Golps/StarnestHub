import {categoryIcon,categoryStyle,makeActivityPicker} from './picker.js';

export function createRecordings({request,notice,showDashboard,onView=()=>{}}) {
 const $=id=>document.getElementById(id);
 let viewing,browsingOlder=false,snapshot,draft,clips=[],cursor=null,pendingLoad,renderedDay,librarySignature='',generation=0;
 let lastSummary,summarySequence=0;
 const retiredInstances=new Set();
 const clipIds=new Set();
 let dirty=false,saving=false,baseline,returnTo='settings',editingCamera,editTicket=0;
 const editor=$('cameraMediaEditor');
 const activityPicker=makeActivityPicker($('clipCategory'));
 const clipCount=n=>n+' '+(n===1?'clip':'clips');
 const previews=new Map();const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
 function updatePreviews(){
   let playing=0;
   for(const [video,row]of previews){
     const should=row.visible&&!$('recordingLibrary').hidden&&!$('clipViewer').open&&!document.hidden&&!reducedMotion.matches&&playing<2;
     if(should){
       playing++;
       if(!video.src)video.src=video.dataset.source;
       if(video.ended)video.currentTime=0;
       if(video.paused)void video.play().catch(()=>{});
     }else{
       video.pause();
     }
   }
 }
 function unload(video){
   video.pause();
   video.removeAttribute('src');
   video.load();
 }
 const preloadObserver=new IntersectionObserver(entries=>{
   for(const entry of entries){
     const video=entry.target;
     if(!previews.has(video))continue;
     if(entry.isIntersecting&&!reducedMotion.matches&&!video.src){
       video.preload='auto';
       video.src=video.dataset.source;
       video.load();
     }else if(!entry.isIntersecting&&video.src){
       // Pages stay in place, so free the video of cards scrolled far away.
       video.classList.remove('previewplaying');
       unload(video);
     }
   }
 },{rootMargin:'180px 0px'});
 const previewObserver=new IntersectionObserver(entries=>{
   for(const entry of entries){
     const row=previews.get(entry.target);
     if(row)row.visible=entry.isIntersecting;
   }
   updatePreviews();
 },{threshold:.25});
 function clearPreviews(){
   renderedDay=undefined;
   previewObserver.disconnect();
   preloadObserver.disconnect();
   for(const video of previews.keys())unload(video);
   previews.clear();
 }
 document.addEventListener('visibilitychange',updatePreviews);reducedMotion.addEventListener('change',updatePreviews);
 const common=['person','vehicle','animal','package-delivered','package-retrieved','doorbell','motion'];
 const bytes=value=>value>=1e9?(value/1e9).toFixed(1)+' GB':value>=1e6?(value/1e6).toFixed(1)+' MB':Math.round(value/1024)+' KB';
 const dateFormat=()=>new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'medium'});
 // Local calendar days, which are 23 or 25 hours long when the clocks change.
 const midnight=(value,offset=0)=>{const day=new Date(value);return new Date(day.getFullYear(),day.getMonth(),day.getDate()+offset).getTime();};
 const dayInput=value=>{const day=new Date(value),two=n=>String(n).padStart(2,'0');return day.getFullYear()+'-'+two(day.getMonth()+1)+'-'+two(day.getDate());};

 function hideOthers(section){
   if(section!=='recordingLibrary'){clearPreviews();librarySignature='';}
   for(const id of ['dashboard','google','settings','recordingSettings','recordingLibrary'])$(id).hidden=id!==section;
   onView(section);
   if(section==='recordingSettings')$('videoHeading').focus();
   if(section==='recordingLibrary')$('recordingsHeading').focus();
 }
 function clearSecret(){
   editTicket++;
   for(const input of document.querySelectorAll('.rtspaddress'))input.value='';
 }
 function mustConfirm(){return !$('recordingSettings').hidden&&dirty;}
 window.addEventListener('beforeunload',event=>{
   if(!mustConfirm())return;
   event.preventDefault();
   event.returnValue=true;
 });
 function leave({pending=false}={}){
   if(saving){notice('Wait for video settings to finish saving.');return false;}
   if(mustConfirm()&&!confirm('Discard unsaved video settings?'))return false;
   generation++;
   pendingLoad=undefined;
   if(!pending)dirty=false;
   clearSecret();
   if(editor.open)editor.close();
   if($('clipViewer').open)$('clipViewer').close();
   activityPicker.close();
   clearPreviews();
   librarySignature='';
   return true;
 }
 function switchRow(title,value,change,description){
   const row=document.createElement('label');
   row.className='switchrow';
   const copy=document.createElement('span');
   copy.textContent=title;
   const input=document.createElement('input');
   input.type='checkbox';
   input.className='switch';
   input.setAttribute('role','switch');
   input.setAttribute('aria-label',title);
   input.checked=value;
   input.onchange=()=>change(input.checked);
   row.append(copy,input);
   if(description)input.title=description;
   return row;
 }
 function stateText(text,warning=false){
   $('mediaSaveState').textContent=text;
   $('mediaSaveState').classList.toggle('warning',warning);
 }
 function settingsData(){
  draft.rtspEnabled=$('rtspEnabled').checked;
  draft.recordingEnabled=$('recordingEnabled').checked;
  draft.autoOverwrite=$('autoOverwrite').checked;
  draft.maxStorageGB=Number($('storageLimit').value);
  const days=$('retentionDays');
  draft.retentionDays=!draft.autoOverwrite&&!days.checkValidity()?snapshot.settings.retentionDays:Number(days.value);return draft;
 }

 function updateStatus(){
   const status=snapshot.engine?.error;
   stateText(dirty?'Unsaved changes':(status||'Changes take effect after you save.'),!dirty&&!!status);
   $('saveMediaSettings').disabled=!dirty||saving;
 }
 function updateDraft(){
   dirty=JSON.stringify(settingsData())!==baseline;
   masterState();
   updateStatus();
 }
 function masterState(){
   $('retentionDays').disabled=!$('autoOverwrite').checked;
   $('overwriteHint').textContent=$('autoOverwrite').checked?'Older clips are removed at the storage or age limit.':'Recording pauses when storage fills. Existing clips stay until you delete them.';
   const selected=key=>snapshot.cameras.filter(c=>chosen(c)[key]).length;
   $('recordingHint').textContent=!$('recordingEnabled').checked?'Recording is off. Your camera selections are kept.':
     selected('record')?'Selected cameras save clips on this hub. Choose a camera to edit its recording mode.':'Choose at least one camera below to start saving clips.';
   $('rtspHint').textContent=!$('rtspEnabled').checked?'External streaming is off. Local recording works independently.':
     selected('rtsp')?'Save changes, then open feed details for each camera’s private address.':'Choose cameras below to share with an external recorder on your home network.';
 }
 function fillSettings(result){
   snapshot=result;
   draft=structuredClone(result.settings);
   for(const id of ['rtspEnabled','recordingEnabled','autoOverwrite'])$(id).checked=draft[id];
   $('storageLimit').value=draft.maxStorageGB;
   $('retentionDays').value=draft.retentionDays;
   renderCameras();
   masterState();
   baseline=JSON.stringify(draft);
   dirty=false;
   updateStatus();
   const storage=snapshot.storage;
   $('recordingEncryption').textContent=storage.encryptedAtRest?'Clips are encrypted. The key is on the system drive, so keep both drives secure.':'Clips on this hub are unencrypted.';
   $('storageUsage').textContent=bytes(storage.usedBytes)+' of '+draft.maxStorageGB+' GB used · '+clipCount(storage.clips)+' · '+bytes(storage.freeBytes)+' free on disk';
   $('storageMeter').max=storage.limitBytes||draft.maxStorageGB*1e9;
   $('storageMeter').value=storage.usedBytes;
 }
 async function openSettings(tab='recording',cameraId){
   const origin=!$('recordingLibrary').hidden?'recordingLibrary':!$('settings').hidden?'settings':'dashboard';
   if(!leave({pending:true}))return;
   const epoch=generation;
   const result=await request('media/status');
   if(epoch!==generation)return;
   returnTo=origin;
   $('closeRecordingSettings').textContent='← '+({settings:'Back to settings',recordingLibrary:'Recordings',dashboard:'Overview'}[origin]);
   hideOthers('recordingSettings');
   fillSettings(result);
   setTab(tab);
   if(cameraId&&tab!=='storage'){
     const camera=snapshot.cameras.find(c=>c.id===cameraId);
     if(camera)openCamera(camera,tab);
     else stateText('Choose your camera below. It may still be connecting.',true);
   }
 }
 function cameraKind(camera){
   return /doorbell/i.test(camera.model)?'Doorbell':/floodlight/i.test(camera.model)?'Floodlight camera':'Camera';
 }
 function cameraPicture(camera,image=document.createElement('img')){
   image.alt='';
   image.hidden=true;
   image.removeAttribute('src');
   image.className='mediadeviceimage';
   image.onload=()=>{image.hidden=false;};
   image.onerror=()=>{image.hidden=true;};
   if(camera.image&&!/\/(?:accessory\.svg|home-away\.png|weather\.png)$/.test(camera.image))image.src=camera.image;
   return image;
 }
 function chosen(camera){
   let row=draft.cameras.find(r=>r.id===camera.id);
   if(!row){
     row={id:camera.id,rtsp:false,record:false,mode:'events',categories:['person']};
     draft.cameras.push(row);
   }
   return row;
 }
 function rowSummary(row,type){
   return type==='rtsp'?(row.rtsp?'Feed selected':'Feed off'):!row.record?'Recording off':row.mode==='continuous'?'Continuous recording':row.categories.map(k=>snapshot.categories[k]).join(' · ')||'Choose activity';
 }
 function setTab(tab){
   clearSecret();
   if($('cameraMediaEditor').open)$('cameraMediaEditor').close();
   for(const button of $('mediaTabs').querySelectorAll('[role=tab]')){
     const selected=button.dataset.tab===tab;
     button.setAttribute('aria-selected',String(selected));
     button.tabIndex=selected?0:-1;
   }
   for(const id of ['recording','rtsp','storage'])$(id+'Panel').hidden=id!==tab;
 }
 for(const button of $('mediaTabs').querySelectorAll('[role=tab]')){
   button.onclick=()=>setTab(button.dataset.tab);
   button.onkeydown=event=>{
     const tabs=[...$('mediaTabs').querySelectorAll('[role=tab]')];
     let index=tabs.indexOf(button);
     if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
     event.preventDefault();
     index=event.key==='Home'?0:event.key==='End'?tabs.length-1:(index+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;
     setTab(tabs[index].dataset.tab);
     tabs[index].focus();
   };
 }
 function renderCameras(){
  for(const type of ['recording','rtsp']){
   const target=$(type==='recording'?'recordingCameras':'rtspCameras');target.replaceChildren();
   if(!snapshot.cameras.length){
     const p=document.createElement('p');
     p.className='emptycopy';
     p.textContent='Waiting for cameras from the bridge. Include cameras in Apple Home to use the shared connection.';
     target.append(p);
     continue;
   }
   for(const camera of snapshot.cameras){
    const row=chosen(camera),card=document.createElement('article');card.className='mediacamerarow';
    const edit=document.createElement('button');
    edit.type='button';
    edit.className='mediacameraopen';
    edit.setAttribute('aria-label',(type==='recording'?'Recording settings for ':'RTSP details for ')+camera.name);
    const copy=document.createElement('span');
    copy.className='mediacameracopy';
    const name=document.createElement('strong');
    name.textContent=camera.name;
    const subtitle=document.createElement('span');
    subtitle.textContent=cameraKind(camera)+' · '+rowSummary(row,type);
    const affordance=document.createElement('span');
    affordance.className='cameraoptionhint';
    affordance.textContent=type==='recording'?'Recording options ›':'Feed details ›';
    copy.append(name,subtitle,affordance);
    edit.append(cameraPicture(camera),copy);
    edit.onclick=()=>openCamera(camera,type);
    const toggle=document.createElement('input');
    toggle.type='checkbox';
    toggle.className='switch';
    toggle.setAttribute('role','switch');
    toggle.setAttribute('aria-label',(type==='recording'?'Record ':'RTSP feed for ')+camera.name);
    toggle.checked=type==='recording'?row.record:row.rtsp;
    toggle.onchange=()=>{
      row[type==='recording'?'record':'rtsp']=toggle.checked;
      subtitle.textContent=cameraKind(camera)+' · '+rowSummary(row,type);
      updateDraft();
    };
    const switchArea=document.createElement('label');
    switchArea.className='camera-switch';
    switchArea.append(toggle);
    card.append(edit,switchArea);
    target.append(card);
   }
  }
 }
 function editorState(text,warning=false){
   $('cameraEditorStatus').textContent=text;
   $('cameraEditorStatus').classList.toggle('warning',warning);
 }
 function openCamera(camera,type){
   editingCamera=camera.id;
   clearSecret();
   const row=structuredClone(chosen(camera)),content=$('cameraEditorContent');
   content.replaceChildren();
   $('editorCameraName').textContent=camera.name;
   $('editorCameraKind').textContent=cameraKind(camera)+' · '+(type==='recording'?'Recording':'RTSP feed');
   cameraPicture(camera,$('editorCameraImage'));
   editorState('Save changes in Video settings to apply.');
   const edited=()=>editorState('Choose Done, then save your changes.');
   $('doneCameraMediaEditor').onclick=()=>{
     if(type==='recording'&&row.record&&row.mode==='events'&&!row.categories.length){
       editorState('Choose an activity or continuous recording.',true);
       return;
     }
     Object.assign(chosen(camera),row);
     updateDraft();
     editor.close();
     renderCameras();
     $(type+'Cameras').querySelectorAll('.mediacameraopen')[snapshot.cameras.indexOf(camera)]?.focus();
   };
  if(type==='recording'){
   content.append(switchRow('Save local recordings',row.record,value=>{row.record=value;edited();}));
   const mode=document.createElement('label');
   mode.className='recordingmode';
   const label=document.createElement('span');
   label.textContent='Recording mode';
   const select=document.createElement('select');
   select.id='camera-recording-mode';
   for(const[value,text]of [['events','Selected activity'],['continuous','Continuous · 1-minute clips']])select.append(new Option(text,value));
   select.value=row.mode;
   mode.append(label,select);
   content.append(mode);
   const activity=document.createElement('div');
   activity.className='editoractivity';
   const heading=document.createElement('h3');
   heading.textContent='Save these activities';
   const hint=document.createElement('p');
   hint.className='footnote';
   hint.textContent='Clips are saved for any selected event that Google reports. Labels vary by camera.';
   activity.append(heading,hint);
   const addCategory=(key,target)=>{
     const category=switchRow(snapshot.categories[key],row.categories.includes(key),value=>{
       row.categories=value?[...new Set([...row.categories,key])]:row.categories.filter(v=>v!==key);
       edited();
     });
     category.classList.add('tone-'+categoryStyle(key).tone);
     category.querySelector('span').prepend(categoryIcon(key));
     target.append(category);
   };
   const main=document.createElement('div');
   main.className='categoryswitches';
   for(const key of common.filter(k=>snapshot.categories[k]))addCategory(key,main);
   activity.append(main);
   const more=document.createElement('details');
   more.className='morecategories';
   const summary=document.createElement('summary');
   summary.textContent='More activity types';
   const extra=document.createElement('div');
   extra.className='categoryswitches';
   for(const key of Object.keys(snapshot.categories).filter(k=>!common.includes(k)))addCategory(key,extra);
   if(extra.children.length){
     more.append(summary,extra);
     activity.append(more);
   }
   activity.hidden=row.mode!=='events';
   content.append(activity);
   select.onchange=()=>{
     row.mode=select.value;
     activity.hidden=row.mode!=='events';
     edited();
   };
  }else{
   content.append(switchRow('Enable RTSP feed',row.rtsp,value=>{
     row.rtsp=value;
     edited();
   }));
   const hint=document.createElement('p');
   hint.className='editortext';
   hint.textContent='For an external recorder on your home network. This feed is independent of local clips and activity filters.';
   content.append(hint);
   const saved=snapshot.settings.rtspEnabled&&snapshot.settings.cameras.some(r=>r.id===camera.id&&r.rtsp);
   const button=document.createElement('button');
   button.type='button';
   button.className='secondary';
   button.textContent='Show connection details';
   button.disabled=!saved;
   const box=document.createElement('div');
   box.className='rtspdetails';
   content.append(button,box);
   if(!saved){
     const message=document.createElement('p');
     message.className='footnote';
     message.textContent='Enable RTSP and this feed, then save video settings to get its address.';
     content.append(message);
   }
   button.onclick=async()=>{
     button.disabled=true;
     const epoch=editTicket,id=camera.id;
     try{
       const auth=await request('media/rtsp-credentials');
       if(epoch!==editTicket||editingCamera!==id||!$('cameraMediaEditor').open)return;
       const address=document.createElement('input');
       address.className='rtspaddress';
       address.type='password';
       address.readOnly=true;
       address.value='rtsps://'+encodeURIComponent(auth.username)+':'+encodeURIComponent(auth.password)+'@'+(snapshot.rtspHost||'starnest.local')+':'+snapshot.rtspPort+'/'+id;
       address.setAttribute('aria-label','Private RTSP address');
       const actions=document.createElement('div');
       actions.className='inlineactions';
       const reveal=document.createElement('button');
       reveal.type='button';
       reveal.className='subtle';
       reveal.textContent='Show address';
       reveal.onclick=()=>{
         address.type=address.type==='password'?'text':'password';
         reveal.textContent=address.type==='password'?'Show address':'Hide address';
       };
       const copy=document.createElement('button');
       copy.type='button';
       copy.className='secondary';
       copy.textContent='Copy address';
       copy.onclick=async()=>{
         try{
           await navigator.clipboard.writeText(address.value);
           editorState('RTSP address copied. Treat it like a password.');
         }catch{
           editorState('Reveal and copy the address manually.');
         }
       };
       actions.append(reveal,copy);
       const trust=document.createElement('p');
       trust.className='footnote';
       trust.textContent='Use RTSPS over TCP and trust this hub’s streaming certificate in your recorder. Do not disable certificate verification.';
       const download=document.createElement('button');
       download.type='button';
       download.className='secondary';
       download.textContent='Download streaming certificate';
       download.onclick=async()=>{
         try{
           const cert=await request('media/rtsp-certificate');
           if(epoch!==editTicket||editingCamera!==id||!$('cameraMediaEditor').open)return;
           const url=URL.createObjectURL(new Blob([cert.pem],{type:'application/x-pem-file'}));
           const link=document.createElement('a');
           link.href=url;
           link.download='starnest-streaming.crt';
           link.click();
           setTimeout(()=>URL.revokeObjectURL(url),1000);
           trust.textContent='Trust this certificate in your recorder. SHA-256 fingerprint: '+cert.fingerprint;
         }catch(e){
           if(epoch===editTicket)editorState(e.message,true);
         }
       };
       box.replaceChildren(address,actions,trust,download);
       button.hidden=true;
       reveal.focus();
     }catch(e){
       if(epoch===editTicket)editorState(e.message,true);
     }finally{
       button.disabled=false;
     }
   };
  }
  $('cameraMediaEditor').showModal();
 }

 $('closeCameraMediaEditor').onclick=()=>editor.close();
 editor.addEventListener('close',()=>{
   if(editor.open)return;
   clearSecret();
   editingCamera=undefined;
   $('cameraEditorContent').replaceChildren();
   $('doneCameraMediaEditor').onclick=null;
 });
 $('recordingSettingsButton').onclick=$('openRecordingSettings').onclick=()=>openSettings().catch(e=>notice(e.message));
 $('closeRecordingSettings').onclick=()=>{
   if(returnTo==='recordingLibrary')return openLibrary().catch(e=>notice(e.message));
   if(!leave())return;
   if(returnTo==='dashboard')showDashboard();
   else {hideOthers('settings');$('recordingSettingsButton').focus();}
 };
 for(const id of ['rtspEnabled','recordingEnabled','autoOverwrite'])$(id).onchange=updateDraft;
 for(const id of ['storageLimit','retentionDays'])$(id).oninput=updateDraft;
 $('mediaSettingsForm').onsubmit=async event=>{
   event.preventDefault();
   if(!dirty||saving)return;
   for(const id of ['storageLimit','retentionDays']){
     const input=$(id);
     if(!input.disabled&&!input.checkValidity()){
       setTab('storage');
       input.reportValidity();
       return;
     }
   }
   const missing=snapshot.cameras.find(camera=>{
     const row=chosen(camera);
     return row.record&&row.mode==='events'&&!row.categories.length;
   });
   if(missing){
     setTab('recording');
     openCamera(missing,'recording');
     editorState('Choose an activity or continuous recording.',true);
     return;
   }
   const epoch=generation;
   const form=$('mediaSettingsForm');
   saving=true;
   form.inert=true;
   $('saveMediaSettings').disabled=true;
   stateText('Saving settings…');
   try {
     const result=await request('media/settings','POST',settingsData());
     if(epoch!==generation)return;
     clearSecret();
     fillSettings(result);
     stateText(snapshot.engine?.error||'Settings saved.',!!snapshot.engine?.error);
   }catch(e){if(epoch===generation)stateText(e.message,true);}
   finally{
     if(epoch===generation){
       saving=false;
       form.inert=false;
       $('saveMediaSettings').disabled=!dirty;
     }
   }
 };
 function libraryStatus(text,warning=false){
   $('libraryStatus').textContent=text;
   $('libraryStatus').classList.toggle('warning',warning);
 }
 function showStorage(){
   $('libraryStorage').textContent=clipCount(snapshot.storage.clips)+' · '+bytes(snapshot.storage.usedBytes)+' used';
 }
 function applyLibrarySummary(summary,sequence){
   if(!summary)return;
   if(lastSummary){
     // The recorder's clip revision orders list and delete responses. A
     // restart resets that revision, so order distinct instances by request.
     if(summary.instance===lastSummary.instance&&summary.revision<lastSummary.revision)return;
     if((summary.instance!==lastSummary.instance||summary.revision===lastSummary.revision)&&
        sequence<lastSummary.sequence)return;
     if(summary.instance!==lastSummary.instance){
       // A response from the previous process can finish after its replacement
       // even if its request started later.
       retiredInstances.add(lastSummary.instance);
       if(retiredInstances.size>8)retiredInstances.delete(retiredInstances.values().next().value);
     }
   }
   lastSummary={instance:summary.instance,revision:summary.revision,sequence:Math.max(sequence,lastSummary?.sequence??0)};
   snapshot.storage.clips=summary.clips;
   snapshot.storage.usedBytes=summary.usedBytes;
   (snapshot.engine??={}).error=summary.error;
   showStorage();
 }
 function showLibraryStatus(){
   libraryStatus(snapshot.engine?.error||(browsingOlder?'Auto-refresh paused while you browse older clips. Select Refresh for the latest.':''),!!snapshot.engine?.error);
 }
 async function openLibrary(){
   if(!leave({pending:true}))return;
   const epoch=generation;
   const result=await request('media/status');
   if(epoch!==generation)return;
   dirty=false;
   snapshot=result;
   lastSummary=undefined;
   retiredInstances.clear();
   if($('recordingLibrary').hidden)hideOthers('recordingLibrary');
   const camera=$('clipCamera'),chosenCamera=camera.value;
   camera.replaceChildren(new Option('All cameras',''));
   for(const row of snapshot.cameras)camera.append(new Option(row.name,row.id));
   camera.value=snapshot.cameras.some(row=>row.id===chosenCamera)?chosenCamera:'';
   const category=$('clipCategory'),selectedCategories=[...category.selectedOptions].map(o=>o.value);
   category.replaceChildren(new Option('Continuous','continuous'));
   for(const[key,name]of Object.entries(snapshot.categories))category.append(new Option(name,key));
   for(const option of category.options)option.selected=selectedCategories.includes(option.value);
   activityPicker.sync();
   showStorage();
   $('clipDay').max=dayInput(Date.now());
   await loadClips(false);
 }
 async function loadClips(more=false){
   if(more&&pendingLoad)return;
   const epoch=generation,ticket={deleted:new Set()},sequence=++summarySequence;
   pendingLoad=ticket;
   const button=$('loadMoreClips');
   button.disabled=true;
   try{
     const query=new URLSearchParams();
     if($('clipCamera').value)query.set('camera',$('clipCamera').value);
     for(const option of $('clipCategory').selectedOptions)if(option.value)query.append('category',option.value);
     if($('clipDay').value){
       const chosenDay=new Date($('clipDay').value+'T00:00');
       query.set('from',midnight(chosenDay));
       query.set('until',midnight(chosenDay,1));
     }
     if(more&&cursor)query.set('cursor',cursor);
     const result=await request('media/clips?'+query);
     if(epoch!==generation||ticket!==pendingLoad||retiredInstances.has(result.summary?.instance))return;
     browsingOlder=more;
     if(!more){clips=[];clipIds.clear();}
     // A deletion can finish while this page is in flight.
     const offset=clips.length;
     for(const clip of result.clips){
       if(clipIds.has(clip.id)||ticket.deleted.has(clip.id))continue;
       clipIds.add(clip.id);
       clips.push(clip);
     }
     cursor=ticket.deleted.has(result.nextCursor)?clips.at(-1)?.id:result.nextCursor;
     applyLibrarySummary(result.summary,sequence);
     renderClips(offset);
     showLibraryStatus();
     button.hidden=!cursor;
   }catch(e){
     if(ticket!==pendingLoad||epoch!==generation)return;
     libraryStatus('Unable to load recordings. '+e.message+' Select Refresh to retry.',true);
     if(!more){
       clearPreviews();
       $('clipGrid').replaceChildren();
       librarySignature='';
       $('clipEmpty').hidden=true;
       button.hidden=true;
     }
   }finally{if(ticket===pendingLoad){pendingLoad=undefined;button.disabled=false;}}
 }
 function clearFilters(){
   $('clipCamera').value=$('clipDay').value='';
   for(const option of $('clipCategory').options)option.selected=false;
   activityPicker.sync();
   $('clipCamera').focus();
   return loadClips(false);
 }
 function emptyState(){
   $('clipEmpty').hidden=clips.length>0;
   if(clips.length)return;
   const filtered=$('clipCamera').value||$('clipDay').value||[...$('clipCategory').selectedOptions].some(o=>o.value);
   const enabled=snapshot.settings.recordingEnabled;
   const ready=enabled&&snapshot.settings.cameras?.some(row=>row.record);
   $('clipEmptyTitle').textContent=filtered?'No matching clips':!enabled?'Local recording is off':ready?'No recordings yet':'Choose cameras to record';
   $('clipEmptyHint').textContent=filtered?'Try another day, camera or activity.':ready?'Clips appear here when your cameras save video.':enabled?'Choose a camera and its recording mode in Recording settings.':'Turn on local recording and choose which cameras save video on your hub.';
   const action=$('clipEmptyAction');
   action.hidden=!filtered&&ready;
   action.textContent=filtered?'Clear filters':'Open recording settings';
   action.onclick=filtered?clearFilters:$('openRecordingSettings').onclick;
 }
 function renderClips(offset=0){
   const today=midnight(Date.now());
   // Keep loaded media and observers intact on pagination, unless day labels changed.
   if(renderedDay!==today)offset=0;
   const target=$('clipGrid');
   if(!offset){
     const signature=JSON.stringify({clips,today,camera:$('clipCamera').value,day:$('clipDay').value,category:[...$('clipCategory').selectedOptions].map(o=>o.value),enabled:snapshot.settings.recordingEnabled});
     if(librarySignature===signature)return;
     librarySignature=signature;
     clearPreviews();
     target.replaceChildren();
     emptyState();
     renderedDay=today;
   }else librarySignature='';
   const dayFormat=new Intl.DateTimeFormat(undefined,{dateStyle:'long'});
   const near={[today]:'Today, ',[midnight(today,-1)]:'Yesterday, '};
   const timeFormat=new Intl.DateTimeFormat(undefined,{timeStyle:'medium'});
   const labelFormat=dateFormat();
   let previousDay=offset?dayFormat.format(clips[offset-1].startedAt):undefined;
   for(let index=offset;index<clips.length;index++){
     const clip=clips[index];
     const entry=document.createElement('article');
     const day=dayFormat.format(clip.startedAt);
     if(day!==previousDay){
       const heading=document.createElement('h2');
       heading.className='clipday';
       heading.textContent=(near[midnight(clip.startedAt)]||'')+day;
       entry.append(heading);
       previousDay=day;
     }
     const card=document.createElement('article');
     card.className='clipcard';
     const play=document.createElement('button');
     play.type='button';
     play.className='clippreview';
     play.setAttribute('aria-label','Play recording from '+clip.name+', '+labelFormat.format(clip.startedAt));
     const image=document.createElement('img');
     image.src='/api/media/clips/'+clip.id+'/thumbnail';
     image.alt='';
     image.loading='lazy';
     image.onerror=()=>{
       image.hidden=true;
     };
     const icon=document.createElement('span');
     icon.className='playglyph';
     icon.textContent='▶';
     icon.setAttribute('aria-hidden','true');
     play.append(image,icon);
     if(clip.previewAvailable){
       const preview=document.createElement('video');
       preview.muted=true;
       preview.defaultMuted=true;
       preview.setAttribute('muted','');
       preview.loop=true;
       preview.playsInline=true;
       preview.preload='none';
       preview.dataset.source='/api/media/clips/'+clip.id+'/preview';
       preview.setAttribute('aria-hidden','true');
       preview.onplaying=()=>preview.classList.add('previewplaying');
       preview.onerror=()=>{
         preview.pause();
         preview.classList.remove('previewplaying');
       };
       play.append(preview);
       previews.set(preview,{visible:false});
       previewObserver.observe(preview);
       preloadObserver.observe(preview);
       preview.onended=()=>{
         preview.currentTime=0;
         updatePreviews();
       };
     }
     play.onclick=()=>openClip(clip);
     const detail=document.createElement('div');
     detail.className='clipdetail';
     const title=document.createElement('h3');
     title.textContent=clip.name;
     const time=document.createElement('p');
     time.textContent=timeFormat.format(clip.startedAt);
     const tags=document.createElement('div');
     tags.className='cliptags';
     for(const key of clip.mode==='continuous'?['continuous']:clip.categories){
       const tag=document.createElement('span');
       tag.className='tone-'+categoryStyle(key).tone;
       tag.append(categoryIcon(key),document.createTextNode(key==='continuous'?'Continuous':snapshot.categories[key]||key));
       tags.append(tag);
     }
     const meta=document.createElement('p');
     meta.className='clipmeta';
     meta.textContent=Math.max(1,Math.round((clip.endedAt-clip.startedAt)/1000))+' sec · '+bytes(clip.bytes)+(clip.partialPreRoll?' · Partial pre-roll':'');
     const actions=document.createElement('div');
     actions.className='clipactions';
     const download=document.createElement('a');
     download.className='secondary linkbutton';
     download.href='/api/media/clips/'+clip.id+'/video?download=1';
     download.download='';
     download.textContent='Download';
     const remove=document.createElement('button');
     remove.type='button';
     remove.className='subtle';
     remove.textContent='Delete';
     remove.onclick=()=>deleteClip(clip,remove);
     actions.append(download,remove);
     detail.append(title,time,tags,meta,actions);
     card.append(play,detail);
     entry.append(card);
     target.append(entry);
     }
 }
 async function deleteClip(clip,button,done){
   if(!confirm('Delete this recording permanently?'))return;
   const epoch=generation,sequence=++summarySequence;
   button.disabled=true;
   try{
     const result=await request('media/clips/'+clip.id,'DELETE');
     if(epoch!==generation||retiredInstances.has(result?.summary?.instance))return;
     done?.();
     // Stay at the same place in a long list.
     clips=clips.filter(row=>row.id!==clip.id);
     clipIds.delete(clip.id);
     pendingLoad?.deleted.add(clip.id);
     if(cursor===clip.id)cursor=clips.at(-1)?.id;
     if(result?.summary){
       applyLibrarySummary(result.summary,sequence);
       showLibraryStatus();
     }else{
       // A portal tab can outlive the previous recorder process during an update.
       snapshot.storage.clips=Math.max(0,snapshot.storage.clips-1);
       snapshot.storage.usedBytes=Math.max(0,snapshot.storage.usedBytes-(clip.storageBytes||clip.bytes));
       showStorage();
     }
     renderClips();
   }catch(e){if(epoch===generation)notice(e.message);}
   finally{button.disabled=false;}
 }
 // Clips are listed newest first.
 async function step(offset){
   let index=clips.findIndex(row=>row.id===viewing)+offset;
   if(index===clips.length&&cursor)await loadClips(true);
   index=clips.findIndex(row=>row.id===viewing)+offset;
   if($('clipViewer').open&&viewing&&clips[index])openClip(clips[index]);
 }
 function openClip(clip){
   viewing=clip.id;
   const index=clips.findIndex(row=>row.id===clip.id);
   $('newerClip').disabled=index<=0;
   $('olderClip').disabled=index===clips.length-1&&!cursor;
   $('viewerDelete').onclick=()=>deleteClip(clip,$('viewerDelete'),()=>$('clipViewer').close());
   $('clipVideoError').textContent='';
   $('viewerTitle').textContent=clip.name;
   $('viewerTime').textContent=dateFormat().format(clip.startedAt);
   const video=$('clipVideo');
   video.src='/api/media/clips/'+clip.id+'/video';
   $('viewerDownload').href='/api/media/clips/'+clip.id+'/video?download=1';
   if(!$('clipViewer').open)$('clipViewer').showModal();
   updatePreviews();
   void video.play().catch(()=>{});
 }
 function closeVideo(){
   viewing=undefined;
   $('clipVideoError').textContent='';
   $('viewerDownload').removeAttribute('href');
   const video=$('clipVideo');
   video.pause();
   video.removeAttribute('src');
   video.load();
   updatePreviews();
 }
 $('clipViewer').addEventListener('close',closeVideo);$('closeClipViewer').onclick=()=>$('clipViewer').close();
 $('clipVideo').onerror=()=>{
   if($('clipViewer').open)$('clipVideoError').textContent='This clip could not play. Try downloading it or refresh the library.';
 };
 $('recordingsButton').onclick=$('refreshClips').onclick=()=>openLibrary().catch(e=>notice(e.message));
 $('closeRecordingLibrary').onclick=()=>{if(leave())showDashboard();};
 $('olderClip').onclick=()=>void step(1);
 $('newerClip').onclick=()=>void step(-1);
 for(const id of ['clipDay','clipCamera','clipCategory'])$(id).onchange=()=>loadClips(false);
 $('loadMoreClips').onclick=()=>loadClips(true);
 setInterval(()=>{
   if(!pendingLoad&&!browsingOlder&&!$('recordingLibrary').hidden&&!$('clipViewer').open&&!document.hidden)void loadClips(false);
 },15000);
 function reset(){
   dirty=false;
   saving=false;
   $('mediaSettingsForm').inert=false;
   leave();
   browsingOlder=false;
   snapshot=draft=baseline=undefined;
   clips=[];
   clipIds.clear();
   cursor=null;
   closeVideo();
   $('clipDay').value='';
   for(const id of ['recordingCameras','rtspCameras','clipGrid','clipCamera','clipCategory','cameraEditorContent'])$(id).replaceChildren();
   activityPicker.sync();
   $('editorCameraImage').removeAttribute('src');
   $('editorCameraImage').hidden=true;
   for(const id of ['viewerTitle','viewerTime','editorCameraName','libraryStorage','libraryStatus','storageUsage'])$(id).textContent='';
   $('recordingLibrary').hidden=true;
   $('recordingSettings').hidden=true;
 }
 return {reset,openSettings,openLibrary,leave};
}
