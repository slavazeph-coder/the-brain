/** One pinhole camera. Metric X,Y floor, Z up. Pixels must already be undistorted. */
function vector(v, n) {
  if (!Array.isArray(v) || v.length !== n) return false;
  for (let i=0; i<n; i++) if (!Number.isFinite(v[i])) return false;
  return true;
}
const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const cross = ([x,y,z], [a,b,c]) => [y*c-z*b, z*a-x*c, x*b-y*a];
const row = (p, k, x, y, z) => p[k]*x + p[k+1]*y + p[k+2]*z + p[k+3];

export function project(p, [x,y,z]) {
  const depth = row(p, 8, x, y, z);
  if (!(depth > 1e-8)) return null;
  const u = row(p, 0, x, y, z) / depth, v = row(p, 4, x, y, z) / depth;
  return Number.isFinite(u) && Number.isFinite(v) ? [u,v] : null;
}

export function transformPoint({x,y,z,yaw}, [a,b,h]) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [x + c*a - s*b, y + s*a + c*b, z + h];
}

// Small least-squares systems only. Rows carry the target in their last column.
// Reject unobservable parameters rather than silently damping a singular fit.
function solve(rows) {
  const n = rows[0].length - 1;
  const a = Array.from({length:n}, () => new Float64Array(n+1));
  let scale = 0;
  for (const r of rows) {
    for (let i=0; i<n; i++) {
      for (let j=0; j<=n; j++) a[i][j] += r[i]*r[j];
      scale = Math.max(scale, a[i][i]);
    }
  }
  for (let i=0; i<n; i++) {
    let pivot = i;
    for (let j=i+1; j<n; j++) if (Math.abs(a[j][i]) > Math.abs(a[pivot][i])) pivot = j;
    [a[i], a[pivot]] = [a[pivot], a[i]];
    if (!(Math.abs(a[i][i]) > scale*1e-10)) return null;
    for (let j=i+1; j<n; j++) {
      const f = a[j][i]/a[i][i];
      for (let k=i+1; k<=n; k++) a[j][k] -= f*a[i][k];
    }
  }
  const result = [];
  for (let i=n-1; i>=0; i--) {
    let value = a[i][n];
    for (let j=i+1; j<n; j++) value -= a[i][j]*result[j];
    result[i] = value/a[i][i];
  }
  return result.every(Number.isFinite) ? result : null;
}

// The inverse of P's left block maps image points to directions from the camera centre.
function camera(p) {
  const a = p.slice(0,3), b = p.slice(4,7), c = p.slice(8,11);
  const columns = [cross(b,c), cross(c,a), cross(a,b)];
  const det = dot(a,columns[0]);
  if (!(Math.abs(det) > 1e-10*Math.hypot(...a)*Math.hypot(...b)*Math.hypot(...c))) return null;
  const inverse = (u,v,d) => [0,1,2].map(i =>
    (columns[0][i]*u + columns[1][i]*v + columns[2][i]*d)/det);
  return {centre:inverse(-p[3],-p[7],-p[11]), inverse};
}

