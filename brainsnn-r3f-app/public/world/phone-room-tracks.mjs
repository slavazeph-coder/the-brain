// Local pixel suggestions only. A repeatable match does not identify a tile,
// establish scale, certify a feature, or imply that the camera model is right.
const check = (condition, message) => { if (!condition) throw Error(message); };
const inRange = (n, min, max) => Number.isFinite(n) && n >= min && n <= max;
const RADIUS = 9;
const MAX_POINTS = 196;
const MIN_CORRELATION = .82;

function raster(image) {
  const {width:w, height:h, rgba} = image ?? {};
  check(Number.isInteger(w) && Number.isInteger(h) && inRange(w, 24, 1920) && inRange(h, 24, 1920)
    && w * h <= 2073600 && (rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray)
    && rgba.length === w*h*4, 'Use a camera frame with RGBA bytes, at most 1920 pixels per side and 2,073,600 pixels total.');
  const gray = new Int16Array(w*h);
  for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
    gray[i] = rgba[j+3] < 224 ? -1 : (77*rgba[j]+150*rgba[j+1]+29*rgba[j+2]+128) >> 8;
  }
  return {w, h, gray};
}
function pointIn({w,h}, point) {
  check(inRange(point?.u,0,w-1) && inRange(point?.v,0,h-1), 'Mark a finite pixel inside the image.');
}

// Fit an intersection of gradient normals. Weak corners and single edges
// have a small second eigenvalue, even if their brightness contrast is high.
function structure({gray, w}, x, y, radius) {
  let xx=0, xy=0, yy=0, bx=0, by=0;
  for (let j=-radius; j<=radius; j++) for (let i=-radius; i<=radius; i++) {
    const k=(y+j)*w+x+i;
    if (gray[k]<0 || gray[k-1]<0 || gray[k+1]<0 || gray[k-w]<0 || gray[k+w]<0) return null;
    const dx=(gray[k+1]-gray[k-1])/2, dy=(gray[k+w]-gray[k-w])/2;
    const b=i*dx+j*dy;
    xx+=dx*dx; xy+=dx*dy; yy+=dy*dy;
    bx+=dx*b; by+=dy*b;
  }
  const small=(xx+yy-Math.hypot(xx-yy,2*xy))/2;
  if (small < Math.max(16*(radius*2+1)**2,.025*(xx+yy))) return null;
  const det=xx*yy-xy*xy;
  return {u:x+(yy*bx-xy*by)/det, v:y+(xx*by-xy*bx)/det, small};
}
function snap(image, {u,v}, radius) {
  const {w,h}=image;
  let best=0, answer={u,v};
  for (let y=Math.max(4, Math.ceil(v-radius)); y<=Math.min(h-5, Math.floor(v+radius)); y++) {
    for (let x=Math.max(4, Math.ceil(u-radius)); x<=Math.min(w-5, Math.floor(u+radius)); x++) {
      const hit=structure(image, x, y, 3);
      if (!hit || Math.hypot(hit.u-x,hit.v-y)>3) continue;
      const d=Math.hypot(hit.u-u,hit.v-v);
      if (d>radius) continue;
      const score=hit.small/(1+3*(d/radius)**2);
      if (score>best) {best=score; answer={u:hit.u, v:hit.v};}
    }
  }
  return answer;
}
export function snapPhonePoint(image, point, radius=8) {
  const source=raster(image);
  pointIn(source,point);
  check(Number.isInteger(radius) && inRange(radius,1,24), 'Use a snap radius of 1 to 24 pixels.');
  return snap(source,point,radius);
}

