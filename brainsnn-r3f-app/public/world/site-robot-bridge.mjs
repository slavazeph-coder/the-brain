/** Local paths and recording adapters. Brand names label operator-supplied
 * profiles, without implying an OEM transport, certified model or live access.
 * ROS 2 shape: https://github.com/ros2/common_interfaces/blob/jazzy/nav_msgs/msg/Path.msg
 * https://github.com/ros2/common_interfaces/blob/jazzy/std_msgs/msg/Header.msg
 * https://github.com/ros2/common_interfaces/blob/jazzy/geometry_msgs/msg/Pose.msg
 * Keep the whole path, including corners. ROS timestamps are relative to run start. */
import { normalizeWorld, planningGate, routeWorld } from './core.mjs';
import { quaternionFromEuler } from './robot-frames.mjs';
import { spatialEngineHash as hash, spatialEngineCanonical as canonical } from './spatial-engine.mjs';
import { verifySiteRehearsal } from './site-rehearsal.mjs';

export const SITE_ROBOT_BRANDS = Object.freeze(['Pudu', 'Gausium', 'Keenon', 'Yunji', 'Other']);
const MAX_SAMPLES = 20000, MAX_SECONDS = 86400;
const PLAN = 'brainsnn.site-robot-plan.v1', LOG = 'brainsnn.site-robot-recording.v1';
const assert = (ok, message) => { if (!ok) throw Error(message); };
const copy = data => JSON.parse(canonical(data));
const identifier = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(id);
const digest = id => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id);
const between = (n,min,max) => Number.isFinite(n) && n>=min && n<=max;
const round = n => Math.round(n*1e6)/1e6;
const simulation = Object.freeze({simulationOnly:true,hardwareCommands:false,deviceQualified:false,paidModelCalls:0});
function fields(value, keys, label) {
  assert(value && typeof value==='object' && !Array.isArray(value)
    && keys.length===Object.keys(value).length && keys.every(k=>Object.hasOwn(value,k)), 'Check the '+label+' fields.');
}
function envelope(robot) {
  const {width,depth,margin,speed}=robot;
  return {width,depth,margin,speed};
}

/** Declared example using the actual branch, including temporary obstacles.
 * This profile never substitutes commercial model specifications. */
export function sampleSiteRobot(report, input, brand='Other') {
  assert(SITE_ROBOT_BRANDS.includes(brand),'Choose a listed robot brand or Other.');
  const {width,depth,margin,speed}=envelope(input.robot);
  return {brand,robotId:'demo-'+brand.toLowerCase(),frameId:'map',mapSha256:hash(report.world),
    widthM:width,depthM:depth,minMarginM:margin,maxSpeedMps:speed,turnInPlace:true,toleranceM:.10};
}
function validateProfile(p, robot, mapSha256) {
  fields(p,['brand','robotId','frameId','mapSha256','widthM','depthM','minMarginM','maxSpeedMps','turnInPlace','toleranceM'],'robot profile');
  assert(SITE_ROBOT_BRANDS.includes(p.brand) && identifier(p.robotId),'Supply a supported brand label and robot ID.');
  assert(p.frameId==='map' && p.mapSha256===mapSha256,'The robot profile must reference this branch and the map frame.');
  assert(between(p.widthM,.1,5) && between(p.depthM,.1,5) && p.widthM===robot.width && p.depthM===robot.depth,
    'Replan with the declared robot footprint.');
  assert(between(p.minMarginM,0,2) && between(robot.margin,p.minMarginM,2),'Replan with the required robot margin.');
  assert(between(p.maxSpeedMps,.01,20) && between(robot.speed,.01,Math.min(3,p.maxSpeedMps)),
    'Replan within the declared speed limit.');
  assert(p.turnInPlace===true,'This trajectory assumes turns in place.');
  assert(between(p.toleranceM,.001,1),'Set a recording comparison tolerance of 0.001–1 m.');
}

