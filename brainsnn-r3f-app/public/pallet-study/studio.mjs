import {checkGpu,gpuRun} from './workspace.mjs';
import {capacityTrials} from './flow.mjs';
import {contactView} from './contact-view.mjs';
import {controls} from './studio-panel.mjs';
import {createMeshView,blenderScript} from './mesh.mjs';
import {addRegion,calibrateScene,reconstructVideo} from './reconstruct.mjs';
import {comparePhysics,stressPhysics,physicsBounds,physicsLabels,physicsDefaults} from './physics.mjs';
import {dimensions,kinds,editObject,example,snapshot,openScene,forkTest,summarizeTrial} from './twin.mjs';
import {option,modelName,usd} from './study.mjs';
import {saveJSON} from './coach.mjs';

const el=id=>document.getElementById('studio-'+id);
const put=(id,s)=>{el(id).textContent=s;};
const note=s=>put('status',s);
const fmt=n=>Number(n.toFixed(3));
function node(tag,text){
  const element=document.createElement(tag);
  element.textContent=text;
  return element;
}
function field(parent,id,title,bounds){
  const label=node('label',title),input=document.createElement('input');
  input.id='studio-'+id;
  input.required=true;
  if(bounds){
    input.type='number';
    [input.min,input.max]=bounds;
    input.step='any';
    if(bounds[0]>=0)input.inputMode='decimal';
  }else input.type='color';
  label.append(input);
  el(parent).append(label);
  return input;
}
function download(script){
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([script],{type:'text/plain;charset=utf-8'}));
  link.download='Grace-Pallet-Scene.py';
  document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}
