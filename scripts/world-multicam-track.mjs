/** Operator-local adapter for reviewed metric floor calibration + detected
 * contacts. No camera access, identity recognition, or hardware authorization. */
import { readFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { trackMulticam } from '../brainsnn-r3f-app/public/connect/replay/multicam-tracking.mjs';

const [file]=process.argv.slice(2);
if(!file||process.argv.length!==3)throw Error('Usage: node scripts/world-multicam-track.mjs reviewed-contacts.json > tracks.json');
const info=await stat(file);
if(!info.isFile()||info.size>25*1024*1024)throw Error('Use a reviewed contact JSON file up to 25 MiB.');
const raw=await readFile(file);
const input=JSON.parse(raw);
if(!input||input.schema!=='brainsnn.multicam.contacts.v1'||!['simulation','operator-reported'].includes(input.source)||
    input.metricScaleReviewed!==true||input.frame!=='right-handed-y-up-local-m'||input.units!=='m'||
    !input.trial||typeof input.trial!=='object')throw Error('Provide a declared reviewed metric calibration and bounded contact trial.');
// Whitelist tracker inputs. Images, credentials, names or other metadata
// from a caller are never written to the output.
const {cameras,frames,tickCount,periodMs,windowMs,fusionGateM,ambiguityM,featureGate,maxGapMs,maxSpeedMps,minConfidence,projectionTolerancePx}=input.trial;
if(input.source==='operator-reported'&&Array.isArray(frames)&&frames.some(frame=>frame.detections?.some(d=>d.kind==='person'&&d.appearance!==undefined)))
  throw Error('For operator-reported footage, provide anonymous person floor contacts without appearance descriptors.');
const result=trackMulticam({cameras,frames,tickCount,periodMs,windowMs,fusionGateM,ambiguityM,featureGate,maxGapMs,maxSpeedMps,minConfidence,projectionTolerancePx});
const tracks=new Map();
for(const tick of result.ticks)for(const sample of tick.samples){
  if(!tracks.has(sample.id))tracks.set(sample.id,{id:sample.id,kind:sample.kind,samples:[]});
  tracks.get(sample.id).samples.push({tMs:tick.tMs,x:sample.x,z:sample.z,cameras:sample.cameras,confidence:sample.confidence});
}
const output={schema:'brainsnn.multicam.tracks.v1',principal:'Grace',source:input.source,calibrationReview:'operator-declared',units:'m',frame:input.frame,
  projectionTolerancePx:projectionTolerancePx??0,inputSha256:createHash('sha256').update(raw).digest('hex'),cameraIds:cameras.map(c=>c.id),ticks:result.ticks.map(tick=>({tMs:tick.tMs,ambiguous:tick.ambiguous,cameraIds:tick.cameraIds,trackIds:tick.samples.map(p=>p.id)})),
  tracks:[...tracks.values()],synchronization:result.synchronization,crossCameraHandoffs:result.crossCameraHandoffs,
  qualification:'unverified',physicalValidated:false,hardwareCommands:false};
console.log(JSON.stringify(output,null,2));