export function calibrate(controls) {
  if (!Array.isArray(controls) || controls.length < 6 || controls.length > 512 ||
      !Array.from(controls).every(p => vector(p,5))) throw Error('Provide 6–512 control points as [x,y,z,u,v].');
  // Centring makes the depth at the control centroid equal to one in the
  // chosen gauge. That depth cannot be zero if every marker is in front.
  const mean = [0,1,2,3,4].map(i => controls.reduce((s,p) => s+p[i],0)/controls.length);
  const points = controls.map(p => p.map((x,i) => x-mean[i]));
  const world = Math.sqrt(points.reduce((s,p) => s+dot(p,p),0)/points.length);
  const image = Math.sqrt(points.reduce((s,p) => s+p[3]**2+p[4]**2,0)/points.length);
  const invalid = 'Use well-spaced camera controls at different heights, visible in the same fixed view.';
  if (!(world > 1e-8 && image > 1e-8)) throw Error(invalid);
  const equations = [];
  for (const [a,b,h,i,j] of points) {
    const x=a/world, y=b/world, z=h/world, u=i/image, v=j/image;
    equations.push([x,y,z,1,0,0,0,0,-u*x,-u*y,-u*z,u],
                    [0,0,0,0,x,y,z,1,-v*x,-v*y,-v*z,v]);
  }
  const m = solve(equations);
  if (!m) throw Error(invalid);
  m.push(1);
  for (const k of [0,4,8]) {
    for (let i=0; i<3; i++) {
      m[k+i] /= world;
      m[k+3] -= mean[i]*m[k+i];
    }
  }
  for (let i=0; i<4; i++) {
    m[i] = image*m[i] + mean[3]*m[8+i];
    m[4+i] = image*m[4+i] + mean[4]*m[8+i];
  }
  const scale = Math.hypot(m[8], m[9], m[10]);
  if (!(scale > 1e-10)) throw Error(invalid);
  const matrix = m.map(v => v/scale);
  const cam = camera(matrix);
  if (!cam || !vector(cam.centre,3)) throw Error(invalid);
  let sum = 0;
  for (const point of controls) {
    const uv = project(matrix, point);
    if (!uv) throw Error(invalid);
    sum += (point[3]-uv[0])**2 + (point[4]-uv[1])**2;
  }
  if (!Number.isFinite(sum)) throw Error(invalid);
  return {matrix, centre:cam.centre, rmsPx:Math.sqrt(sum/controls.length)};
}

// With an upright rigid model, each observed corner's XY position is affine
// in the unknown lift height. Pair distances are invariant under yaw.
function rayAtHeight(cam, {u,v,point}) {
  const [x,y,z] = cam.inverse(u,v,1);
  if (Math.abs(z) < 1e-9) return null;
  const h = point[2]-cam.centre[2], dx=x/z, dy=y/z;
  return {x:cam.centre[0]+h*dx, y:cam.centre[1]+h*dy, dx, dy};
}

function consensus(p, observations, pose, thresholdPx) {
  const c = Math.cos(pose.yaw), s = Math.sin(pose.yaw);
  let sum = 0;
  const indices = [];
  for (const {index,point:[a,b,h],u,v} of observations) {
    const x=pose.x+c*a-s*b, y=pose.y+s*a+c*b, z=pose.z+h;
    const depth = row(p,8,x,y,z);
    if (!(depth > 1e-8)) continue;
    const err = (row(p,0,x,y,z)/depth-u)**2 + (row(p,4,x,y,z)/depth-v)**2;
    if (err <= thresholdPx**2) {
      indices.push(index);
      sum += err;
    }
  }
  return {...pose, inliers:indices, rmsPx:indices.length ? Math.sqrt(sum/indices.length) : Infinity};
}

function better(a,b) {
  return !b || a.inliers.length > b.inliers.length ||
    (a.inliers.length === b.inliers.length && a.rmsPx < b.rmsPx);
}

// Weighted Gauss–Newton in image space. If a free height step would go below
// the floor, fix the active constraint and re-solve the other three variables.
function refine(p, observations, pose, lift) {
  const rows = [];
  for (const {index,point,u,v,score} of observations) {
    if (!pose.inliers.includes(index)) continue;
    const [x,y,z] = transformPoint(pose, point);
    const d = row(p,8,x,y,z), w = Math.sqrt(score);
    for (const k of [0,4]) {
      const predicted = row(p,k,x,y,z)/d;
      const dx=w*(p[k]-predicted*p[8])/d, dy=w*(p[k+1]-predicted*p[9])/d;
      const r = [dx,dy,dy*(x-pose.x)-dx*(y-pose.y)];
      if (lift) r.push(w*(p[k+2]-predicted*p[10])/d);
      r.push(w*((k ? v : u)-predicted));
      rows.push(r);
    }
  }
  let step = solve(rows);
  if (!step) return null;
  if (lift && pose.z+step[3] < 0) {
    step = solve(rows.map(([a,b,c,d,e]) => [a,b,c,e+d*pose.z]));
    if (!step) return null;
    step.push(-pose.z);
  }
  const yaw = pose.yaw + step[2];
  return {x:pose.x+step[0], y:pose.y+step[1], z:lift ? pose.z+step[3] : 0,
    yaw:Math.atan2(Math.sin(yaw),Math.cos(yaw))};
}

