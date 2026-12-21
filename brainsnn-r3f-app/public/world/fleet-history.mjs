/** Local, read-only fleet history for a single site and floor in metres.
 * Each series stores sample starts, sorted by time. Never connect a track
 * across a layout change or a gap. The recorded state belongs to the start.
 */
export {fleetExample} from './fleet-history-example.mjs';

export const FLEET_HISTORY_SCHEMA = 'brainsnn.fleet-history.v1';
export const FLEET_HISTORY_LIMITS = Object.freeze({
  bytes:16*1024*1024, samples:100_000, layouts:12, zones:128, chargers:64,
  vertices:64, gridEntries:500_000, edgeTests:12_000_000, assignments:500_000,
});
const limits = FLEET_HISTORY_LIMITS;
const states = new Set(['moving','waiting','working','charging','needs-charge','idle','unknown']);
const weekdays = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
function check(value,message) { if (!value) throw Error(message); }
const bounded = (n,a,b) => Number.isFinite(n) && n >= a && n <= b;
const coordinate = n => bounded(n,-1_000_000,1_000_000);
const round = n => Math.round(n*1e6)/1e6;
const number = (n,lo,hi) => Number.isInteger(n) && n>=lo && n<=hi;
function name(value) {
  check(typeof value === 'string' && value.length && value.length<=96 &&
    value.trim() === value && !/[\x00-\x1f\x7f]/u.test(value),'Expected an explicit, bounded identifier.');
  return value;
}
function fields(value,allowed) {
  check(value && typeof value==='object' && !Array.isArray(value) &&
    Object.keys(value).every(k=>allowed.includes(k)), 'Unexpected fleet history fields.');
}
function unique(rows,max,label,min=0) {
  check(Array.isArray(rows) && number(rows.length,min,max),'Check the number of '+label+'.');
  const ids = new Set();
  for (const row of rows) {
    const id=name(row?.id);
    check(!ids.has(id),'Duplicate ID in '+label+'.');
    ids.add(id);
  }
  return rows;
}
function instant(value) {
  // A calendar date without an explicit offset would depend on the operator's computer.
  const parts=typeof value==='string' && /^(20\d\d)-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  check(parts && Number(parts[3])<=new Date(Date.UTC(+parts[1],+parts[2],0)).getUTCDate(),
    'Use ISO timestamps in 2000–2099 with seconds and a UTC offset.');
  return Date.parse(value);
}

