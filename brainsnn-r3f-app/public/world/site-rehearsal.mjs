/** A local scenario is a branch of a world, never a new authority for a real machine. */
import { normalizeWorld, planningGate, routeWorld, ROBOTS, RouteUnavailableError } from './core.mjs';
import { spatialEngineHash as hash, spatialEngineCanonical as canonical, verifySpatialEngineReceipt } from './spatial-engine.mjs';
import { analyzeProcessNetwork, sampleProcessNetwork } from './process-network.mjs';
import { sampleSiteSensors, analyzeSiteSensors } from './site-sensors.mjs';
import { hasRectangularSiteFloor, siteAssets } from './site-assets.mjs';
import { solvePhoneRoom } from './phone-room.mjs';

const assert = (v, message) => { if (!v) throw Error(message); };
const clone = x => JSON.parse(canonical(x));
const round = n => Math.round(n * 1e6) / 1e6;
const schema = 'brainsnn.site-rehearsal.v1';
const fields = (value, allowed, name) => {
  assert(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every(key => allowed.includes(key)), 'Check the ' + name + ' fields.');
};
function floorMap(input) {
  assert(input?.provenance===undefined || ['authored','observed','generated'].includes(input.provenance),'Unknown map provenance.');
  assert(input?.floor===undefined || (Array.isArray(input.floor) && input.floor.length <= 128), 'Use up to 128 floor vertices.');
  const w = normalizeWorld(input);
  assert(input.objects.every((o, i) => o.id && o.id === w.objects[i].id &&
    [undefined, 'obstacle','no-go','unknown'].includes(o.kind)), 'Supply stable object IDs and supported obstacle classes.');
  return w;
}
export function rehearsalFromWorld(source, goal) {
  let robot={ ...ROBOTS.cleaner, margin:.1 };
  if (source?.schema === 'brainsnn.spatial-engine.receipt.v1') {
    verifySpatialEngineReceipt(source);
    goal ??= source.route?.goal;
    if(source.route?.robot)robot=source.route.robot;
    source = source.world;
  }
  const world = floorMap(source);
  return {schema, world, goal:goal || {x:world.width * .83, z:world.depth * .8},
    robot, additions:[], attributes:{}};
}
/** Retain the marked observations, not decoded video pixels or a trusted geometry claim. */
export function rehearsalFromPhoneRoom(input, report, goal) {
  const actual = solvePhoneRoom(input);
  assert(report === undefined || hash(report) === hash(actual), 'Recomputed phone room differs from this report.');
  return {...rehearsalFromWorld(actual.world, goal),
    phoneRoom:{input:clone(input), reportSha256:actual.reportSha256}};
}
function phoneRoomEvidence(source, world) {
  fields(source, ['input','reportSha256'], 'phone room source');
  const room = solvePhoneRoom(source.input);
  assert(source.reportSha256 === room.reportSha256, 'Recomputed phone room differs from the retained source.');
  assert(hash(world) === hash(room.world), 'The rehearsal floor differs from its retained phone room. Send a new room or open a separate map.');
  return {source:room.source, sourceSha256:room.sourceSha256, reportSha256:room.reportSha256,
    worldOrigin:room.worldOrigin, reference:clone(source.input.reference),
    viewCount:room.cameras.length, landmarkCount:room.landmarks.length,
    checks:room.checks, dimensions:room.dimensions, warnings:room.warnings,
    simulationOnly:true, physicalValidated:false};
}
export function sampleSiteRehearsal() {
  const network = sampleProcessNetwork();
  const objects = network.nodes.map(n => {
    const [w,d,h] = ({tank:[2.1,2.1,3.5],source:[1.5,1.5,2.3],filter:[1.1,1.1,2.5],
      pump:[1.8,1,1.6],outlet:[1.6,1.6,2.15]})[n.type] || [.75,.75,1.75];
    n.objectId = n.tag;
    return {id:n.tag, name:n.label, kind:'obstacle',x:n.x-w/2,z:n.z-d/2,w,d,h};
  });
  objects.push({id:'pallet',name:'Supply pallet',kind:'obstacle',x:2.5,z:5.5,w:1.35,d:1,h:1.15},
    {id:'crate',name:'Return crate',kind:'obstacle',x:4.3,z:5.5,w:1.05,d:1,h:.78},
    {id:'bay',name:'Unscanned bay',kind:'unknown',x:16.4,z:4.8,w:1.6,d:3.5,h:.04});
  const plan = rehearsalFromWorld({schema:'brainsnn.world.v1',name:'East pump hall',width:18,depth:12,
    provenance:'authored',scaleReviewed:true,mapReviewed:true,objects,start:{x:1.5,z:8.5}}, {x:12.5,z:8.5});
  return {...plan,network,selected:'V-101',closed:[...network.closed],sensors:sampleSiteSensors(),
    attributes:{crate:{material:'wood',massKg:12,movable:true},pallet:{material:'wood',massKg:65}},
    registration:{fit:[[0,0,1,1],[4,0,9,1],[0,4,1,9]],check:[[4,4,9.02,8.99]]}};
}

