/** Independent asset/anonymous-contact replay of Erik Kokalj's synthetic
 * warehouse benchmark. It uses the public archived detections and estimated
 * rig, never the reference tracker or its precomputed tracks. No cloud calls. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { trackMulticam, scoreMulticam } from '../brainsnn-r3f-app/public/connect/replay/multicam-tracking.mjs';

const [observationsZip,referenceZip,...flags]=process.argv.slice(2);
const appearance=flags.includes('--synthetic-appearance');
const projectionFlag=flags.find(flag=>flag.startsWith('--projection-tolerance-px='));
const projectionTolerancePx=projectionFlag?Number(projectionFlag.slice('--projection-tolerance-px='.length)):4;
const cameraFlag=flags.find(flag=>flag.startsWith('--cameras='));
const selected=cameraFlag?cameraFlag.slice(10).split(',').map(Number):[19,35];
if(selected.length<2||selected.length>8||new Set(selected).size!==selected.length||selected.some(i=>!Number.isInteger(i)||i<0||i>35)||flags.some(f=>f!=='--synthetic-appearance'&&f!==cameraFlag&&f!==projectionFlag))throw Error('Use 2–8 archived camera indices, --projection-tolerance-px=0..20 and optional --synthetic-appearance (Python NumPy).');
if(!Number.isFinite(projectionTolerancePx)||projectionTolerancePx<0||projectionTolerancePx>20)throw Error('Projection tolerance must be between 0 and 20 pixels.');
if(!observationsZip||!referenceZip)throw Error('Pass camera-lab-30hz.zip and labbenchmark.zip (v3.0.0).');
const json=(archive,name)=>JSON.parse(execFileSync('unzip',['-p',archive,name],{maxBuffer:32*1024*1024,encoding:'utf8'}));
const sha=async path=>{const hash=createHash('sha256');for await(const part of createReadStream(path))hash.update(part);return hash.digest('hex');};
const estimates=json(observationsZip,'estimates.json'),manifest=json(referenceZip,'manifest.json');
const reference=json(referenceZip,'truth.json');
const step=10,periodMs=1000/3,tickCount=360,radiusLimitPx=400;
const similarity=manifest.original.slice(0,2).flat();
const [a,b,c,d,e,f]=similarity;
const determinant=a*e-b*d;
if(!Number.isFinite(determinant)||Math.abs(determinant)<1e-8)throw Error('Invalid metric rig transform.');
const transform=(x,z)=>({x:a*x+b*z+c,z:d*x+e*z+f});
function untransform(x,z){return [(e*(x-c)-b*(z-f))/determinant,(-d*(x-c)+a*(z-f))/determinant];}
const idOf=i=>'F'+String(i).padStart(2,'0');
const cameras=selected.map(i=>{
  const row=estimates.find(r=>r.cam===i);
  if(!row||row.lens!=='equidistant'||row.D.some(n=>n!==0))throw Error('Expected an equidistant rig with zero polynomial distortion.');
  return {id:idOf(i),clockOffsetMs:0,calibration:{type:'equidistant',fx:row.K[0][0],fy:row.K[1][1],cx:row.K[0][2],cy:row.K[1][2],rotation:row.R,center:row.C,similarity,radiusLimitPx}};
});
function inside(p,camera){
  const {center,rotation,fx,fy}=camera.calibration;const [x,z]=untransform(p.x,p.z);
  const delta=[x-center[0],z-center[1],-center[2]];
  const ray=rotation.map(row=>row.reduce((sum,v,i)=>sum+v*delta[i],0));
  if(ray[2]<=0)return false;
  const radial=Math.hypot(ray[0],ray[1]),theta=Math.atan2(radial,ray[2]);
  const px=radial===0?0:theta*Math.hypot(fx*ray[0],fy*ray[1])/radial;
  return px<=radiusLimitPx;
}
const frames=[];
for(const camera of cameras){
  const data=json(observationsZip,`hits/${camera.id}.json`);
  if(data.fps!==30||data.size!==1024||data.frames.length!==3600)throw Error('Expected the full synchronized 120-second synthetic shift.');
  const descriptors=appearance?JSON.parse(execFileSync('python3',[fileURLToPath(new URL('./world-multicam-benchmark-descriptors.py',import.meta.url)),observationsZip,camera.id,String(step)],{maxBuffer:64*1024*1024,encoding:'utf8'})):{};
  for(let tick=0;tick<tickCount;tick++){
    const tMs=tick*periodMs;
    frames.push({camera:camera.id,timestampMs:tMs,arrivedAtMs:tMs,detections:data.frames[tick*step].flatMap(([kind,confidence,_u,_v,footU,footV],index)=>[0,1].includes(kind)?[{kind:kind===0?'person':'forklift',confidence,uv:[footU,footV],...(descriptors[`${tick*step}:${index}`]?{appearance:descriptors[`${tick*step}:${index}`]}:{})}]:[])});
  }
}
if(reference.length!==720)throw Error('Expected 720 independent ground truth frames at 6 Hz.');
const truth=Array.from({length:tickCount},(_,i)=>({tMs:i*periodMs,samples:reference[i*2].map(([id,x,z,kind])=>({id:String(id),x,z,kind})).filter(p=>['person','forklift'].includes(p.kind)&&cameras.some(camera=>inside(p,camera)))}));
const started=performance.now();
const result=trackMulticam({cameras,frames,tickCount,periodMs,windowMs:80,maxGapMs:2500,maxSpeedMps:3.5,
  fusionGateM:.65,ambiguityM:.08,featureGate:appearance ? .8 : .35,minConfidence:.4,projectionTolerancePx});
const elapsedMs=performance.now()-started;
function score(kind){
  const filter=ticks=>ticks.map(t=>({...t,samples:t.samples.filter(p=>!kind||p.kind===kind)}));
  return scoreMulticam(filter(result.ticks),filter(truth),{gateM:1});
}
const cameraMountResidualM=cameras.map((camera,index)=>{
  const actual=manifest.mounts[selected[index]],projected=transform(...camera.calibration.center.slice(0,2));
  return {id:camera.id,errorM:Math.hypot(projected.x-actual[0],projected.z-actual[1])};
});
const output={schema:'brainsnn.multicam.warehouse-validation.v1',source:'public archived synthetic contact observations',site:'Shift 03',
  attribution:{repository:'https://github.com/Erol444/warehouse-digital-twin/releases/tag/v3.0.0',dataset:'https://huggingface.co/datasets/erik-kokalj/warehouse-fisheye-360',
    release:'v3.0.0',observationsSha256:await sha(observationsZip),referenceSha256:await sha(referenceZip)},
  configuration:{cameraIds:cameras.map(c=>c.id),durationSeconds:120,sampleHz:3,tickCount,radiusLimitPx,confidenceCutoff:.4,fusionGateM:.65,ambiguityM:.08,maxGapMs:2500,maxSpeedMps:3.5,metricGateM:1,appearance,featureGate:appearance ? .8 : .35,projectionTolerancePx},
  cameraMountResidualM,metrics:{all:score(null),person:score('person'),forklift:score('forklift')},
  tracking:{synchronization:result.synchronization,crossCameraHandoffs:result.crossCameraHandoffs,ambiguousTicks:result.ticks.filter(t=>t.ambiguous).length,localTrackingElapsedMs:Math.round(elapsedMs)},
  limitations:['Archived estimated calibration registered to the benchmark metric rig using static mounts; no calibration fit or detector re-run.','Truth restricted to geometric union of selected views within calibrated radius; occluded reference actors still count as missed.',appearance?'Optional archived synthetic-only appearance descriptors, no model execution or real biometric identity.':'Appearance-free causal association only; anonymous asset/class tracks, no biometric identity.','Timing excludes detection inference, transport, rendering and decode.','Synthetic same-site validation only, no physical camera or robot qualification.']};
console.log(JSON.stringify(output,null,2));