const turn = ([x,z],[u,v],[p,q]) => (u-x)*(q-z)-(v-z)*(p-x);
const between = (x,a,b) => x>=Math.min(a,b) && x<=Math.max(a,b);
const on = (p,a,b) => turn(a,b,p)===0 && between(p[0],a[0],b[0]) && between(p[1],a[1],b[1]);
function crosses(a,b,c,d) {
  return on(c,a,b)||on(d,a,b)||on(a,c,d)||on(b,c,d)||
    (turn(a,b,c)*turn(a,b,d)<0 && turn(c,d,a)*turn(c,d,b)<0);
}
function shape(zone) {
  if (zone.polygon===undefined) {
    fields(zone,['id','x','z','w','d']);
    const {x,z,w,d}=zone;
    check(coordinate(x)&&coordinate(z)&&bounded(w,.001,1e6)&&bounded(d,.001,1e6)&&
      coordinate(x+w)&&coordinate(z+d),'Invalid zone rectangle.');
    return [[x,z],[x+w,z],[x+w,z+d],[x,z+d]];
  }
  fields(zone,['id','polygon']);
  const p=zone.polygon, n=p?.length;
  check(Array.isArray(p)&&number(n,3,limits.vertices),'Use 3–64 vertices per polygon.');
  for (const v of p) check(Array.isArray(v)&&v.length===2&&coordinate(v[0])&&coordinate(v[1]),'Invalid polygon point.');
  let area=0;
  for (let i=0;i<n;i++) {
    const a=p[i],b=p[(i+1)%n],c=p[(i+2)%n];
    check(!on(c,a,b)&&!on(a,b,c),'Polygon has repeated or backtracking edges.');
    area+=turn(p[0],a,b);
    for (let j=i+2;j<n;j++) {
      if (i===0 && j===n-1) continue;
      check(!crosses(a,b,p[j],p[(j+1)%n]),'Zone polygon must not self-intersect.');
    }
  }
  check(Math.abs(area)>1e-8,'Degenerate zone polygon.');
  return p;
}
function contains(polygon,x,z) {
  let inside=false;
  for (let i=0,j=polygon.length-1;i<polygon.length;j=i++) {
    const a=polygon[i], b=polygon[j];
    if (on([x,z],a,b)) return true;
    if ((a[1]>z)!==(b[1]>z) && x < (b[0]-a[0])*(z-a[1])/(b[1]-a[1])+a[0]) inside=!inside;
  }
  return inside;
}
const key=(x,z)=>x+','+z;
function indexLayout(layout,cellM,budget) {
  fields(layout,['id','zones','chargers']);
  const grid=new Map(), byZone=new Map();
  for (const zone of unique(layout.zones,limits.zones,'zones',1)) {
    const points=shape(zone), xs=points.map(p=>Math.floor(p[0]/cellM)), zs=points.map(p=>Math.floor(p[1]/cellM));
    const x0=Math.min(...xs), x1=Math.max(...xs), z0=Math.min(...zs), z1=Math.max(...zs);
    budget.entries+=(x1-x0+1)*(z1-z0+1);
    check(budget.entries<=limits.gridEntries,'Zone grid is too large. Increase cellM or split the floor.');
    byZone.set(zone.id,[]);
    const candidate={id:zone.id,points};
    for (let x=x0;x<=x1;x++) for (let z=z0;z<=z1;z++) {
      const k=key(x,z);
      if (!grid.has(k)) grid.set(k,[]);
      grid.get(k).push(candidate);
    }
  }
  const chargers=unique(layout.chargers===undefined?[]:layout.chargers,limits.chargers,'charger candidates').map(c=>{
    fields(c,['id','x','z']);
    check(coordinate(c.x)&&coordinate(c.z),'Invalid charger coordinates.');
    return {...c};
  });
  return {id:layout.id,grid,byZone,chargers,all:[]};
}

function lowerBound(rows,t) {
  let left=0,right=rows.length;
  while (left<right) {
    const middle=(left+right)>>>1;
    if (rows[middle].t<t) left=middle+1;
    else right=middle;
  }
  return left;
}
// Build per-zone weekday/hour postings lazily. An interval straddling
// an hour belongs to both postings but must only be aggregated once.
function calendarIndex(clock) {
  const minutes=new Map(), postings=new WeakMap();
  function hourOfWeek(t) {
    const minute=Math.floor(t/60000);
    if (!minutes.has(minute)) {
      const parts=clock.formatToParts(t);
      const hour=Number(parts.find(p=>p.type==='hour').value);
      const day=weekdays.indexOf(parts.find(p=>p.type==='weekday').value);
      minutes.set(minute,day*24+hour);
    }
    return minutes.get(minute);
  }
  function buckets(rows) {
    if (!postings.has(rows)) {
      const groups=new Map();
      function add(hour,row) {
        if (!groups.has(hour)) groups.set(hour,[]);
        groups.get(hour).push(row);
      }
      for (const row of rows) {
        const start=hourOfWeek(row.t), last=hourOfWeek(Math.max(row.t,row.end-1));
        add(start,row);
        if (last!==start) add(last,row);
      }
      postings.set(rows,groups);
    }
    return postings.get(rows);
  }
  return {hourOfWeek,buckets};
}
function queryWindow(filters,calendar,maxGapMs) {
  const {weekday,startHour=0,endHour=24}=filters;
  const from=filters.from===undefined?-Infinity:instant(filters.from);
  const to=filters.to===undefined?Infinity:instant(filters.to);
  check(from<to && number(startHour,0,23) && number(endHour,1,24) && startHour<endHour &&
    (weekday===undefined||number(weekday,0,6)),'Invalid time window. Use Sunday 0 through Saturday 6 and increasing hours.');
  const all=weekday===undefined && startHour===0 && endHour===24;
  const include=h=>(weekday===undefined||Math.floor(h/24)===weekday) && h%24>=startHour && h%24<endHour;
  const selected=t=>all || include(calendar.hourOfWeek(t));
  function candidates(rows) {
    const range=list=>list.slice(lowerBound(list,from-maxGapMs),lowerBound(list,to));
    if (all) return range(rows);
    const found=new Set();
    for (const [h,group] of calendar.buckets(rows)) if (include(h)) {
      for (const row of range(group)) found.add(row);
    }
    return [...found].sort((a,b)=>a.order-b.order);
  }
  return {from,to,selected,candidates};
}