/** Fit a positive-scale, non-reflecting planar transform. Check points are never used for fitting. */
export function registerSiteAnchors({fit,check=[]}={}) {
  assert(Array.isArray(fit) && fit.length>=2 && fit.length<=64 && Array.isArray(check) && check.length<=64,
    'Choose 2–64 fit landmarks and at most 64 independent check landmarks.');
  const valid = row => Array.isArray(row) && row.length===4 && row.every(n=>Number.isFinite(n)&&Math.abs(n)<=1e5);
  assert([...fit,...check].every(valid),'Each landmark needs scan X/Z and map X/Z in metres.');
  const keys = rows=>rows.map(r=>r.slice(0,2).join(','));
  assert(new Set(keys([...fit,...check])).size===fit.length+check.length,'Do not reuse scan landmarks for fit or checks.');
  const mean = fit[0].map((_,i)=>fit.reduce((v,r)=>v+r[i],0)/fit.length);
  let dot=0,cross=0,norm=0;
  for (const row of fit) {
    const [u,v,x,z]=row.map((n,i)=>n-mean[i]);
    dot+=u*x+v*z; cross+=u*z-v*x; norm+=u*u+v*v;
  }
  const a=dot/norm,b=cross/norm,scale=Math.hypot(a,b);
  assert(norm>1e-8 && scale>=.001 && scale<=1000,'Landmarks are degenerate or have inconsistent scale.');
  const tx=mean[2]-a*mean[0]+b*mean[1],tz=mean[3]-b*mean[0]-a*mean[1];
  const errors = rows=>rows.map(([u,v,x,z])=>Math.hypot(a*u-b*v+tx-x, b*u+a*v+tz-z));
  const rms = rows=>rows.length?round(Math.sqrt(errors(rows).reduce((s,n)=>s+n*n,0)/rows.length)):null;
  return {a,b,tx,tz,scale,angleDeg:round(Math.atan2(b,a)*180/Math.PI),fitRMSE:rms(fit),checkRMSE:rms(check),
    checkCount:check.length, physicalValidated:false};
}
export function alignSitePoints(points,registration) {
  assert(Array.isArray(points)&&points.length<=10000,'Use up to 10,000 labelled points.');
  const {a,b,tx,tz,scale}=registerSiteAnchors(registration);
  return points.map(p=>{
    assert(Array.isArray(p)&&p.length===4&&p.slice(0,3).every(n=>Number.isFinite(n)&&Math.abs(n)<=1e5),'Expected labelled XYZ samples.');
    const [x,y,z,id]=p;
    return [round(a*x-b*z+tx),round(y*scale),round(b*x+a*z+tz),id];
  });
}
export function compareSiteMaps(before,after) {
  const a=floorMap(before), b=floorMap(after);
  assert(a.width===b.width && a.depth===b.depth && hash(a.floor ?? null)===hash(b.floor ?? null),
    'Register both maps to the same floor bounds before comparison.');
  const prior=new Map(a.objects.map(o=>[o.id,o])), now=new Map(b.objects.map(o=>[o.id,o]));
  const added=[],missing=[],changed=[];
  for(const [id,obj] of now) {
    const old = prior.get(id);
    if(!old) added.push(id);
    else if(hash(old)!==hash(obj)) changed.push({id,shiftM:round(Math.hypot(obj.x+obj.w/2-old.x-old.w/2,obj.z+obj.d/2-old.z-old.d/2)),
      resized:obj.w!==old.w||obj.h!==old.h||obj.d!==old.d,reclassified:old.kind!==obj.kind});
  }
  for(const id of prior.keys()) if(!now.has(id))missing.push(id);
  return {previousSha256:hash(a),currentSha256:hash(b),added,changed,missing,removalsApproved:false};
}
function plan(world,robot,goal) {
  const reason=planningGate(world);
  if(reason) return {status:'review_required',reason,route:[]};
  try {
    const path=routeWorld(world, robot,goal);
    return {status:'planned',route:path.route,distance:round(path.distance),travelSeconds:round(path.travelSeconds)};
  } catch(error) {
    if(!(error instanceof RouteUnavailableError))throw error;
    return {status:'blocked',reason:error.message,route:[]};
  }
}
export function runSiteRehearsal(value) {
  const bytes=canonical(value);
  assert(new TextEncoder().encode(bytes).length<=1024*1024,'Use a rehearsal input up to 1 MiB.');
  const input=JSON.parse(bytes);
  fields(input,['schema','world','goal','robot','additions','network','closed','selected','sensors','attributes','registration','phoneRoom'],'scenario');
  assert(input.schema===schema,'Open a BrainSNN site rehearsal.');
  const {world:rawWorld,robot,goal,additions,network,selected,closed}=input;
  const world=floorMap(rawWorld);
  const phoneRoom=input.phoneRoom===undefined?undefined:phoneRoomEvidence(input.phoneRoom,world);
  fields(robot,['name','width','depth','speed','margin'],'robot');
  fields(goal,['x','z'],'goal');
  for(const [n,lo,hi] of [[goal.x,0,world.width],[goal.z,0,world.depth],[robot.width,.1,5],[robot.depth,.1,5],[robot.speed,.01,3],[robot.margin,0,2]])
    assert(Number.isFinite(n)&&n>=lo&&n<=hi,'Check the robot dimensions, margin, speed and goal coordinates.');
  assert(Array.isArray(additions)&&additions.length<=16,'Use up to 16 temporary obstacles.');
  assert(network||(!closed&&!selected),'A process selection requires a network.');
  const branch=floorMap({...world,objects:[...world.objects,...additions]});
  const process=network?analyzeProcessNetwork(network,{selected,closed,world}):null;
  const baseline=plan(world,robot,goal),current=additions.length?plan(branch,robot,goal):baseline;
  const deltaM=current.status==='planned'&&baseline.status==='planned'?round(current.distance-baseline.distance):null;
  const changed=hash(baseline.route)!==hash(current.route);
  const decision=current.status!=='planned'?current.status:!additions.length?'baseline':changed?'reroute':'unchanged';
  const why=current.reason || (decision==='reroute'?'Temporary obstacles changed the shortest available grid route.':
    decision==='unchanged'?'The original route remains available.':'The supplied floor admits a simulated route.');
  const report={schema:'brainsnn.site-rehearsal.report.v1',sourceSha256:hash(input),worldSha256:hash(world),
    world:branch,baseline,current,deltaM,decision,why,process,changes:compareSiteMaps(world,branch),
    assets:!planningGate(branch) && hasRectangularSiteFloor(branch) && branch.objects.length ? siteAssets(branch,input.attributes??{}) : null,
    sensors:input.sensors?analyzeSiteSensors(input.sensors):null,
    registration:input.registration?registerSiteAnchors(input.registration):null,
    ...(phoneRoom===undefined?{}:{phoneRoom}),
    limitations:['Planar route against supplied floor obstacles only. Pipe centerlines are illustrative.',
      'Source declarations and approximate colliders cannot grant physical approval.'],
    simulationOnly:true,hardwareCommands:false,paidModelCalls:0};
  return {...report,reportSha256:hash(report)};
}
export function verifySiteRehearsal(report,input){
  const actual=runSiteRehearsal(input);
  assert(hash(actual)===hash(report),'Report differs from a fresh simulation of the supplied input.');
  return {valid:true,recomputed:true,reportSha256:actual.reportSha256,authenticatesAuthor:false};
}
