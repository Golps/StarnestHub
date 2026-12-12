// An optional local display preference. The server decides which models fit
// each accessory. Never send image URLs, labels or credentials in the save.
export function createPhotoSelection({request,ensureOwner,refresh,notify}){
  const dialog=document.getElementById('photoSelection');
  let active;
  const element=(tag,className,text)=>{
    const node=document.createElement(tag);
    if(className)node.className=className;
    if(text)node.textContent=text;
    return node;
  };
  function reset(){
    active=undefined;
    if(dialog.open)dialog.close();
    dialog.replaceChildren();
  }
  dialog.addEventListener('close',()=>{
    if(dialog.open)return;
    if(!active?.saving)active=undefined;
    dialog.replaceChildren();
  });
  function appendTo(container,accessory){
    if(!accessory.photoId||!Array.isArray(accessory.photoOptions)||!accessory.photoOptions.length)return;
    const trigger=element('button','subtle choose-model',accessory.photoKey?'Change model':'Choose model');
    trigger.type='button';
    trigger.dataset.control=accessory.photoId+'-photo';
    trigger.setAttribute('aria-haspopup','dialog');
    trigger.setAttribute('aria-label',trigger.textContent+' for '+accessory.name);
    trigger.onclick=async()=>{
      if(active)return;
      const task={};
      active=task;
      trigger.disabled=true;
      try{
        await ensureOwner();
        if(active===task)open(task,accessory);
      }catch(error){
        if(active===task){active=undefined;notify(error.message);}
      }finally{trigger.disabled=false;}
    };
    container.append(trigger);
  }
  function open(task,accessory){
    const {photoId,photoKey='',photoOptions}=accessory;
    const form=element('form','photo-form');
    const heading=element('div','photo-header');
    const title=element('h2','','Choose model');
    title.id='photoTitle';
    const hint=element('p','','Only the name of the model and its photo change in Starnest.');
    hint.id='photoHint';
    heading.append(title,element('strong','',accessory.name),hint);
    const models=element('div','photo-models');
    models.setAttribute('role','radiogroup');
    models.setAttribute('aria-labelledby','photoTitle');
    const footer=element('div','photo-actions');
    const status=element('p','photo-status');
    status.setAttribute('role','status');
    const cancel=element('button','secondary','Cancel');
    cancel.type='button';
    cancel.onclick=()=>dialog.close();
    const save=element('button','','Save model');
    save.type='submit';
    save.disabled=true;
    footer.append(status,cancel,save);
    let selection=photoKey;
    const options=photoKey?[...photoOptions,{key:'',model:'Clear model selection'}]:photoOptions;
    for(const {key,model,image} of options){
      const row=element('label','photo-option');
      const radio=element('input');
      radio.type='radio';
      radio.name='photoKey';
      radio.value=key;
      radio.checked=key===photoKey;
      radio.onchange=()=>{
        if(!radio.checked||task.saving)return;
        selection=key;
        save.disabled=selection===photoKey;
        status.textContent='';
      };
      row.append(radio);
      if(/^\/devices\/[a-z0-9-]+\.svg$/.test(image||'')){
        const picture=element('img');
        picture.alt='';
        picture.width=48;
        picture.height=52;
        picture.loading='lazy';
        picture.onerror=()=>picture.remove();
        picture.src=image;
        row.append(picture);
      }
      row.append(element('span','',model));
      models.append(row);
    }
    form.onsubmit=async event=>{
      event.preventDefault();
      if(active!==task||task.saving||selection===photoKey)return;
      task.saving=true;
      cancel.disabled=save.disabled=true;
      const controls=models.querySelectorAll('input');
      for(const input of controls)input.disabled=true;
      status.textContent='Saving model…';
      const currentKey=selection;
      try{
        await request('photo-selection','POST',{photoId,photoKey:currentKey});
      }catch(error){
        if(active!==task)return;
        task.saving=false;
        if(!dialog.open){active=undefined;notify(error.message);return;}
        cancel.disabled=save.disabled=false;
        for(const input of controls)input.disabled=false;
        status.textContent=error.message||'Could not save this model. Try again.';
        return;
      }
      if(active!==task)return;
      reset();
      try{
        await refresh();
        notify(currentKey?'Model saved.':'Model selection cleared.');
      }catch{
        notify('Model saved. Refresh to see the change.');
      }
    };
    form.append(heading,models,footer);
    dialog.replaceChildren(form);
    dialog.showModal();
    (models.querySelector('input:checked')||models.querySelector('input'))?.focus();
  }
  return {appendTo,reset};
}