function totals() { return {samples:0,robots:new Set(),distanceM:0,dwellS:0,waitingS:0,stationaryS:0}; }
function finalize(t) {
  return {samples:t.samples,robots:t.robots.size,distanceM:round(t.distanceM),dwellS:round(t.dwellS),
    waitingS:round(t.waitingS),stationaryS:round(t.stationaryS)};
}
function occupancy(events) {
  // Group simultaneous departures and arrivals for half-open intervals.
  let active=0, peakRobots=0, congestionMs=0, last=0;
  for (const [time,delta] of [...events].sort((a,b)=>a[0]-b[0])) {
    if (active>=2) congestionMs+=time-last;
    active+=delta;
    peakRobots=Math.max(peakRobots,active);
    last=time;
  }
  return {peakRobots,congestionS:congestionMs/1000};
}
function summarize(layout,zone,window,cellM,replay) {
  const rows=zone===undefined?layout.all:layout.byZone.get(zone);
  check(rows,'Unknown zone on selected layout.');
  const {from,to,selected}=window;
  const selectedRows=window.candidates(rows);
  const all=totals(), cells=new Map(), zones=new Map();
  for (const id of layout.byZone.keys()) if (zone===undefined||id===zone) zones.set(id,{...totals(),events:new Map()});
  let gaps=0,gapS=0,chargeRequests=0;
  const scores=layout.chargers.map(c=>({...c,sum:0}));
  for (const row of selectedRows) {
    const {x,z,t,robot}=row;
    const sample=t>=from && selected(t);
    const a=Math.max(from,t), b=Math.min(row.end,to);
    if (!sample && a>=b) continue;
    // Gaps are reported against their start time, without allocating any dwell.
    if (sample && row.gap) { gaps++; gapS+=row.gap/1000; }
    if (sample && row.request) {
      chargeRequests++;
      for (const c of scores) c.sum+=Math.hypot(x-c.x,z-c.z);
    }
    const slices=[];
    let seconds=0;
    // Accepted segments are at most one minute. Resolve the local hour on
    // either side of minute boundaries, including changes in UTC offset.
    for (let left=a;left<b;) {
      const right=Math.min(b,(Math.floor(left/60000)+1)*60000);
      if (selected(left)) {
        slices.push([left,right]);
        // Replay uses the same half-open intervals and sample-start zones as
        // the report. Copy clipped endpoints only for a local replay request.
        if (replay) {
          const start=(left-t)/(row.end-t), stop=(right-t)/(row.end-t);
          const dx=row.nextX-x, dz=row.nextZ-z;
          replay.push({robot, startMs:left, endMs:right, state:row.state, speedMps:row.speed,
            x:x+dx*start, z:z+dz*start, endX:x+dx*stop, endZ:z+dz*stop});
        }
        seconds+=(right-left)/1000;
      }
      left=right;
    }
    if (!sample && !seconds) continue;
    const distanceM=seconds*row.speed;
    function count(target) {
      if (sample) target.samples++;
      target.robots.add(robot);
      target.dwellS+=seconds;
      target.distanceM+=distanceM;
      if (row.state==='waiting') target.waitingS+=seconds;
      if (row.state==='unknown' && row.speed<=.05) target.stationaryS+=seconds;
    }
    count(all);
    if (!cells.has(row.cell)) cells.set(row.cell,{...totals(),x:round(Math.floor(x/cellM)*cellM),z:round(Math.floor(z/cellM)*cellM)});
    count(cells.get(row.cell));
    for (const id of zone===undefined?row.zones:[zone]) {
      const entry=zones.get(id);
      count(entry);
      for (const [left,right] of slices) {
        entry.events.set(left,(entry.events.get(left)||0)+1);
        entry.events.set(right,(entry.events.get(right)||0)-1);
      }
    }
  }
  const {dwellS,...stats}=finalize(all);
  return {
    layout:layout.id,
    summary:{...stats,observedS:dwellS,gaps,gapS:round(gapS),chargeRequests},
    zones:[...zones].map(([id,z])=>({id,...finalize(z),...occupancy(z.events)})),
    cells:[...cells.values()].map(c=>({x:c.x,z:c.z,...finalize(c)})),
    chargers:scores.sort((a,b)=>a.sum-b.sum).map(({id,x,z,sum})=>({id,x,z,meanDistanceM:chargeRequests?round(sum/chargeRequests):null})),
    candidates:selectedRows.length,
  };
}

