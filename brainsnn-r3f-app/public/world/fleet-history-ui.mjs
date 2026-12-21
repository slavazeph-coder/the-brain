import {bindFleetReplay} from './fleet-replay.mjs';
import {createFleetIndex, fleetExample, FLEET_HISTORY_LIMITS} from './fleet-history.mjs';

const el = id => document.getElementById(id);
const show = (id, value) => { el(id).textContent = value; };
const number = value => value.toLocaleString('en-CA', {maximumFractionDigits: 2});
const metres = value => number(value) + ' m';
const duration = s => s < 60 ? number(s) + ' s' : number(s / 60) + ' min';
const hour = h => String(h).padStart(2,'0') + ':00';
const floors = new Map();
let current, layout, zone, result, generation = 0;
const replay = bindFleetReplay(() => { if (current && result) refresh(); });

for (let i=0; i<24; i++) {
  el('start').add(new Option(hour(i),i));
  el('end').add(new Option(hour(i+1),i+1));
}
el('weekday').add(new Option('All days',''));
['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday']
  .forEach((day,i) => el('weekday').add(new Option(day,i)));

function showComparisons(preferred) {
  const alternatives = current.layouts.filter(l => l !== layout && (!zone || l.zones.some(z => z.id === zone)));
  el('compare').replaceChildren(new Option('None',''), ...alternatives.map(l => new Option(l.id,l.id)));
  el('compare').value = preferred === undefined ? alternatives[0]?.id || ''
    : alternatives.some(l => l.id === preferred) ? preferred : '';
}
function selectLayout() {
  layout = current.layouts.find(l => l.id === el('layout').value);
  zone = undefined;
  showComparisons();
}
function selectFloor() {
  current = floors.get(el('floor').value);
  const {source, sourceId, site, timeZone} = current.index.info;
  show('origin', current.demo ? 'Authored example' : 'File source · ' + source);
  show('context', [site, sourceId, timeZone, 'Local only'].join('  ·  '));
  el('layout').replaceChildren(...current.layouts.map(l => new Option(l.id,l.id)));
  selectLayout();
}

function load(data, demo=false) {
  const list = data?.floors === undefined ? [data] : data.floors;
  if (!Array.isArray(list) || list.length < 1 || list.length > 12 ||
      (data?.floors !== undefined && Object.keys(data).length !== 1)) {
    throw Error('Open one history or a floors array with 1–12 histories.');
  }
  for (const bundle of list) {
    const index = createFleetIndex(bundle);
    if (index.info.site !== list[0].site || floors.has(bundle.floor)) {
      throw Error('Use distinct floor IDs from a single site.');
    }
    floors.set(bundle.floor,{index,layouts:bundle.layouts,demo});
  }
  el('filters').hidden = false;
  el('floor').replaceChildren(...Array.from(floors.keys(), id => new Option(id,id)));
  el('weekday').value = '';
  el('start').value = '0';
  el('end').value = '24';
  el('metric').value = 'dwellS';
  selectFloor();
  refresh();
}

async function open(file) {
  const token = ++generation;
  replay.clear();
  floors.clear();
  current = layout = result = undefined;
  el('filters').hidden = el('report').hidden = el('download').disabled = true;
  show('origin','Reading fleet history…');
  show('context','');
  show('status','');
  try {
    if (!file) return load({floors:[fleetExample(),fleetExample('L2')]},true);
    if (file.size > FLEET_HISTORY_LIMITS.bytes) throw Error('Choose a JSON file up to 16 MiB.');
    const text = await file.text();
    if (token === generation) load(JSON.parse(text));
  } catch (error) {
    if (token !== generation) return;
    floors.clear();
    el('status').className = 'error';
    show('origin','No history loaded');
    show('status',error instanceof SyntaxError ? 'Invalid JSON. Check the file and try again.' : error.message);
  }
}

// The same five stops as the legend. The scale is linear within this selection.
const ramp = [[27,58,80],[41,159,175],[125,229,200],[255,226,159],[255,130,93]];
function color(fraction) {
  const t = fraction * (ramp.length-1), i = Math.min(ramp.length-2,Math.floor(t));
  return 'rgb(' + ramp[i].map((v,j) => Math.round(v + (ramp[i+1][j]-v)*(t-i))).join(',') + ')';
}

