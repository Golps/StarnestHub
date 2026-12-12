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

export function makeActivityPicker(select){
  select.hidden=true;
  const element=(tag,className,text)=>{
    const node=document.createElement(tag);
    node.className=className;
    if(text)node.textContent=text;
    if(tag==='button')node.type='button';
    return node;
  };
  const host=element('div','activitypicker');
  const button=element('button','pickerbutton');
  button.id=select.id+'-button';
  button.setAttribute('aria-haspopup','dialog');
  button.setAttribute('aria-expanded','false');
  const label=document.getElementById('clipActivityLabel');
  label.htmlFor=button.id;
  const menu=element('dialog','activitymenu');
  menu.id=select.id+'-menu';
  menu.setAttribute('aria-label','Filter recording activities');
  button.setAttribute('aria-controls',menu.id);
  const heading=element('div','activitymenuhead');
  const clear=element('button','subtle','Clear');
  heading.append(element('h2','','Activity'),clear);
  const list=element('div','activitychoices');
  const footer=element('div','activitymenufooter');
  const done=element('button','secondary','Done');
  footer.append(element('span','','Matches any selected activity'),done);
  menu.append(heading,element('p','activityhint','Google labels these events. Available labels vary by camera.'),list,footer);
  host.append(button,menu);
  select.after(host);
  function paint(){
    const selected=[...select.selectedOptions].filter(o=>o.value);
    const value=selected.length===0?'All activity':selected.length<=2?selected.map(o=>o.text).join(' + '):selected.length+' activity types';
    button.replaceChildren(element('span','pickervalue',value));
    button.setAttribute('aria-label','Filter activity, '+value);
  }
  function sync(){
    paint();
    list.replaceChildren();
    for(const option of [...select.options].filter(o=>o.value)){
      const row=element('label','switchrow tone-'+categoryStyle(option.value).tone);
      const copy=element('span','');
      copy.append(categoryIcon(option.value),document.createTextNode(option.text));
      const input=element('input','switch');
      input.type='checkbox';
      input.setAttribute('role','switch');
      input.setAttribute('aria-label','Filter '+option.text);
      input.value=option.value;
      input.checked=option.selected;
      input.onchange=()=>{option.selected=input.checked;changed();};
      row.append(copy,input);
      list.append(row);
    }
  }
  // Live filtering must not remove the focused switch from the open dialog.
  function changed(){
    paint();
    select.dispatchEvent(new Event('change',{bubbles:true}));
  }
  clear.onclick=()=>{
    for(const option of select.options)option.selected=false;
    for(const input of list.querySelectorAll('input'))input.checked=false;
    changed();
  };
  function close(){if(menu.open)menu.close();}
  done.onclick=close;
  menu.addEventListener('close',()=>button.setAttribute('aria-expanded','false'));
  button.onclick=()=>{menu.showModal();button.setAttribute('aria-expanded','true');};
  sync();
  return {sync,close};
}
