/** Reproducible operational experiments, source evidence and bounded Grace tools. */
import {normalizeScenario, compileScenario, ENGINE_VERSION} from './operations-model.mjs';
import {compareScenarios} from './operations-simulator.mjs';
import {normalizeWorld, planningGate} from './core.mjs';
import {sha256} from './projects-sha256.mjs';

export const REVIEW_SCHEMA = 'brainsnn.operations-review/v1';
export const STUDY_SCHEMA = 'brainsnn.operations-study/v1';
export const MAX_STUDY_BYTES = 8 * 1024 * 1024;
const MAX_SOURCE = 2 * 1024 * 1024;
const byteLength = value => new TextEncoder().encode(value).byteLength;
const check = (value, message) => { if (!value) throw Error(message); };
const clone = value => JSON.parse(JSON.stringify(value));
export const digest = text => Array.from(sha256(new TextEncoder().encode(text)), b => b.toString(16).padStart(2, '0')).join('');
const finite = (value, name, min = 0, max = 1e8) => {
  check(typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max, `${name} must be a finite number from ${min} to ${max}.`);
  return value;
};
const referenceText = value => {
  check(typeof value === 'string' && value.trim().length > 0 && value.length <= 200, 'Enter a source reference of 1–200 characters for these observations.');
  return value.trim();
};

function optionsChecked(options = {}) {
  const seeds = options.seeds ?? [11, 23, 37];
  check(Array.isArray(seeds) && seeds.length >= 1 && seeds.length <= 5 && seeds.every(n => Number.isSafeInteger(n) && n >= 0 && n <= 2147483647) && new Set(seeds).size === seeds.length, 'Use one to five distinct integer seeds.');
  return {seeds: [...seeds]};
}

/** Bind the conservative footprint to reviewed geometry; no operating data is inferred. */
export function bindSpace(raw, inputWorld, {offsetX = 0, offsetZ = 0} = {}) {
  const scenario = normalizeScenario(raw), world = normalizeWorld(inputWorld), reason = planningGate(world);
  check(!reason, reason);
  check(!world.floor, 'Use a reviewed rectangular floor for this operations template.');
  finite(offsetX, 'Layout offset X', 0, world.width);
  finite(offsetZ, 'Layout offset Z', 0, world.depth);
  const sourceText = JSON.stringify(world);
  const binding = {schema: 'brainsnn.operations-space/v1', sourceText, sourceSha256: digest(sourceText), widthM: world.width, depthM: world.depth,
    offsetX, offsetZ, obstacles: world.objects.map(({id, x, z, w, d, h}) => ({id, x, z, w, d, h})), qualification: 'reviewed-reference'};
  const result = {...scenario, spaceBinding: binding};
  validateSpaceBinding(result);
  return result;
}

