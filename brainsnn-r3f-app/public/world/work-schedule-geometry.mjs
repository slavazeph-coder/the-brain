import {openingDeductions} from './project-review.mjs';

const vector = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
const sameVector = (left, right) => vector(left) && vector(right) && left.every((v, i) => v === right[i]);

/** Supply positions only for the schedule's markers, plan outlines and camera focus.
 * Pass the original inventory to the scene renderer so an opening remains a void.
 */
export function scheduleDisplayParts(scene, parts) {
  if (!parts.some(part => part.kind === 'opening')) return parts;
  let openings = [];
  if (scene?.units === 'm') {
    try {
      // Shares the BIM review rules for reviewed dimensions, overlaps, host identity and geometry.
      openingDeductions(scene);
      openings = scene.openings ?? [];
    } catch {
      // Keep the activity selectable in the list even if it has no trustworthy position.
    }
  }
  const walls = new Map((openings.length ? scene.walls : []).map(wall => [wall.componentId, wall]));
  const hosts = new Map(parts.filter(part => part.kind === 'wall').map(part => [part.componentId, part]));
  return parts.map(part => {
    if (part.kind !== 'opening') return part;
    const opening = openings[part.index];
    const wall = walls.get(opening?.hostComponentId);
    const host = hosts.get(opening?.hostComponentId);
    if (!opening || opening.componentId !== part.componentId || opening.id !== part.sourceName ||
        !wall || !host || wall.name !== opening.hostWall ||
        host.sourceName !== wall.name || !sameVector(host.size, wall.size) ||
        !sameVector(host.centre, wall.centre) || !wall.size.every(v => v > 0) ||
        !Number.isFinite(host.yaw) || host.yaw !== -(wall.yaw_degrees ?? 0)) {
      return {...part, centre:null, size:null, yaw:0};
    }
    // Host offsets run from the negative local X face, as in scene_compiler/opening_geometry.py.
    const along = opening.offsetMeters + opening.widthMeters / 2 - wall.size[0] / 2;
    const angle = -host.yaw * Math.PI / 180;
    return {...part, centre:[
      wall.centre[0] + along * Math.cos(angle),
      wall.centre[1] - wall.size[1] / 2 + opening.sillMeters + opening.heightMeters / 2,
      wall.centre[2] + along * Math.sin(angle),
    ], size:[opening.widthMeters, opening.heightMeters, wall.size[2]], yaw:host.yaw};
  });
}