function spread(points, inliers) {
  // Require a non-collinear footprint both on the floor and in the image.
  const [x,y] = points[inliers[0]];
  let xx=0, xy=0, yy=0;
  for (const i of inliers) {
    const a=points[i][0]-x, b=points[i][1]-y;
    xx+=a*a; xy+=a*b; yy+=b*b;
  }
  return xx*yy-xy*xy > 1e-6*(xx+yy)**2;
}

export function fitPose(matrix, model, keypoints, {thresholdPx=6,lift=false}={}) {
  if (!vector(matrix,12) || !Array.isArray(model) || !Array.isArray(keypoints) ||
      model.length !== keypoints.length || model.length < 3 || model.length > 64 ||
      !Number.isFinite(thresholdPx) || thresholdPx <= 0 || typeof lift !== 'boolean') return null;
  const cam = camera(matrix);
  if (!cam) return null;
  const observations = [];
  for (let index=0; index<model.length; index++) {
    const point = model[index], keypoint = keypoints[index];
    if (!vector(point,3)) return null;
    if (keypoint === null) continue;
    if (!vector(keypoint,3) || keypoint[2] < 0 || keypoint[2] > 1) return null;
    const [u,v,score] = keypoint;
    if (score >= 0.25) observations.push({point,index,u,v,score});
  }
  const required = Math.max(3, Math.floor(observations.length/2)+1);
  if (observations.length < required) return null;
  const rays = observations.map(o => rayAtHeight(cam,o));
  let best = null;
  for (let i=0; i<observations.length; i++) {
    for (let j=i+1; j<observations.length; j++) {
      const a = rays[i], b = rays[j];
      if (!a || !b) continue;
      const [x,y] = observations[i].point, [u,v] = observations[j].point;
      const length2 = (u-x)**2 + (v-y)**2;
      if (length2 < 1e-10) continue;
      const dx=b.x-a.x, dy=b.y-a.y, sx=b.dx-a.dx, sy=b.dy-a.dy;
      const heights = [0];
      if (lift) {
        const A=sx*sx+sy*sy, B=dx*sx+dy*sy, C=dx*dx+dy*dy-length2;
        const disc=B*B-A*C;
        if (A > 1e-12 && disc >= 0) {
          for (const z of [(-B-Math.sqrt(disc))/A,(-B+Math.sqrt(disc))/A]) if (z>0) heights.push(z);
        }
      }
      for (const z of heights) {
        const angle = Math.atan2(dy+z*sy,dx+z*sx) - Math.atan2(v-y,u-x);
        const c = Math.cos(angle), s = Math.sin(angle);
        const candidate = {
          x:(a.x+b.x+z*(a.dx+b.dx)-c*(x+u)+s*(y+v))/2,
          y:(a.y+b.y+z*(a.dy+b.dy)-s*(x+u)-c*(y+v))/2,
          z, yaw:Math.atan2(s,c)
        };
        const fit = consensus(matrix,observations,candidate,thresholdPx);
        if (better(fit,best)) best = fit;
      }
    }
  }
  if (!best || best.inliers.length < 3) return null;
  let current = best;
  for (let i=0; i<8; i++) {
    const next = refine(matrix,observations,current,lift);
    if (!next) return null;
    const fit = consensus(matrix,observations,next,thresholdPx);
    if (better(fit,best)) best = fit;
    if (fit.inliers.length < 3 || (fit.inliers.length === current.inliers.length &&
        Math.abs(current.rmsPx-fit.rmsPx) < 1e-7)) break;
    current = fit;
  }
  if (best.inliers.length < required || !spread(model,best.inliers) || !spread(keypoints,best.inliers) ||
      !model.every(point => project(matrix,transformPoint(best,point)))) return null;
  return best;
}
