import example from './example-room.json';
import {readRoom,roomDraft,component,faceFor,isDoor,floorRow,estimateFinishes,designBrief,proposalMap,compareRoutes} from '../../public/world/room-design.mjs';
import {FINISHES} from '../../public/world/object-finishes.mjs';
import {ROBOTS} from '../../public/world/core.mjs';

function mapView(canvas, world, goal, route) {
  const ctx=canvas.getContext('2d'), scale=Math.min(560/world.width,278/world.depth);
  ctx.clearRect(0,0,600,320);
  ctx.save();
  ctx.translate((600-scale*world.width)/2,(320-scale*world.depth)/2);
  ctx.scale(scale,scale);
  ctx.fillStyle='#e1e4da'; ctx.fillRect(0,0,world.width,world.depth);
  for(const o of world.objects){
    ctx.fillStyle=o.kind==='unknown'?'#d89040':'#3e515c';
    ctx.fillRect(o.x,o.z,o.w,o.d);
  }
  if(route){
    ctx.strokeStyle='#007662';ctx.lineWidth=4/scale;ctx.beginPath();
    for(const p of route)ctx.lineTo(p.x,p.z);
    ctx.stroke();
  }
  for(const [label,pos] of [['A',world.start],['B',goal]]){
    ctx.fillStyle='#133337';ctx.beginPath();ctx.arc(pos.x,pos.z,13/scale,0,2*Math.PI);ctx.fill();
    ctx.font='bold '+(16/scale)+'px sans-serif';ctx.textAlign='center';ctx.fillStyle='#fff';ctx.fillText(label,pos.x,pos.z+6/scale);
  }
  ctx.restore();
}