export function validateSpaceBinding(raw) {
  if (!raw.spaceBinding) return null;
  const b = raw.spaceBinding;
  check(b.schema === 'brainsnn.operations-space/v1' && typeof b.sourceText === 'string' && byteLength(b.sourceText) <= MAX_SOURCE && digest(b.sourceText) === b.sourceSha256, 'Space source digest mismatch.');
  const world = normalizeWorld(JSON.parse(b.sourceText)), reason = planningGate(world);
  check(!reason, reason);
  check(!world.floor && JSON.stringify(world) === b.sourceText, 'Space reference must retain normalized reviewed geometry.');
  check(b.widthM === world.width && b.depthM === world.depth && b.qualification === 'reviewed-reference', 'Space reference dimensions differ from its source.');
  check(JSON.stringify(b.obstacles) === JSON.stringify(world.objects.map(({id,x,z,w,d,h}) => ({id,x,z,w,d,h}))), 'Space obstacles differ from their source.');
  finite(b.offsetX, 'Layout offset X', 0, world.width); finite(b.offsetZ, 'Layout offset Z', 0, world.depth);
  const local = {...raw}; delete local.spaceBinding;
  const compiled = compileScenario(local);
  // A conservative rectangular envelope includes storage, shafts, transport and
  // transfer areas. Unknown source objects remain blocked; no automatic relocation.
  const pieces = compiled.geometry.filter(p => p.kind !== 'floor' && p.kind !== 'ground');
  check(pieces.length > 0, 'The operational layout is empty.');
  const minX = Math.min(...pieces.map(p => p.position[0] - p.size[0] / 2));
  const minZ = Math.min(...pieces.map(p => p.position[2] - p.size[2] / 2));
  const maxX = Math.max(...pieces.map(p => p.position[0] + p.size[0] / 2));
  const maxZ = Math.max(...pieces.map(p => p.position[2] + p.size[2] / 2));
  const box = {x:b.offsetX, z:b.offsetZ, w:maxX-minX, d:maxZ-minZ};
  check(box.x + box.w <= world.width + 1e-8 && box.z + box.d <= world.depth + 1e-8, 'This equipment layout does not fit inside the reviewed floor.');
  const overlaps = world.objects.filter(o => box.x < o.x + o.w && box.x + box.w > o.x && box.z < o.z + o.d && box.z + box.d > o.z);
  check(overlaps.length === 0, `The operational envelope overlaps reviewed or unknown objects: ${overlaps.slice(0,5).map(o=>o.id).join(', ')}. Choose a clear location.`);
  return {sourceSha256:b.sourceSha256, box, origin:[b.offsetX-minX,0,b.offsetZ-minZ], name:world.name, qualification:'Conservative footprint fit; movement and operating times remain declared assumptions.'};
}

export function createBundle(baselineRaw, candidateRaw, options = {}) {
  const baseline = normalizeScenario(baselineRaw), candidate = normalizeScenario(candidateRaw), checkedOptions = optionsChecked(options);
  validateSpaceBinding(baseline); validateSpaceBinding(candidate);
  if (baseline.spaceBinding || candidate.spaceBinding) check(baseline.spaceBinding && candidate.spaceBinding && baseline.spaceBinding.sourceSha256 === candidate.spaceBinding.sourceSha256, 'Both configurations must use the same reviewed space reference.');
  const sourceText = JSON.stringify({baseline, candidate, options:checkedOptions});
  check(byteLength(sourceText) <= MAX_SOURCE, 'Operational inputs exceed 2 MiB.');
  const report = compareScenarios(baseline, candidate, checkedOptions);
  const sourceSha256 = digest(sourceText), reportSha256 = digest(JSON.stringify(report));
  return {schema:REVIEW_SCHEMA,sourceText,sourceSha256,reportSha256,report,
    graceHandoff:{schema:'brainsnn.grace-operations-review/v1',intent:'compare-operational-scenarios',sourceSha256,reportSha256,
      hardwareCommandsAllowed:false,physicalValidated:false,executionAuthorized:false}};
}

function checkDigests(bundle) {
  check(bundle?.schema === REVIEW_SCHEMA && typeof bundle.sourceText === 'string' && byteLength(bundle.sourceText) <= MAX_SOURCE && digest(bundle.sourceText) === bundle.sourceSha256, 'Operations source digest mismatch.');
  check(bundle.report && digest(JSON.stringify(bundle.report)) === bundle.reportSha256, 'Operations report digest mismatch.');
}

export function reopenBundle(bundle) {
  checkDigests(bundle);
  const source = JSON.parse(bundle.sourceText);
  const again = createBundle(source.baseline, source.candidate, source.options);
  check(again.sourceText === bundle.sourceText && again.reportSha256 === bundle.reportSha256 && JSON.stringify(again.report) === JSON.stringify(bundle.report) && JSON.stringify(again.graceHandoff) === JSON.stringify(bundle.graceHandoff), 'Operations report differs from reproduced study.');
  return again;
}