function asPath(points, speed) {
  const header=ns=>({frame_id:'map',stamp:{sec:Math.floor(ns/1e9),nanosec:ns%1e9}});
  let distance=0, yaw=0;
  const poses=points.map((point,index)=>{
    const last=points[index-1], next=points[index+1];
    if(last) distance+=Math.hypot(point.x-last.x,point.z-last.z);
    if(next) yaw=Math.atan2(point.z-next.z,next.x-point.x);
    const ns=Math.round(distance/speed*1e9);
    const orientation=quaternionFromEuler(0,0,yaw);
    return {header:header(ns),pose:{position:{x:point.x,y:-point.z,z:0},orientation}};
  });
  return {header:header(0),poses};
}
function buildPlan({world,robot,goal,profile,reportSha256,inputSha256}) {
  assert(digest(reportSha256) && digest(inputSha256),'Expected simulation and input digests.');
  fields(robot,['width','depth','speed','margin'],'envelope');
  fields(goal,['x','z'],'goal');
  assert(world?.floor===undefined || (Array.isArray(world.floor) && world.floor.length<=128),'Check the map floor.');
  const map=normalizeWorld(world), mapSha256=hash(map);
  assert(!planningGate(map) && mapSha256===hash(world),'A reviewed normalized map is required.');
  validateProfile(profile,robot,mapSha256);
  const result=routeWorld(map,robot,goal);
  assert(result.route.length>1 && result.travelSeconds<=MAX_SECONDS,'Use a nonempty route of at most one day.');
  const plan={schema:PLAN, ...simulation, brand:profile.brand,robotId:profile.robotId,
    frameId:'map',messageType:'nav_msgs/msg/Path',clock:'relative-to-run-start',basis:'X,-Z,0 in metres',
    profile,world:map,robot,goal,mapSha256,reportSha256,inputSha256,routeSha256:hash(result.route),
    distanceM:round(result.distance),travelSeconds:round(result.travelSeconds),path:asPath(result.route,robot.speed),
    limitations:['Declared profile only. No native OEM protocol or device authorization.',
      'Timing assumes constant translation and instantaneous in-place turns. No acceleration or controller dynamics.']};
  return {...plan,planSha256:hash(plan)};
}

/** Bind the exported ROS path to a freshly replayed rehearsal. A profile
 * mismatch never results in automatic rescaling, speed changes or replanning
 * with different robot dimensions. */
export function prepareSiteRobot(report, config, input) {
  const source=copy(input), checked=copy(report);
  verifySiteRehearsal(checked,source);
  assert(checked.current.status==='planned','The rehearsal needs a planned route.');
  const plan=buildPlan({world:checked.world,robot:envelope(source.robot),goal:source.goal,profile:copy(config),
    inputSha256:checked.sourceSha256,reportSha256:checked.reportSha256});
  assert(plan.routeSha256===hash(checked.current.route),'Planned route differs from rehearsal.');
  return plan;
}
function checkedPlan(value) {
  const plan=copy(value);
  assert(plan.schema===PLAN,'Open a site robot plan.');
  const expected=buildPlan(plan);
  assert(hash(expected)===hash(plan),'Plan mismatch. Re-export from the original rehearsal.');
  return expected;
}

/** The digest catches drift. Call this with the separately retained rehearsal
 * for independent source binding. A digest never authenticates an author. */
export function verifySiteRobotPlan(plan,report,input) {
  const expected=prepareSiteRobot(report,copy(plan).profile,input);
  assert(hash(expected)===hash(plan),'Plan is not bound to the supplied run.');
  return {valid:true,recomputed:true,planSha256:expected.planSha256,authenticatesAuthor:false,...simulation};
}
function binding(plan) {
  return {planSha256:plan.planSha256,robotId:plan.robotId,mapSha256:plan.mapSha256,frameId:plan.frameId};
}
function timeseries(plan) {
  return plan.path.poses.map(({header:{stamp},pose:{position}})=>({
    t:stamp.sec+stamp.nanosec/1e9,x:position.x,y:position.y
  }));
}
function interpolate(a,b,t) {
  const f=(t-a.t)/(b.t-a.t);
  return {t,x:a.x+f*(b.x-a.x),y:a.y+f*(b.y-a.y)};
}
/** Loopback fixture only. Interpolated samples exercise the same comparison
 * path as imported logs, with an explicit simulated origin. */