function drawMap() {
  const canvas = el('map'), ctx = canvas.getContext('2d');
  const {cells,cellM,chargers} = result, metric = el('metric').value;
  let minX=Infinity, minZ=Infinity, maxX=-Infinity, maxZ=-Infinity, peak=0;
  function include(x,z) {
    minX=Math.min(minX,x); minZ=Math.min(minZ,z);
    maxX=Math.max(maxX,x); maxZ=Math.max(maxZ,z);
  }
  const shapes = layout.zones.map(({id,polygon,x,z,w,d}) => {
    const points = polygon || [[x,z],[x+w,z],[x+w,z+d],[x,z+d]];
    for (const p of points) include(...p);
    return {id,points};
  });
  for (const c of cells) {
    peak = Math.max(peak,c[metric]);
    include(c.x,c.z); include(c.x+cellM,c.z+cellM);
  }
  for (const c of chargers) include(c.x,c.z);
  replay.includeBounds(include);
  const scale = Math.min((canvas.width-48)/(maxX-minX),(canvas.height-56)/(maxZ-minZ));
  const X = x => canvas.width/2 + (x-(minX+maxX)/2)*scale;
  const Z = z => canvas.height/2 + (z-(minZ+maxZ)/2)*scale;
  const size = scale*cellM;
  replay.project(X,Z);
  ctx.clearRect(0,0,canvas.width,canvas.height);
  for (const c of cells) {
    if (!c[metric]) continue;
    ctx.fillStyle = color(c[metric]/peak);
    ctx.fillRect(X(c.x),Z(c.z),size-(size>6?1:0),size-(size>6?1:0));
  }
  ctx.font = matchMedia('(max-width:610px)').matches ? '600 31px Inter, sans-serif' : '600 22px Inter, sans-serif';
  ctx.textAlign = 'center';
  ctx.lineJoin = 'round';
  function label(text,x,y,width) {
    if (width < 40) return;
    ctx.lineWidth=7; ctx.strokeStyle='#06060a'; ctx.fillStyle='#ecf3ff';
    ctx.strokeText(text,x,y,width); ctx.fillText(text,x,y,width);
  }
  for (const {id,points} of shapes) {
    ctx.beginPath();
    for (const [x,z] of points) ctx.lineTo(X(x),Z(z));
    ctx.closePath();
    ctx.lineWidth=zone===id ? 4 : 2;
    ctx.strokeStyle=zone===id ? '#68eaff' : '#526476';
    ctx.stroke();
    const xs=points.map(p=>X(p[0])), zs=points.map(p=>Z(p[1]));
    const left=Math.min(...xs), right=Math.max(...xs), top=Math.min(...zs);
    if ((!zone || zone===id) && Math.max(...zs)-top>28) {
      label(id,(left+right)/2,top+26,right-left-10);
    }
  }
  for (const {id,x,z} of chargers) {
    ctx.save(); ctx.translate(X(x),Z(z)); ctx.rotate(Math.PI/4);
    ctx.fillStyle='#070e16'; ctx.strokeStyle='#68eaff'; ctx.lineWidth=4;
    ctx.fillRect(-9,-9,18,18); ctx.strokeRect(-9,-9,18,18);
    ctx.restore();
    const anchor = Math.min(canvas.width-58,Math.max(58,X(x)));
    label(id,anchor,Z(z)>canvas.height-50?Z(z)-21:Z(z)+38,108);
  }
  show('high',metric==='samples'?number(peak):duration(peak));
  const unit = el('metric').selectedOptions[0].text;
  const note = metres(cellM) + ' cells · ' + (zone || 'All zones') + ' · ' +
    (peak ? 'Highest value ' + el('high').textContent : 'No ' + unit.toLowerCase() + ' in this selection');
  show('map-note',note);
  canvas.setAttribute('aria-label',layout.id + ' floor map showing ' + unit.toLowerCase());

  // Inspect the measured cells in descending order or tap any cell directly.
  const ordered = [...cells].sort((a,b)=>b[metric]-a[metric]);
  const probe = el('probe');
  probe.hidden = true;
  let selected = -1;
  show('cell',cells.length ? 'Tap a cell or use the arrow keys to inspect readings.' : '');
  function inspect(index) {
    selected = index;
    const c = ordered[index];
    probe.hidden = !c;
    if (c) {
      probe.style.left = X(c.x)*100/canvas.width+'%';
      probe.style.top = Z(c.z)*100/canvas.height+'%';
      probe.style.width = size*100/canvas.width+'%';
      probe.style.height = size*100/canvas.height+'%';
    }
    show('cell', c ? 'Cell (' + number(c.x) + ', ' + number(c.z) + ') m · ' + number(c.samples) +
      ' samples · ' + duration(c.dwellS) + ' dwell · ' + duration(c.waitingS) + ' wait' :
      'No readings here. Select a coloured cell.');
  }
  canvas.onclick = e => {
    const rect = canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left)*canvas.width/rect.width;
    const z = (e.clientY - rect.top)*canvas.height/rect.height;
    inspect(ordered.findIndex(c => X(c.x)<=x && x<X(c.x)+size && Z(c.z)<=z && z<Z(c.z)+size));
  };
  canvas.onkeydown = e => {
    if (!ordered.length || !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const direction = ['ArrowRight','ArrowDown'].includes(e.key) ? 1 : -1;
    inspect(selected<0 ? 0 : (selected+direction+ordered.length)%ordered.length);
  };
}

