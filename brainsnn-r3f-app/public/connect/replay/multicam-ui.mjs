import { download, element } from './ui.mjs';
import { runHotelMulticamTrial } from './multicam-trial.mjs';
import { warehouseValidation } from './multicam-benchmark-summary.mjs';

const names={'camera-west':'West camera','camera-mid':'Middle camera','camera-east':'East camera'};
const colors={'camera-west':'#6ee7da','camera-mid':'#9db8ff','camera-east':'#f9c48b'};
const reasons={'tracking-gap':'The originally observed asset crossed an interval without support.',
  'ambiguous-association':'Competing camera or track associations require review.',
  'handoff-unconfirmed':'A single unchanged identity did not establish the whole pickup-to-handoff traversal.',
  'clock-mismatch':'A frame missed the synchronization window.',
  'metric-below-threshold':'Tracking accuracy or calibration did not meet the review threshold.'};
const template=`
  <div class="kicker">Vision and inspection · simulated controls</div>
  <h2>Follow the delivery across cameras</h2>
  <p>Grace tests timestamped floor contacts from three overlapping camera views. Two anonymous robot tracks cross; missing or contradictory evidence must be reviewed before a new decision.</p>
  <div class="multicam-controls"><label>Camera conditions <select data-multicam-scenario><option value="handoff">Overlapping camera handoff</option><option value="dropout">Camera outage and late frame</option></select></label><button class="primary" type="button" data-multicam-run>Run camera trial</button></div>
  <p data-multicam-status role="status"></p>
  <div data-multicam-result hidden>
    <div class="multicam-figure"><canvas width="840" height="560" role="img" aria-label="Simulated hotel floor and confirmed camera-observed asset trace"></canvas>
      <label>Observed time <input type="range" min="0" max="60" value="60" step="1" data-multicam-tick></label>
      <p data-multicam-time></p><div class="multicam-camera-grid" data-multicam-cameras></div>
    </div>
    <dl class="multicam-metrics" data-multicam-metrics></dl>
    <p data-multicam-evidence></p><ul data-multicam-findings></ul>
    <div class="multicam-actions"><button class="primary" type="button" data-multicam-review>Review camera evidence with Grace</button><button type="button" data-multicam-download>Download camera evidence</button></div>
  </div>
  <details class="multicam-benchmark"><summary>Public warehouse validation · hold</summary><div data-multicam-benchmark></div></details>
  <p class="sub">This exercise uses authored floor contacts and known calibration; tracking uses those contacts only. It reports one simulated traversal, not a measured shift, camera deployment, or approval to operate hardware.</p>`;

function paint(canvas,site,report,index){
  const context=canvas.getContext('2d');if(!context)return;
  const {width,depth,objects,start}=site.world;
  const scale=Math.min((canvas.width-34)/width,(canvas.height-34)/depth);
  const px=x=>x*scale+(canvas.width-width*scale)/2,py=z=>z*scale+(canvas.height-depth*scale)/2;
  context.fillStyle='#091a2b';context.fillRect(0,0,canvas.width,canvas.height);
  for(const span of [{id:'camera-west',x:0,w:9},{id:'camera-mid',x:6.5,w:8.5},{id:'camera-east',x:12.5,w:8.5}]){
    context.globalAlpha=.1;context.fillStyle=colors[span.id];context.fillRect(px(span.x),py(0),span.w*scale,depth*scale);
    context.globalAlpha=1;context.strokeStyle=colors[span.id];context.setLineDash([4,4]);context.strokeRect(px(span.x),py(0),span.w*scale,depth*scale);context.setLineDash([]);
    context.font='14px sans-serif';context.fillText(names[span.id],px(span.x)+8,py(0)+17);
  }
  for(const {x,z,w,d,id,kind} of [...objects,...site.additions]){
    context.fillStyle=id==='cart'?'#9a6540':kind==='unknown'?'#655465':'#284659';
    context.fillRect(px(x),py(z),w*scale,d*scale);context.strokeStyle='#486578';context.strokeRect(px(x),py(z),w*scale,d*scale);
  }
  for(const point of [start,site.goal]){context.beginPath();context.arc(px(point.x),py(point.z),5,0,Math.PI*2);context.fillStyle='#fff';context.fill();}
  context.strokeStyle='#83f5dc';context.lineWidth=3;context.beginPath();let drawing=false;
  for(const sample of report.trackEvidence.slice(0,index+1)){
    if(sample.trackId===null){drawing=false;continue;}
    if(drawing)context.lineTo(px(sample.x),py(sample.z));else{context.moveTo(px(sample.x),py(sample.z));drawing=true;}
  }
  context.stroke();
  const current=report.trackEvidence[index];
  if(current.trackId!==null){context.beginPath();context.arc(px(current.x),py(current.z),7,0,Math.PI*2);context.fillStyle='#73ebd3';context.fill();context.strokeStyle='#fff';context.stroke();}
}