export function createFleetIndex(bundle) {
  fields(bundle,['schema','site','floor','source','sourceId','units','timeZone','cellM','maxGapS','layouts','samples']);
  const {schema,source,site,floor,sourceId,units,timeZone,cellM,maxGapS,samples}=bundle;
  check(schema===FLEET_HISTORY_SCHEMA && units==='m' && ['authored','simulated','recorded'].includes(source),
    'Use a fleet history v1 bundle in metres with explicit provenance.');
  [site,floor,sourceId,timeZone].forEach(name);
  check(bounded(cellM,.25,100)&&bounded(maxGapS,.1,60),'Use 0.25–100 m cells and a 0.1–60 s maximum gap.');
  check(Array.isArray(samples)&&number(samples.length,1,limits.samples),'Use 1–100000 fleet samples.');
  check(/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(timeZone),'Use an IANA time zone.');
  const clock=new Intl.DateTimeFormat('en-US',{timeZone,weekday:'short',hour:'numeric',hourCycle:'h23'});
  const calendar=calendarIndex(clock);
  const budget={entries:0,edges:0,assignments:0};
  const layouts=new Map(unique(bundle.layouts,limits.layouts,'layouts',1).map(l=>[l.id,indexLayout(l,cellM,budget)]));
  const rows=[];
  for (const sample of samples) {
    fields(sample,['robot','layout','time','x','z','state']);
    const {robot,layout,time,x,z,state='unknown'}=sample;
    check(layouts.has(layout)&&coordinate(x)&&coordinate(z)&&states.has(state),'Unknown layout, invalid position or invalid robot state.');
    const t=instant(time);
    rows.push({robot:name(robot),layout,t,x,z,state,cell:key(Math.floor(x/cellM),Math.floor(z/cellM)),zones:[],
      end:t,speed:0,gap:0,request:state==='needs-charge'});
  }
  // The transport should also enforce its byte limit before parsing a file.
  check(new TextEncoder().encode(JSON.stringify(bundle)).length<=limits.bytes,'Fleet history exceeds 16 MiB.');
  rows.sort((a,b)=>a.t-b.t || (a.robot<b.robot?-1:a.robot>b.robot?1:0));
  const last=new Map(), maxGapMs=maxGapS*1000;
  let duplicates=0, switches=0, overlaps=0;
  for (const row of rows) {
    const layout=layouts.get(row.layout), prior=last.get(row.robot);
    if (prior) {
      const dt=row.t-prior.t;
      if (!dt) {
        check(prior.layout===row.layout && prior.x===row.x && prior.z===row.z && prior.state===row.state,
          'Conflicting positions, states or layouts for the same robot and instant.');
        duplicates++;
        continue;
      }
      if (prior.layout!==row.layout) switches++;
      else if (dt>maxGapMs) prior.gap=dt;
      else {
        prior.end=row.t;
        prior.nextX=row.x;
        prior.nextZ=row.z;
        prior.speed=Math.hypot(row.x-prior.x,row.z-prior.z)*1000/dt;
        if (prior.state==='needs-charge') row.request=false;
      }
    }
    last.set(row.robot,row);
    row.order=layout.all.length;
    layout.all.push(row);
    for (const {id,points} of layout.grid.get(row.cell)||[]) {
      budget.edges+=points.length;
      check(budget.edges<=limits.edgeTests,'Too many zone candidates. Split the floor or simplify polygons.');
      if (!contains(points,row.x,row.z)) continue;
      check(++budget.assignments<=limits.assignments,'Too many overlapping zone assignments.');
      row.zones.push(id);
      layout.byZone.get(id).push(row);
    }
    if (row.zones.length>1) overlaps++;
  }
  for (const layout of layouts.values()) layout.grid.clear();
  const info=Object.freeze({schema,source,sourceId,site,floor,units,timeZone,cellM,maxGapS,
    indexedSamples:rows.length-duplicates,duplicates,layoutChanges:switches,overlappingSamples:overlaps,
    zoneAssignments:budget.assignments,gridEntries:budget.entries,edgeTests:budget.edges});
  function analyze(options,replay) {
    fields(options,['layout','compareLayout','zone','from','to','weekday','startHour','endHour','site','floor']);
    const {layout=layouts.keys().next().value,compareLayout,zone}=options;
    check((options.site===undefined || options.site===site) && (options.floor===undefined || options.floor===floor),
      'Site or floor does not match this history.');
    check(layouts.has(layout) && (compareLayout===undefined || (layouts.has(compareLayout)&&compareLayout!==layout)),
      'Select an existing layout and a distinct comparison layout.');
    const window=queryWindow(options,calendar,maxGapMs);
    const run=id=>summarize(layouts.get(id),zone,window,cellM,id===layout?replay:undefined);
    const {candidates,...primary}=run(layout);
    const warnings=[
      'Sample-start positions assign intervals to cells and zones. Concurrent presence can indicate congestion. Confirm blockages separately.',
      'Stationary time estimates slow motion in unlabelled intervals. Waiting time counts only explicit waiting states.',
    ];
    if (overlaps) warnings.push('Zones overlap or share boundary samples. Zone totals are not additive.');
    if (primary.summary.gaps) warnings.push('Gaps are excluded from observed time and distance.');
    if (!primary.summary.observedS) warnings.push('No continuous observations in the selected window.');
    if (primary.chargers.length) warnings.push(primary.summary.chargeRequests
      ? 'Charging candidates use straight-line distance from request starts. Verify paths, capacity, electrical service and clearance separately.'
      : 'No charge request starts in this selection. Charger distances are unavailable.');
    let comparison=null, candidateSamples=candidates;
    if (compareLayout!==undefined) {
      const other=run(compareLayout), a=primary.summary, b=other.summary;
      candidateSamples+=other.candidates;
      const comparable=a.observedS>0 && b.observedS>0;
      comparison={layout:compareLayout,...b,
        distanceDeltaM:comparable?round(b.distanceM-a.distanceM):null,
        distanceDeltaPercent:comparable && a.distanceM>0?round(100*(b.distanceM-a.distanceM)/a.distanceM):null};
      warnings.push(comparable
        ? 'Travel differences are raw totals. Check work volume, robot count and observation time before attributing changes to a layout.'
        : 'Both layouts need observed travel intervals to calculate a change.');
    }
    return {schema:'brainsnn.fleet-report.v1',source,sourceId,site,floor,units,timeZone,cellM,maxGapS,
      ...primary,filters:{...options,layout},comparison,indexStats:{...info,candidateSamples},warnings,
      metricVerified:false,hardwareCommands:false};
  }
  function query(options={}) { return analyze(options); }
  function queryReplay(options={}) {
    const intervals=[];
    return {report:analyze(options,intervals),intervals};
  }
  return Object.freeze({info,query,queryReplay});
}

export function analyzeFleetHistory(bundle,options={}) {
  return createFleetIndex(bundle).query(options);
}
