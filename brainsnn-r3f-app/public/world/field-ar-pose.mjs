/**
 * A vertical square or known rectangle fixed to a Y-up model. Pixel coordinates refer to the
 * undistorted camera raster, before any display resize, crop or mirroring.
 * Camera axes are right, down, forward. R (row-major) and t map world to camera.
 */
const SQUARE = [[-1, 1], [1, 1], [1, -1], [-1, -1]]; // TL, TR, BR, BL in half-width and half-height units
const plus = (a, b) => [a[0]+b[0], a[1]+b[1], a[2]+b[2]];
const minus = (a, b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
const scale = (a, k) => [a[0]*k, a[1]*k, a[2]*k];
const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const area = (a, b) => a[0]*b[1] - a[1]*b[0];
const unit = a => scale(a, 1 / Math.hypot(...a));
const coordinate = n => Number.isFinite(n) && Math.abs(n) <= 1e7;
const modelPoint = v => Array.isArray(v) && v.length === 3 &&
  coordinate(v[0]) && coordinate(v[1]) && coordinate(v[2]);

function axes(anchor) {
  const {center, size, height = size, yaw} = anchor ?? {};
  if (!modelPoint(center) ||
      ![size, height].every(n => Number.isFinite(n) && n >= .05 && n <= 20) || !Number.isFinite(yaw)) {
    throw Error('Use a metric centre, width and height between 0.05 and 20 m, and a wall yaw in degrees.');
  }
  const angle = (yaw % 360) * Math.PI / 180;
  return [[Math.cos(angle), 0, -Math.sin(angle)], [0, 1, 0], [Math.sin(angle), 0, Math.cos(angle)]];
}

export function anchorCorners(anchor) {
  const [right, up] = axes(anchor);
  const {center, size, height = size} = anchor;
  return SQUARE.map(([u, v]) => plus(center, plus(scale(right, u*size/2), scale(up, v*height/2))));
}

function validateCamera(camera) {
  const {width, height, fx, fy, cx, cy} = camera ?? {};
  if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 32768) ||
      ![fx, fy].every(n => Number.isFinite(n) && n > 0 && n <= 1e6) ||
      !visible([cx, cy], camera)) throw Error('Check camera image size, focal lengths and principal point.');
}

function visible(pixel, camera) {
  return Array.isArray(pixel) && pixel.length === 2 &&
    Number.isFinite(pixel[0]) && pixel[0] >= 0 && pixel[0] < camera.width &&
    Number.isFinite(pixel[1]) && pixel[1] >= 0 && pixel[1] < camera.height;
}

export function worldToCamera([x, y, z], {rotation: r, translation: t}) {
  return [
    r[0]*x + r[1]*y + r[2]*z + t[0],
    r[3]*x + r[4]*y + r[5]*z + t[1],
    r[6]*x + r[7]*y + r[8]*z + t[2],
  ];
}

// Outside-image coordinates are useful when clipping projected edges.
export function projectPoint(point, pose, camera) {
  const [x, y, z] = worldToCamera(point, pose);
  if (!(z > 1e-8) || !Number.isFinite(z)) return null;
  const u = camera.cx + camera.fx*x/z, v = camera.cy + camera.fy*y/z;
  return Number.isFinite(u) && Number.isFinite(v) ? [u, v, z] : null;
}

/** A separate landmark. errorMm is the lateral offset on a plane parallel to
 * the sensor at the predicted depth. One click cannot resolve depth error. */
export function checkPoint(point, pixel, pose, camera) {
  validateCamera(camera);
  if (!modelPoint(point) || !visible(pixel, camera)) throw Error('Use a known 3D point and a visible image landmark.');
  const projected = projectPoint(point, pose, camera);
  if (!projected || !visible(projected.slice(0, 2), camera)) throw Error('Choose a landmark inside the aligned view.');
  const dx = pixel[0] - projected[0], dy = pixel[1] - projected[1];
  return {
    errorPx: Math.hypot(dx, dy),
    errorMm: 1000 * projected[2] * Math.hypot(dx / camera.fx, dy / camera.fy),
  };
}

