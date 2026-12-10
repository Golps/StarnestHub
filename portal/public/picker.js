const glyphs={
 person:['M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0','M4 21v-2a8 8 0 0 1 16 0v2'],
 animal:['M8 14c-1 1-3 3-2 5 1 2 3 1 6 1s5 1 6-1c1-2-1-4-2-5-2-3-6-3-8 0','M6 8a2 3 0 1 1-4 0 2 3 0 0 1 4 0','M11 5a2 3 0 1 1-4 0 2 3 0 0 1 4 0','M17 5a2 3 0 1 1-4 0 2 3 0 0 1 4 0','M22 8a2 3 0 1 1-4 0 2 3 0 0 1 4 0'],
 vehicle:['M4 10 6 4h12l2 6','M3 10h18v8H3z','M6 18v3m12-3v3M6 14h1m10 0h1'],
 package:['m3 7 9-5 9 5v10l-9 5-9-5z','m3 7 9 5 9-5M12 12v10M8 4l9 5'],
 bell:['M5 17h14l-2-4V8a5 5 0 0 0-10 0v5z','M10 21h4'],
 motion:['M3 12h4l3-8 4 16 3-8h4'],
 sound:['M4 9h4l5-5v16l-5-5H4z','M17 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14'],
 camera:['M3 6h12v12H3z','m15 10 6-3v10l-6-3'],
 clock:['M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0','M12 7v5l3 2'],
 door:['M5 21V3h14v18M3 21h18M15 12h1']
};
export function categoryStyle(key){
 if(/person|face/.test(key))return {glyph:'person',tone:'people'};
 if(/animal|dog/.test(key))return {glyph:'animal',tone:'animals'};
 if(/vehicle/.test(key))return {glyph:'vehicle',tone:'vehicles'};
 if(/package/.test(key))return {glyph:'package',tone:'packages'};
 if(key==='doorbell')return {glyph:'bell',tone:'doorbell'};
 if(/door-/.test(key))return {glyph:'door',tone:'doorbell'};
 if(/sound|barking|talking|crying|alarm|break/.test(key))return {glyph:'sound',tone:'sound'};
 if(key==='continuous')return {glyph:'clock',tone:'neutral'};
 if(key==='camera')return {glyph:'camera',tone:'neutral'};
 return {glyph:'motion',tone:'motion'};
}
export function categoryIcon(key){
 const style=categoryStyle(key),svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.7');svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');svg.setAttribute('aria-hidden','true');svg.classList.add('categoryicon','tone-'+style.tone);
 for(const d of glyphs[style.glyph]){const p=document.createElementNS(svg.namespaceURI,'path');p.setAttribute('d',d);svg.append(p);}return svg;
}
export function makePicker(select,{label,activity=false}={}) {
 select.hidden=true;select.tabIndex=-1;
 const host=document.createElement('div');host.className='picker';const button=document.createElement('button');button.type='button';button.className='pickerbutton';button.setAttribute('role','combobox');button.setAttribute('aria-haspopup','listbox');button.setAttribute('aria-expanded','false');button.setAttribute('aria-label',label||'Choose option');
 const menu=document.createElement('div');menu.className='pickermenu';menu.id=select.id+'-menu';menu.setAttribute('role','listbox');menu.setAttribute('aria-label',label||'Options');menu.hidden=true;button.setAttribute('aria-controls',menu.id);host.append(button,menu);select.after(host);let options=[],active=0;
 function paint(){
  button.replaceChildren();const chosen=[...select.options].find(o=>o.value===select.value)||select.options[0];if(!chosen)return;
  button.append(categoryIcon(activity?(chosen.value||'motion'):'camera'));const text=document.createElement('span');text.className='pickervalue';text.textContent=chosen.text;const arrow=document.createElement('span');arrow.className='pickerarrow';arrow.textContent='⌄';arrow.setAttribute('aria-hidden','true');button.append(text,arrow);
  for(const item of options)item.setAttribute('aria-selected',String(item.dataset.value===select.value));
 }
 function close(){menu.hidden=true;button.setAttribute('aria-expanded','false');button.removeAttribute('aria-activedescendant');}
 function highlight(index){active=(index+options.length)%options.length;for(let i=0;i<options.length;i++)options[i].classList.toggle('highlighted',i===active);if(options[active]){button.setAttribute('aria-activedescendant',options[active].id);options[active].scrollIntoView({block:'nearest'});}}
 function choose(value){select.value=value;paint();close();button.focus();select.dispatchEvent(new Event('change',{bubbles:true}));}
 function sync(){
  close();menu.replaceChildren();options=[];for(const option of select.options){const row=document.createElement('div');row.className='pickeroption';row.id=select.id+'-option-'+options.length;row.setAttribute('role','option');row.dataset.value=option.value;row.tabIndex=-1;row.append(categoryIcon(activity?(option.value||'motion'):'camera'));const text=document.createElement('span');text.textContent=option.text;const check=document.createElement('span');check.className='pickercheck';check.textContent='✓';check.setAttribute('aria-hidden','true');row.append(text,check);row.onclick=()=>choose(option.value);menu.append(row);options.push(row);}paint();
 }
 function open(){if(!options.length)return;const box=button.getBoundingClientRect();host.classList.toggle('above',innerHeight-box.bottom<240&&box.top>innerHeight-box.bottom);menu.hidden=false;button.setAttribute('aria-expanded','true');highlight(Math.max(0,options.findIndex(o=>o.dataset.value===select.value)));}
 button.onclick=()=>menu.hidden?open():close();button.onkeydown=event=>{if(['ArrowDown','ArrowUp','Home','End','Escape','Enter',' '].includes(event.key)){event.preventDefault();if(event.key==='Escape')return close();if(menu.hidden){open();return;}if(event.key==='Enter'||event.key===' '){choose(options[active].dataset.value);return;}highlight(event.key==='Home'?0:event.key==='End'?options.length-1:active+(event.key==='ArrowDown'?1:-1));}if(event.key==='Tab')close();};
 const outside=event=>{if(!host.contains(event.target))close();};document.addEventListener('pointerdown',outside);select.addEventListener('change',paint);sync();return {sync,close,destroy(){document.removeEventListener('pointerdown',outside);select.removeEventListener('change',paint);host.remove();}};
}

