import { createEpisode, stepEpisode, episodeResult, PLATFORMS, LOOP_VERSION } from '../../world/autonomy.mjs';
import { runGrace } from './grace.mjs';
import { spatialEngineHash } from '../../world/spatial-engine.mjs';

const seed = 7;
const limitSeconds = 160;
const resolution = 0.1;
const samples = 48;

// Two independent executions of one trip. Preserve the hotel map, robot and
// destination from Grace's plan. The temporary cart is ground-truth geometry
// in both cases and must be discovered by the robot's simulated sensors.
export function runHotelSensorTrials(config, { dropCrate = false, progress = () => {} } = {}) {
  if (typeof dropCrate !== 'boolean') throw Error('Choose whether to add a crate.');
  const plan = runGrace(config);
  if (plan.blocked) throw Error('Restore the hotel conditions and recheck the route first.');
  const { site } = plan;
  const body = { ...PLATFORMS.cleaner, ...site.robot };
  const sensors = {lidar:true,front:true,rear:true};
  const extraObstacles = site.additions.map(({id,name,kind,x,z,w,d,h}) => ({id,name,kind,x0:x,z0:z,x1:x+w,z1:z+d,h}));
  const runs = [];
  for (const prior of [true,false]) {
    const ep = createEpisode(site.world, {
      robot:'hotel-example', goal:site.goal, heading:0, margin:site.robot.margin, seed, prior,
      sensors, density:'trial', resolution, samples, maxSeconds:limitSeconds, extraObstacles,
      perturbations:{crate:dropCrate,crateAt:4.2},
    }, body);
    const trace = [];
    const point = () => trace.push({t:ep.t,x:ep.truePose.x,z:ep.truePose.z});
    point();
    while (!ep.outcome) {
      stepEpisode(ep);
      if (ep.ticks % 5 === 0 || ep.outcome) point();
    }
    const result = episodeResult(ep);
    runs.push({
      prior, ...result, trace,
      blockedPathReplans:ep.replans.filter(row=>row.reason==='path-blocked').length,
    });
    progress(runs.length);
  }
  return {
    schema:'brainsnn.grace.hotel-sensor-trial.v1', planId:plan.id, receiptId:plan.receipt.receiptId,
    principal:'Grace', loopVersion:LOOP_VERSION, simulationOnly:true, physicalValidated:false,
    hardwareCommands:false, config:plan.config, floorSha256:spatialEngineHash(site.world),
    scenario:{seed,limitSeconds,resolution,samples,sensors,dropCrate,crateAt:dropCrate?4.2:null,density:'trial',heading:0,
      body:{width:body.width,depth:body.depth,speed:body.speed,margin:body.margin,height:body.height,maxYawRate:body.maxYawRate}, cart:plan.config.cart},
    runs,
  };
}
