import {samples} from './fork-samples.mjs';

// Display the measured solver trajectory. Keep synthetic examples independent
// of the current scene, including when an operator imports their own result.
export function contactView(root){
  root.innerHTML=`<div class="spread"><label>Contact experiment <select aria-label="LitchiSim experiment"></select></label>
    <span class="tag">LitchiSim · Synthetic</span></div>
    <p></p><div class="contact-plot"><canvas width="960" height="290" aria-label="Time history of horizontal displacement in millimetres"></canvas></div>
    <input type="range" min="0" step="1" aria-label="Solver sample"><output></output>`;
  const pick=root.querySelector('select'),scrub=root.querySelector('input');
  const ctx=root.querySelector('canvas').getContext('2d');
  let local,live=false;
  for(const sample of samples)pick.add(new Option(sample.title,pick.length));
  function plot(){
    const run=samples[pick.selectedIndex]??local;
    const a=run.trace;
    const max=Math.max(1,Math.ceil(run.peakShiftMm)),end=a.at(-1)[0];
    const x=t=>95+t/end*805, y=d=>216-d/max*182;
    ctx.fillStyle='#eff5f7';ctx.fillRect(0,0,960,290);
    ctx.font='22px system-ui';ctx.fillStyle='#36576b';
    ctx.fillText(max+'',12,43);ctx.fillText('0',12,221);
    ctx.fillText('0 s',90,260);ctx.fillText(end.toFixed(2)+' s',835,260);
    ctx.fillText('Shift (mm)',398,260);
    ctx.lineWidth=2;ctx.strokeStyle='#afc4ce';
    for(const line of [34,125,216]){
      ctx.beginPath();ctx.moveTo(95,line);ctx.lineTo(900,line);ctx.stroke();
    }
    const sample=a[Number(scrub.value)];
    ctx.beginPath();ctx.moveTo(x(sample[0]),30);ctx.lineTo(x(sample[0]),216);ctx.stroke();
    ctx.strokeStyle=run.fell?'#bc5a21':'#007e73';ctx.lineWidth=5;ctx.beginPath();
    for(const [t,d] of a)ctx.lineTo(x(t),y(d));
    ctx.stroke();
    ctx.beginPath();ctx.arc(x(sample[0]),y(sample[1]),9,0,2*Math.PI);
    ctx.fillStyle=ctx.strokeStyle;ctx.fill();
    root.querySelector('output').textContent=sample[0].toFixed(2)+' s · horizontal shift '+
      sample[1].toFixed(2)+' mm · vertical change '+sample[2].toFixed(1)+' mm · tilt '+sample[3].toFixed(2)+'°';
  }
  function choose(){
    const s=samples[pick.selectedIndex]??local;
    const p=s.parameters;
    root.querySelector('.tag').textContent=s===local?(live?'Paired 4090 · Simulation':'Imported · Unverified'):'LitchiSim · Synthetic';
    root.querySelector('p').textContent=p.loadKg+' kg at '+p.speedMps+' m/s · '+p.depthM+' m insertion · fork friction '+p.forkFriction+
      '. Peak shift '+s.peakShiftMm.toFixed(2)+' mm. '+(s.fell?'The simulated load fell over 25 cm.':'The load stayed supported in this simulation.');
    scrub.max=s.trace.length-1;scrub.value=scrub.max;
    plot();
  }
  pick.onchange=choose;scrub.oninput=plot;
  choose();
  return (report,paired=false)=>{
    live=paired;
    if(!report){
      local=null;
      if(pick.length>samples.length){pick.remove(samples.length);pick.selectedIndex=0;choose();}
      return;
    }
    local={parameters:report.parameters,trace:report.samples.map(([t,x,y,z,a])=>[t,1000*Math.hypot(x,y),1000*z,a]),
      fell:report.samples.at(-1)[3]<-.25};
    local.peakShiftMm=Math.max(...local.trace.map(v=>v[1]));
    if(pick.length===samples.length)pick.add(new Option('Imported replay','local'));
    pick.options[samples.length].text=live?'Paired 4090':'Imported replay';
    pick.value='local';choose();
  };
}