function checkCorners(corners, camera) {
  if (!Array.isArray(corners) || corners.length !== 4 ||
      !SQUARE.every((_, i) => visible(corners[i], camera))) throw Error('Keep all four marker corners in view.');
  const edges = corners.map(([x,y], i) => [corners[(i+1)%4][0]-x, corners[(i+1)%4][1]-y]);
  const lengths = edges.map(v => Math.hypot(...v));
  const minEdgePx = Math.min(...lengths);
  if (minEdgePx < 20) throw Error('Move closer so each marker edge spans at least 20 pixels.');
  for (let i = 0; i < 4; i++) {
    const j = (i+1)%4;
    if (area(edges[i], edges[j]) < .12*lengths[i]*lengths[j]) {
      throw Error('Use the four marker corners clockwise from the target’s top left.');
    }
  }
  return minEdgePx;
}

// Intersect the two image diagonals. Their intersection is the projection of
// the marker centre. Each endpoint's interpolation weight is proportional to
// its depth. This gives the plane vectors divided by centre depth.
function initialPoses(corners, {fx, fy, cx, cy}, aspect) {
  const [a,b,c,d] = corners.map(([x,y]) => [(x-cx)/fx, (y-cy)/fy, 1]);
  const ac = minus(c,a), bd = minus(d,b), ab = minus(b,a);
  const f = area(ab,bd) / area(ac,bd), g = area(ab,ac) / area(ac,bd);
  const center = plus(a, scale(ac, f)), direction = unit(center);

  // On the plane perpendicular to the centre ray, orthogonal unit axes
  // project to an ellipse with major radius 1. Recover their common scale from
  // the larger eigenvalue of the 2x2 Gram matrix. The two possible tilts have
  // opposite components along the ray. Refine both against all four pixels.
  const transverse = x => minus(x, scale(direction, dot(direction,x)));
  const u = transverse(minus(scale(b, 1-g), scale(a, 1-f)));
  const v = scale(transverse(minus(scale(b, 1-g), scale(c, f))), 1/aspect);
  const uu = dot(u,u), vv = dot(v,v), uv = dot(u,v);
  const depth = Math.sqrt(2 / (uu + vv + Math.hypot(uu-vv, 2*uv)));
  const alpha = Math.sqrt(Math.max(0, 1-depth*depth*uu));
  const beta = (uv > 0 ? -1 : 1) * Math.sqrt(Math.max(0, 1-depth*depth*vv));
  return [1, -1].map(sign => {
    const right = unit(plus(scale(u,depth), scale(direction,sign*alpha)));
    const up = plus(scale(v,depth), scale(direction,sign*beta));
    return {right, up: unit(minus(up, scale(right, dot(right,up)))), t: scale(center,depth)};
  });
}

function evaluate({right, up, t}, corners, camera, aspect) {
  const equations = [];
  let cost = 0, maxErrorPx = 0;
  for (const [i, [u, v]] of SQUARE.entries()) {
    const offset = plus(scale(right,u), scale(up,v*aspect));
    const [x,y,z] = plus(offset,t);
    if (!(z > 1e-8)) return {cost: Infinity};
    const dx = corners[i][0] - (camera.fx*x/z + camera.cx);
    const dy = corners[i][1] - (camera.fy*y/z + camera.cy);
    const squared = dx*dx + dy*dy;
    cost += squared;
    maxErrorPx = Math.max(maxErrorPx, Math.sqrt(squared));
    // Rotate about the marker centre, and move that centre independently.
    // d(pixel)/d(theta) = offset cross d(pixel)/d(translation).
    const du = [camera.fx/z, 0, -camera.fx*x/(z*z)];
    const dv = [0, camera.fy/z, -camera.fy*y/(z*z)];
    equations.push([...cross(offset,du), ...du, dx], [...cross(offset,dv), ...dv, dy]);
  }
  return {equations, cost, maxErrorPx};
}

