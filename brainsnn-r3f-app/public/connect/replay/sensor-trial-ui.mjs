import { element, download } from './ui.mjs';

const colors = ['#73ebd3','#ffca85'];
const names = ['Reviewed floor map','Without obstacle-map prior'];

// Ground-truth view for the reviewer. The autonomy engine only has its own
// occupancy map and sensor observations during the run.
function draw(canvas, site, report) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const {width,depth,objects,start} = site.world;
  const scale = Math.min((canvas.width-24)/width,(canvas.height-24)/depth);
  const px = x => x*scale + (canvas.width-width*scale)/2;
  const py = z => z*scale + (canvas.height-depth*scale)/2;
  ctx.clearRect(0,0,canvas.width,canvas.height);
  ctx.fillStyle='#091a2b'; ctx.fillRect(0,0,canvas.width,canvas.height);
  for (const object of [...objects,...site.additions]) {
    const {x,z,w,d,kind,id} = object;
    ctx.fillStyle=id==='cart'?'#a76b37':kind==='unknown'?'#664c66':'#29495e';
    ctx.fillRect(px(x),py(z),w*scale,d*scale);
    ctx.strokeStyle='#486578'; ctx.lineWidth=1; ctx.strokeRect(px(x),py(z),w*scale,d*scale);
  }
  for (const [index,run] of report.runs.entries()) {
    ctx.strokeStyle=colors[index]; ctx.lineWidth=3;
    ctx.setLineDash(index?[6,5]:[]);
    ctx.beginPath();
    for (const [n,point] of run.trace.entries()) {
      if (!n) ctx.moveTo(px(point.x),py(point.z));
      else ctx.lineTo(px(point.x),py(point.z));
    }
    ctx.stroke(); ctx.setLineDash([]);
    const end=run.trace.at(-1);
    ctx.fillStyle=colors[index]; ctx.beginPath(); ctx.arc(px(end.x),py(end.z),4,0,Math.PI*2); ctx.fill();
    if (run.crate?.dropped) {
      const event=run.events.find(e=>e.type==='crate-drop');
      if (event) {
        ctx.strokeStyle=colors[index]; ctx.lineWidth=2; ctx.strokeRect(px(event.x-.25),py(event.z-.25),.5*scale,.5*scale);
      }
    }
  }
  for (const point of [start,site.goal]) {
    ctx.fillStyle='#fff'; ctx.beginPath(); ctx.arc(px(point.x),py(point.z),3,0,Math.PI*2); ctx.fill();
  }
}

export function attachSensorTrial(host) {
  const find = selector => host.querySelector(selector);
  const run = find('[data-run]'), cancel = find('[data-cancel]'), crate = find('[data-crate]');
  const status = find('[role=status]'), result = find('[data-result]'), canvas = find('canvas');
  const save = find('[data-save]');
  let plan, worker, report, enabled=false;

  function stop() {
    worker?.terminate(); worker = null;
    run.disabled=!enabled; crate.disabled=!enabled; cancel.hidden=true;
  }
  function clear() {
    stop(); report=null; result.hidden=true; save.disabled=true;
    find('[data-metrics]').replaceChildren();
  }
  function complete(data) {
    report=data;
    const metrics=find('[data-metrics]');
    for (const [index,row] of data.runs.entries()) {
      const card=element('div',''); card.className='sensor-result';
      const outcome = row.outcome==='reached' ? 'Reached handoff' : row.outcome.replaceAll('-',' ');
      card.append(element('strong',names[index]),element('h3',outcome),
        element('p',`${row.seconds.toFixed(1)} s · ${row.distance.toFixed(2)} m travelled`),
        element('p',`Closest clearance ${row.minClearance===null?'—':row.minClearance.toFixed(3)+' m'} · ${row.replans} plan updates · ${row.blockedPathReplans} blocked-path replans`));
      if (row.crate?.dropped) {
        const detection=row.crate.firstReturnAt===null?'No simulated sensor return':`First return at ${row.crate.firstReturnAt.toFixed(1)} s (${row.crate.sensor})`;
        card.append(element('p',`Crate added at ${row.crate.droppedAt.toFixed(1)} s. ${detection}. ${row.crate.pathAffected?'Path affected.':'Path change unconfirmed.'}`));
      } else if (row.crate) card.append(element('p',row.crate.skipped || 'Crate not added during the run.'));
      metrics.append(card);
    }
    draw(canvas,plan.site,data);
    result.hidden=false; save.disabled=false;
    status.textContent=data.runs.every(row=>row.outcome==='reached')
      ? 'Grace: both simulated trips reached the handoff. Review the measured route changes before a site trial.'
      : 'Grace: at least one simulated trip did not reach the handoff. Review the failed run before a site trial.';
  }
  run.onclick = () => {
    if (!enabled || worker) return;
    clear();
    run.disabled=crate.disabled=true; cancel.hidden=false;
    status.textContent='Running 0 of 2 sensor trials…';
    try {
      const active=new Worker(new URL('./sensor-trial-worker.mjs',import.meta.url),{type:'module'});
      worker=active;
      active.onmessage=({data})=>{
        if (worker!==active) return;
        if (data.completed) status.textContent=`Ran ${data.completed} of 2 sensor trials…`;
        if (data.error || data.report) {
          stop();
          if (data.error) status.textContent=data.error;
          else if (data.report.planId===plan.id) complete(data.report);
        }
      };
      active.onerror=()=>{
        if (worker!==active) return;
        stop(); status.textContent='The sensor trial could not start in this browser.';
      };
      active.postMessage({config:plan.config,dropCrate:crate.checked});
    } catch {
      stop(); status.textContent='The sensor trial could not start in this browser.';
    }
  };
  cancel.onclick=()=>{clear(); status.textContent='Sensor trial cancelled.';};
  crate.onchange=()=>{clear(); status.textContent='Run both trials with these conditions.';};
  save.onclick=()=>{if(report) download('BrainSNN-hotel-sensor-trials.json',report);};

  return {update(next,source,reset=false) {
    if (!reset && plan?.id===next.id && host.hidden===!!source) return;
    plan=next; host.hidden=!!source;
    enabled=!source && !next.blocked && typeof Worker!=='undefined';
    clear();
    const {width,depth,speed,margin}=next.config;
    status.textContent=enabled?`Ready to test two trips with the ${width} × ${depth} m robot at ${speed} m/s and ${margin} m clearance.` : next.blocked?'Restore conditions and recheck the route before running the sensor trial.':'This browser cannot start the sensor trial.';
    if (reset) crate.checked=false;
  }};
}