export function makeActivityPicker(select,{label='Filter activities'}={}){
 select.hidden=true;select.multiple=true;select.tabIndex=-1;
 const host=document.createElement('div');host.className='picker activitypicker';const button=document.createElement('button');button.type='button';button.className='pickerbutton';button.setAttribute('aria-haspopup','dialog');button.setAttribute('aria-expanded','false');button.setAttribute('aria-label',label);
 const menu=document.createElement('div');menu.className='activitymenu';menu.hidden=true;menu.setAttribute('role','dialog');menu.setAttribute('aria-label','Filter recording activities');const heading=document.createElement('div');heading.className='activitymenuhead';const title=document.createElement('strong');title.textContent='Show activities';const clear=document.createElement('button');clear.type='button';clear.className='subtle';clear.textContent='Clear';heading.append(title,clear);const list=document.createElement('div');list.className='activitychoices';const footer=document.createElement('div');footer.className='activitymenufooter';const hint=document.createElement('span');hint.textContent='Matches any selected activity';const done=document.createElement('button');done.type='button';done.className='secondary';done.textContent='Done';footer.append(hint,done);menu.append(heading,list,footer);host.append(button,menu);select.after(host);
 const selected=()=>[...select.selectedOptions].filter(o=>o.value);
 function paint(){const values=selected();button.replaceChildren();button.append(categoryIcon(values.length===1?values[0].value:'motion'));const value=document.createElement('span');value.className='pickervalue';value.textContent=!values.length?'All activity':values.length<=2?values.map(o=>o.text).join(' + '):values.length+' activity types';const arrow=document.createElement('span');arrow.className='pickerarrow';arrow.textContent='⌄';button.append(value,arrow);for(const input of list.querySelectorAll('input'))input.checked=values.some(o=>o.value===input.value);}
 function close(){menu.hidden=true;button.setAttribute('aria-expanded','false');}
 function changed(){paint();select.dispatchEvent(new Event('change',{bubbles:true}));}
 function sync(){close();list.replaceChildren();for(const option of [...select.options].filter(o=>o.value)){const row=document.createElement('label');row.className='switchrow';const copy=document.createElement('span');copy.append(categoryIcon(option.value),document.createTextNode(option.text));const input=document.createElement('input');input.type='checkbox';input.className='switch';input.setAttribute('role','switch');input.setAttribute('aria-label','Filter '+option.text);input.value=option.value;input.checked=option.selected;input.onchange=()=>{option.selected=input.checked;changed();};row.append(copy,input);list.append(row);}paint();}
 clear.onclick=()=>{for(const option of select.options)option.selected=false;changed();};done.onclick=()=>{close();button.focus();};button.onclick=()=>{if(!menu.hidden)return close();const box=button.getBoundingClientRect();const below=innerHeight-box.bottom,above=box.top,flip=below<440&&above>below;host.classList.toggle('above',flip);menu.style.maxHeight=Math.max(160,(flip?above:below)-16)+'px';menu.hidden=false;button.setAttribute('aria-expanded','true');};
 const outside=event=>{if(!host.contains(event.target))close();};host.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();close();button.focus();}});document.addEventListener('pointerdown',outside);select.addEventListener('change',paint);sync();return {sync,close,destroy(){document.removeEventListener('pointerdown',outside);select.removeEventListener('change',paint);host.remove();}};
}
