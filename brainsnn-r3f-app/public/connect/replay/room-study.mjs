// Shared with XIO Connect. Only allow reviewed timing, a coarse pacing curve
// and the fixed Room 101 vocabulary to cross this boundary. Never a camera
// frame, file hash, free text, identity, pose, model, token or permission.
const schema = 'brainsnn.room-lesson.v1';
export const roomSkills = Object.freeze(['towel', 'waste', 'supplies', 'pillow', 'wipe', 'personal']);
const profiles = ['full', 'limited'];
const conditions = ['clear', 'personal', 'occupied', 'blocked'];
const requireValid = ok => {
  if (!ok) throw new Error('Invalid room lesson. Export a new review from BrainSNN.');
};
const integer = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;
const shape = (value, keys) => requireValid(value && typeof value === 'object' &&
  !Array.isArray(value) && Object.keys(value).length === keys.length &&
  keys.every(k => Object.hasOwn(value, k)));
const spanKeys = ['skill', 'startMs', 'endMs', 'trace'];
const inputKeys = ['source','profile','condition','durationMs','steps'];
const stepKeys = [...spanKeys, 'status','reason','simMs'];

// Content label for differentiating draft runs. No claim of authentication.
function label(record) {
  let code = 2166136261;
  for (const c of JSON.stringify(record)) code = Math.imul(code ^ c.charCodeAt(0), 16777619);
  return 'room-101-' + (code >>> 0).toString(16).padStart(8,'0');
}

// A teaching example, not a measured worker or a robot benchmark. The two
// modeled hands differ in assumed dexterity. A positional change requires
// a new review, even when the capability profile has not changed.
const pace = [
  [0,64,131,208,299,355,474,625,743,829,936,1000],
  [0,101,222,333,401,462,511,615,702,778,905,1000],
  [0,55,123,271,362,408,492,598,720,818,943,1000],
  [0,82,194,242,311,426,577,674,741,850,935,1000],
  [0,61,140,238,370,462,565,650,756,836,927,1000],
  [0,86,192,245,363,454,545,636,727,818,909,1000],
];
const marks = [0,6000,11000,17000,22000,29000,32000];
const example = roomSkills.map((skill,i)=>({skill, startMs:marks[i],endMs:marks[i+1],trace:pace[i]}));

function reasonFor(skill, profile, condition, priorStop) {
  if (condition === 'occupied' || condition === 'blocked') return condition;
  if (skill === 'personal') return 'personal';
  if (priorStop || (condition === 'personal' && ['wipe','supplies'].includes(skill))) return 'check-area';
  if (profile === 'limited' && ['pillow','wipe','towel'].includes(skill)) return 'unsupported';
  return 'ok';
}

export function planRoomStudy(input) {
  shape(input,inputKeys);
  const {source,profile,condition,durationMs,steps} = input;
  requireValid(['sample','local-video'].includes(source) && profiles.includes(profile) &&
    conditions.includes(condition) && integer(durationMs,2000,180000) &&
    Array.isArray(steps) && integer(steps.length,1,roomSkills.length));
  let edge=0, completed=0, simulationMs=0, stopped=false;
  const seen=new Set(), planned=[];
  for (const [i,row] of steps.entries()) {
    shape(row,spanKeys);
    const {skill,startMs,endMs,trace} = row;
    requireValid(roomSkills.includes(skill) && !seen.has(skill) && startMs===edge &&
      integer(endMs,startMs+500,durationMs) && Array.isArray(trace) && trace.length===12 &&
      trace[0]===0 && trace[11]===1000);
    for (let j=0;j<12;j++) requireValid(integer(trace[j],j ? trace[j-1] : 0,1000));
    const span={skill,startMs,endMs,trace:[...trace]};
    if(source==='sample') requireValid(steps.length===6 && JSON.stringify(span)===JSON.stringify(example[i]));
    seen.add(skill);
    edge=endMs;
    const reason=reasonFor(skill,profile,condition,stopped);
    const held=reason!=='ok';
    if (reason==='personal' || reason==='check-area') stopped=true;
    // Illustrative handling allowance only. Held work contributes no robot
    // time and must never be credited as time saved.
    const simMs=held ? 0 : Math.round((endMs-startMs)*(profile==='full'?1.2:1.5));
    if(!held) completed++;
    simulationMs+=simMs;
    planned.push({...span,status:held?'hold':'simulated',reason,simMs});
  }
  requireValid(edge===durationMs);
  const held=steps.length-completed;
  const result={schema,principal:'Grace',source,profile,condition,durationMs,steps:planned,
    summary:{completed,held,simulationMs,manualMs:durationMs,unassisted:held===0},
    simulationOnly:true,hardwareAuthorized:false};
  return {...result,lessonId:label(result)};
}

export function exampleRoomStudy(profile='full',condition='clear') {
  return planRoomStudy({source:'sample',profile,condition,durationMs:marks.at(-1),steps:example});
}

// Compare only the bounded primitive fields in the reconstructed shape.
// Never trust supplied decisions, counts or hashes, even in a sample.
export function readRoomStudy(input) {
  shape(input,[...inputKeys,'schema','principal','simulationOnly','hardwareAuthorized','lessonId','summary']);
  shape(input.summary,['completed','held','simulationMs','manualMs','unassisted']);
  requireValid(Array.isArray(input.steps) && integer(input.steps.length,1,6));
  const {source,profile,condition,durationMs}=input;
  const steps=Array.from(input.steps, row=>{
    shape(row,stepKeys);
    const {skill,startMs,endMs,trace}=row;
    return {skill,startMs,endMs,trace};
  });
  const expected=planRoomStudy({source,profile,condition,durationMs,steps});
  const match=(a,b,keys)=>requireValid(keys.every(k=>a[k]===b[k]));
  match(expected,input,['schema','principal','simulationOnly','hardwareAuthorized','lessonId']);
  match(expected.summary,input.summary,Object.keys(expected.summary));
  expected.steps.forEach((s,i)=>match(s,input.steps[i],['simMs','reason','status']));
  return expected;
}