// A sparse grid scores all integer shifts. Retest distinct maxima at full
// resolution to catch repeated grout lines, checkerboards and similar tiles.
function descriptor({w,gray}, x, y, step) {
  const n=(2*RADIUS/step+1)**2, offsets=new Int32Array(n), values=new Float64Array(n);
  let sum=0, square=0, index=0;
  for (let j=-RADIUS; j<=RADIUS; j+=step) for (let i=-RADIUS; i<=RADIUS; i+=step) {
    const offset=j*w+i, a=gray[y*w+x+offset];
    if (a<0) return null;
    sum+=a; square+=a*a;
    offsets[index]=offset; values[index++]=a;
  }
  const norm=Math.sqrt(square-sum*sum/n);
  if (!(norm>=8*Math.sqrt(n))) return null;
  for (let i=0; i<n; i++) values[i]=(values[i]-sum/n)/norm;
  return {offsets, values, n};
}
function correlate(buffer, base, {offsets,values,n}) {
  let sum=0, square=0, dot=0;
  for (let i=0; i<n; i++) {
    const a=buffer[base+offsets[i]];
    if (a<0) return -1;
    sum+=a; square+=a*a; dot+=a*values[i];
  }
  const energy=square-sum*sum/n;
  return energy<64*n ? -1 : Math.min(1,dot/Math.sqrt(energy));
}
function maximumOffset(left, middle, right) {
  const curvature=2*middle-left-right;
  if (left>middle || right>middle || curvature < .004) return NaN;
  return middle>.999999 ? 0 : .5*(right-left)/curvature;
}
function locate(from, to, x, y, range) {
  const {w,h,gray}=to;
  const pad=RADIUS+1;
  if (x<pad || y<pad || x>=w-pad || y>=h-pad) return {reason:'border'};
  const coarse=descriptor(from,x,y,3), fine=descriptor(from,x,y,1);
  if (!coarse || !fine || !structure(from,x,y,6)) return {reason:'weak-feature'};
  const x0=Math.max(pad,x-range), x1=Math.min(w-pad-1,x+range);
  const y0=Math.max(pad,y-range), y1=Math.min(h-pad-1,y+range);
  const stride=x1-x0+1;
  const scores=new Float32Array(stride*(y1-y0+1));
  let peak=-1, u=x, v=y;
  for (let j=y0; j<=y1; j++) for (let i=x0; i<=x1; i++) {
    const s=correlate(gray,j*w+i,coarse);
    scores[(j-y0)*stride+i-x0]=s;
    if (s>peak || (s===peak && (i-x)**2+(j-y)**2<(u-x)**2+(v-y)**2)) {peak=s; u=i; v=j;}
  }
  if (peak<.62) return {reason:'poor-match'};
  let score=-1, a=u, b=v;
  for (let j=Math.max(y0,v-2); j<=Math.min(y1,v+2); j++) {
    for (let i=Math.max(x0,u-2); i<=Math.min(x1,u+2); i++) {
      const s=correlate(gray,j*w+i,fine);
      if (s>score) {score=s; a=i; b=j;}
    }
  }
  if (score<MIN_CORRELATION || !structure(to,a,b,6)) return {reason:'poor-match'};
  if (a===x0 || a===x1 || b===y0 || b===y1) return {reason:'search-limit'};
  let rivals=0;
  for (let j=y0; j<=y1; j++) for (let i=x0; i<=x1; i++) {
    if ((i-a)**2+(j-b)**2<25 || scores[(j-y0)*stride+i-x0]<peak-.17) continue;
    if (++rivals>200 || correlate(gray,j*w+i,fine)>score-.05) return {reason:'repeated-feature'};
  }
  const at=b*w+a;
  const du=maximumOffset(correlate(gray,at-1,fine),score,correlate(gray,at+1,fine));
  const dv=maximumOffset(correlate(gray,at-w,fine),score,correlate(gray,at+w,fine));
  if (!Number.isFinite(du+dv)) return {reason:'uncertain-peak'};
  return {u:a+du,v:b+dv,score};
}

/** Points are pixel-centre coordinates, U right, V down. A failed match
 * preserves its input coordinates, never a guessed replacement. score is
 * the lesser of the two normalized correlations, not a probability. */
export function trackPhonePoints(from, to, points) {
  check(Array.isArray(points) && points.length<=MAX_POINTS,'Track up to 196 marked points per call.');
  const source=raster(from), target=raster(to);
  check(source.w===target.w && source.h===target.h,'Camera frame dimensions must agree.');
  const range=Math.max(16,Math.min(80,Math.round(Math.max(source.w,source.h)*.11)));
  return Array.from(points, point=>{
    pointIn(source,point);
    const {u,v}=point, x=Math.round(u), y=Math.round(v);
    const failed=(reason,errorPx=null)=>({u,v,score:0,ok:false,reason,errorPx});
    const forward=locate(source,target,x,y,range);
    if (forward.reason) return failed(forward.reason);
    const a=Math.round(forward.u), b=Math.round(forward.v);
    const back=locate(target,source,a,b,range);
    if (back.reason) return failed(back.reason);
    const errorPx=Math.hypot(back.u+forward.u-a-x,back.v+forward.v-b-y);
    if (errorPx>1.1) return failed('inconsistent-return',errorPx);
    return {u:u+forward.u-x, v:v+forward.v-y, score:Math.min(back.score,forward.score),
      ok:true, reason:null, errorPx};
  });
}

