/**
 * Pinhole reconstruction from one undistorted frame. Square pixels, centred
 * principal point, Y-up world in metres, X right / Y down / Z forward optical
 * axes. Reprojection residuals are in-sample pixel errors only. Uniform errors
 * in the declared physical scale cannot be detected from these observations.
 */
import { validateSiteCameraPose } from './site-capture.mjs';

const check = (ok, message) => { if (!ok) throw Error(message); };
const bounded = (n, lo, hi) => Number.isFinite(n) && n >= lo && n <= hi;
const dot = (a,b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const cross = ([x,y,z],[a,b,c]) => [y*c-z*b,z*a-x*c,x*b-y*a];
const add = (a,b) => a.map((n,i) => n+b[i]);
const scale = (a,k) => a.map(n => n*k);
const norm = a => Math.hypot(...a);
const unit = a => scale(a, 1/norm(a));
const lensMessage = 'Use a known focal length in pixels or a wider, more oblique view of the reference.';

function camera(width,height) {
  check([width,height].every(n=>Number.isSafeInteger(n)&&bounded(n,32,16384)),
    'Use image dimensions of 32–16384 pixels per side.');
  return {width,height,cx:(width-1)/2,cy:(height-1)/2,side:Math.max(width,height)};
}
function visible(p,c) {
  check(Number.isFinite(p?.u) && p.u>=0 && p.u<c.width &&
    Number.isFinite(p.v) && p.v>=0 && p.v<c.height, 'Mark a pixel inside the video frame.');
}
function checkFoot(p) {
  check(bounded(p?.x,-200,200) && bounded(p.z,-200,200), 'Use floor coordinates within 200 metres of the origin.');
}

function controls(points,c) {
  check(Array.isArray(points)&&bounded(points.length,4,128), 'Mark four reference corners and up to 124 additional floor points.');
  for (const [i,p] of points.entries()) {
    checkFoot(p);
    visible(p,c);
    for (let j=0;j<i;j++) {
      const q=points[j];
      check(Math.hypot(q.x-p.x,q.z-p.z)>1e-5 && Math.hypot(q.u-p.u,q.v-p.v)>.25,
        'Use distinct floor controls and distinct pixel marks.');
    }
  }
  let minEdgePx=Infinity;
  for (let i=0;i<4;i++) {
    const a=points[i], b=points[(i+1)%4], d=points[(i+3)%4];
    const edge=Math.hypot(b.u-a.u,b.v-a.v), other=Math.hypot(d.u-a.u,d.v-a.v);
    minEdgePx=Math.min(minEdgePx,edge);
    check((b.x-a.x)*(d.z-a.z)-(d.x-a.x)*(b.z-a.z)>1e-6 &&
      (b.u-a.u)*(d.v-a.v)-(d.u-a.u)*(b.v-a.v)>.04*edge*other,
      'Mark the four floor corners clockwise around a convex reference. Avoid grazing angles.');
  }
  check(minEdgePx>=8,'Move closer. Each reference edge needs at least 8 pixels.');
  return minEdgePx;
}

// Eliminate a small, diagonally scaled normal system. Each row holds the
// derivatives followed by the observed minus predicted scalar.
function leastSquares(rows, damping=0) {
  const n=rows[0].length-1;
  const m=Array.from({length:n},()=>new Float64Array(n+1));
  for (const row of rows) {
    for (let i=0;i<n;i++) for (let j=0;j<=n;j++) m[i][j]+=row[i]*row[j];
  }
  const s=m.map((row,i)=>Math.sqrt(row[i]));
  if (!s.every(v=>v>1e-13)) return null;
  for (let i=0;i<n;i++) {
    for (let j=0;j<=n;j++) m[i][j]/=s[i]*(j===n?1:s[j]);
    m[i][i]+=damping;
  }
  for (let i=0;i<n;i++) {
    let pivot=i;
    for (let k=i+1;k<n;k++) if (Math.abs(m[k][i])>Math.abs(m[pivot][i])) pivot=k;
    [m[pivot],m[i]]=[m[i],m[pivot]];
    const p=m[i][i];
    if (Math.abs(p)<1e-11) return null;
    for (let j=i;j<=n;j++) m[i][j]/=p;
    for (let k=0;k<n;k++) if (k!==i) {
      const factor=m[k][i];
      for (let j=i;j<=n;j++) m[k][j]-=factor*m[i][j];
    }
  }
  const result=m.map((row,i)=>row[n]/s[i]);
  return result.every(Number.isFinite)?result:null;
}

// On y=0, (x,z,1) maps to (pixel offset u, pixel offset v, 1) up to
// projective scale. The reference centroid lies in front of the camera,
// so the final homogeneous matrix entry can be normalized to one.
function initialFit(rows,c,focalPx) {
  const h=leastSquares(rows.flatMap(({x,z,u,v}) => [
    [x,z,1,0,0,0,-x*u,-z*u,u],
    [0,0,0,x,z,1,-x*v,-z*v,v],
  ]));
  check(h,'Floor points cannot determine a perspective transform. Spread the controls apart.');
  const [a,b,tu,d,e,tv,g,k]=h;
  if (focalPx==null) {
    // In optical coordinates the two metric columns have equal norms and
    // zero dot product. Solve both constraints for f². Near overhead views
    // produce very little depth variation and do not constrain f reliably.
    const v1=g*g-k*k, v2=2*g*k;
    const f2=(v1*(b*b+e*e-a*a-d*d)-v2*2*(a*b+d*e))/(v1*v1+v2*v2);
    const depths=rows.map(({x,z})=>1+x*g+z*k);
    check(Math.max(...depths)-Math.min(...depths)>.04 && f2>0,lensMessage);
    focalPx=Math.sqrt(f2);
  }
  check(bounded(focalPx,.1*c.side,10*c.side),lensMessage);
  const x=[a/focalPx,d/focalPx,g], z=[b/focalPx,e/focalPx,k];
  const q=2/(norm(x)+norm(z));
  // Orthonormalize both axes symmetrically, avoiding a preferred tile edge.
  const plus=unit(add(unit(x),unit(z))), minus=unit(add(unit(x),scale(unit(z),-1)));
  return {rx:scale(add(plus,minus),Math.SQRT1_2),rz:scale(add(plus,scale(minus,-1)),Math.SQRT1_2),
    t:scale([tu/focalPx,tv/focalPx,1],q),focalPx};
}

function evaluate({rx,rz,t,focalPx:f}, rows, estimate) {
  let cost=0;
  const equations=[], errorsPx=[];
  for (const {x,z,u,v} of rows) {
    const offset=add(scale(rx,x),scale(rz,z));
    const [a,b,depth]=add(t,offset);
    if (!(depth>1e-7)) return {cost:Infinity};
    const k=f/depth, pu=a*k, pv=b*k, du=u-pu, dv=v-pv;
    cost+=du*du+dv*dv;
    errorsPx.push(Math.hypot(du,dv));
    // Left rotation of each offset about the reference centroid, then
    // translation. Fit log(f) only when the lens was not supplied.
    for (const [gradient,p,error] of [[[k,0,-pu/depth],pu,du],[[0,k,-pv/depth],pv,dv]]) {
      const row=[...cross(offset,gradient),...gradient];
      if (estimate) row.push(p);
      equations.push([...row,error]);
    }
  }
  return {cost,equations,errorsPx};
}

function refine(seed,rows,c,estimate) {
  let pose=seed, fit=evaluate(seed,rows,estimate), damping=.001;
  for (let i=0;i<32 && fit.equations && fit.cost>1e-20;i++) {
    const delta=leastSquares(fit.equations,damping);
    if (!delta||norm(delta)<1e-12) break;
    const omega=delta.slice(0,3), theta=norm(omega), axis=scale(omega,1/(theta||1));
    const co=Math.cos(theta), sn=Math.sin(theta);
    const rotate=v=>add(add(scale(v,co),scale(cross(axis,v),sn)),scale(axis,(1-co)*dot(axis,v)));
    const next={rx:rotate(pose.rx),rz:rotate(pose.rz),t:add(pose.t,delta.slice(3,6)),
      focalPx:pose.focalPx*Math.exp(estimate?delta[6]:0)};
    const trial=bounded(next.focalPx,.1*c.side,10*c.side)?evaluate(next,rows,estimate):null;
    if (trial && trial.cost<fit.cost) {
      pose=next;
      fit=trial;
      damping=Math.max(1e-12,damping/3);
    } else damping*=10;
  }
  const ry=cross(pose.rz,pose.rx);
  return {...pose,ry,errorsPx:fit.errorsPx,rmsePx:Math.sqrt(fit.cost/rows.length)};
}

/** First four controls are the clockwise reference corners. Extra floor
 * controls participate in the same fit. Keep check distances separate. */
export function solvePhonePose({width,height,focalPx,points}={}) {
  const c=camera(width,height), minEdgePx=controls(points,c), estimate=focalPx==null;
  const mx=points.reduce((s,p)=>s+p.x,0)/points.length;
  const mz=points.reduce((s,p)=>s+p.z,0)/points.length;
  const size=Math.sqrt(points.reduce((s,p)=>s+(p.x-mx)**2+(p.z-mz)**2,0)/points.length);
  const rows=points.map(p=>({x:(p.x-mx)/size,z:(p.z-mz)/size,u:p.u-c.cx,v:p.v-c.cy}));
  const seed=initialFit(rows,c,focalPx);

  // Small planar references can admit two plausible orientations. Reflect
  // the in-plane axes through the plane perpendicular to the mean ray and
  // refine both branches. Preserve a near tie in the evidence.
  const ray=unit(seed.t);
  const flip=a=>add(a,scale(ray,-2*dot(ray,a)));
  const candidates=[seed,{...seed,rx:flip(seed.rx),rz:flip(seed.rz)}]
    .map(p=>refine(p,rows,c,estimate))
    .filter(p=>Number.isFinite(p.rmsePx)&&-size*dot(p.t,p.ry)>.01)
    .sort((a,b)=>a.rmsePx-b.rmsePx);
  const [best,second]=candidates;
  check(best,'No above-floor camera fits the marks. Check the corner order and dimensions.');
  const {rx,ry,rz,t,errorsPx,rmsePx}=best;
  const maxErrorPx=Math.max(...errorsPx);
  check(rmsePx<=Math.min(8,Math.max(2,minEdgePx*.06)) && maxErrorPx<=Math.min(16,Math.max(4,minEdgePx*.12)),
    'Large reprojection error. Recheck lens, corner marks and control dimensions.');
  if (estimate) {
    const depths=rows.map(({x,z})=>1+(rx[2]*x+rz[2]*z)/t[2]);
    check(Math.max(...depths)-Math.min(...depths)>.04 && Math.hypot(rx[2],rz[2])>.15 &&
      bounded(best.focalPx,.101*c.side,9.99*c.side),lensMessage);
  }
  const separation=second && second.rmsePx-rmsePx<=.5
    ? Math.atan2(norm(cross(ry,second.ry)),dot(ry,second.ry))*180/Math.PI : 0;
  const cameraToWorld=[...rx,mx-size*dot(rx,t), ...ry,-size*dot(ry,t), ...rz,mz-size*dot(rz,t), 0,0,0,1];
  validateSiteCameraPose(cameraToWorld);
  return {width,height,focalPx:best.focalPx,focalSource:estimate?'estimated':'supplied',
    cameraToWorld,cameraHeightM:cameraToWorld[7],minEdgePx,errorsPx,rmsePx,maxErrorPx,
    ambiguityDeg:separation<.0001?0:separation};
}

function checkedPose(pose) {
  const c=camera(pose?.width,pose?.height);
  const {focalPx:f,cameraToWorld:m}=pose;
  check(bounded(f,.1*c.side,10*c.side),lensMessage);
  validateSiteCameraPose(m);
  check(m[7]>.01,'Use a camera positioned above the floor.');
  return {...c,f,m};
}

function optical({m},p) {
  checkFoot(p);
  const {x,y=0,z}=p;
  check(bounded(y,-200,200),'Use a finite height within 200 metres of the floor.');
  const delta=[x-m[3],y-m[7],z-m[11]];
  const q=[0,1,2].map(i=>delta[0]*m[i]+delta[1]*m[i+4]+delta[2]*m[i+8]);
  check(q[2]>1e-6,'The point must be in front of the camera.');
  return q;
}

/** Off-image projections are retained so the drawing code can clip edges. */
export function projectPhonePoint(pose, point) {
  const c=checkedPose(pose);
  const [x,y,z]=optical(c,point);
  return {u:c.cx+c.f*x/z,v:c.cy+c.f*y/z};
}

export function phoneFloorPoint(pose, pixel) {
  const c=checkedPose(pose), m=c.m;
  visible(pixel,c);
  const dx=(pixel.u-c.cx)/c.f, dy=(pixel.v-c.cy)/c.f;
  const [a,b,d]=[0,4,8].map(i=>m[i]*dx+m[i+1]*dy+m[i+2]);
  check(b<-.01*Math.hypot(a,b,d),'Mark the floor farther below the horizon.');
  const t=-m[7]/b;
  const point={x:m[3]+t*a,z:m[11]+t*d};
  checkFoot(point);
  return point;
}

/** Fit the nearest pixel on the projected vertical through the supplied
 * foot. Solving the perspective denominator recovers height in metres.
 * errorPx is the perpendicular miss of the top mark from that vertical. */
export function phoneHeight(pose, foot, top) {
  const c=checkedPose(pose), m=c.m;
  visible(top,c);
  const [x,y,z]=optical(c,{x:foot?.x,z:foot?.z});
  const a=m[4]-m[6]*x/z, b=m[5]-m[6]*y/z;
  const du=top.u-c.cx-c.f*x/z, dv=top.v-c.cy-c.f*y/z;
  check(Math.hypot(a,b)>.01,'Choose a vertical away from the camera axis above the foot.');
  const ratio=(du*a+dv*b)/(c.f*(a*a+b*b));
  const heightM=ratio*z/(1-ratio*m[6]);
  check(bounded(heightM,.001,200)&&z+m[6]*heightM>1e-6,
    'Mark a visible top above the same floor point.');
  return {heightM,errorPx:Math.abs(du*b-dv*a)/Math.hypot(a,b)};
}