/** Store bounded inputs and result digests; replay is reproduced instead of duplicating large traces. */
export function exportStudy(bundle) {
  checkDigests(bundle);
  const study = {schema:STUDY_SCHEMA,engineVersion:ENGINE_VERSION,sourceText:bundle.sourceText,
    sourceSha256:bundle.sourceSha256,reportSha256:bundle.reportSha256,graceHandoff:clone(bundle.graceHandoff)};
  check(byteLength(JSON.stringify(study)) <= MAX_STUDY_BYTES, 'Saved study exceeds 8 MiB.');
  return study;
}

export function reopenStudy(input) {
  const serialized = typeof input === 'string' ? input : JSON.stringify(input);
  check(typeof serialized === 'string' && byteLength(serialized) <= MAX_STUDY_BYTES, 'Saved study exceeds 8 MiB.');
  const study = typeof input === 'string' ? JSON.parse(input) : input;
  check(study?.schema === STUDY_SCHEMA && study.engineVersion === ENGINE_VERSION, 'Use an operations study saved by this simulation engine version.');
  check(typeof study.sourceText === 'string' && byteLength(study.sourceText) <= MAX_SOURCE && digest(study.sourceText) === study.sourceSha256, 'Operations source digest mismatch.');
  const source = JSON.parse(study.sourceText), again = createBundle(source.baseline,source.candidate,source.options);
  check(again.sourceText === study.sourceText && again.reportSha256 === study.reportSha256 && JSON.stringify(again.graceHandoff) === JSON.stringify(study.graceHandoff), 'Operations report differs from reproduced study.');
  return again;
}

const csvCell = value => {
  let s = String(value ?? '');
  if (typeof value === 'string' && /^[\s]*[=+\-@]/u.test(s)) s = "'" + s;
  return '"' + s.replaceAll('"','""') + '"';
};
const csv = rows => rows.map(row => row.map(csvCell).join(',')).join('\r\n')+'\r\n';

export function exportTables(bundle) {
  checkDigests(bundle);
  const report = bundle.report;
  const runs = ['baseline','candidate'].flatMap(side => report[side+'Runs'].map(run => ({side,run})));
  const metricNames = [...new Set(runs.flatMap(({run}) => Object.keys(run.metrics)))].filter(key => runs.every(({run}) => run.metrics[key] === null || ['number','boolean','string'].includes(typeof run.metrics[key])));
  return {
    metrics:csv([['scenario','seed',...metricNames],...runs.map(({side,run})=>[side,run.seed,...metricNames.map(key=>run.metrics[key])])]),
    resources:csv([['scenario','seed','resource_id','kind','capacity','busy_seconds','utilization','queue_seconds','max_queue','blocked_seconds'],...runs.flatMap(({side,run})=>run.resources.map(r=>[side,run.seed,r.id,r.kind,r.capacity,r.busySeconds,r.utilization,r.queueSeconds,r.maxQueue,r.blockedSeconds]))]),
    jobs:csv([['scenario','seed','job_id','type','arrival_seconds','status','completed_seconds','wait_seconds'],...runs.flatMap(({side,run})=>run.jobs.map(j=>[side,run.seed,j.id,j.type,j.arrivalSeconds,j.status,j.completedSeconds,j.waitSeconds]))]),
    events:csv([['scenario','seed','sequence','time_seconds','type','job_id','resource_id'],...runs.flatMap(({side,run})=>run.events.map(e=>[side,run.seed,e.sequence,e.time,e.type,e.jobId,e.resourceId]))]),
  };
}