export function attachMulticamTrial(host,onEvidence=()=>{}){
  host.innerHTML=template;
  const find=name=>host.querySelector(name);
  const benchmark=warehouseValidation;
  const bench=find('[data-multicam-benchmark]');
  const link=element('a','Public synthetic archive and benchmark');link.href=benchmark.release;link.rel='noopener noreferrer';
  bench.append(element('p',`${benchmark.source}. Two overlapping camera views ${benchmark.cameras.join('/')} replayed at ${benchmark.hz} Hz across ${benchmark.periodSeconds} seconds; ${benchmark.matchedSamples}/${benchmark.truthSamples} reference observations matched.`),
    element('p',`Geometry-only causal identity F1 ${(benchmark.overallIdf1*100).toFixed(1)}%, ${benchmark.idSwitches} ID switches, ${benchmark.positionRmseM.toFixed(3)} m matched position RMSE. Forklift identity F1 ${(benchmark.forkliftIdf1*100).toFixed(1)}%.`),
    element('p',`Separate overlap ${benchmark.otherPair.join('/')} identity F1 ${(benchmark.otherPairIdf1*100).toFixed(1)}%. Review gate ≥${benchmark.minimumIdf1*100}% IDF1 and zero switches: HOLD. The hotel example is a different authored exercise.`),
    element('p','These results use archived detections and estimated calibration, with no new detector inference or physical camera validation.'),link);
  const scenario=find('[data-multicam-scenario]'),run=find('[data-multicam-run]'),review=find('[data-multicam-review]'),save=find('[data-multicam-download]');
  const status=find('[data-multicam-status]'),result=find('[data-multicam-result]'),metrics=find('[data-multicam-metrics]'),slider=find('[data-multicam-tick]');
  let plan=null,report=null,enabled=false;
  function clear(){report=null;result.hidden=true;review.disabled=true;save.disabled=true;metrics.replaceChildren();run.disabled=!enabled;scenario.disabled=!enabled;}
  function reset(){clear();scenario.value='handoff';status.textContent=enabled?'Ready to measure one simulated hotel traversal.':'Resolve the current hold before the camera trial.';}
  function tick(){
    if(!report)return;
    const sample=report.trackEvidence[Number(slider.value)];
    find('[data-multicam-time]').textContent=`${(sample.tMs/1000).toFixed(1)} s · ${sample.trackId===null?'Identity on hold':sample.trackId+' observed'}`;
    const cards=find('[data-multicam-cameras]');cards.replaceChildren();
    for(const camera of report.calibration.cameras){const item=element('div','');item.className='multicam-camera';item.dataset.support=String(sample.cameras.includes(camera.id));
      item.append(element('strong',names[camera.id]),element('span',sample.cameras.includes(camera.id)?'Confirmed contact':'No contact for this identity'));cards.append(item);}
    paint(find('canvas'),plan.site,report,Number(slider.value));
  }
  function show(next){
    report=next;
    const pct=n=>(100*n).toFixed(1)+'%';
    const values=[['Identity F1',pct(report.metrics.idf1)],['Identity switches',report.metrics.idSwitches],['Position RMSE',report.metrics.positionRmseM===null?'Unknown':report.metrics.positionRmseM.toFixed(3)+' m'],
      ['Matched samples',`${report.metrics.matchedSamples}/${report.metrics.truthSamples}`],['Camera handoffs',report.continuity.crossCameraHandoffs],['Missing identity ticks',report.continuity.missingTicks],
      ['Ambiguous ticks',report.continuity.ambiguousTicks],['Late/rejected frames',report.synchronization.droppedFrames],['Calibration check',report.calibration.maxErrorM.toFixed(3)+' m']];
    for(const [label,value] of values){const item=element('div','');item.append(element('dt',label),element('dd',String(value)));metrics.append(item);}
    find('[data-multicam-evidence]').textContent=report.outcome.delivery.confirmedTraversals
      ? `One simulated pickup-to-handoff traversal supported by the same observed track in ${report.outcome.delivery.elapsedSeconds.toFixed(1)} s.`
      : 'The evidence could not support one complete pickup-to-handoff traversal.';
    const details=find('[data-multicam-findings]');details.replaceChildren(...report.outcome.findings.map(code=>element('li',reasons[code]??code)));
    status.dataset.state=report.outcome.status==='hold'?'hold':'complete';
    status.textContent=report.outcome.status==='complete'?'Grace · One simulated traversal confirmed. Review the evidence.':'Grace · Hold and review missing or uncertain camera evidence.';
    result.hidden=false;slider.max=String(report.trackEvidence.length-1);slider.value=slider.max;
    review.disabled=false;save.disabled=false;tick();
  }
  run.onclick=()=>{if(!enabled)return;clear();try{show(runHotelMulticamTrial(plan,{scenario:scenario.value}));}catch(error){status.textContent=error.message;}};
  scenario.onchange=()=>{clear();status.textContent='Run the selected camera conditions.';};
  slider.oninput=tick;
  save.onclick=()=>{if(report)download('BrainSNN-hotel-multicam.json',report);};
  review.onclick=()=>{if(!report||review.disabled)return;review.disabled=true;try{onEvidence(report);}catch(error){status.textContent=error.message;review.disabled=false;return;}
    if(report)status.textContent='Grace · Camera evidence reviewed. The trial still requires its own decision.';};
  return {update(next,source,forceReset=false){if(!forceReset&&plan?.id===next.id&&host.hidden===!!source)return;plan=next;host.hidden=!!source;enabled=!source&&!next.blocked&&!!next.selected?.possible;if(forceReset)reset();else{clear();status.textContent=enabled?'Ready to measure one simulated hotel traversal.':'Resolve the current hold before the camera trial.';}},reset};
}