export function sampleSiteRobotTelemetry(value) {
  const plan=checkedPlan(value), points=timeseries(plan), samples=[points[0]];
  for(let i=1;i<points.length;i++){
    const a=points[i-1],b=points[i], steps=Math.ceil(Math.hypot(b.x-a.x,b.y-a.y)/.4);
    assert(samples.length+steps<=MAX_SAMPLES,'Loopback exceeds the recording limit.');
    for(let j=1;j<steps;j++)samples.push(interpolate(a,b,a.t+(b.t-a.t)*j/steps));
    samples.push(b);
  }
  return {schema:LOG,...binding(plan),source:'simulation',sourceId:'constant-speed-loopback',samples};
}
function matchBinding(plan,log) {
  const expected=binding(plan);
  for(const [k,v] of Object.entries(expected))assert(log[k]===v,'Wrong recording binding for '+k+'.');
}
function compare(plan,log) {
  fields(log,['schema','planSha256','robotId','mapSha256','frameId','source','sourceId','samples'],'recording');
  assert(log.schema===LOG && ['simulation','recording'].includes(log.source) && identifier(log.sourceId),
    'Declare the recording source and ID.');
  matchBinding(plan,log);
  const rows=log.samples, reference=timeseries(plan), end=reference.at(-1);
  assert(Array.isArray(rows)&&rows.length>=2&&rows.length<=MAX_SAMPLES,'Use 2–20,000 timestamped positions.');
  let j=1,maxGapSeconds=0,uncovered=0,peak=0,total=0;
  for(const [i,row] of rows.entries()) {
    fields(row,['t','x','y'],'sample');
    const {t,x,y}=row;
    assert(between(t,0,MAX_SECONDS) && (!i || t>rows[i-1].t),'Use strictly increasing elapsed seconds up to one day.');
    assert(between(x,-1e4,1e4)&&between(y,-1e4,1e4),'Expected registered metric positions.');
    if(i) {
      const gap=t-rows[i-1].t;
      maxGapSeconds=Math.max(maxGapSeconds,gap);
      // Never infer an on-track run by connecting widely separated endpoints.
      if(gap*plan.robot.speed>.5+1e-8) uncovered++;
    }
    while(j<reference.length-1 && reference[j].t<t)j++;
    const point=t>=end.t?end:interpolate(reference[j-1],reference[j],t);
    const error=Math.hypot(x-point.x,y-point.y);
    peak=Math.max(peak,error);
    total+=error*error;
  }
  const last=rows.at(-1), final=Math.hypot(last.x-end.x,last.y-end.y);
  const complete=rows[0].t===0 && last.t+1e-6>=end.t && uncovered===0;
  const status=!complete?'incomplete':Math.max(peak,final)>plan.profile.toleranceM?'deviation':'matched';
  return {schema:'brainsnn.site-robot-comparison.v1',...binding(plan),...simulation,
    source:log.source,sourceId:log.sourceId,recordingSha256:hash(log),
    status,samples:rows.length,rmseM:round(Math.sqrt(total/rows.length)),maxErrorM:round(peak),finalErrorM:round(final),
    maxGapSeconds:round(maxGapSeconds),uncoveredIntervals:uncovered,complete,toleranceM:plan.profile.toleranceM,
    basis:'Time-aligned sampled positions. No proof of clearance, authority, origin or physical delivery.'};
}
export function compareSiteRobotTelemetry(plan,recording) {
  return compare(checkedPlan(plan),copy(recording));
}

/** Declarative driver for importing independently registered OEM recorder logs.
 * Layout keys map three flat numeric fields. The transform expresses the origin
 * and orientation of the source frame in map metres and radians. No URL, live
 * command, callback, plugin code, arbitrary transform or point fit is accepted.
 * Retain raw logs and registration evidence separately for independent review. */
export function createSiteRobotAdapter(value,layout) {
  const plan=checkedPlan(value), spec=copy(layout);
  fields(spec,['brand','frameId','columns','timeUnit','lengthUnit','mapFromLog'],'adapter');
  assert(spec.brand===plan.brand && identifier(spec.frameId),'Declare the matching brand and source frame.');
  fields(spec.columns,['t','x','y'],'column');
  const names=Object.values(spec.columns);
  assert(names.every(identifier)&&new Set(names).size===3,'Declare distinct recording columns.');
  assert(['s','ms'].includes(spec.timeUnit)&&['m','mm'].includes(spec.lengthUnit),'Use seconds or milliseconds and metres or millimetres.');
  fields(spec.mapFromLog,['xM','yM','yawRad','reference'],'registration');
  const {xM,yM,yawRad,reference}=spec.mapFromLog;
  assert(between(xM,-1e4,1e4)&&between(yM,-1e4,1e4)&&between(yawRad,-Math.PI,Math.PI)&&identifier(reference),
    'Declare the registration in metres and radians, with an evidence reference.');
  assert(spec.frameId!==plan.frameId || (xM===0 && yM===0 && yawRad===0),'A map-to-map transform must be identity.');
  const scale=spec.lengthUnit==='mm'?.001:1, time=spec.timeUnit==='ms'?.001:1;
  const cos=Math.cos(yawRad), sin=Math.sin(yawRad);
  function read(data) {
    const log=copy(data);
    fields(log,['planSha256','robotId','mapSha256','frameId','sourceId','samples'],'raw log');
    assert(log.frameId===spec.frameId,'Wrong recording source frame.');
    matchBinding(plan,{...log,frameId:plan.frameId});
    assert(Array.isArray(log.samples)&&log.samples.length>=2&&log.samples.length<=MAX_SAMPLES,
      'Use 2–20,000 timestamped positions.');
    const samples=log.samples.map(sample=>{
      fields(sample,names,'raw sample');
      const {t,x,y}=spec.columns;
      assert(names.every(k=>Number.isFinite(sample[k])),'Supply numeric recording columns.');
      const u=sample[x]*scale, v=sample[y]*scale;
      return {t:sample[t]*time,x:xM+u*cos-v*sin,y:yM+u*sin+v*cos};
    });
    const recording={schema:LOG,...binding(plan),source:'recording',sourceId:log.sourceId,samples};
    const comparison=compare(plan,recording);
    return {...simulation,layout:copy(spec),layoutSha256:hash(spec),rawSha256:hash(log),recording,comparison};
  }
  return Object.freeze({brand:plan.brand,robotId:plan.robotId,...simulation,read});
}
