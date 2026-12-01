import {planningGate} from './core.mjs';
import {compareBayRoutes, MAX_BAY_SIGHTING_BYTES, reviewedMapSha256, verifyBaySighting} from './site-camera-route.mjs';

const svgNS = 'http://www.w3.org/2000/svg';
function graphic(tag, attributes) {
  const node = document.createElementNS(svgNS, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  return node;
}
const distance = metres => Number(metres.toFixed(2)) + ' m';
const roundPoint = n => Number(n.toFixed(3));
function metreInput(key, label, max) {
  return `<label>${label}<input data-br-${key} type="number" inputmode="decimal" min="0" max="${max}" step="any"></label>`;
}

/** Local, read-only comparison on a snapshot of the active map, using a separately registered metric footprint. */
export function openBayRoute({world, robot, goal, initialReceipt, isCurrent, download, opener}) {
  const gate = planningGate(world);
  if (gate) throw Error(gate);
  const dialog = document.createElement('dialog');
  dialog.dataset.bayRoute = '';
  dialog.className = 'bay-route-dialog';
  dialog.setAttribute('aria-labelledby', 'br-title');
  dialog.innerHTML = `<header><div><h2 id="br-title">Compare delivery routes</h2><p data-br-context></p></div>
    <button type="button" data-br-action="close" aria-label="Close route comparison">Close</button></header>
    <div class="br-content">
      <section class="br-source"><label>Confirmed bay review receipt<input data-br-file type="file" accept=".json,application/json"></label>
        <p data-br-receipt>No receipt selected. Export a confirmed sighting from the delivery bay review.</p></section>
      <div class="br-setup"><figure>
        <svg data-br-map aria-label="Floor plan in metres showing start, destination and hypothetical bay footprint" preserveAspectRatio="xMidYMid meet"></svg>
        <figcaption><span class="br-start-key">Start</span><span class="br-goal-key">Goal</span><span class="br-closure-key">Bay closure</span>
          <span class="br-before-key" data-br-baseline-key hidden>Baseline route</span><span class="br-after-key" data-br-closed-key hidden>Closure route</span></figcaption>
        <output data-br-hint aria-live="polite"></output></figure>
        <div class="br-controls"><fieldset><legend>Bay footprint on this map</legend>
          <label>Use an existing obstacle as a template<select data-br-area></select></label>
          <button type="button" data-br-action="draw">Mark two corners on the map</button>
          <div class="br-numbers">${metreInput('x','Left X (m)',world.width)}${metreInput('z','Top Z (m)',world.depth)}
            ${metreInput('width','Width (m)',world.width)}${metreInput('depth','Depth (m)',world.depth)}</div>
          <p data-br-template-note hidden>This rectangle is already blocked on the baseline. Move or resize it to test an additional closure.</p></fieldset>
          <fieldset><legend>Delivery destination</legend><button type="button" data-br-action="pick-goal">Pick destination on map</button>
            <div class="br-numbers">${metreInput('goal-x','Goal X (m)',world.width)}${metreInput('goal-z','Goal Z (m)',world.depth)}</div></fieldset>
        </div></div>
      <label class="br-approve"><input type="checkbox" data-br-approved> I checked that this rectangle represents the bay to close in this simulation.</label>
      <button type="button" class="br-primary" data-br-action="compare">Compare routes</button>
      <output data-br-message role="status" aria-live="polite"></output>
      <section class="br-results" data-br-results hidden><h3 data-br-outcome></h3>
        <div><article><h4>Baseline route</h4><p data-br-result="baseline"></p></article>
          <article><h4>With the bay closed</h4><p data-br-result="closed"></p></article></div>
        <p data-br-delta></p><button type="button" data-br-action="show-map">Show routes on map</button>
        <button type="button" data-br-action="download">Download simulation report</button>
      </section>
    </div>`;
  const get = name => dialog.querySelector(`[data-br-${name}]`);
  const action = name => dialog.querySelector(`[data-br-action="${name}"]`);
  const number = key => get(key).valueAsNumber;
  const write = (key, value) => { get(key).value = value; };
  const map = get('map');
  map.setAttribute('viewBox', `0 0 ${world.width} ${world.depth}`);
  get('area').replaceChildren(new Option('Mark or enter a rectangle', ''), ...world.objects.map(object=>new Option(object.name, object.id)));
  get('context').textContent = `${world.name} · ${world.provenance === 'authored' ? 'authored map' : 'operator-reviewed map'} · ${distance(world.width)} × ${distance(world.depth)} · ${robot.name || 'Current robot'} (${distance(robot.width)} × ${distance(robot.depth)}, ${distance(robot.margin)} margin)`;
  if (goal) { write('goal-x',goal.x); write('goal-z',goal.z); }
  let receipt = null, mapHash = null, report = null, ticket = 0, sourceTicket = 0, picking = null, corner = null;
  const live = () => dialog.open && isCurrent();
  function status(text, error = false) {
    get('message').textContent = text;
    get('message').classList.toggle('error', error);
  }
  function readFootprint() {
    const x = number('x'), z = number('z'), w = number('width'), d = number('depth');
    if (![x,z,w,d].every(Number.isFinite) || x < 0 || z < 0 || w < 0.02 || d < 0.02 ||
      x+w > world.width + 1e-8 || z+d > world.depth + 1e-8) return null;
    return {x,z,w,d};
  }
  function readGoal() {
    const x = number('goal-x'), z = number('goal-z');
    return Number.isFinite(x) && Number.isFinite(z) && x >= 0 && z >= 0 && x <= world.width && z <= world.depth ? {x,z} : null;
  }
  function setFootprint({x,z,w,d}) {
    for (const [key,n] of Object.entries({x,z,width:w,depth:d})) write(key,n);
  }
  function reset({approval = true} = {}) {
    ticket++;
    report = null;
    get('results').hidden = true;
    if (approval) get('approved').checked = false;
    status('');
  }
  function redraw() {
    const size = Math.min(world.width, world.depth) / 55;
    const layers = [];
    const add = (tag, attrs) => layers.push(graphic(tag, attrs));
    add('rect',{width:world.width,height:world.depth,class:'br-floor'});
    if (world.floor) add('polygon',{points:world.floor.map(p=>p.join(',')).join(' '),class:'br-boundary'});
    for (const object of world.objects) add('rect', {x:object.x,y:object.z,width:object.w,height:object.d,
      class:'br-object','data-kind':object.kind});
    const footprint = readFootprint();
    if (footprint) add('rect',{x:footprint.x,y:footprint.z,width:footprint.w,height:footprint.d,class:'br-closure'});
    get('template-note').hidden = !footprint || !world.objects.some(object=>
      ['x','z','w','d'].every(key=>object[key] === footprint[key]));
    if (corner) add('circle',{cx:corner.x,cy:corner.z,r:size,class:'br-corner'});
    if (report) for (const [key,branch] of [['baseline',report.before],['closed',report.after]]) {
      if (branch.status === 'routed') add('polyline',{points:branch.route.map(p=>p.x+','+p.z).join(' '),'data-br-path':key});
    }
    add('circle',{cx:world.start.x,cy:world.start.z,r:size,class:'br-start'});
    const target = readGoal();
    if (target) add('path',{d:`M ${target.x} ${target.z-size*1.5} l ${size*1.5} ${size*1.5} l ${-size*1.5} ${size*1.5} l ${-size*1.5} ${-size*1.5} Z`,class:'br-goal'});
    map.replaceChildren(...layers);
    get('baseline-key').hidden = report?.before.status !== 'routed';
    get('closed-key').hidden = report?.after.status !== 'routed';
    map.classList.toggle('br-picking', Boolean(picking));
    get('hint').textContent = picking === 'goal' ? 'Tap the destination on the map.' :
      picking === 'bay' ? (corner ? 'Tap the opposite corner of the bay.' : 'Tap the first corner of the bay.') : '';
    action('compare').disabled = !receipt || !mapHash || !footprint || !target || !get('approved').checked || Boolean(picking);
  }
  async function acceptReceipt(value) {
    const generation = ++sourceTicket;
    receipt = null;
    reset();
    get('receipt').textContent = 'Verifying the sighting and its source frame…';
    redraw();
    try {
      const verified = await verifyBaySighting(await value);
      if (!live() || generation !== sourceTicket) return;
      receipt = verified;
      const origin = verified.source.kind === 'authored' ? 'Authored sighting' : 'Reviewed camera sighting';
      const point = verified.zone.anchor === 'box-center' ? 'box centre' : 'bottom centre';
      get('receipt').textContent = `${origin} · ${verified.zone.zoneName} · ${verified.activityName} · ${verified.frame.capturedAtUtc}. Zone tested at ${point}. Reviewed by ${verified.reviewer}.`;
    } catch (error) {
      if (!live() || generation !== sourceTicket) return;
      get('receipt').textContent = 'Receipt refused.';
      status(error.message,true);
    }
    redraw();
  }
  function showReport() {
    const outcomes = {blocked:'Closure blocks the route',detour:'Closure changes the route',unaffected:'Route unaffected','baseline-unreachable':'Baseline destination unreachable'};
    get('outcome').textContent = outcomes[report.outcome];
    for (const [key, branch] of [['baseline', report.before], ['closed', report.after]]) {
      const node = dialog.querySelector(`[data-br-result="${key}"]`);
      node.dataset.status = branch.status;
      node.textContent = branch.status === 'routed' ? `${distance(branch.distanceM)} · about ${Math.round(branch.travelSeconds)} s at the selected speed`
        : 'Unreachable. ' + branch.reason;
    }
    get('delta').textContent = report.distanceDeltaM == null ? 'Distance change is unavailable when a branch cannot reach the destination.'
      : 'Distance change in simulation · ' + (report.distanceDeltaM > 0 ? '+' : '') + distance(report.distanceDeltaM);
    get('results').hidden = false;
    redraw();
  }
  dialog.addEventListener('click', async event=>{
    const key = event.target.closest('[data-br-action]')?.dataset.brAction;
    if (!key) return;
    if (key === 'close') { dialog.close(); return; }
    if (!live()) { reset(); redraw(); status('The map or robot changed. Close and reopen the comparison.',true); return; }
    try {
      if (key === 'draw' || key === 'pick-goal') {
        reset();
        const next = key === 'draw' ? 'bay' : 'goal';
        picking = picking === next ? null : next;
        corner = null;
        redraw();
        if (picking) map.scrollIntoView({block:'center'});
      } else if (key === 'compare') {
        const footprint = readFootprint(), target = readGoal();
        if (!receipt || !mapHash || !footprint || !target || !get('approved').checked || picking) return;
        const revision = ++ticket;
        const result = await compareBayRoutes({world, expectedMapSha256:mapHash, receipt, footprint, robot, goal:target});
        if (!live() || revision !== ticket) return;
        report = result;
        showReport();
        status('Both simulations use the same start, destination and robot. Physical clearance still needs a site check.');
        get('results').scrollIntoView({block:'nearest'});
      } else if (key === 'show-map' && report) {
        map.scrollIntoView({block:'center'});
      } else if (key === 'download' && report) {
        await download('bay-route-simulation.json', JSON.stringify(report), 'application/json');
      }
    } catch (error) { if (live()) status(error.message,true); }
  });
  dialog.addEventListener('input',event=>{
    const input = event.target;
    if (input.type !== 'number' && input !== get('approved')) return;
    reset({approval:input !== get('approved')});
    picking = null; corner = null;
    if (['x','z','width','depth'].some(key=>input === get(key))) get('area').value = '';
    redraw();
  });
  get('area').addEventListener('change',()=>{
    reset(); picking = null; corner = null;
    const object = world.objects.find(item=>item.id === get('area').value);
    if (object) setFootprint(object);
    else for (const key of ['x','z','width','depth']) write(key,'');
    redraw();
  });
  get('file').addEventListener('change',()=>{
    const file = get('file').files?.[0];
    if (!file) return;
    get('file').value = '';
    void acceptReceipt((async()=>{
      if (file.size > MAX_BAY_SIGHTING_BYTES) throw Error('Choose a bay review receipt of up to 1 MiB.');
      return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()));
    })());
  });
  map.addEventListener('click',event=>{
    if (!picking || !live()) return;
    const transform = map.getScreenCTM();
    if (!transform) return;
    const point = new DOMPoint(event.clientX,event.clientY).matrixTransform(transform.inverse());
    if (point.x < 0 || point.x > world.width || point.y < 0 || point.y > world.depth) return;
    reset();
    const x = roundPoint(point.x), z = roundPoint(point.y);
    if (picking === 'goal') {
      write('goal-x',x); write('goal-z',z); picking = null;
    } else if (corner) {
      const coordinates = {x:Math.min(corner.x,x),z:Math.min(corner.z,z),w:roundPoint(Math.abs(corner.x-x)),d:roundPoint(Math.abs(corner.z-z))};
      if (coordinates.w < 0.02 || coordinates.d < 0.02) { status('Mark two distinct opposite corners at least 0.02 m apart.',true); return; }
      setFootprint(coordinates);
      corner = null; picking = null; get('area').value = '';
    } else corner = {x,z};
    redraw();
  });
  dialog.addEventListener('close', ()=>{
    ticket++; sourceTicket++; report = null; receipt = null;
    dialog.remove();
    if (opener?.isConnected) opener.focus({preventScroll:true});
  }, {once:true});
  document.body.append(dialog);
  redraw();
  dialog.showModal();
  if (initialReceipt) void acceptReceipt(initialReceipt);
  void reviewedMapSha256(world).then(value=>{
    if (live()) { mapHash = value; redraw(); }
  }).catch(error=>{if (live()) status(error.message,true);});
  return dialog;
}