async function loadClip(file,signal,options){
  const video=document.createElement('video'),url=URL.createObjectURL(file);
  // WebKit can report successful seeks while a detached video paints transparent.
  video.muted=true;video.playsInline=true;video.preload='metadata';
  video.setAttribute('aria-label','Private frame scan');
  video.className='studio-decoder';
  el('status').after(video);
  try{
    await new Promise((resolve,reject)=>{
      const fail=()=>{clearTimeout(timer);reject(Error('Could not open this video. Try an H.264 MP4 or MOV.'));};
      const timer=setTimeout(fail,15000);
      video.onloadedmetadata=()=>{clearTimeout(timer);resolve();};
      video.onerror=fail;
      signal.addEventListener('abort',fail,{once:true});
      video.src=url;
    });
    return await reconstructVideo(video,{...options,signal,onProgress:(i,n)=>note('Tracing the move on this device · '+i+' / '+n)});
  }finally{
    video.removeAttribute('src');video.load();video.remove();URL.revokeObjectURL(url);
  }
}
export function mountStudio(root,initial,restoreStudy){
  root.innerHTML=controls;
  const showTrial=contactView(el('contact'));
  let state=initial,settings={...physicsDefaults},runs=[],scene,selected,source;
  let live=null;
  let job=null,revision=0,undo=[],image,mark='',points=[],frame=0,progress=0,reportId=0;
  const mesh=createMeshView(el('canvas'),id=>select(id));
  const current=()=>scene.objects.find(o=>o.id===selected);
  const values=()=>({...state.inputs,distanceM:scene.distanceM});
  const light=()=>el('light').value;
  const clipFrame=el('frame');
  const controlsByKey={};
  for(const [k,bounds] of Object.entries(physicsBounds)){
    const input=controlsByKey[k]=field('settings',k,physicsLabels[k],bounds);
    input.onchange=()=>{
      if(!input.reportValidity()){input.value=settings[k];return;}
      changeSettings({...settings,[k]:input.valueAsNumber});
    };
  }
  for(const [key,[title,lo,hi]] of Object.entries(dimensions))field('dims',key,title,[lo,hi]);
  field('dims','color','Colour');
  for(const kind of kinds)el('kind').add(new Option(kind,kind));

  function display(){
    mesh.update(scene,{selected,progress,light:light()});
    el('scrub').value=progress;
    put('clock',(progress*scene.durationSec).toFixed(1)+' / '+fmt(scene.durationSec)+' s');
  }
  function pause(){
    cancelAnimationFrame(frame);frame=0;
    put('play','▶');el('play').setAttribute('aria-label','Play object motion');
  }
  el('play').onclick=()=>{
    if(frame)return pause();
    if(progress===1)progress=0;
    const start=performance.now()-progress*scene.durationSec*1000;
    function tick(now){
      progress=Math.min(1,Math.max(0,(now-start)/(scene.durationSec*1000)));
      display();
      if(progress<1)frame=requestAnimationFrame(tick);else pause();
    }
    put('play','Ⅱ');el('play').setAttribute('aria-label','Pause object motion');
    frame=requestAnimationFrame(tick);
  };
  document.addEventListener('visibilitychange',()=>{if(document.hidden)pause();});
  el('scrub').oninput=()=>{pause();progress=el('scrub').valueAsNumber;display();};
  el('camera-view').onchange=()=>mesh.view(el('camera-view').value);
  el('light').onchange=display;
  function drawFrame(){
    if(!image)return;
    const ctx=clipFrame.getContext('2d');
    const w=clipFrame.width,h=clipFrame.height;
    ctx.drawImage(image,0,0,w,h);
    const r=current()?.rect;
    if(!mark && r){
      ctx.strokeStyle='#39ffc8';ctx.lineWidth=2;
      ctx.strokeRect(r.x*w,r.y*h,r.w*w,r.h*h);
    }
    ctx.strokeStyle='#eb6c16';ctx.fillStyle='#ffee44';
    for(const [x,y] of points){
      ctx.beginPath();ctx.arc(x*w,y*h,3,0,2*Math.PI);ctx.fill();ctx.stroke();
    }
  }
  function guide(mode=''){
    if(mode!==mark || !mode)points=[];
    mark=mode;
    put('guidance',mark==='floor'?'Tap '+['near pickup','near drop','far drop','far pickup'][points.length]+
      ' on the measured floor rectangle ('+scene.distanceM+' × '+scene.aisleM+' m).':
      mark==='region'?'Tap the '+(points.length?'opposite':'first')+' corner of the object.':
      'Use four measured corners to correct the floor projection, or trace an object with two taps.');
    put('calibrate',mark==='floor'?'Cancel':'Mark floor');
    put('region',mark==='region'?'Cancel':'Trace object');
    drawFrame();
  }
  el('region').onclick=()=>guide(mark==='region'?'':'region');
  el('calibrate').onclick=()=>{
    if(mark==='floor')return guide();
    if(scene.objects.some(o=>o.edited||o.source==='manual')){
      put('guidance','Floor calibration comes before manual edits. Undo the edits or reopen the clip.');return;
    }
    guide('floor');
  };
  clipFrame.onclick=e=>{
    if(!mark || !image)return;
    const b=clipFrame.getBoundingClientRect();
    points.push([(e.clientX-b.left)/b.width,(e.clientY-b.top)/b.height]);
    if(points.length<(mark==='floor'?4:2))return guide(mark);
    try{
      if(mark==='floor'){
        const next=calibrateScene(scene,points);
        remember();scene=next;
        note('Floor corners applied. Check the projected positions against the clip.');
      }else{
        const [[u,v],[x,y]]=points;
        const next=addRegion(scene,{x:Math.min(u,x),y:Math.min(v,y),w:Math.abs(x-u),h:Math.abs(y-v)},'Marked obstacle');
        remember();scene=next;selected=scene.objects.at(-1).id;
        note('Check the object role and size. New traced regions start as obstacles.');
      }
      select(selected);compare();
    }catch(error){note(error.message);}
    guide();
  };
  function remember(){
    // Keep the WeakMap key for private frame evidence. Object edits replace arrays.
    undo.push({scene,objects:scene.objects,selected,settings,calibrated:scene.calibrated});
    if(undo.length>20)undo.shift();
  }
  function select(id){
    selected=scene.objects.find(o=>o.id===id)?.id??scene.objects[0]?.id;
    const o=current();
    el('object').replaceChildren(...scene.objects.map(v=>new Option(v.label,v.id)));
    el('object').value=selected??'';
    el('object').disabled=!o;
    for(const input of el('edit').elements)input.disabled=!o;
    el('mode').hidden=!o?.profile;
    el('shape').value=o?.template?'template':'trace';
    el('undo').disabled=!undo.length;
    el('add').disabled=scene.objects.length>=64;
    if(o){
      el('name').value=o.label;el('kind').value=o.kind;el('color').value=o.color;
      for(const k of Object.keys(dimensions))el(k).value=o[k];
    }
    const evidence={'video-motion':'Motion outline','video-sam':'Model-assisted outline',
      'video-region':'Frame region',manual:'Added by hand',inferred:'Inferred template',example:'Example template'};
    put('warning',scene.warnings.join(' '));
    put('origin',o?evidence[o.source]+(o.edited?' · Edited':'')+(o.track?.length?' · '+o.track.length+' poses':' · Fixed'):'No objects. Add or trace an obstacle.');
    el('play').disabled=el('scrub').disabled=!scene.objects.some(v=>v.track?.length);
    display();drawFrame();
  }
  el('object').onchange=()=>select(el('object').value);
  function replace(objects,id){
    remember();scene.objects=objects;
    note('');pause();guide();select(id);compare();
  }
  el('edit').onsubmit=e=>{
    e.preventDefault();
    const edits={label:el('name').value,kind:el('kind').value,color:el('color').value,
      template:el('shape').value==='template'};
    for(const key in dimensions)edits[key]=el(key).valueAsNumber;
    try{
      const updated=editObject(current(),edits);
      replace(scene.objects.map(o=>o.id===selected?updated:o),selected);
    }catch(error){note(error.message);}
  };
  el('add').onclick=()=>{
    let n=1;
    while(scene.objects.some(o=>o.id==='block-'+n))n++;
    const id='block-'+n;
    replace([...scene.objects,{id,label:'Obstacle '+n,kind:'obstacle',color:'#dc6945',source:'manual',
      width:1,depth:1,height:1,x:scene.distanceM/2,y:0,z:0,yaw:0}],id);
    note('Obstacle placed on the route. Adjust Across to move it to one side.');
  };
  el('remove').onclick=()=>replace(scene.objects.filter(o=>o.id!==selected));
  el('undo').onclick=()=>{
    const old=undo.pop();
    if(!old)return;
    scene=old.scene;scene.objects=old.objects;selected=old.selected;
    scene.calibrated=old.calibrated;scene.aisleM=old.settings.aisleM;
    changeSettings(old.settings,false);guide();select(selected);
  };
  function changeSettings(next,keep=true){
    if(keep)remember();
    if(next.aisleM!==scene.aisleM && scene.calibrated){
      scene.calibrated=false;
      note('Width changed. Review the existing positions and mark the floor again if needed.');
    }
    settings=next;scene.aisleM=settings.aisleM;
    for(const [k,input] of Object.entries(controlsByKey))input.value=settings[k];
    el('undo').disabled=!undo.length;
    display();compare();
  }
  el('defaults').onclick=()=>changeSettings({...physicsDefaults});
  function metric(title,value){
    const d=node('div',title);d.append(node('b',value));return d;
  }
  function showCapacity(){
    if(!el('flow').open)return;
    const grid=el('stations');
    grid.replaceChildren();
    if(!el('outage').checkValidity())return put('bottleneck','Enter a delay from 1 to 60 whole minutes.');
    const row=state.rows.find(r=>option(r)===el('fleet').value);
    if(!row||!scene)return;
    const inputs=values();
    const p=comparePhysics(inputs,state.fleet,settings,runs,scene.objects).find(r=>option(r)===option(row));
    if(!p.eligible || !scene.objects.some(o=>o.kind==='forklift') || !scene.objects.some(o=>['pallet','load'].includes(o.kind)))
      return put('bottleneck','Hold · Review this fleet and scene before adding capacity.');
    const trial=capacityTrials(inputs,p,el('failure').value,el('outage').valueAsNumber);
    for(const item of trial.stations){
      const card=metric(item.name,fmt(item.waitSec/60)+' min queued');
      if(trial.best===item)card.classList.add('hold');
      card.append(node('span','With two · '+item.completed+' moves '+(item.extra>0?'(+'+item.extra+')':item.extra<0?'('+item.extra+')':'')));
      grid.append(card);
    }
    put('bottleneck','Current layout · '+trial.completed+' of '+inputs.moves+' moves. '+
      (trial.best?'Largest delivery gain · '+trial.best.name+' adds '+trial.best.extra+' moves.':
        'No second station increases deliveries under these assumptions.'));
  }
  el('flow').ontoggle=showCapacity;
  el('failure').onchange=showCapacity;
  el('outage').oninput=showCapacity;
  function compare(){
    showCapacity();
    const input=values();
    const results=comparePhysics(input,state.fleet,settings,runs,scene.objects);
    const row=results.find(r=>option(r)===el('fleet').value)??results[0];
    const {checks,calibration:c,assumptions,clearance}=row.physics;
    const vehicle=row.size+' × '+modelName(row.profile);
    const best=results[0];
    const incomplete=!scene.objects.some(o=>o.kind==='forklift')||
      !scene.objects.some(o=>o.kind==='pallet'||o.kind==='load');
    const reason=incomplete?'Hold · Identify the truck and load':!row.eligible?'Hold · '+row.reason:
      !row.completed?'No deliveries in this shift':row.unmet?'Keep staff for '+row.unmet+' moves':
      row.net3yrUsd<=0?'Keep the manual plan':'Review '+vehicle;
    put('verdict',reason);
    el('verdict').classList.toggle('hold',incomplete||!row.eligible);
    put('details',input.distanceM+' m one way · '+input.loadKg+' kg · '+input.manualSec+' s manual cycle · '+fmt(clearance.widthM)+' m centred width'+
      (clearance.blockingLabel?' limited by '+clearance.blockingLabel:'')+'. '+
      (incomplete?'Check the selected roles before comparing savings.':!best.eligible?'All fleets held.':best.unmet?'No fleet covers this shift.':best.net3yrUsd>0?
        'Best full-coverage estimate is '+best.size+' × '+modelName(best.profile)+' at '+usd(best.net3yrUsd)+' net over three years.':
        'No full-coverage option recovers its cost in three years.'));
    el('metrics').hidden=incomplete;
    el('rows').parentElement.hidden=incomplete;
    el('metrics').replaceChildren(metric('Fleet deliveries',row.completed+' / '+input.moves),
      metric('Manual fallback',row.unmet),metric('Annual savings',row.eligible?usd(row.savingsUsd):'Held'),
      metric('Three-year net',row.eligible?usd(row.net3yrUsd):'Held'));
    put('assumptions',assumptions);
    put('history',c.count+' matching approved timelines · '+c.waitCount+' with waits. '+
      (c.count<3?'Grace needs three matching timelines to model extra wait time.':
        'Average observed wait '+fmt(c.waitSec)+' s. Grace adds '+fmt(c.delaySec)+' s per pickup as a sensitivity test. '+
        'Baseline output without it is '+row.baseline.completed+' moves.'));
    el('checks').replaceChildren(...checks.map(test=>{
      const d=node('div','');
      if(test.hold)d.classList.add('hold');
      d.append(node('b',test.label+' · '+(test.hold?'Hold':(fmt(test.margin)+' '+test.unit+' left'))),test.detail);
      return d;
    }));
    el('rows').replaceChildren(...results.map(r=>{
      const b=node('button','');
      b.append(node('span',r.size+' × '+modelName(r.profile)),node('span',r.completed+' moves'),
        node('span',r.eligible?usd(r.net3yrUsd):'Held'));
      b.setAttribute('aria-pressed',String(r===row));
      b.onclick=()=>{el('fleet').value=option(r);compare();el('verdict').scrollIntoView({block:'center'});};
      return b;
    }));
    const trials=stressPhysics(input,row.profile,settings,runs,scene.objects);
    el('trials').replaceChildren(...trials.map(test=>{
      const b=node('button','');
      if(test.hold)b.classList.add('hold');
      b.append(node('b',test.title),test.checks.filter(v=>v.hold).map(v=>v.label).join(', ')||'Within assumptions');
      b.onclick=()=>{changeSettings(test.settings);el('verdict').scrollIntoView({block:'center'});};
      return b;
    }));
    clearTrial();
  }
  function setStudy(next){
    state=next;
    el('fleet').replaceChildren(...state.rows.map(r=>new Option(r.size+' × '+modelName(r.profile),option(r))));
    el('fleet').value=option(state.current);
    if(scene && source==='Example' && !undo.length && state.inputs.distanceM!==scene.distanceM)reset();
    else if(scene)compare();
  }
  el('fleet').onchange=compare;
  function cancel(){
    ++revision;
    job?.abort();job=null;
    pause();
  }
  function show(next,title,s,lighting='day'){
    cancel();
    source=title;scene=next;settings=s;undo=[];image=null;
    progress=0;mark='';points=[];
    selected=scene.objects[0]?.id;
    put('source',title);
    el('light').value=lighting;
    el('distance').value=scene.distanceM;
    el('camera-view').value=scene.distanceM>20 && selected?'focus':'iso';
    mesh.view(el('camera-view').value);
    clipFrame.width=1;clipFrame.height=1;
    el('evidence').hidden=true;
    if(scene.preview){
      const img=new Image();
      img.onload=()=>{
        if(scene!==next)return;
        image=img;
        clipFrame.width=img.width;clipFrame.height=img.height;
        put('sample','Frame at '+fmt(scene.timeSec)+' s');
        el('evidence').hidden=false;
        guide();
      };
      img.src=scene.preview;
    }
    select(selected);changeSettings(s,false);
  }
  function reset(){
    note('');
    el('mu').value=.4;
    show(example(state.inputs.distanceM,physicsDefaults.aisleM),'Example', {...physicsDefaults});
  }
  function distance(){
    if(!el('distance').reportValidity())throw Error('Enter the measured one-way distance.');
    return el('distance').valueAsNumber;
  }
  async function scan(file,options={}){
    cancel();
    job=new AbortController();
    const id=revision;
    note('Opening video locally…');
    try{
      const s={...settings};
      const next=await loadClip(file,job.signal,{distanceM:distance(),aisleM:s.aisleM,...options});
      if(id!==revision)return;
      show(next,'Video estimate',s);
      note(next.objects.length?'Grace found '+next.objects.length+' shapes. Tap one to check the outline and correct its role.':
        'No clear track. Mark objects on the frame or try another angle.');
    }catch(error){if(id===revision)note(error.message);}
    finally{if(id===revision)job=null;}
  }
  for(const [button,input] of [['choose','upload'],['record','camera'],['open','file'],['receive','result']]){
    el(button).onclick=()=>el(input).click();
  }
  function read(id,fn){
    el(id).onchange=async()=>{
      const file=el(id).files[0];el(id).value='';
      if(!file)return;
      try{await fn(file);}catch(e){note(e.message);}
    };
  }
  for(const key of ['upload','camera'])read(key,file=>scan(file));
  el('clear').onclick=reset;
  el('distance').required=true;
  el('distance').onchange=()=>{
    if(!el('distance').reportValidity())return;
    if(source==='Example' && !undo.length)show(example(distance(),settings.aisleM),'Example',settings,light());
    else if(distance()!==scene.distanceM)note('Distance will apply to the next video. The open layout still uses '+scene.distanceM+' m.');
  };
  el('save').onclick=()=>{
    try{saveJSON(snapshot(scene,settings,state,light()),'Grace-Pallet-Scene.json');}
    catch(e){note(e.message);}
  };
  el('blender').onclick=()=>{
    try{
      download(blenderScript(scene,{light:light()}));
      note('In Blender, open the Python file in Scripting, review it and run it to create a separate scene.');
    }catch(error){note(error.message);}
  };
  read('file',async file=>{
    cancel();
    const id=revision;
    if(file.size>1e6)throw Error('Choose a scene file smaller than 1 MB.');
    const data=openScene(JSON.parse(await file.text()));
    if(id!==revision)return;
    restoreStudy(data.state);
    show(data.scene,'Imported · unverified',data.settings,data.light);
    note('Reopened layout and baseline. Only this device or connected site supplies approved timing data.');
  });
  const request=()=>{
    const r=state.rows.find(r=>option(r)===el('fleet').value);
    return forkTest(scene,settings,state.inputs.loadKg,r.profile.speedMps,el('mu').valueAsNumber);
  };
  el('mu').oninput=()=>{clearTrial();};
  function clearTrial(){
    live?.abort();reportId++;showTrial(null);put('response','');
  }
  window.addEventListener('pallet-workspace',clearTrial);
  el('live').onclick=async()=>{
    if(live){clearTrial();put('response','Cancelled. A running solver may finish on the worker.');return;}
    if(!el('mu').reportValidity())return;
    clearTrial();
    const id=reportId,controller=live=new AbortController();
    put('live','Cancel GPU run');
    try{
      const input=request();
      put('response','Checking the paired 4090…');
      const connection=await checkGpu(controller.signal);
      if(id!==reportId)return;
      put('response','LitchiSim is testing fork contact on the paired worker…');
      const data=await gpuRun('contact',input,connection,controller.signal);
      if(id!==reportId)return;
      if(data?.device!=='cuda:0')throw Error('Missing GPU result.');
      const info=summarizeTrial(data,request());
      showTrial(data,true);
      put('response','4090 simulation · peak shift '+fmt(info.shift*1000)+' mm · peak tilt '+
        fmt(info.tilt)+'°. '+(info.dropped?'Load fell more than 25 cm. ':'')+'Excluded from approvals and fleet ranking.');
    }catch(e){if(id===reportId)put('response',e.message);}
    finally{live=null;put('live','Run on site 4090');}
  };
  el('run').onclick=()=>{
    try{
      if(!el('mu').reportValidity())return;
      saveJSON(request(),'Grace-Fork-Test.json');
      put('response','Run this numeric input offline with litchi_pallet.py. It contains no video or site data.');
    }catch(error){put('response',error.message);}
  };
  read('result',async file=>{
    live?.abort();
    const id=++reportId;
    try{
      if(file.size>32768)throw Error('Choose a fork test report under 32 KB.');
      const data=JSON.parse(await file.text());
      const info=summarizeTrial(data,request());
      if(id!==reportId)return;
      showTrial(data);
      put('response','Imported simulation · Unverified. Peak horizontal shift '+fmt(info.shift*1000)+' mm · peak tilt '+
        fmt(info.tilt)+'°. '+(info.dropped?'Load fell more than 25 cm. ':'')+'Excluded from approvals and fleet ranking.');
    }catch(e){if(id===reportId)put('response',e.message);}
  });
  setStudy(initial);reset();
  return {
    setStudy,reset,
    history(records){runs=records;compare();},
    accepted(file,tracks,method,{startSec,dropSec,endSec}){
      reset();
      return scan(file,{startSec,dropSec,endSec,tracks,method});
    },
    focus(){root.scrollIntoView({block:'start'});},
  };
}