/** Small RFC 4180 reader; imports have explicit row, text and numeric bounds. */
export function parseObservationCsv(input) {
  if (Array.isArray(input)) {
    check(input.length > 0 && input.length <= 5000 && input.every(r=>r && typeof r === 'object' && !Array.isArray(r)), 'Use 1–5,000 observation rows.');
    check(byteLength(JSON.stringify(input)) <= MAX_SOURCE, 'Use observation rows of at most 2 MiB.');
    return clone(input);
  }
  check(typeof input === 'string' && input.length > 0 && byteLength(input) <= MAX_SOURCE, 'Use a CSV file of at most 2 MiB.');
  const records=[]; let row=[],cell='',quoted=false,closed=false;
  const pushCell=()=>{row.push(cell);cell='';closed=false;};
  const pushRow=()=>{pushCell();if(row.some(v=>v!==''))records.push(row);row=[];check(records.length<=5001,'Use at most 5,000 observations.');};
  for(let i=0;i<input.length;i++) {
    const c=input[i];
    if(quoted) {if(c==='"' && input[i+1]==='"'){cell+='"';i++;}else if(c==='"'){quoted=false;closed=true;}else cell+=c;continue;}
    if(c==='"') {check(!cell && !closed,'Invalid quoted CSV cell.');quoted=true;}
    else if(c===',')pushCell();
    else if(c==='\n'||c==='\r'){pushRow();if(c==='\r'&&input[i+1]==='\n')i++;}
    else {check(!closed,'Unexpected text after a quoted CSV cell.');cell+=c;}
  }
  check(!quoted,'CSV has an unclosed quote.');if(cell||row.length||closed)pushRow();
  check(records.length>1,'CSV needs a header and at least one observation.');
  const headers=records.shift().map((h,i)=>h.replace(i===0?/^\uFEFF/u:/$^/u,'').trim());
  check(headers.every(h=>/^[a-z][a-z0-9_]{0,63}$/u.test(h)) && new Set(headers).size===headers.length,'CSV column names must be unique lowercase identifiers.');
  return records.map((values,i)=>{check(values.length===headers.length,`CSV row ${i+2} has the wrong number of columns.`);return Object.fromEntries(headers.map((key,j)=>[key,values[j]]));});
}

const readNumber=(value,name,{optional=false,max=1e8}={})=>{
  if(optional&&(value===undefined||value===null||value===''))return null;
  check(typeof value==='number'||typeof value==='string'&&value.trim()!=='' ,`${name} is required.`);
  return finite(Number(value),name,0,max);
};
const mean = values => values.length ? values.reduce((s,v)=>s+v,0)/values.length : null;
const canonicalObservations = rows => digest(JSON.stringify(rows.map(row => Object.fromEntries(Object.keys(row).sort().map(key => {
  const value = row[key], numeric = ['arrival_seconds','completed_seconds','service_seconds'].includes(key);
  return [key,numeric && value !== null && String(value).trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : String(value ?? '')];
}))).map(row => JSON.stringify(row)).sort()));

