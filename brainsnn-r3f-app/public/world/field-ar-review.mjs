import {coordinationModelSha256, coordinationBCF, coordinationIFC} from './trade-coordination-export.mjs';
import {checkCoordination} from './trade-coordination.mjs';
import {sha256} from './operational-twin.mjs';
import {zipParts} from '../walk/walk-zip.mjs';

function range(n,min,max) {
  if (!Number.isFinite(n) || n < min || n > max) throw Error('Enter a value between ' + min + ' and ' + max + '.');
  return n;
}
function point(p) {
  if (!Array.isArray(p) || p.length !== 3) throw Error('Enter all three coordinates.');
  return p.map(v => range(v,-1e7,1e7));
}
function label(s) {
  if (typeof s !== 'string' || !s.trim() || s.length > 100 || /[\x00-\x1f]/.test(s)) throw Error('Enter a short feature name.');
  return s.trim();
}
export function fieldSetup(input, modelHash) {
  if (input?.schema !== 'brainsnn.field-setup.v1' || !modelHash || input.modelSha256 !== modelHash)
    throw Error('Use a setup saved for this exact building revision.');
  const {anchor:a, fov, tolerance, checkpoint} = input;
  const anchor = {center:point(a?.center), size:range(a.size,.05,20), yaw:range(a.yaw,-360,360)};
  if (a.height !== undefined) anchor.height = range(a.height,.05,20);
  const check = checkpoint ? {name:label(checkpoint.name), point:point(checkpoint.point)} : null;
  if (check) {
    const angle = anchor.yaw * Math.PI / 180;
    const [dx,dy,dz] = check.point.map((v,i) => v - anchor.center[i]);
    if (Math.abs(dx*Math.sin(angle)+dz*Math.cos(angle)) < .005 &&
        Math.abs(dx*Math.cos(angle)-dz*Math.sin(angle)) < anchor.size/2+.005 &&
        Math.abs(dy) < (anchor.height ?? anchor.size)/2+.005)
      throw Error('Choose a checkpoint away from the reference itself.');
  }
  const intrinsics = input.intrinsics ? calibrated(input.intrinsics) : null;
  return {schema:input.schema,modelSha256:modelHash,anchor,intrinsics,fov:range(fov,20,130),tolerance:range(tolerance,1,1000),checkpoint:check};
}
function calibrated({width,height,fx,fy,cx,cy}) {
  if (![width,height].every(n => Number.isInteger(n) && n>=1 && n<=32768) ||
      !(cx<width && cy<height)) throw Error('Check calibration resolution and optical centre.');
  return {width,height,fx:range(fx,1,1e6),fy:range(fy,1,1e6),cx:range(cx,0,width),cy:range(cy,0,height)};
}
export function lens(width,height,fov,intrinsics) {
  if (intrinsics) {
    const k = calibrated(intrinsics);
    const x = width/k.width, y = height/k.height;
    if (Math.abs(x/y-1)>.003) throw Error('Camera aspect ratio changed. Check the calibrated crop and orientation.');
    return {width,height,fx:k.fx*x,fy:k.fy*y,cx:k.cx*x,cy:k.cy*y};
  }
  const fx = width / (2*Math.tan(range(fov,20,130)*Math.PI/360));
  return {width,height,fx,fy:fx,cx:width/2,cy:height/2};
}

export function referenceFace(box,face) {
  const yaw = new Map([['+Z',0],['−Z',180],['+X',90],['−X',-90]]).get(face);
  if (yaw===undefined || !box) throw Error('Select a building element and the face that you can see.');
  const axis = face.endsWith('X')?0:2;
  const center = box.min.map((x,i)=>(x+box.max[i])/2);
  center[axis] = (face.startsWith('+')?box.max:box.min)[axis];
  const size = box.max[2-axis]-box.min[2-axis], height = box.max[1]-box.min[1];
  if ([size,height].some(v=>v<.05||v>20)) throw Error('Select a face between 5 cm and 20 m in each direction.');
  return {center,size,height,yaw};
}

