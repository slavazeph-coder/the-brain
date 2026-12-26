import { sampleSiteCampaign, createSiteCampaign, prepareSiteCampaignProject } from './site-campaign.mjs';
import { createProjectsClient } from './projects-client.mjs';
import { sampleSiteLoad } from './site-loads.mjs';
import { decodeSiteVideo } from './site-video.mjs';
import { drawSiteCapture } from './site-capture-preview.mjs';
import { sampleSiteCapture, exportSiteCaptureScene, exportSiteCaptureOBJ } from './site-capture.mjs';
import { SITE_ROBOT_BRANDS, sampleSiteRobot, sampleSiteRobotTelemetry } from './site-robot-bridge.mjs';

const $=id=>document.getElementById(id);
function text(id,value){$(id).textContent=value;}
function stats(id,entries){
  $(id).replaceChildren(...entries.map(([label,value])=>{
    const group=document.createElement('div'),a=document.createElement('dt'),b=document.createElement('dd');
    a.textContent=label;b.textContent=value;group.append(a,b);return group;
  }));
}
function fields(id,labels,defaults){
  const controls=[];
  for(const [key,title] of Object.entries(labels)){
    const label=document.createElement('label'),control=document.createElement('input');
    label.textContent=title;control.type='number';control.step='any';control.value=defaults[key];
    control.id=id+'-'+key;
    label.append(control);$(id).append(label);controls.push([key,control]);
  }
  return ()=>Object.fromEntries(controls.map(([k,c])=>[k,c.valueAsNumber]));
}
function note(panel,value,warn=false){
  const node=$(panel==='compare'?'robot-status':panel+'-note');
  node.textContent=value;node.dataset.warn=String(warn);
}
function bindProject(){
  let intent,controller;
  function clear(){
    controller?.abort();controller=null;intent=null;
    $('lab-key').value='';$('lab-forget').disabled=false;$('lab-key').disabled=$('lab-project').disabled=$('lab-host').disabled=false;
    text('lab-host','Save in project');text('lab-forget','Clear key');
  }
  $('lab-forget').onclick=()=>{
    const pending=!!intent;
    clear();
    text('lab-saved',pending?'Key cleared. A submitted job may have finished. Check project history before creating another job.':'Key cleared.');
  };
  return function link(request,receipt){
    clear();text('lab-saved','');$('project-panel').open=false;
    $('lab-host').onclick=async()=>{
      if(!request||controller)return;
      const current=controller=new AbortController();
      try{
        const apiKey=$('lab-key').value.trim(),id=$('lab-project').value.trim();
        if(!apiKey||!id)throw Error('Enter the project ID and scoped API key.');
        intent??=prepareSiteCampaignProject(createProjectsClient({apiKey,maxResponseBytes:5*1024*1024}),id,request);
        $('lab-key').disabled=$('lab-project').disabled=$('lab-host').disabled=true;
        text('lab-forget','Cancel and clear');text('lab-saved','Saving the input and running one project job…');
        const {source,run}=await intent.run({signal:current.signal});
        if(current!==controller)return;
        const r=request.input.site.robot;
        clear();$('lab-host').disabled=$('lab-forget').disabled=true;
        text('lab-saved',run.result.receiptSha256!==receipt.receiptSha256?
          'Project run '+run.id+' differed from this simulation. Review both receipts before reuse.':
          'Verified run '+run.id+'. Link '+source.name+' ('+source.id+') to a proposed revision with '+r.name+
          ', width '+r.width+' m and margin '+r.margin+' m. Include separately confirmed field evidence. A funded, delegated Grace policy can review the change.');
      }catch(error){
        if(current!==controller)return;
        controller=null;$('lab-host').disabled=false;
        if(error.code==='stale-version')clear();
        text('lab-host',intent?'Retry same job':'Save in project');
        text('lab-saved',error.message+(intent?' Retry here to reuse the original request keys.':''));
      }
    };
  };
}
export function attachSiteLab({save,read}){
  const link=bindProject(),jobs=new Map();
  const initial={
    dispatch:'Choose a time target. The comparison favours on-time shifts, larger margins and lower speeds.',
    reconstruct:'Choose a sequence to see what moved and what went out of view.',
    payload:'Screen for spilling, sliding, tipping, wear and fatigue. These estimates need measured inputs and field testing.',
    bridge:'Prepare a path to compare movement, timing and final position.'
  };
  let input,report,cleanup;
  const buttons=[...$('experiments-switch').querySelectorAll('button')];
  for(const button of buttons)button.onclick=()=>{
    for(const b of buttons){$(b.getAttribute('aria-controls')).hidden=b!==button;b.setAttribute('aria-pressed',String(b===button));}
  };
  function reset(task){
    jobs.get(task)?.dispose();jobs.delete(task);
    if(task==='compare'){
      text('robot-status','');$('robot-stats').replaceChildren();$('robot-compare').hidden=true;return;
    }
    if(task==='dispatch'){
      link(null,null);$('dispatch-evidence').hidden=true;text('dispatch-evidence','');
    }
    if(task==='reconstruct'){cleanup?.();cleanup=null;}
    if(task==='bridge')reset('compare');
    $(task+'-result').hidden=true;note(task,initial[task]);
  }
  // File reads and workers share a ticket so a previous map can never repaint a new one.
  async function run(task,prepare,show,operation=task){
    reset(task);
    let worker,timer;
    const controller=new AbortController();
    const ticket={dispose(){controller.abort();clearTimeout(timer);worker?.terminate();}};
    jobs.set(task,ticket);
    const current=()=>jobs.get(task)===ticket;
    function fail(error){
      if(!current())return;
      reset(task);note(task,error.message||'The experiment could not run.',true);
    }
    note(task,'Computing locally…');
    try{
      const args=await prepare(controller.signal);
      if(!current())return;
      worker=new Worker(new URL('./site-lab-worker.mjs',import.meta.url),{type:'module'});
      worker.onmessage=({data})=>{
        if(!current())return;
        ticket.dispose();
        if(data.error)return fail(Error(data.error));
        try{
          if(task!=='compare')$(task+'-result').hidden=false;
          show(data.result,args);
          jobs.delete(task);
        }catch(error){fail(error);}
      };
      worker.onerror=()=>fail(Error('The simulation worker could not load. Reload and retry.'));
      timer=setTimeout(()=>fail(Error('Local time limit exceeded. Try a smaller input.')),15000);
      worker.postMessage({task:operation,args},operation==='stereo'?args[2].map(f=>f.rgba.buffer):[]);
    }catch(error){fail(error);}
  }
  function file(id,fn){
    $(id).onchange=event=>{
      const item=event.target.files[0];event.target.value='';
      if(item)fn(item);
    };
  }
  const defaults=sampleSiteCampaign().input.settings;
  const main=fields('shift-main',{trips:'Trips per shift',targetMinutes:'Target (minutes)',shifts:'Shifts per plan',obstructionPercent:'Pallet chance (%)'},defaults);
  const more=fields('shift-more',{turnSeconds:'Per turn (s)',handlingSeconds:'Handling per trip (s)',clearanceSeconds:'Wait per blockage (s)',seed:'Random seed'},defaults);
  function dispatch(r,[request]){
    const best=r.winner,fmt=t=>t==null?'—':(t/60).toFixed(1)+' min';
    note('dispatch',best?(best.strategy==='wait'?'Wait for clearance':best.strategy==='direct'?'Direct route':'Detour')+
      ' · '+best.marginM+' m margin at '+best.speedMps+' m/s':'No qualifying plan',r.status!=='ready');
    stats('dispatch-stats',[['Shift trials',r.trialCount],['Plans tested',r.policyCount],['95th percentile',fmt(best?.p95Seconds)]]);
    text('dispatch-reason',r.reason);
    $('policies').replaceChildren(...r.rows.map((row,i)=>{
      const tr=document.createElement('tr');
      for(const value of [row.strategy,row.marginM+' m',row.speedMps+' m/s',row.successfulShifts+' / '+r.shiftsPerPolicy,row.blockedShifts,fmt(row.p95Seconds)]){
        const td=document.createElement('td');td.textContent=value;td.dataset.best=String(i===0&&!!best);tr.append(td);
      }
      return tr;
    }));
    $('policies').parentElement.parentElement.scrollTop=0;
    text('dispatch-assumptions',r.assumptions.join(' '));
    const room=r.phoneRoom;
    $('dispatch-evidence').hidden=!room;
    text('dispatch-evidence',room?'Phone room evidence retained · '+(room.source.kind==='authored'?'authored example':room.source.kind==='video'?'marked video':'marked observations')+
      ' · '+room.viewCount+' views · '+(room.checks.length?room.checks.filter(c=>c.withinTolerance).length+' of '+room.checks.length+' independent checks within entered tolerance':'no independent length supplied')+
      ' · '+room.assumedDimensions+' assumed dimensions. The SDK input and project save include the marks. The floor remains unreviewed.':'');
    $('campaign-csv').onclick=()=>save('Dispatch.csv',r.artifacts[0].content,'text/csv');
    $('campaign-request').onclick=()=>save('Dispatch-Request.json',request);
    $('campaign-report').onclick=()=>save('Dispatch-Receipt.json',r);
    link(request,r);
  }
  $('campaign-run').onclick=()=>run('dispatch',()=>[createSiteCampaign(input,{...main(),...more()})],dispatch);
  for(const c of document.querySelectorAll('#dispatch input[type=number]'))c.oninput=()=>reset('dispatch');

  function capture(r,[,sequence]){
    note('reconstruct',r.frames.length+' frames · '+r.objects.length+' tracked · '+r.changes.moved.length+' moved · '+r.changes.missing.length+' missing');
    cleanup=drawSiteCapture($('capture-plan'),r);
    text('tracks',r.objects.slice(0,12).map(o=>o.id+' · '+o.status+' · '+o.material.family).join('   /   ')+(r.objects.length>12?' …':''));
    text('depth-limits',r.limitations.join(' '));
    $('depth-world').onclick=()=>save('Candidate-World.json',r.world);
    $('depth-input').onclick=()=>save('Depth-Sequence.json',sequence);
    $('depth-report').onclick=()=>save('Depth-Report.json',r);
    $('depth-obj').disabled=$('depth-scene').disabled=!r.objects.length;
    for(const [id,download] of [
      ['depth-obj',()=>save('Capture.obj',exportSiteCaptureOBJ(r),'text/plain')],
      ['depth-scene',()=>save('Capture-Studio.json',exportSiteCaptureScene(r))]
    ])$(id).onclick=()=>{try{download();}catch(error){note('reconstruct',error.message,true);}};
  }
  $('capture-sample').onclick=()=>run('reconstruct',()=>[report.world,sampleSiteCapture(report.world)],capture);
  file('depth-file',f=>run('reconstruct',async()=>[report.world,await read(f)],capture));

  file('stereo-file',f=>run('reconstruct',async signal=>{
    const rig=JSON.parse($('stereo-rig').value);
    return [report.world,rig,await decodeSiteVideo(f,rig,$('stereo-count').valueAsNumber,signal)];
  },r=>capture(r.report,[null,r.sequence]),'stereo'));
  for(const id of ['stereo-rig','stereo-count'])$(id).oninput=()=>reset('reconstruct');

  const example=sampleSiteLoad();
  const loadMain=fields('load-main',{speedMps:'Speed (m/s)',trips:'Trips',accelerationMps2:'Acceleration (m/s²)',
    brakingMps2:'Braking (m/s²)',fillFraction:'Fill fraction (0–0.95)',friction:'Friction coefficient'},example);
  const loadMore=fields('load-more',{lengthM:'Length (m)',widthM:'Width (m)',heightM:'Height (m)',
    dryMassKg:'Dry mass (kg)',dryCgM:'Dry centre of mass (m)',densityKgM3:'Density (kg/m³)',dampingRatio:'Damping ratio',
    wearCoefficient:'Wear coefficient',hardnessMPa:'Hardness (MPa)',supportLengthM:'Support length (m)',
    supportDiameterM:'Diameter (m)',youngsModulusGPa:'Elastic modulus (GPa)',yieldMPa:'Yield (MPa)',
    fatigueAmplitudeMPa:'Fatigue amplitude (MPa)',fatigueReferenceCycles:'Reference cycles',fatigueSlope:'Fatigue slope'},example);
  for(const c of document.querySelectorAll('#payload input'))c.oninput=()=>reset('payload');
  $('load-run').onclick=()=>run('payload',()=>[report,{schema:example.schema,...loadMain(),...loadMore()}],(r,[,load])=>{
    const fmt=n=>Number(n.toPrecision(4));
    note('payload',r.flags.length?'Check '+r.flags.join(', '):'No screening thresholds crossed in this model.',!!r.flags.length);
    stats('load-stats',[
      ['Trip time',fmt(r.durationS)+' s'],['Payload',fmt(r.massKg)+' kg'],['Peak acceleration',fmt(r.peakAccelerationMps2)+' m/s²'],
      ['Peak rise',fmt(r.peakSloshM*1000)+' mm'],['Spill margin',fmt(r.spillMarginM*1000)+' mm'],['Slip margin',fmt(r.slipMarginN)+' N'],
      ['Tip margin',fmt(r.tipMarginM*1000)+' mm'],['Stress',fmt(r.peakStressMPa)+' MPa'],['Deflection',fmt(r.peakDeflectionMm)+' mm'],
      ['Sliding wear',fmt(r.wearMm3)+' mm³'],['Fatigue damage',fmt(r.fatigueDamage)],['Trips',r.trips]]);
    text('load-limits',r.assumptions.join(' '));
    $('load-save').onclick=()=>save('Load.json',{load,result:r});
  });

  const brand=$('robot-brand');
  brand.replaceChildren(...SITE_ROBOT_BRANDS.map(name=>new Option(name,name)));brand.value='Other';
  function profile(){
    reset('bridge');
    $('robot-profile').value=JSON.stringify(sampleSiteRobot(report,input,brand.value),null,2);
  }
  brand.onchange=profile;
  $('robot-profile').oninput=()=>reset('bridge');
  function compare(r,[,log]){
    note('compare',(log.source==='simulation'?'Synthetic':'Supplied')+' · '+r.status+' · '+r.samples+' samples',r.status!=='matched');
    const mm=n=>Math.round(n*10000)/10+' mm';
    stats('robot-stats',[['RMS error',mm(r.rmseM)],['Peak error',mm(r.maxErrorM)],['Final error',mm(r.finalErrorM)]]);
    $('robot-compare').hidden=false;
    $('robot-compare').onclick=()=>save('Comparison.json',r);
  }
  let plan;
  $('robot-plan').onclick=()=>run('bridge',()=>{
    const config=JSON.parse($('robot-profile').value);
    if(config.brand!==brand.value)throw Error('Select the brand label that matches this profile.');
    return [report,config,input];
  },r=>{
    plan=r;
    note('bridge',r.brand+' · '+r.robotId+' · '+r.path.poses.length+' poses over '+r.distanceM.toFixed(2)+' m in '+r.travelSeconds.toFixed(1)+' s at constant speed.');
    $('robot-save').onclick=()=>save('Robot-Plan.json',r);
    $('robot-path').onclick=()=>save('Path.json',r.path);
    $('robot-example').onclick=()=>{
      try{save('Example-Log.json',sampleSiteRobotTelemetry(r));}
      catch(error){note('compare',error.message,true);}
    };
    $('robot-loop').onclick=()=>run('compare',()=>[r,sampleSiteRobotTelemetry(r)],compare);
  });
  file('robot-file',f=>run('compare',async()=>[plan,await read(f)],compare));
  return {bind(next,checked,replaced){
    const routeChanged=replaced||!input||input.world!==next.world||input.goal!==next.goal||
      input.additions!==next.additions||input.robot!==next.robot;
    const reportChanged=report?.reportSha256!==checked.reportSha256;
    const roomSourceChanged=report?.phoneRoom?.reportSha256!==checked.phoneRoom?.reportSha256;
    input=next;report=checked;
    if(routeChanged||roomSourceChanged)reset('dispatch');
    if(routeChanged){
      reset('reconstruct');profile();
      $('load-main-speedMps').value=input.robot.speed;
    }
    if(routeChanged||reportChanged){reset('payload');reset('bridge');plan=null;}
    $('load-run').disabled=$('robot-plan').disabled=report.current.status!=='planned';
    if($('load-run').disabled){
      note('payload','Plan a route on a reviewed floor to simulate a load.',true);
      note('bridge','Plan a route on a reviewed floor to prepare a path.',true);
    }
  }};
}