// Otsu's between-class variance supplies a single, deterministic threshold.
// Tied thresholds on a clean two-colour tile have the same partition.
function threshold(gray) {
  const count=new Uint32Array(256);
  let n=0, sum=0;
  for (const a of gray) if (a>=0) {count[a]++; n++; sum+=a;}
  let lo=0, total=0, best=0, level=-1;
  for (let i=0; i<255; i++) {
    lo+=count[i]; total+=count[i]*i;
    if (!lo || lo===n) continue;
    const separation=(sum*lo-total*n)**2/(lo*(n-lo));
    if (separation>best) {best=separation; level=i;}
  }
  return level;
}

function candidate(image, queue, size, bright) {
  const {w,gray}=image;
  function farthest(origin, metric) {
    let best=0, point=null;
    for (let i=0; i<size; i++) {
      const u=queue[i]%w, v=Math.floor(queue[i]/w);
      const s=metric(u-origin.u,v-origin.v);
      if (s>best) {point={u,v}; best=s;}
    }
    return point;
  }
  const squared=(u,v)=>u*u+v*v;
  const a=farthest({u:queue[0]%w,v:Math.floor(queue[0]/w)},squared);
  const c=farthest(a,squared);
  const cross=(u,v)=>(c.u-a.u)*v-(c.v-a.v)*u;
  const b=farthest(a,(u,v)=>-cross(u,v)), d=farthest(a,cross);
  if (!b || !d) return null;
  const vertices=[a,b,c,d].map(p=>snap(image,p,4));
  let area=0, min=Infinity, max=0, first=0;
  for (let i=0; i<4; i++) {
    const p=vertices[i], q=vertices[(i+1)%4], r=vertices[(i+2)%4];
    const dx=q.u-p.u, dy=q.v-p.v, length=Math.hypot(dx,dy);
    area+=p.u*q.v-q.u*p.v;
    min=Math.min(min,length); max=Math.max(max,length);
    if (p.u+p.v<vertices[first].u+vertices[first].v) first=i;
    if (length<20 || dx*(r.v-q.v)-dy*(r.u-q.u)<.26*length*Math.hypot(r.u-q.u,r.v-q.v)) return null;
    // Check contrast along all four edges, excluding uncertain endpoints.
    let support=0;
    for (let j=1; j<=12; j++) {
      const u=p.u+dx*j/13, v=p.v+dy*j/13;
      const sample=k=>gray[Math.round(v+k*dx/length)*w+Math.round(u-k*dy/length)];
      const inner=sample(2), outer=sample(-2);
      if (inner>=0 && outer>=0 && (inner-outer)*(bright?1:-1)>=24) support++;
    }
    if (support<10) return null;
  }
  if (min<max*.22 || Math.abs(area/2-size)>size*.09) return null;
  return [...vertices.slice(first),...vertices.slice(0,first)];
}

/** Return four clockwise tap suggestions for an isolated, high-contrast
 * quadrilateral. The user still has to confirm that this is a real floor
 * reference. Several qualifying shapes are intentionally ambiguous. */
export function detectPhoneTile(image) {
  const source=raster(image), {w,h,gray}=source;
  const split=threshold(gray);
  if (split<0) return [];
  const total=w*h, seen=new Uint8Array(total), queue=new Int32Array(total);
  let accepted=null;
  for (let i=0; i<total; i++) {
    if (seen[i] || gray[i]<0) continue;
    const bright=gray[i]>split;
    let read=0, size=1, interior=true;
    seen[i]=1; queue[0]=i;
    const visit=k=>{
      if (!seen[k] && gray[k]>=0 && (gray[k]>split)===bright) {
        seen[k]=1; queue[size++]=k;
      }
    };
    while (read<size) {
      const k=queue[read++], x=k%w, y=Math.floor(k/w);
      if (x<8 || x>=w-8 || y<8 || y>=h-8) interior=false;
      if (x>0) visit(k-1);
      if (x<w-1) visit(k+1);
      if (y>0) visit(k-w);
      if (y<h-1) visit(k+w);
    }
    if (!interior || size<Math.max(400,.002*total) || size>.75*total) continue;
    const proposed=candidate(source,queue,size,bright);
    if (!proposed) continue;
    if (accepted) return [];
    accepted=proposed;
  }
  return accepted || [];
}
