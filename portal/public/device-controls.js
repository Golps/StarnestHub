// Each device owns its own disclosure and switches. Saves use the existing guarded API.
export function createDeviceControls({container,status,filters,save,refresh,notify,setReconnecting,photoSelection}) {
  let busy=false, signature='', generation=0, reconnectTimer, restoreControl, activeDevice;
  const expanded=new Set();
  let filter='all',latest=[];
  const filterButtons=[...filters.querySelectorAll('[data-filter]')];
  function filterState() {
    const active=latest.filter(device=>device.homekitEnabled!==false).length;
    const counts={all:latest.length,active,inactive:latest.length-active};
    for(const button of filterButtons) {
      const value=button.dataset.filter;
      button.setAttribute('aria-pressed',String(value===filter));button.disabled=busy;
      button.querySelector('[data-count]').textContent=counts[value];
      button.setAttribute('aria-label',(value==='all'?'All devices':value==='active'?'Shared devices':'Hidden devices')+' ('+counts[value]+')');
    }
  }
  function chooseFilter(value) {if(busy)return;filter=value;render(latest);}
  for(const button of filterButtons)button.addEventListener('click',()=>chooseFilter(button.dataset.filter));

  function message(text,state='idle') {
    status.textContent=text;status.dataset.state=state;
    for(const item of container.querySelectorAll('.device')) {
      const feedback=item.querySelector('.devicesavefeedback');
      if(!feedback)continue;
      feedback.hidden=item.dataset.device!==activeDevice;feedback.textContent=text;feedback.dataset.state=state;
    }
  }
  function availability() {
    for(const input of container.querySelectorAll('input')) input.disabled=busy||input.dataset.unavailable==='true';
    filterState();
  }
  function finish(accessories,text='All changes saved') {
    busy=false;signature='';render(accessories);message(text);setReconnecting(false,'up');
  }
  async function reconnect(epoch,deadline) {
    if(epoch!==generation)return;
    try {
      const result=await refresh();
      if(epoch!==generation)return;
      if(result?.bridge==='up') {finish(result.accessories);return;}
    } catch { /* Restart temporarily interrupts the bridge API. Keep the saved state visible. */ }
    if(epoch!==generation)return;
    if(Date.now()>=deadline) {
      busy=false;availability();setReconnecting(false,'unknown');
      message('Saved. The bridge is taking longer to reconnect. Refresh to check.','warning');return;
    }
    reconnectTimer=setTimeout(()=>reconnect(epoch,deadline),3000);
  }
  async function apply(id,state) {
    if(busy)return;
    activeDevice=id;restoreControl=document.activeElement?.dataset.control;busy=true;availability();message('Saving to Apple Home…','saving');
    const epoch=generation;
    try {
      const result=await save([{id,...structuredClone(state)}]);
      if(epoch!==generation)return;
      if(result.restarting) {
        message('Saved · Reconnecting to Apple Home…','saving');setReconnecting(true);
        reconnectTimer=setTimeout(()=>reconnect(epoch,Date.now()+90000),6000);
      } else {
        let current;try {current=await refresh();}catch{}
        if(epoch!==generation)return;
        busy=false;signature='';if(current)render(current.accessories);else availability();
        message('Saved. Restart the bridge to finish applying this change.','warning');
      }
    } catch(error) {
      if(epoch!==generation)return;
      // A lost response can follow a successful save. Read the authoritative state rather than assuming failure.
      let current;try {current=await refresh();}catch{}
      if(epoch!==generation)return;
      // Discard the attempted switch even when the status refresh also failed.
      busy=false;signature='';render(current?.accessories||latest);
      message('Could not confirm the change. Refresh to check.','warning');notify(error.message);
    }
  }
  function render(accessories) {
    if(busy)return;
    if(accessories.some(a=>a.managedByGoogle))filter='all';
    latest=accessories;filterState();
    const next=JSON.stringify({accessories,filter});
    if(signature===next)return;
    const focused=document.activeElement;
    const active=focused?.closest?.('[data-control]')?.dataset.control||(focused===document.body?restoreControl:undefined);
    signature=next;container.replaceChildren();
    if(!accessories.length) {
      const empty=document.createElement('p');empty.textContent='No accessories found yet. Check which devices you shared, then refresh.';container.append(empty);return;
    }
    const visible=accessories.filter(device=>filter==='all'||(filter==='active')===(device.homekitEnabled!==false));
    if(!visible.length) {
      const empty=document.createElement('div');empty.className='deviceempty';
      const title=document.createElement('h3');title.textContent=filter==='active'?'No shared devices':'No hidden devices';
      const hint=document.createElement('p');hint.textContent=filter==='active'?'None of your devices are included in Apple Home.':'Every device is currently included in Apple Home.';
      const all=document.createElement('button');all.type='button';all.className='secondary';all.textContent='Show all devices';all.onclick=()=>{chooseFilter('all');filterButtons[0].focus({preventScroll:true});};
      empty.append(title,hint,all);container.append(empty);
    }
    for(const accessory of visible) {
      const previous={homekitEnabled:accessory.homekitEnabled!==false,controls:accessory.controls||{}};
      const state={enabled:previous.homekitEnabled,options:{...previous.controls},previous};
      const item=document.createElement('article');item.className='device';item.dataset.device=accessory.id;
      const header=document.createElement('div');header.className='deviceheader';
      if(accessory.image?.startsWith('/devices/') && !['accessory.svg','home-away.png','weather.png'].includes(accessory.image.slice(9))) {
        const picture=document.createElement('img');
        picture.onerror=()=>{picture.hidden=true;};
        Object.assign(picture,{className:'devicepicture',alt:'',width:86,height:86,loading:'lazy',src:accessory.image});
        header.append(picture);
      }
      const detail=document.createElement('div');detail.className='devicedetail';
      const name=document.createElement('h3');name.textContent=accessory.name;
      const model=document.createElement('p');model.textContent=accessory.model||'Nest accessory';detail.append(name,model);
      photoSelection?.appendTo(detail,accessory);
      if(accessory.managedByGoogle){
        header.append(detail);item.append(header);container.append(item);continue;
      }
      const inclusion=document.createElement('label');inclusion.className='deviceinclusion switchrow';
      const inclusionText=document.createElement('span');inclusionText.className='inclusion';
      const enabled=switchInput('Include '+accessory.name+' in Apple Home',state.enabled,'enabled');
      inclusion.append(inclusionText,enabled);header.append(detail,inclusion);item.append(header);
      const available=Object.entries(accessory.capabilities||{}).filter(([,supported])=>supported).map(([key])=>key);
      const extraInputs=[];
      function switchInput(label,checked,key) {
        const input=document.createElement('input');input.type='checkbox';input.className='switch';input.setAttribute('role','switch');input.setAttribute('aria-label',label);input.checked=checked;
        input.dataset.control=accessory.id+'-'+key;input.dataset.unavailable=String(!accessory.id);return input;
      }
      function update() {
        item.classList.toggle('excluded',!state.enabled);inclusionText.textContent=state.enabled?'In Apple Home':'Not in Apple Home';
        for(const input of extraInputs) {input.dataset.unavailable=String(!accessory.id||!state.enabled);input.closest('.optionrow').classList.toggle('unavailable',!state.enabled);}
        availability();
      }
      enabled.addEventListener('change',()=>{if(!enabled.checked && /cam|doorbell/i.test(accessory.model||'') &&
          !confirm('Remove '+accessory.name+' from Apple Home? If you add it again, you may need to restore its room and recording settings.')){
          enabled.checked=true;return;
        }
        state.enabled=enabled.checked;update();void apply(accessory.id,state);});
      if(available.length) {
        const menu=document.createElement('button');menu.type='button';menu.className='deviceOptionsToggle';menu.dataset.control=accessory.id+'-options';menu.setAttribute('aria-controls','device-options-'+accessory.id);
        const menuCopy=document.createElement('span');menuCopy.className='optionstitle';menuCopy.textContent='HomeKit options';
        const count=document.createElement('span');count.className='optionssummary';count.textContent=available.length+' control'+(available.length===1?'':'s');
        const arrow=document.createElement('span');arrow.className='disclosure';arrow.setAttribute('aria-hidden','true');arrow.textContent='⌄';menu.append(menuCopy,count,arrow);
        const panel=document.createElement('div');panel.className='deviceoptions';panel.id='device-options-'+accessory.id;
        const inner=document.createElement('div');inner.className='deviceoptionsinner';const controls=document.createElement('div');controls.className='devicecontrols';inner.append(controls);panel.append(inner);
        const labels={
          light:['Lighting','Floodlight controls','Show the light switch and brightness control in Apple Home.'],
          motion:['Detection','Motion sensor','Show a separate motion sensor. Secure Video keeps using motion when this is off.'],
          humidity:['Climate','Humidity sensor','Show this thermostat’s humidity as a separate sensor in Apple Home.']
        };
        for(const key of ['light','motion','humidity'].filter(k=>available.includes(k))) {
          const [category,title,hint]=labels[key];
          const row=document.createElement('label');row.className='optionrow switchrow';
          const copy=document.createElement('span');copy.className='optioncopy';
          const group=document.createElement('span');group.className='optioncategory';group.textContent=category;
          const heading=document.createElement('span');heading.className='optionname';heading.textContent=title;
          const description=document.createElement('span');description.className='optionhint';description.textContent=hint;
          copy.append(group,heading,description);const input=switchInput(title+' for '+accessory.name,state.options[key]===true,key);
          input.setAttribute('aria-describedby',accessory.id+'-'+key+'-hint');description.id=accessory.id+'-'+key+'-hint';
          input.addEventListener('change',()=>{state.options[key]=input.checked;void apply(accessory.id,state);});
          extraInputs.push(input);row.append(copy,input);controls.append(row);
        }
        function expand(open) {
          menu.setAttribute('aria-expanded',String(open));panel.setAttribute('aria-hidden',String(!open));panel.inert=!open;item.classList.toggle('optionsopen',open);
          if(open)expanded.add(accessory.id);else expanded.delete(accessory.id);
        }
        menu.onclick=()=>expand(menu.getAttribute('aria-expanded')!=='true');expand(expanded.has(accessory.id));item.append(menu,panel);

      }
      const feedback=document.createElement('p');feedback.className='devicesavefeedback';feedback.hidden=true;feedback.setAttribute('aria-hidden','true');item.append(feedback);
      container.append(item);update();
    }
    if(active) ([...container.querySelectorAll('[data-control]')].find(el=>el.dataset.control===active)||filterButtons.find(button=>button.dataset.filter===filter))?.focus({preventScroll:true});
    restoreControl=undefined;
  }
  return {
    render,get busy(){return busy;},
    reset(){generation++;clearTimeout(reconnectTimer);busy=false;signature='';restoreControl=undefined;activeDevice=undefined;expanded.clear();latest=[];filter='all';filterState();container.replaceChildren();message('Changes save automatically.');setReconnecting(false);}
  };
}