export function mountRoomDesign({root,getState,openScene,commit,save,status}) {
  // Static markup only. No imported data enters HTML.
  root.innerHTML=`<div class="actions"><h2>Plan a room</h2><button id="rd-example">Try a furnished room</button><a href="./multiview-lab.html#recovery">Check camera alignment</a></div>
    <p id="rd-source"></p>
    <div id="rd-bound" hidden>
      <details open><summary>Draft a change with Grace</summary>
        <p>Local commands only. Choose a finish, move a named item, or replace it with a catalogue model. Forward means +Z.</p>
        <label>Room brief<input id="rd-brief" maxlength="250" value="Walls sage, floor oak, move table 24 cm forward"></label>
        <div class="actions"><button id="rd-preview">Review changes</button><button id="rd-apply" disabled>Apply to proposal</button></div>
        <p role="status" id="rd-changes"></p>
      </details>
      <details><summary>Compare robot routes</summary>
        <p>Start A and goal B use metres from the floor’s minimum X and Z. Dark blocks show obstacles. Amber blocks show unknown or previously covered floor. Doorways stay closed.</p>
        <canvas id="rd-map" width="600" height="320" aria-label="Proposed layout with blocked areas, start and goal"></canvas>
        <div class="pair">${['Start X','Start Z','Goal X','Goal Z'].map((s,i)=>'<label>'+s+'<input type="number" min="0" step=".05" id="rd-p'+i+'"></label>').join('')}</div>
        <label>Robot footprint<select id="rd-robot"></select></label>
        <label><input type="checkbox" id="rd-reviewed"> I checked the model scale, obstacles, start and goal for simulation.</label>
        <div class="actions"><button id="rd-run">Compare routes</button><button id="rd-report" disabled>Save route study</button></div>
        <p role="status" id="rd-route"></p>
      </details>
    </div>
    <details id="rd-price"><summary>Finish quantities and cost</summary>
      <p>Applies one blended material rate to selected wall faces and the floor envelope, including unseen floor. Excludes labour, extra coats and tax.</p>
      <div class="pair"><label>Waste %<input id="rd-waste" type="number" value="0" min="0" max="100"></label>
        <label>CAD per m²<input id="rd-rate" type="number" step=".01" min="0" placeholder="Your rate"></label></div>
      <p id="rd-items"></p><p role="status" id="rd-total"></p>
      <button id="rd-estimate">Save estimate</button>
    </details>
    <p id="rd-note"></p><button id="rd-export" class="primary" hidden>Download room draft</button>`;
  const el=id=>root.querySelector('#rd-'+id);
  const guard=fn=>async()=>{try{await fn();}catch(e){status(e.message,true);}};
  const fields=[0,1,2,3].map(i=>el('p'+i));
  for(const [id,r] of Object.entries(ROBOTS))el('robot').add(new Option(r.name+' · '+r.width+' × '+r.depth+' m',id));
  let context=null,lastScene,proposal,study;
  const scene=()=>getState().scene;
  const mapInputs=()=>{
    const [x,z,u,v]=fields.map(e=>e.valueAsNumber),[width,,depth]=floorRow(context).size;
    if(![x,z,u,v].every((n,i)=>Number.isFinite(n)&&n>=0&&n<=(i%2?depth:width)))throw Error('Choose positions inside the floor.');
    return {start:{x,z},goal:{x:u,z:v},robot:el('robot').value,reviewed:el('reviewed').checked};
  };
  function revoke(){
    study=null;el('report').disabled=true;el('reviewed').checked=false;el('map').hidden=true;
    el('route').textContent='Review the current proposal before comparing routes. This study cannot operate a robot.';
    if(!context)return;
    try{
      const {start,goal}=mapInputs();
      const map=proposalMap(context,scene(),start);
      mapView(el('map'),map,goal);el('map').hidden=false;
    }catch(e){el('route').textContent=e.message;}
  }
  function clearBrief(){
    proposal=null;el('apply').disabled=true;el('changes').textContent='';
  }
  function price(){
    const value=estimateFinishes(context,scene(),el('waste').valueAsNumber,el('rate').value===''?null:el('rate').valueAsNumber);
    el('items').textContent=value.items.map(o=>FINISHES[o.materialId].label+' '+o.areaM2.toFixed(2)+' m²').join(' · ');
    el('total').textContent=value.items.length ? value.allowanceM2.toFixed(2)+' m² incl. waste · '+(value.allowanceM2*10.76391).toFixed(1)+' ft²'+
      (value.materialsCAD==null?'':' · CAD '+value.materialsCAD.toFixed(2)) : 'Select a wall or floor finish to calculate an area.';
    el('estimate').disabled=!value.items.length;
    return value;
  }
  function updatePrice(){try{price();}catch(e){el('total').textContent=e.message;el('estimate').disabled=true;}}
  function update(){
    if(lastScene===scene())return;
    lastScene=scene();clearBrief();updatePrice();revoke();
    el('bound').hidden=!context;el('export').hidden=!context;
    el('source').textContent=context ? (context.binding.sceneSha256===example.binding.sceneSha256?'Authored room':'Imported room')+
      ' · revision '+context.binding.revision+' · '+context.scene.unknown.length+' unseen floor cells · '+context.scene.objects.filter(o=>!o.centre).length+' unplaced detections. Check dimensions independently.' :
      'Use Open a file with room-input.json from the scene compiler, or try the furnished room to compare routes and export a proposal.';
    el('note').textContent='';
    if(context){
      try{
        const draft=roomDraft(context,scene());
        el('export').disabled=!draft.edits.length;
        el('note').textContent=draft.edits.length+' of 32 edits · Only the proposal changes. Save scene retains the original room for review.';
      }catch(e){el('export').disabled=true;el('note').textContent=e.message;}
    }
  }
  el('brief').oninput=clearBrief;
  el('preview').onclick=guard(()=>{
    clearBrief();
    const next=designBrief(context,scene(),el('brief').value);
    const draft=roomDraft(context,next);
    const names=new Map([...context.scene.walls,...context.scene.objects].map(o=>[o.componentId,o.label||o.name]));
    const changes=draft.edits.map(op=>{
      const name=names.get(op.componentId)??'Floor';
      if(op.op==='finish')return name+' → '+FINISHES[op.materialId].label;
      if(op.op==='replace')return name+' → '+op.assetId;
      if(op.op==='hide')return 'Remove '+name;
      return name+' → ΔXYZ '+op.translationMeters.join(', ')+' m · '+op.yawDegrees.toFixed(1)+'°';
    });
    el('changes').textContent=changes.length?'Proposal from original · '+changes.join(' / '):'No changes from the original.';
    proposal=next;el('apply').disabled=false;
  });
  el('apply').onclick=guard(()=>{
    if(proposal)commit(proposal,getState().active,'Applied the reviewed design. Review clearances and takeoff.');
  });
  for(const f of fields.concat(el('robot')))f.oninput=revoke;
  el('reviewed').onchange=()=>{if(!el('reviewed').checked)revoke();};
  el('run').onclick=guard(()=>{
    const input=mapInputs();
    study=compareRoutes(context,scene(),input);
    const line=row=>row.result?row.result.distance.toFixed(2)+' m, '+row.result.turns+' turns':row.reason;
    el('route').textContent='Original · '+line(study.original)+' Proposed · '+line(study.proposed)+' Simulation only.';
    el('report').disabled=false;mapView(el('map'),study.proposed.world,input.goal,study.proposed.result?.route);
  });
  el('report').onclick=()=>{if(study)save('room-route-study.json',study);};
  el('export').onclick=guard(()=>save('room-design.json',roomDraft(context,scene())));
  el('estimate').onclick=guard(()=>save('finish-estimate.json',price()));
  el('waste').oninput=el('rate').oninput=updatePrice;
  el('example').onclick=guard(async()=>{
    const previous=scene(),exampleRoom=await readRoom(example);
    if(scene()===previous)openScene(exampleRoom.scene,'custom','Authored design example. Try the reviewable room brief.',exampleRoom.context);
  });
  if(location.hash==='#design')queueMicrotask(()=>el('example').click());
  return {update,importScene:readRoom,context:()=>context,door:o=>isDoor(context,o.id),face:o=>faceFor(context,o),
    component:id=>context?component(id):id,setContext(value){
      lastScene=null;context=value;
      if(!value)return;
      const [w,,d]=floorRow(value).size;
      [w*.15,d*.76,w*.85,d*.76].forEach((n,i)=>fields[i].value=n.toFixed(2));
    }};
}