export function validateObservations(input, bundle, {side='candidate', seed, reference, role='validation'}={}) {
  const verified=reopenBundle(bundle), ref=referenceText(reference);
  check(['candidate','baseline'].includes(side),'Select baseline or candidate observations.');
  check(['calibration','validation'].includes(role),'Mark observations as calibration or independent validation.');
  const runs=verified.report[side+'Runs'],run=runs.find(r=>r.seed===(seed??runs[0].seed));
  check(run,'The selected simulation seed is unavailable.');
  const raw=parseObservationCsv(input),ids=new Set(),byId=new Map(run.jobs.map(j=>[j.id,j]));
  const rows=raw.map((r,i)=>{
    check(typeof r.job_id==='string'&&/^[a-zA-Z0-9_.:-]{1,100}$/u.test(r.job_id)&&!ids.has(r.job_id),`Observation ${i+1} needs a unique job_id.`);ids.add(r.job_id);
    const arrival=readNumber(r.arrival_seconds,'Arrival seconds',{max:run.horizonSeconds});
    const completed=readNumber(r.completed_seconds,'Completed seconds',{optional:true,max:run.horizonSeconds});
    check(completed===null||completed>=arrival,'Completion must be at or after arrival, within the reporting window.');
    if(r.status!==undefined&&r.status!=='')check(['completed','queued','active','unfinished','blocked'].includes(r.status),'Use completed, queued, active, blocked or unfinished status.');
    check(!r.status||(r.status==='completed')===(completed!==null),'Observation status and completion time disagree.');
    const simulated=byId.get(r.job_id),simCompleted=simulated?.completedSeconds??null;
    const paired=simCompleted!==null&&completed!==null;
    return {jobId:r.job_id,arrivalSeconds:arrival,completedSeconds:completed,status:completed===null?(r.status||'unfinished'):'completed',matched:!!simulated,
      simulatedArrivalSeconds:simulated?.arrivalSeconds??null,simulatedCompletedSeconds:simCompleted,
      completionErrorSeconds:paired?simCompleted-completed:null,
      leadErrorSeconds:paired?(simCompleted-simulated.arrivalSeconds)-(completed-arrival):null};
  });
  const errors=rows.filter(r=>r.completionErrorSeconds!==null),matched=rows.filter(r=>r.matched).length;
  const sourceText=typeof input==='string'?input:JSON.stringify(raw);
  const sourceSha256=digest(sourceText),canonicalSourceSha256=canonicalObservations(raw);
  const used=Object.values(run.scenario.parameterSources??{}).some(s=>s?.reference===ref||s?.sourceSha256===sourceSha256||s?.canonicalSourceSha256===canonicalSourceSha256);
  check(role!=='validation'||!used,'These observations were used for calibration. Use a separate reference and observations for independent validation.');
  return {schema:'brainsnn.operations-observations/v1',sourceText,sourceSha256,canonicalSourceSha256,reportSha256:bundle.reportSha256,reference:ref,role,side,runSeed:run.seed,
    matched,missing:run.jobs.filter(j=>j.arrivalSeconds<=run.horizonSeconds&&!ids.has(j.id)).map(j=>j.id),extra:rows.filter(r=>!r.matched).map(r=>r.jobId),rows,
    metrics:{observedCompleted:rows.filter(r=>r.completedSeconds!==null).length,simulatedCompleted:run.metrics.completed,pairedCompletions:errors.length,
      completionBiasSeconds:mean(errors.map(r=>r.completionErrorSeconds)),completionMAESeconds:mean(errors.map(r=>Math.abs(r.completionErrorSeconds))),leadMAESeconds:mean(errors.map(r=>Math.abs(r.leadErrorSeconds)))},
    qualification:'Operator-supplied observations; comparison reports errors and missing work. A source label is not independent field verification.',physicalValidated:false};
}

/** Only directly observed service durations are applied; travel speeds need separate evidence. */
export function calibrateScenario(raw,input,{reference}={}) {
  const scenario=normalizeScenario(raw),ref=referenceText(reference),rows=parseObservationCsv(input);
  const fields={'station':'exitSeconds','station:exit':'exitSeconds','exit':'exitSeconds','exit-1':'exitSeconds','handling:load':'loadSeconds','handling:transfer':'transferSeconds','transfer-car':'transferCarSeconds'};
  const groups=new Map();
  for(const r of rows) {
    const field=fields[r.resource_id];check(field,`Timing resource ${String(r.resource_id)} is unsupported. Use station:exit, handling:load, handling:transfer, or transfer-car.`);
    const seconds=readNumber(r.service_seconds,'Service seconds',{max:3600});check(seconds>=0.1,'Service seconds must be at least 0.1.');
    if(!groups.has(field))groups.set(field,[]);groups.get(field).push(seconds);
  }
  const sourceText=typeof input==='string'?input:JSON.stringify(rows),sourceSha256=digest(sourceText),canonicalSourceSha256=canonicalObservations(rows),result=clone(scenario),changes=[];
  result.parameterSources??={};
  for(const [field,values] of groups) {
    const after=mean(values),key='equipment.'+field;changes.push({parameter:key,before:result.equipment[field],after,samples:values.length});result.equipment[field]=after;
    result.parameterSources[key]={kind:'measured',reference:ref,unit:'s',sourceSha256,canonicalSourceSha256,samples:values.length,value:after};
  }
  result.origin='operator-declared';
  return {scenario:normalizeScenario(result),changes,rows,sourceText,sourceSha256,canonicalSourceSha256,reference:ref,physicalValidated:false};
}