// Operator-provided layers within a selected axis-aligned wall envelope.
// A thickness discrepancy stays explicit instead of scaling the schedule to fit.
export function wallLayers(model, id, face, schedule) {
  const wall = model.obstacles.find(o => o.id === id);
  if (!wall || !['+X','−X','+Z','−Z'].includes(face)) throw Error('Select a wall and its room-facing surface.');
  const axis = face.endsWith('X') ? 0 : 2, sign = face.startsWith('+') ? 1 : -1;
  const depth = wall.max[axis] - wall.min[axis];
  const rows = schedule.trim().split(/\r?\n/);
  if (!schedule.trim() || rows.length > 12) throw Error('Enter 1 to 12 layers.');
  let total = 0;
  const values = rows.map(row => {
    const pair = row.split(',');
    if (pair.length !== 2) throw Error('Give each layer a name, comma and thickness in mm.');
    const mm = range(Number(pair[1]),.1,2000);
    total += mm/1000;
    return {name:label(pair[0]), mm};
  });
  if (total > depth + 1e-7) throw Error('The schedule is thicker than the selected envelope. Check the face and units.');
  let cursor = (sign > 0 ? wall.max : wall.min)[axis] - total * sign;
  const layers = values.map(({name,mm},i) => {
    const min = [...wall.min], max = [...wall.max];
    const end = cursor + sign*mm/1000;
    min[axis] = Math.min(cursor,end);
    max[axis] = Math.max(cursor,end);
    cursor = end;
    return {id:'layer:'+i, name, min,max, color:['#b0dbe7','#eeb268','#9eaed3','#ece3cf'][i%4],
      detail:mm+' mm · entered schedule', pattern:/insulation|wool/i.test(name)?'insulation':/stud/i.test(name)?'stud':'board'};
  });
  return {wallId:wall.id,face,layers,unassignedMm:Math.max(0,(depth-total)*1000)};
}

export function reviewReadings(data, model, now=Date.now()) {
  if (data?.schema !== 'brainsnn.field-readings.v1' || data.modelSha256 !== coordinationModelSha256(model))
    throw Error('Use readings for this exact model revision.');
  if (!Array.isArray(data.readings) || !data.readings.length || data.readings.length > 256) throw Error('Use 1 to 256 readings.');
  return data.readings.map(r => {
    if (!model.routes.some(route=>route.id===r?.routeId)) throw Error('Unknown service route in readings.');
    if (typeof r.time !== 'string' || !/T.*Z$/.test(r.time) || !Number.isFinite(Date.parse(r.time)) || Date.parse(r.time)>now)
      throw Error('Give each reading a valid UTC time in the past.');
    return {routeId:r.routeId,time:new Date(r.time).toISOString(),source:label(r.source),metric:label(r.metric),
      value:range(r.value,-1e12,1e12),unit:label(r.unit)};
  }).sort((a,b)=>b.time.localeCompare(a.time));
}

export async function fieldBundle({base, model, original, marked, setup, review}) {
  const report = checkCoordination(model);
  const modelSha256 = coordinationModelSha256(model);
  const baseSha256 = coordinationModelSha256(base);
  const files = [
    {name:'model.json',data:JSON.stringify(model)},
    {name:'setup.json',data:JSON.stringify(fieldSetup(setup,baseSha256),null,2)},
    {name:'frame.png',data:original},
    {name:'overlay.png',data:marked}
  ];
  if (baseSha256 !== modelSha256) files.push({name:'original-model.json', data:JSON.stringify(base)});
  // Very large exports must not prevent saving the field image and check.
  let exchange = 'See Trade coordination to export large issue sets.';
  if (report.issues.length <= 128 && model.obstacles.length + model.routes.length <= 512) {
    const options = {modelSha256, createdAt:review.createdAt};
    try {
      const ifc = coordinationIFC(model,report,options);
      const bcf = report.issues.length ? coordinationBCF(model,report,options) : null;
      files.push({name:'trade-coordination.ifc',data:ifc});
      if (bcf) files.push({name:'issues.bcfzip',data:bcf});
      exchange = 'Design envelopes only. Issue viewpoints refer to the included IFC.';
    } catch (e) { exchange = 'Exchange files omitted. ' + e.message; }
  }
  const hashes = Object.fromEntries(await Promise.all(files.map(async f=>[f.name,await sha256(f.data)])));
  files.push({name:'review.json',data:JSON.stringify({...review,schema:'brainsnn.field-review.v1',
    baseSha256,modelSha256,sourceSha256:model.source.sha256,proposed:baseSha256!==modelSha256,issues:report.issues,
    exchange, hashes, physicalAccuracyVerified:false, constructionApproved:false,
    scope:'Operator-provided registration. Checkpoint errors are lateral estimates at one depth. Routes and envelopes are design inputs.'
  },null,2)});
  return new Blob(zipParts(files), {type:'application/zip'});
}