// Solve the damped least squares normal equations, six unknowns and eight
// observations. Diagonal scaling keeps translation and angle updates balanced.
function step(equations, damping) {
  const a = Array.from({length:6}, () => new Float64Array(7));
  for (const row of equations) {
    for (let i=0; i<6; i++) for (let j=0; j<7; j++) a[i][j] += row[i]*row[j];
  }
  for (let i=0; i<6; i++) a[i][i] *= 1 + damping;
  for (let k=0; k<6; k++) {
    let pivot = k;
    for (let i=k+1; i<6; i++) if (Math.abs(a[i][k]) > Math.abs(a[pivot][k])) pivot = i;
    [a[k], a[pivot]] = [a[pivot], a[k]];
    const divisor = a[k][k];
    if (Math.abs(divisor) < 1e-16) return null;
    for (let j=k; j<7; j++) a[k][j] /= divisor;
    for (let i=0; i<6; i++) if (i !== k) {
      const weight = a[i][k];
      for (let j=k; j<7; j++) a[i][j] -= weight*a[k][j];
    }
  }
  return a.map(row => row[6]);
}

function refine(pose, corners, camera, aspect) {
  let fit = evaluate(pose, corners, camera, aspect), damping = .001;
  for (let i=0; i<16 && fit.cost > 1e-18 && fit.equations; i++) {
    const delta = step(fit.equations, damping);
    if (!delta || Math.hypot(...delta) < 1e-10) break;
    const angle = Math.hypot(delta[0], delta[1], delta[2]);
    const axis = angle > 0 ? scale(delta,1/angle) : [0,0,0];
    const rotate = v => plus(plus(scale(v, Math.cos(angle)), scale(cross(axis,v), Math.sin(angle))),
      scale(axis, dot(axis,v)*(1-Math.cos(angle))));
    const candidate = {right: rotate(pose.right), up: rotate(pose.up), t: plus(pose.t, delta.slice(3))};
    const next = evaluate(candidate, corners, camera, aspect);
    if (next.cost < fit.cost) {
      pose = candidate;
      const reduction = fit.cost - next.cost;
      fit = next;
      if (reduction < 1e-12) break;
      damping /= 3;
    } else {
      damping *= 10;
    }
  }
  return {...pose, normal: cross(pose.right,pose.up), rmsPx: Math.sqrt(fit.cost/4), maxErrorPx: fit.maxErrorPx};
}

/**
 * Solve only for pose. A low corner residual does not validate calibration,
 * marker placement, target size or field accuracy. ambiguityDeg reports the
 * separation of rival normals when their fit differs by at most half a pixel.
 */
export function solvePose(corners, camera, anchor) {
  validateCamera(camera);
  const basis = axes(anchor);
  const minEdgePx = checkCorners(corners,camera);
  const aspect = (anchor.height ?? anchor.size) / anchor.size;
  const candidates = initialPoses(corners,camera,aspect)
    .map(p => refine(p,corners,camera,aspect))
    .filter(p => Number.isFinite(p.rmsPx) && dot(p.normal, unit(p.t)) < -.18)
    .sort((a,b) => a.rmsPx-b.rmsPx);
  const [best, other] = candidates;
  if (!best || best.rmsPx > Math.min(3, minEdgePx*.05) || best.maxErrorPx > 5) {
    throw Error('Poor fit. Face the target more directly and check dimensions and lens settings.');
  }
  const {right,up,normal,t,rmsPx,maxErrorPx} = best;
  const separation = other && other.rmsPx-rmsPx <= .5
    ? Math.atan2(Math.hypot(...cross(normal, other.normal)), dot(normal, other.normal)) : 0;
  // The two initial tilts can converge to the same orientation.
  const ambiguityDeg = separation < 1e-6 ? 0 : separation * 180 / Math.PI;
  // Camera basis times the transpose of the world marker basis. Move from
  // marker-centred half-width units to the model's metric world origin.
  const rotation = [0,1,2].flatMap(i =>
    plus(plus(scale(basis[0],right[i]),scale(basis[1],up[i])),scale(basis[2],normal[i])));
  const center = worldToCamera(anchor.center, {rotation, translation:[0,0,0]});
  const translation = minus(scale(t,anchor.size/2), center);
  return {rotation, translation, rmsPx, maxErrorPx, minEdgePx, ambiguityDeg};
}
