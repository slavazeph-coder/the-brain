/** Import a reviewed tidy export. No file paths or executable code are read from the mapping. */
import {createHash} from 'node:crypto';
import {open, mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {canonical, MAX_BYTES, MAX_FRAMES, MAX_OBSERVATIONS, median} from '../../brainsnn-r3f-app/public/world/multiview-evidence.mjs';
import {recoveryRig, recoverMultiview, verifyRecovery} from '../../brainsnn-r3f-app/public/world/multiview-recovery.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const requireValue = (condition, message) => { if (!condition) throw Error(message); };
const mappingBudget = 128 * 1024;
const fields = ['cameraId','groupId','videoTime','pointId','pixelX','pixelY','confidence'];
const validId = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/.test(x);
const inRange = (x, lo, hi) => Number.isFinite(x) && x >= lo && x <= hi;
const decode = data => new TextDecoder('utf-8',{fatal:true}).decode(data);

function shape(value, required, allowed = []) {
  requireValue(value && typeof value === 'object' && !Array.isArray(value)
    && required.every(k=>Object.hasOwn(value,k))
    && Object.keys(value).every(k=>required.includes(k) || allowed.includes(k)), 'Check required mapping fields.');
}

// One logical record per line. Accept CSV's doubled quotes and embedded commas,
// but never silently reinterpret a multiline cell as several measurements.
function splitRow(line) {
  requireValue(line && line.length <= 8192 && !/[\x00-\x1f\x7f]/u.test(line),'Invalid CSV line.');
  const cells = [];
  let i = 0;
  for (;;) {
    let value = '';
    if (line[i] === '"') {
      i++;
      for (;;) {
        requireValue(i < line.length, 'Unclosed CSV quote.');
        if (line[i] !== '"') value += line[i++];
        else if (line[i+1] === '"') { value += '"'; i+=2; }
        else { i++; break; }
      }
      requireValue(i === line.length || line[i] === ',', 'Unexpected text after CSV quote.');
    } else {
      const comma = line.indexOf(',',i);
      value = line.slice(i,comma<0 ? line.length : comma);
      requireValue(!value.includes('"'),'Unexpected CSV quote.');
      i = comma<0 ? line.length : comma;
    }
    requireValue(cells.length < 48 && value.length <= 512,'CSV field budget exceeded.');
    cells.push(value);
    if (i === line.length) return cells;
    i++;
  }
}

function numeric(raw) {
  requireValue(raw.length <= 40 && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u.test(raw)
    && Number.isFinite(Number(raw)), 'Expected a decimal measurement.');
  return Number(raw);
}

export async function convertMeasurements(mappingBytes, csvBytes) {
  requireValue(mappingBytes instanceof Uint8Array && mappingBytes.length && mappingBytes.length <= mappingBudget &&
    csvBytes instanceof Uint8Array && csvBytes.length && csvBytes.length <= MAX_BYTES,'Missing input or byte budget exceeded.');
  const mapping = JSON.parse(decode(mappingBytes));
  shape(mapping, ['schema','rig','columns','csvSha256','referenceCameraIds','timeUnit','minConfidence','sigmaPx'],
    ['holdoutCameraId','ignoreColumns']);
  requireValue(mapping.schema === 'brainsnn.multiview-csv.v1','Expected reviewed CSV mapping v1.');
  const csvSha256 = hash(csvBytes), mappingSha256 = hash(mappingBytes);
  requireValue(mapping.csvSha256 === csvSha256, 'Measurement CSV hash mismatch.');
  const {rig,columns,referenceCameraIds:refs,holdoutCameraId:held,minConfidence,sigmaPx,ignoreColumns=[]} = mapping;
  requireValue(!Object.hasOwn(rig,'measurementSource'),'Unexpected measurement source in rig.');
  const {cameras,skeleton,tolerance,gate} = recoveryRig(rig);
  requireValue(Array.isArray(refs) && refs.length >= 2 && refs.length < cameras.size
    && new Set(refs).size === refs.length && refs.every(id=>cameras.get(id)?.centreM),'Choose fixed reference cameras.');
  requireValue(held === undefined || (cameras.get(held)?.centreM && !refs.includes(held)),'Invalid held-out camera.');
  requireValue(cameras.size > refs.length + Number(held !== undefined),'A monitored fit camera is required.');
  requireValue(['s','ms','us'].includes(mapping.timeUnit) && inRange(minConfidence,0,1)
    && inRange(sigmaPx,.25,gate),'Check clock unit, confidence and uncertainty.');
  const unit = {s:1,ms:1e-3,us:1e-6}[mapping.timeUnit];
  shape(columns, fields, ['masterTime']);
  requireValue(Array.isArray(ignoreColumns),'Explicit list of ignored CSV columns required.');
  const mapped = [...Object.values(columns), ...ignoreColumns];
  requireValue(mapped.length <= 48 && mapped.every(n => typeof n === 'string' && n.trim() && n.length <= 128)
    && new Set(mapped).size === mapped.length,'Column mapping must use unique names.');
  const text = decode(csvBytes);
  let count = 0;
  for(const c of text) if(c==='\n') requireValue(++count <= MAX_OBSERVATIONS+1,'CSV row budget exceeded.');
  const lines = text.split(/\r?\n/u);
  if(lines.at(-1)==='') lines.pop();
  const names = splitRow(lines.shift());
  requireValue(names.length === mapped.length && new Set(names).size === names.length
    && mapped.every(name => names.includes(name)), 'CSV header must match the declared columns exactly.');
  requireValue(lines.length >= 1 && lines.length <= MAX_OBSERVATIONS,'CSV row budget exceeded.');
  const index = Object.fromEntries(Object.entries(columns).map(([k,v])=>[k,names.indexOf(v)]));
  const groups = new Map(), seenTimes = new Set();
  let dropped = 0;
  for (const [i,line] of lines.entries()) {
    const cells = splitRow(line);
    requireValue(cells.length === names.length,'CSV row width mismatch.');
    const cameraId = cells[index.cameraId], groupId = cells[index.groupId], id = cells[index.pointId];
    const camera = cameras.get(cameraId);
    requireValue(camera && validId(groupId) && validId(id) && (!skeleton || skeleton.jointIds.includes(id)),
      'Unknown camera or invalid group or landmark.');
    const videoTimeS = numeric(cells[index.videoTime]) * unit;
    const masterTime = index.masterTime === undefined ? null : numeric(cells[index.masterTime]) * unit;
    const pixel = [numeric(cells[index.pixelX]),numeric(cells[index.pixelY])];
    const score = numeric(cells[index.confidence]);
    requireValue(inRange(videoTimeS,0,600) && (masterTime===null || inRange(masterTime,0,300))
      && pixel[0]>=0 && pixel[0]<camera.width && pixel[1]>=0 && pixel[1]<camera.height
      && inRange(score,0,1),'Invalid camera time, pixel or confidence.');
    const g = groups.get(groupId) || {groupId,masterTime,shots:new Map(),landmarks:new Set()};
    groups.set(groupId,g);
    g.landmarks.add(id);
    requireValue(groups.size <= MAX_FRAMES && g.landmarks.size<=133,'Frame or point budget exceeded.');
    requireValue(g.masterTime===masterTime,'Conflicting master times.');
    if (!g.shots.has(cameraId)) {
      const key = JSON.stringify([cameraId,videoTimeS]);
      requireValue(!seenTimes.has(key),'Duplicate camera timestamp across groups.');
      seenTimes.add(key);
      g.shots.set(cameraId,{videoTimeS,rows:new Map()});
    }
    const shot = g.shots.get(cameraId);
    requireValue(videoTimeS === shot.videoTimeS && !shot.rows.has(id),'Duplicate keypoint or conflicting camera time.');
    shot.rows.set(id,{pixel,score,line:i+2});
    if (score < minConfidence) dropped++;
  }
  const measurementSource = {basis:'csv-observation-group',csvSha256,mappingSha256};
  const samples = [], frames = [];
  for (const {groupId,masterTime,shots} of groups.values()) {
    const fixedTimes = refs.filter(id=>shots.has(id)).map(id=>shots.get(id).videoTimeS-cameras.get(id).offsetS);
    const timeS = masterTime ?? median(fixedTimes);
    requireValue(inRange(timeS,0,300),'Missing in-range master time or fixed peer timestamp.');
    const points = new Map();
    for (const [cameraId,{videoTimeS,rows}] of shots) {
      requireValue(Math.abs(videoTimeS-cameras.get(cameraId).offsetS-timeS)<=tolerance+1e-9,
        'Unsynchronized camera timestamp.');
      const lines = [...rows.values()].map(row=>row.line);
      const frameSha256 = hash(canonical({...measurementSource,groupId,cameraId,videoTimeS,lines}));
      samples.push({groupId,cameraId,timeS,videoTimeS,lines,observationGroupSha256:frameSha256});
      for (const [id,{pixel,score}] of rows) {
        if (score < minConfidence) continue;
        if (!points.has(id)) points.set(id,[]);
        points.get(id).push({cameraId,videoTimeS,pixel,sigmaPx,frameSha256,role:cameraId===held?'holdout':'fit'});
      }
    }
    frames.push({timeS,points:[...points].map(([id,observations])=>({id,observations}))});
  }
  frames.sort((a,b)=>a.timeS-b.timeS);
  const last = new Map();
  for (const {cameraId,videoTimeS} of samples.sort((a,b)=>a.timeS-b.timeS)) {
    requireValue(videoTimeS>(last.get(cameraId)??-1),'Non-monotone camera timestamps.');
    last.set(cameraId,videoTimeS);
  }
  const sourceText = JSON.stringify({...rig,measurementSource,frames});
  const report = await recoverMultiview(sourceText,refs);
  await verifyRecovery(sourceText,report);
  const receipt = {schema:'brainsnn.multiview-csv-receipt.v1',measurementSource,
    evidenceSha256:hash(sourceText),reportSha256:report.reportSha256,
    rows:lines.length,droppedByConfidence:dropped,retained:lines.length-dropped,
    frames:frames.length,referenceCameraIds:refs,holdoutCameraId:held??null,samples,
    imageBytesVerified:false,physicalValidated:false,reviewRequired:true,
    limits:['frameSha256 identifies CSV observation groups. It does not identify decoded image bytes.',
      'Rig source hashes and clock offsets are operator declarations. No original videos are opened.']};
  return {sourceText,report,receipt};
}

async function bounded(path,limit) {
  const file = await open(path,'r');
  try {
    const stat = await file.stat();
    requireValue(stat.isFile() && stat.size>0 && stat.size<=limit,'Missing input or byte budget exceeded.');
    const bytes = Buffer.alloc(stat.size+1);
    let n=0;
    while(n<bytes.length) {
      const {bytesRead} = await file.read(bytes,n,bytes.length-n);
      if(!bytesRead) break;
      n+=bytesRead;
    }
    requireValue(n===stat.size,'File size changed while reading.');
    return bytes.subarray(0,n);
  } finally {await file.close();}
}

async function main(args) {
  requireValue(args.length===3,'Usage: node scripts/world-demo/multiview-csv.mjs mapping.json observations.csv new-directory');
  const [config,csv,out] = args;
  const {sourceText,report,receipt} = await convertMeasurements(await bounded(config,mappingBudget),await bounded(csv,MAX_BYTES));
  await mkdir(out);
  for (const [file,data] of [['evidence.json',sourceText],['report.json',JSON.stringify(report)],['receipt.json',JSON.stringify(receipt)]]) {
    await writeFile(join(out,file),data,{flag:'wx',mode:0o600});
  }
  console.log('Converted',receipt.retained,'observations from',receipt.frames,'frames. Review the CSV observation hashes in receipt.json.');
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1;});
}