/** An allowlisted command interpreter. It prepares experiments and never controls equipment. */
export function proposeGraceComparison(text, raw) {
  check(typeof text==='string'&&text.length>0&&text.length<=500,'Enter an operations comparison of at most 500 characters.');
  let q=text.trim().toLowerCase().replace(/[?.!]$/u,'').replace(/\b(one|two|three|four|five|six|seven|eight)\b/gu,s=>String(['one','two','three','four','five','six','seven','eight'].indexOf(s)+1));
  q=q.replace(/\s+/gu,' ');
  q=q.replace(/\bfour-way\b/gu,'4-way');
  const candidate=clone(normalizeScenario(raw));let match,action,explanation;
  const edit=(group,field,value)=>{if(candidate[group][field]!==value)delete candidate.parameterSources?.[`${group}.${field}`];candidate[group][field]=value;};
  if((match=q.match(/^(?:compare|test) (?:(\d+) )?lifts? (?:against|with|to) (\d+)(?: lifts?)?$/u))) {
    check(match[1]===undefined||Number(match[1])===candidate.equipment.lifts,`The saved baseline has ${candidate.equipment.lifts} lifts. Use that count in the comparison.`);
    edit('equipment','lifts',Number(match[2]));action='compare-lifts';explanation=`Compare the current baseline with ${match[2]} lifts using identical demand.`;
  }else if((match=q.match(/^(?:compare|test) (?:(\d+) )?(?:shuttles?|robots?) (?:against|with|to) (\d+)(?: (?:shuttles?|robots?))?$/u))) {
    check(match[1]===undefined||Number(match[1])===candidate.equipment.shuttles,`The saved baseline has ${candidate.equipment.shuttles} vehicles. Use that count in the comparison.`);
    edit('equipment','shuttles',Number(match[2]));action='compare-shuttles';explanation=`Compare the current baseline with ${match[2]} vehicles using identical demand.`;
  }else if((match=q.match(/^(?:compare (?:with )?|use |add )(\d+) (lifts?|shuttles?|robots?)$/u))) {
    const field=/lift/u.test(match[2])?'lifts':'shuttles',count=Number(match[1]);edit('equipment',field,q.startsWith('add ')?candidate.equipment[field]+count:count);action='compare-'+field;explanation=`Compare ${candidate.equipment[field]} ${field} with the saved baseline.`;
  }else if((match=q.match(/^(?:what happens if |test )?(lift-\d+) (?:is )?unavailable for (\d+) seconds$/u))) {
    const seconds=finite(Number(match[2]),'Closure duration',1,candidate.horizonSeconds);candidate.closures=[...candidate.closures,{resourceId:match[1],startSeconds:0,endSeconds:seconds}];action='close-resource';explanation=`Compare a ${seconds}-second closure of ${match[1]} with the saved baseline.`;
  }else if(/^(?:compare|use|test) (?:with )?4[ -]way(?: shuttles?)?$/u.test(q)) {
    edit('rack','shuttleType','four-way');action='compare-shuttle-type';explanation='Compare four-way movement with the saved baseline and identical demand.';
  }else throw Error('Try “Compare one lift against two”, “Compare two shuttles against four”, “Use four-way shuttles”, or “What happens if lift-1 is unavailable for 600 seconds?”');
  candidate.id=(candidate.id||'operation').slice(0,69)+'-comparison';candidate.name='Grace comparison';candidate.origin='operator-declared';
  return {candidate:normalizeScenario(candidate),action,explanation,hardwareCommandsAllowed:false};
}

