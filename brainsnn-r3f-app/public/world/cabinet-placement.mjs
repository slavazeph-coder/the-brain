import {normalizeWorld, routeWorld, RouteUnavailableError, SCHEMA} from './core.mjs';
import {coordinationExample, routeSegments} from './trade-coordination.mjs';
import {createRobotCapability, profileEnvelope} from './robot-capability.mjs';

export const cabinetCapability = createRobotCapability({id:'service-cart', name:'Service cart', width:.35, depth:.45, speed:.5, margin:.1});
export const cabinetCart = Object.freeze(profileEnvelope(cabinetCapability));
export const cabinetGoal = Object.freeze({x:9, z:4});
export const cabinetPlacements = Object.freeze({
  wall: Object.freeze({label:'Against the wall', x:1, z:0}),
  aisle: Object.freeze({label:'Across the aisle', x:4.55, z:3.7}),
});
// Independently specified planning envelope. The CAD visual is never decoded into an obstacle.
const cabinetEnvelope = {w:.9, d:.6, h:1.8};

export function cabinetWorld(model, placement) {
  if (!Object.hasOwn(cabinetPlacements, placement)) throw Error('Choose a cabinet placement.');
  if (model.source.kind !== 'authored') throw Error('This demonstration requires an authored service bay.');
  const {min,max} = model.bounds;
  const width = max[0] - min[0], depth = max[2] - min[2];
  // The beam and services are normally overhead. Project envelopes intersecting the cart's height band.
  const parts = [
    ...model.obstacles.map(o => ({...o, id:`obstacle:${o.id}`})),
    ...model.routes.flatMap(route => routeSegments(route).map(segment => ({...segment, id:`route:${route.id}:${segment.index}`, name:route.name}))),
  ];
  const fixed = parts.filter(part => part.min[1] <= min[1] + cabinetCapability.body.height && part.max[1] >= min[1]).map(part => ({
    id:part.id, name:part.name, x:part.min[0] - min[0], z:part.min[2] - min[2],
    w:part.max[0] - part.min[0], d:part.max[2] - part.min[2], h:part.max[1] - min[1],
  }));
  const {x,z} = cabinetPlacements[placement];
  return normalizeWorld({
    schema:SCHEMA, name:`Service bay · ${cabinetPlacements[placement].label}`, width, depth,
    provenance:'authored', scaleReviewed:true, mapReviewed:true, start:{x:1, z:4},
    geometrySource:{kind:'authored-service-bay', name:'Shared service bay coordination example', warnings:['Illustrative cart and cabinet envelopes. Physical site measurements are required for installation.']},
    objects:[...fixed,
      {id:'north-bench', name:'North workbench', x:4.55, z:0, w:.9, d:3.4, h:1},
      {id:'south-bench', name:'South workbench', x:4.55, z:4.6, w:.9, d:depth-4.6, h:1},
      {id:'service-cabinet', name:'Equipment cabinet', x,z, ...cabinetEnvelope, note:'Authored rectangular footprint in metres. Cabinet GLB supplies the visual reference.'},
    ],
  });
}

export async function cabinetExampleWorlds() {
  const model = await coordinationExample();
  return Object.fromEntries(Object.keys(cabinetPlacements).map(key => [key,cabinetWorld(model,key)]));
}

export function cabinetRoute(world) {
  try {
    const result = routeWorld(world, cabinetCart, cabinetGoal);
    return {status:'routed', result};
  } catch (error) {
    if (!(error instanceof RouteUnavailableError)) throw error;
    return {status:'unreachable', reason:error.message};
  }
}