function render() {
  const {summary:s,comparison:b,chargers,zones,filters} = result;
  show('robots',s.robots);
  show('distance',s.observedS ? metres(s.distanceM) : '—');
  show('waiting',s.observedS ? duration(s.waitingS) : '—');
  show('covered',duration(s.observedS));
  show('status',[zone || 'All zones',number(s.samples)+' samples',number(s.gaps)+' gaps excluded',
    !s.observedS ? 'No continuous observations in this selection' : 'Time summed across robots'].join(' · '));
  drawMap();
  const ranked = [...zones].sort((a,b) => b.waitingS-a.waitingS || b.congestionS-a.congestionS);
  const z = ranked[0];
  show('bottleneck',z.waitingS ? z.id + ' · ' + duration(z.waitingS) : 'No reported waits');
  show('bottleneck-detail',z.dwellS ? z.id+' had up to '+z.peakRobots+' robots at once and '+duration(z.congestionS)+' of shared time.' : 'No continuous zone observations.');
  const delta=b?.distanceDeltaM;
  show('delta',delta==null ? 'No comparison' : delta===0 ? 'Same distance' :
    metres(Math.abs(delta))+(delta<0?' less':' more')+(b.distanceDeltaPercent==null?'':' ('+number(Math.abs(b.distanceDeltaPercent))+'%)'));
  show('delta-detail',!b ? 'Select another layout with the same zone to compare travel.' :
    delta==null ? 'Both layouts need continuous observations.' :
    'Layout “'+b.layout+'” logged '+metres(b.distanceM)+' in '+duration(b.observedS)+' versus “'+filters.layout+'” at '+metres(s.distanceM)+' in '+duration(s.observedS)+'. Compare workloads before drawing conclusions.');
  const best=chargers[0];
  show('charger',best?.meanDistanceM!=null ? best.id+' · '+metres(best.meanDistanceM) : best ? 'No charge requests' : 'No candidates');
  show('charger-detail',best?.meanDistanceM!=null ? 'Mean straight-line distance across '+s.chargeRequests+' requests. Check actual paths and capacity.' : 'Include charger coordinates and needs-charge events to compare distances.');
  el('all').disabled = !zone;
  el('rows').replaceChildren(...ranked.map(row => {
    const tr=document.createElement('tr'), button=document.createElement('button');
    button.textContent=row.id;
    button.disabled=zone===row.id;
    button.onclick=()=>filterZone(row.id);
    tr.insertCell().append(button);
    for (const value of [row.robots,duration(row.dwellS),duration(row.waitingS),duration(row.congestionS),row.peakRobots,metres(row.distanceM)]) {
      tr.insertCell().textContent=value;
    }
    return tr;
  }));
  show('caveats',result.indexStats.overlappingSamples ? 'Zones share some samples. Do not add their totals.' : '');
}

function refresh() {
  const filters = {layout:layout.id,startHour:+el('start').value,endHour:+el('end').value};
  if (zone) filters.zone=zone;
  if (el('compare').value) filters.compareLayout=el('compare').value;
  if (el('weekday').value) filters.weekday=+el('weekday').value;
  replay.clear();
  if (el('replay').open) {
    const {report,intervals}=current.index.queryReplay(filters);
    result=report;
    replay.load(intervals,report.timeZone);
  } else result=current.index.query(filters);
  render();
  el('status').className='';
  el('report').hidden = el('download').disabled = false;
}
function filterZone(id) {
  zone=id;
  showComparisons(el('compare').value);
  refresh();
  el('status').scrollIntoView({block:'start'});
}
function save(filename,data) {
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
  link.download=filename;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}
el('filters').onchange=({target})=>{
  if (target.id==='floor') selectFloor();
  if (target.id==='layout') selectLayout();
  if (+el('start').value >= +el('end').value) {
    if (target.id==='start') el('end').value=+el('start').value+1;
    else el('start').value=+el('end').value-1;
  }
  refresh();
};
el('metric').onchange=()=>{ replay.pause(); drawMap(); };
el('all').onclick=()=>filterZone(undefined);
el('example').onclick=()=>open();
el('file').onchange=({target})=>{
  const file=target.files[0];
  target.value='';
  if (file) open(file);
};
el('download').onclick=()=>save('fleet-report.json',result);
el('template').onclick=()=>save('fleet-example.json',fleetExample());
open();
