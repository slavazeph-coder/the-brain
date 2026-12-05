import test from 'node:test';
import assert from 'node:assert/strict';
import {createBimWorkflow} from '../../brainsnn-r3f-app/public/world/bim-workflow-ui.mjs';
import {pointsSHA256} from '../../brainsnn-r3f-app/public/world/dimension-review.mjs';
import {STRIDE} from '../../brainsnn-r3f-app/public/world/visual-geometry.mjs';

// Minimal DOM fixture: includes the source-bound terrain panel mounted by the
// real BIM workflow. It deliberately does not emulate layout or parse HTML;
// the separate Chromium smoke test covers those browser behaviors.
class Element extends EventTarget {
  value=''; checked=false; focused=false; children=[]; style={}; parent=null;
  #html=''; #text='';
  constructor(tag='div'){super();this.tagName=tag;}
  set innerHTML(value){this.replaceChildren();this.#html=value;}
  get innerHTML(){return this.#html;}
  set textContent(value){this.replaceChildren();this.#text=value;}
  get textContent(){return this.#text;}
  setAttribute(name,value){this[name]=String(value);}
  append(...nodes){for(const node of nodes){node.parent=this;this.children.push(node);}}
  replaceChildren(...nodes){for(const node of this.children)node.parent=null;this.children=[];this.#html='';this.#text='';this.append(...nodes);}
  closest(tag){return this.tagName===tag?this:this.parent?.closest(tag)??null;}
  remove(){if(this.parent){this.parent.children=this.parent.children.filter(node=>node!==this);this.parent=null;}}
  focus(){this.focused=true;}
}
function fixture({thinned=false}={}) {
  const count=thinned?50001:4, points=new Float32Array(count*STRIDE), rows=[];
  for(let i=0;i<count;i++) {
    const xyz=thinned?[i%250/1000,0,Math.floor(i/250)/1000]:[[0,0,0],[4,0,0],[0,0,3],[4,0,3]][i];
    points.set([...xyz,.01,.01,.01,0,0,0,1,0,0,0,1],i*STRIDE);
    if(!thinned||i%2===0)rows.push([...xyz.map((_,j)=>points[i*STRIDE+j]),0,0,0]);
  }
  return {
    source:{visual:{points}},
    cloud:{source:'reference-capture.ply',units:'m',coordinateFrame:'right-handed-y-up',points:rows,
      scale:{source:'user-measured',metresPerUnit:1,selfReported:true,verified:false},
      fromSource:[[1,0,0,0],[0,1,0,0],[0,0,1,0]],
      provenance:{totalPoints:count,keptPoints:rows.length,outliersDropped:0,thinned}},
    scale:{metresPerUnit:1,distance:4,span:4},
    calibration:{picks:thinned?[0,4]:[0,1]},
  };
}
function harness(t,options={}) {
  const data=fixture(options), elements=new Map(), oldDocument=globalThis.document;
  globalThis.document={createElement:tag=>new Element(tag),getElementById(id){if(!elements.has(id))elements.set(id,new Element());return elements.get(id);}};
  t.after(()=>{if(oldDocument===undefined)delete globalThis.document;else globalThis.document=oldDocument;});
  const field=id=>globalThis.document.getElementById(id), calls={status:[],event:[],markers:[],recompile:[]};
  let activeCloud=data.cloud;
  const context={source:data.source,scale:data.scale,calibration:data.calibration,entry:{dimension_checks:true,bim_review:true}};
  const workflow=createBimWorkflow({status:(...args)=>calls.status.push(args),event:(...args)=>calls.event.push(args),
    onRender(){},onMarkers:p=>calls.markers.push([...p]),makeCloud:()=>structuredClone(activeCloud),getContext:()=>context,
    onRecompile:async(...args)=>calls.recompile.push(args),download(){}});
  function fillReading(label='Independent clear span') {
    for(const [id,value] of Object.entries({'dimension-label':label,'dimension-distance':'3','dimension-uncertainty':'.005','dimension-method':'tape','dimension-instrument':'Reference tape','dimension-date':'2026-10-24'}))field(id).value=value;
  }
  const scene={units:'m',walls:[{name:'Wall_A',centre:[2,1.5,0],size:[4,3,.2],yaw_degrees:0}]};
  async function show(patch={}) {await workflow.showScene({scene,cloud:data.cloud,job:'previous-metric-job',artifacts:[],sourceClient:{},sceneSha:'a'.repeat(64),...patch});}
  return {workflow,context,data,calls,field,fillReading,scene,show,setCloud:c=>{activeCloud=c;}};
}
async function reportFor(cloud,{label='Visible span',instrument='Reference tape'}={}) {
  const distance=Math.hypot(...cloud.points[0].slice(0,3).map((v,j)=>v-cloud.points[1][j]));
  return {schema:'brainsnn.scene-measurements.v1',units:'m',coordinateFrame:'right-handed-y-up',metric_verified:false,certified:false,
    status:'within-requested-tolerance',statusScope:'held-out-point-pairs-only',
    source:{cloudPointsSha256:await pointsSHA256(cloud),sceneCanonicalSha256:'c'.repeat(64)},sourceFiles:{scene:{sha256:'a'.repeat(64)}},
    tolerance:{absoluteMeters:.05,relative:.02},checks:[{id:'held-one',label,role:'held-out',pointIndices:[0,1],distanceMeters:distance,
      cloudDistanceMeters:distance,signedErrorMeters:0,absoluteErrorMeters:0,relativeError:0,requestedToleranceMeters:Math.max(.05,.02*distance),
      withinRequestedTolerance:true,uncertaintyMeters:.005,method:'tape',instrument,measuredOn:'2026-10-24'}],
    summary:{calibrationCount:0,heldOutCount:1,heldOutWithinTolerance:1},dimensions:[]};
}

test('the calibration pair cannot be relabelled as an independent check',async t=>{
  const h=harness(t);h.workflow.startPicking();h.workflow.pick(1);h.workflow.pick(0);h.fillReading();
  await assert.rejects(h.workflow.addReading(),/pair set the scale/);
  assert.equal(h.workflow.readingCount,0);
  assert.equal((await h.workflow.attach(structuredClone(h.data.cloud))).measurementChecks,undefined);
});

test('independent viewer picks retain cloud indices after point thinning',async t=>{
  const h=harness(t,{thinned:true});h.workflow.startPicking();h.workflow.pick(2);h.workflow.pick(6);h.fillReading();
  h.field('dimension-distance').value='.004';await h.workflow.addReading();
  const result=await h.workflow.attach(structuredClone(h.data.cloud));
  assert.equal(result.measurementChecks.schema,'brainsnn.dimension-checks.v1');
  assert.equal(result.measurementChecks.cloudPointsSha256,await pointsSHA256(result));
  assert.deepEqual(result.measurementChecks.checks[0].pointIndices,[1,3]);
  assert.equal(result.measurementChecks.checks[0].role,'held-out');
  assert.equal(result.measurementChecks.checks[0].distanceMeters,.004);
  assert.equal(h.workflow.readingCount,1);assert.deepEqual(h.calls.markers.at(-1),[]);
  h.workflow.startPicking();h.workflow.pick(6);h.workflow.pick(2);h.fillReading();
  await assert.rejects(h.workflow.addReading(),/same point pair/);
});

test('dimensional reports require the exact scene artifact and escape worker strings',async t=>{
  const h=harness(t),unsafe='<img src=x onerror=alert(1)> & "reference"';
  const report=await reportFor(h.data.cloud,{label:unsafe,instrument:unsafe});
  h.scene.walls[0].name='<script>wall</script>';
  await h.show({report,artifacts:[{name:'<img src=x>.ifc'}]});
  const html=h.field('scene-measurement-report').innerHTML;
  assert.match(html,/Held-out spans meet your tolerance/);
  assert.match(html,/&lt;img src=x onerror=alert\(1\)&gt; &amp; &quot;reference&quot;/);
  assert.ok(!html.includes(unsafe));assert.ok(!html.includes('<img'));
  assert.match(h.field('scene-bim-review').innerHTML,/&lt;script&gt;wall&lt;\/script&gt;/);
  assert.match(h.field('scene-bim-files').innerHTML,/&lt;img src=x&gt;\.ifc/);
  await h.show({report,sceneSha:'b'.repeat(64)});
  assert.match(h.field('scene-measurement-report').textContent,/another scene artifact/);
  assert.equal(h.field('scene-measurement-report').innerHTML,'');
});

test('reviewed recompilation rejects unrelated geometry, source labels and scale metadata',async t=>{
  const h=harness(t);
  for(const mutate of [c=>c.points[0][0]+=.1,c=>c.source='other-capture.ply',c=>c.scale.metresPerUnit=2]) {
    await h.show();h.field('bim-recompile-consent').checked=true;
    const unrelated=structuredClone(h.data.cloud);mutate(unrelated);h.setCloud(unrelated);
    await assert.rejects(h.workflow.recompile(),/active reconstruction or scale differs/);
  }
  assert.equal(h.calls.recompile.length,0);
});

test('building downloads expose actual destination files and retain their manifest indices',async t=>{
  const h=harness(t);
  await h.show({artifacts:[{name:'camera-frames.json'},{name:'scene.ifc'},
    {name:'xactimate-underlay.png'},{name:'building-schedule.csv'},
    {name:'building-handoff.json'},{name:'BUILDING-IMPORT.txt'},{name:'unrelated.png'}]});
  const html=h.field('scene-bim-files').innerHTML;
  for(const index of [1,2,3,4,5])assert.match(html,new RegExp(`data-scene-download="${index}"`));
  assert.ok(!html.includes('data-scene-download="0"')&&!html.includes('data-scene-download="6"'));
  assert.match(html,/linking keeps the source model read-only/);
  assert.match(html,/Import Underlay Image/);
  assert.match(html,/then trace and review the rooms/);
  assert.ok(!/native RVT|ESX download|direct Xactimate import/i.test(html));
  await h.show({artifacts:[{name:'scene.glb'}]});
  assert.ok(!h.field('scene-bim-files').innerHTML.includes('Open xactimate-underlay.png'));
});

test('opening review is explicit, recompilation retains the previous job, and removal clears original review',async t=>{
  const h=harness(t);
  h.data.cloud.bimReview={schema:'brainsnn.bim-review.v1',cloudPointsSha256:await pointsSHA256(h.data.cloud),openings:[{
    id:'existing-opening',hostWall:'Wall_A',offsetMeters:.1,widthMeters:.9,heightMeters:2,sillMeters:0,kind:'opening',reviewed:true,
    host:{centre:[2,1.5,0],size:[4,3,.2],yaw_degrees:0}}]};
  await h.show();
  for(const [id,value] of Object.entries({'bim-host-wall':'0','bim-offset':'1.2','bim-width':'.9','bim-height':'2','bim-sill':'0','bim-kind':'door'}))h.field(id).value=value;
  assert.throws(()=>h.workflow.addOpening(),/Confirm the opening/);
  h.field('bim-reviewed').checked=true;h.workflow.addOpening();
  await assert.rejects(h.workflow.recompile(),/Approve uploading/);
  h.field('bim-recompile-consent').checked=true;await h.workflow.recompile();
  const [cloud,source,entry,previousJob]=h.calls.recompile[0];
  assert.equal(previousJob,'previous-metric-job');assert.equal(source,h.context.source);assert.equal(entry,h.context.entry);
  assert.equal(cloud.bimReview.openings.length,2);assert.equal(cloud.bimReview.openings[1].reviewed,true);
  assert.deepEqual(cloud.bimReview.openings[1].host,{centre:[2,1.5,0],size:[4,3,.2],yaw_degrees:0});
  assert.equal(cloud.bimReview.openings[1].kind,'door');
  assert.equal(h.data.cloud.bimReview.openings.length,1,'local edits do not mutate the original worker cloud');
  h.workflow.removeOpening(0);h.workflow.removeOpening(0);h.field('bim-recompile-consent').checked=true;
  await h.workflow.recompile();
  assert.equal(h.calls.recompile[1][3],'previous-metric-job');
  assert.equal(Object.hasOwn(h.calls.recompile[1][0],'bimReview'),false);
});

// Without an available packaging engine the local inspector still mounts, and
// replacing/clearing a scene must dispose it rather than retain stale evidence.
test('scene replacement and clearing dispose the local terrain inspector',async t=>{
  const h=harness(t),host=h.field('scene-bim-files');
  await h.show();
  const first=host.children.find(node=>node.id==='scene-foothold-focus');
  assert.ok(first,'metric scene mounts the local inspector without worker capabilities');
  await h.show();
  assert.equal(first.parent,null);
  assert.equal(host.children.filter(node=>node.id==='scene-foothold-focus').length,1);
  h.workflow.clearScene();
  assert.equal(host.children.length,0);
  assert.equal(h.workflow.hasScene,false);
});

function addDraftOpening(h){
  for(const [id,value] of Object.entries({'bim-host-wall':'0','bim-offset':'.5','bim-width':'.8','bim-height':'2','bim-sill':'0','bim-kind':'door'}))h.field(id).value=value;
  h.field('bim-reviewed').checked=true;h.workflow.addOpening();
}
const hasDraft=h=>h.field('scene-bim-review').innerHTML.includes('bim-draft-note');
test('closing and source navigation preserve reviewed opening drafts only for the exact result',async t=>{
  const h=harness(t),sourceClient={},binding={sourceClient,job:'a'.repeat(32),sceneSha:'b'.repeat(64)};
  await h.show(binding);addDraftOpening(h);h.workflow.clearScene();
  assert.equal(h.field('scene-bim-files').children.length,0,'renderers are still disposed');
  h.workflow.reset();await h.show(binding);assert(hasDraft(h));
  assert.match(h.field('scene-bim-review').innerHTML,/0\.80 × 2\.00 m/);
  h.field('bim-recompile-consent').checked=true;await h.workflow.recompile();
  assert.equal(h.calls.recompile[0][0].bimReview.openings.length,1);
  assert.equal(h.calls.recompile[0][0].bimReview.openings[0].reviewed,true);
  assert.equal(h.calls.recompile[0][3],binding.job);
  assert.equal(h.data.cloud.bimReview,undefined,'draft never mutates original source evidence');
  for(const changed of [{sourceClient:{}},{job:'c'.repeat(32)},{sceneSha:'d'.repeat(64)},
    {cloud:{...h.data.cloud,points:h.data.cloud.points.map((row,i)=>i===0?[.1,...row.slice(1)]:row)}}]){
    await h.show({...binding,...changed});assert(!hasDraft(h),'another client, job, scene revision or cloud must not borrow a draft');
    await h.show(binding);assert(hasDraft(h),'the original draft remains available');
  }
  h.workflow.reset({clearDrafts:true});await h.show(binding);assert(!hasDraft(h));
  assert(!h.field('scene-bim-review').innerHTML.includes('data-bim-remove="0"'));
});

test('removed original openings stay removed after closing the same scene',async t=>{
  const h=harness(t),binding={sourceClient:{},job:'a'.repeat(32)};
  h.data.cloud.bimReview={openings:[{id:'original',hostWall:'Wall_A',offsetMeters:.5,widthMeters:.8,heightMeters:2,sillMeters:0,kind:'door',reviewed:true,host:{centre:[2,1.5,0],size:[4,3,.2],yaw_degrees:0}}]};
  await h.show(binding);h.workflow.removeOpening(0);h.workflow.clearScene();await h.show(binding);
  assert(hasDraft(h));assert(!h.field('scene-bim-review').innerHTML.includes('data-bim-remove="0"'));
  h.field('bim-recompile-consent').checked=true;await h.workflow.recompile();
  assert.equal(h.calls.recompile[0][0].bimReview,undefined,'empty reviewed draft is not replaced by original cloud openings');
  assert.equal(h.data.cloud.bimReview.openings.length,1);
});

test('opening draft history retains at most twelve exact scenes',async t=>{
  const h=harness(t),sourceClient={},binding=n=>({sourceClient,job:n.toString(16).padStart(32,'0')});
  for(let n=1;n<=13;n++){await h.show(binding(n));addDraftOpening(h);h.workflow.clearScene();}
  await h.show(binding(1));assert(!hasDraft(h),'oldest draft is evicted');
  await h.show(binding(2));assert(hasDraft(h),'twelve most recent drafts remain');
  h.workflow.reset({clearDrafts:true});await h.show(binding(13));assert(!hasDraft(h));
});

test('local 3D span review shows metric residuals before a worker is connected',async t=>{
  const h=harness(t);
  h.context.entry=null;
  h.workflow.startPicking();h.workflow.pick(0);h.workflow.pick(2);h.fillReading();
  h.field('dimension-distance').value='3.5';
  await h.workflow.addReading();
  const {source,scale,calibration}=h.context;
  const result=h.workflow.captureHTML(source,scale,calibration,null);
  assert.match(result,/3.500 m reference · 3.000 m in cloud/);
  assert.match(result,/50.0 cm difference · 7.0 cm tolerance · outside tolerance/);
  await assert.rejects(h.workflow.attach(structuredClone(h.data.cloud)),/Reconnect/);
  h.context.entry={dimension_checks:true};
  const attached=await h.workflow.attach(structuredClone(h.data.cloud));
  assert.equal(attached.measurementChecks.checks[0].role,'held-out');
  assert.equal(Object.hasOwn(attached.measurementChecks.checks[0],'preview'),false);
  const reset=h.workflow.captureHTML(source,{...scale,metresPerUnit:2},calibration,h.context.entry);
  assert.match(reset,/No independent checks yet/);
  assert.doesNotMatch(reset,/50.0 cm difference/);
});