export function explainComparison(bundle) {
  checkDigests(bundle);
  const r=bundle.report,n=v=>Number.isFinite(v)?v.toFixed(1):'unavailable';
  const resource=r.candidateRuns[0].resources.filter(x=>x.capacity>0).sort((a,b)=>(b.queueSeconds??0)-(a.queueSeconds??0)||b.utilization-a.utilization)[0];
  return `Across ${r.seeds.length} repeatable run${r.seeds.length===1?'':'s'}, completed work averages ${n(r.baseline.completed)} → ${n(r.candidate.completed)} jobs; throughput ${n(r.baseline.throughputPerHour)} → ${n(r.candidate.throughputPerHour)} jobs/hour. `+
    `Unfinished work: ${n(r.baseline.unfinished)} → ${n(r.candidate.unfinished)}. `+
    (resource?`In the first candidate run, ${resource.label||resource.id} has ${n(resource.queueSeconds)} seconds of accumulated job waiting and ${n(resource.utilization*100)}% utilization. `:'')+
    'These results use the saved geometry, operating assumptions and demand; measured site validation is separate.';
}

/** Rank bounded alternatives using actual repeated operational outcomes. */
export function rankCandidates(raw,candidates,{seeds=[11,23,37],minimumThroughput=0}={}) {
  check(Array.isArray(candidates)&&candidates.length>0&&candidates.length<=12,'Compare one to twelve candidate configurations.');
  finite(minimumThroughput,'Minimum throughput',0,1e6);
  const rows=candidates.map((candidate,index)=>{
    const bundle=createBundle(raw,candidate,{seeds}),s=JSON.parse(bundle.sourceText).candidate;
    const capitalCost=s.equipment.shuttles*s.costs.shuttle+s.equipment.lifts*s.costs.lift+s.costs.station;
    const minimumThroughputPerHour=Math.min(...bundle.report.candidateRuns.map(run=>run.metrics.throughputPerHour));
    const deadlockedSeeds=bundle.report.candidateRuns.filter(run=>run.deadlock!==null).map(run=>run.seed);
    return {index,name:s.name,sourceSha256:bundle.sourceSha256,reportSha256:bundle.reportSha256,currency:s.costs.currency,capitalCost,...bundle.report.candidate,
      minimumThroughputPerHour,deadlockedSeeds,meetsTarget:minimumThroughputPerHour>=minimumThroughput&&deadlockedSeeds.length===0,study:exportStudy(bundle)};
  });
  check(new Set(rows.map(r=>r.currency)).size===1,'Rank cost alternatives in one currency.');
  const dominates=(a,b)=>a.throughputPerHour>=b.throughputPerHour&&a.unfinished<=b.unfinished&&a.capitalCost<=b.capitalCost&&(a.throughputPerHour>b.throughputPerHour||a.unfinished<b.unfinished||a.capitalCost<b.capitalCost);
  for(const row of rows)row.nondominated=!rows.some(other=>other!==row&&dominates(other,row));
  rows.sort((a,b)=>Number(b.meetsTarget)-Number(a.meetsTarget)||
    (minimumThroughput>0&&a.meetsTarget&&b.meetsTarget?a.capitalCost-b.capitalCost:0)||
    b.minimumThroughputPerHour-a.minimumThroughputPerHour||b.throughputPerHour-a.throughputPerHour||a.unfinished-b.unfinished||a.capitalCost-b.capitalCost||a.index-b.index);
  return {rows,minimumThroughput,seeds:[...seeds],objective:minimumThroughput>0?'Lowest entered equipment cost meeting the target in every simulated seed without deadlock.':'Highest minimum simulated throughput, then mean throughput, unfinished work and entered equipment cost.',physicalValidated:false,dispatchAllowed:false};
}
