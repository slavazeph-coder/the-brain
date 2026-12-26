import { createRoutePlayback } from '../../world/game-motion.mjs';
import { checkTracking } from './task-navigation.mjs';
import { $, element, set } from './ui.mjs';

export function attachTaskMap() {
  const canvas = $('task-map'), ctx = canvas.getContext('2d');
  const scrub = $('task-position'), play = $('task-play');
  let row, path, trace, previous, frame, position=0, activeBrand;
  function paint() {
    if (!row) return;
    const out = position < .5;
    const at = path.sample(1-Math.abs(2*position-1));
    const pathLine = (points,color,width) => {
      ctx.strokeStyle=color;ctx.lineWidth=width;ctx.beginPath();
      for (const p of points) ctx.lineTo(p.x,p.z);
      ctx.stroke();
    };
    ctx.save();
    ctx.scale(40,40);
    ctx.fillStyle='#123040';ctx.fillRect(0,0,21,14);
    for (const o of row.obstacles) {
      ctx.fillStyle=o.kind==='unknown'?'#634c36':o.w===1.05?'#98533d':'#091921';
      ctx.fillRect(o.x,o.z,o.w,o.d);
    }
    ctx.lineJoin='round';ctx.lineCap='round';
    pathLine(row.route,'#57b4ad',.11);
    if (trace) pathLine(trace,'#ffbe84',.07);
    ctx.font='500 .51px system-ui';ctx.textAlign='center';ctx.fillStyle='#d7e5ef';
    for (const [label,x,z] of [['Pickup',2.7,5],['Handoff',18.25,5],['Office',10.5,4.25],['Staff room',2.7,11],['Storage',10.5,10.4],['Lifts',18.25,11]]) {
      ctx.fillText(label,x,z);
    }
    ctx.translate(at.x,at.z);ctx.rotate(at.heading+(out?0:Math.PI));
    ctx.fillStyle='#75f4d9';ctx.strokeStyle='#051921';ctx.lineWidth=.06;
    ctx.fillRect(-row.depthM/2,-row.widthM/2,row.depthM,row.widthM);
    ctx.strokeRect(-row.depthM/2,-row.widthM/2,row.depthM,row.widthM);
    pathLine([{x:.05,z:-.11},{x:.19,z:0},{x:.05,z:.11}],'#09222a',.055);
    ctx.restore();
    set('task-leg',row.brand+' · '+(position===1?'Returned':position===.5?'Handoff':out?'Outbound':'Returning')+
      ' · '+(at.distanceM).toFixed(1)+' m from pickup');
    scrub.value = String(Math.round(1000*position));
  }
  function pause() {
    cancelAnimationFrame(frame);frame=0;previous=0;play.textContent='Play route';
  }
  function tick(now) {
    if (previous) position=Math.min(1,position+(now-previous)*.01*row.speedMps/(2*path.length));
    previous=now;paint();
    if (position===1) pause(); else frame=requestAnimationFrame(tick);
  }
  function resetTracking() {trace=null;set('task-track-result','');paint();}
  function select(candidate) {
    pause();row=candidate;position=0;activeBrand=row.brand;
    path=createRoutePlayback(row.route);
    for (const button of $('task-brands').children) button.setAttribute('aria-pressed',String(button.dataset.brand===activeBrand));
    set('task-geometry',row.model+' · '+row.distanceM.toFixed(2)+' m each way at '+row.speedMps+
      ' m/s. Footprint '+row.widthM+' × '+row.depthM+' m with '+row.marginM+' m margin. The mint line shows the planned route.');
    resetTracking();
  }
  play.onclick=()=>{
    if (frame) return pause();
    if (!row) return;
    if (position>=1) position=0;
    play.textContent='Pause route';frame=requestAnimationFrame(tick);
  };
  scrub.oninput=()=>{pause();position=scrub.valueAsNumber/1000;paint();};
  $('task-lookahead').onchange=resetTracking;
  $('task-track').onclick=()=>{
    if (!row) return;
    const result=checkTracking(row, Number($('task-lookahead').value));
    trace=result.trace;paint();
    set('task-track-result',({arrived:'Reached the handoff.',stop:'Stopped at a clearance or exclusion limit.',timeout:'Tracking timed out.'})[result.outcome]+
      ' Gold shows simulated pure pursuit. Minimum sampled gap to a wall or object was '+Math.floor(result.minClearance*100)+' cm. Verify independently before any field trial.');
  };
  document.addEventListener('visibilitychange',()=>{if(document.hidden) pause();});
  window.addEventListener('pagehide',pause);
  return rows => {
    pause();row=null;trace=null;
    const routes=rows.filter(r=>r.route?.length>1 && r.status==='review');
    const tabs=$('task-brands');
    tabs.replaceChildren();
    $('task-playback').hidden=!routes.length;
    if (!routes.length) {ctx.clearRect(0,0,canvas.width,canvas.height);return;}
    for (const candidate of routes) {
      const b=element('button',candidate.model);
      b.dataset.brand=candidate.brand;b.onclick=()=>select(candidate);tabs.append(b);
    }
    select(routes.find(r=>r.brand===activeBrand)??routes[0]);
  };
}
