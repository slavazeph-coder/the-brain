// Short-lived tracking of four visible, manually registered features. Search
// around the last observation, always using the original template. Each new
// match must independently find its way back to the previous image.
const RADIUS = 10;
const MARGIN = RADIUS + 2;
const MIN_SCORE = .84;

function validFrame(frame) {
  const {width, height, data} = frame ?? {};
  return Number.isInteger(width) && Number.isInteger(height) && width >= 48 && height >= 48 &&
    width <= 8192 && height <= 8192 && width*height <= 4194304 &&
    (data instanceof Uint8ClampedArray || data instanceof Uint8Array) && data.length === width*height*4;
}

function validQuad(points, w, h) {
  if (!Array.isArray(points) || points.length !== 4) return false;
  for (let i = 0; i < 4; i++) {
    const p = points[i];
    if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1]) ||
      p[0] < MARGIN || p[1] < MARGIN || p[0] >= w-MARGIN || p[1] >= h-MARGIN) return false;
  }
  const edges = points.map(([x,y],i) => [points[(i+1)%4][0]-x,points[(i+1)%4][1]-y]);
  return edges.every(([x,y],i) => {
    const [u,v] = edges[(i+1)%4];
    return Math.hypot(x,y) >= 24 && x*v-y*u > .2*Math.hypot(x,y)*Math.hypot(u,v);
  });
}

// Retain local grayscale crops only. Each crop includes a one-pixel halo
// for the smoothing filter. Keep out-of-image pixels out of every comparison.
function crop({width,height,data}, cx, cy, range) {
  const left = Math.max(0, cx-range-MARGIN), top = Math.max(0, cy-range-MARGIN);
  const w = Math.min(width,cx+range+MARGIN+1)-left, h = Math.min(height,cy+range+MARGIN+1)-top;
  const gray = new Uint8Array(w*h), blur = new Uint8Array(w*h);
  for (let y=0; y<h; y++) {
    let p = 4*((top+y)*width+left);
    for (let x=0; x<w; x++, p+=4) {
      gray[y*w+x] = data[p+3] < 192 ? 255 : (77*data[p]+150*data[p+1]+29*data[p+2]) >> 8;
    }
  }
  for (let y=1; y<h-1; y++) for (let i=y*w+1; i<(y+1)*w-1; i++) {
    blur[i] = (4*gray[i] + 2*(gray[i-1]+gray[i+1]+gray[i-w]+gray[i+w]) +
      gray[i-w-1]+gray[i-w+1]+gray[i+w-1]+gray[i+w+1]+8) >> 4;
  }
  return {blur,w,h,left,top,x:cx-left,y:cy-top};
}

// Both gradient directions need energy. A straight edge can slide along
// itself with an excellent correlation score yet no observable position.
function distinct({blur,w,x,y}) {
  let xx=0, xy=0, yy=0;
  for (let j=-8; j<=8; j++) for (let i=-8; i<=8; i++) {
    const k = (j+y)*w+x+i;
    const dx = (blur[k+1]-blur[k-1])/2, dy = (blur[k+w]-blur[k-w])/2;
    xx += dx*dx;
    xy += dx*dy;
    yy += dy*dy;
  }
  const small = (xx+yy-Math.hypot(xx-yy,2*xy))/2;
  return small >= Math.max(16*17*17,.045*(xx+yy));
}

// Unit-length, zero-mean templates tolerate a change of exposure.
function template({blur,w,x,y}, step) {
  const radius = Math.floor(RADIUS/step)*step;
  const values = new Float64Array((2*radius/step+1)**2);
  let sum=0, square=0, index=0;
  for (let j=-radius; j<=radius; j+=step) for (let i=-radius; i<=radius; i+=step) {
    const value = blur[(j+y)*w+x+i];
    values[index++] = value;
    sum += value;
    square += value*value;
  }
  const mean = sum/index, norm = Math.sqrt(square-sum*mean);
  if (!(norm >= 12*Math.sqrt(index))) return null;
  for (let i=0; i<index; i++) values[i] = (values[i]-mean)/norm;
  return {values,step,radius};
}

function score({blur,w}, x, y, {step,radius,values}) {
  let sum=0, square=0, dot=0, index=0;
  for (let j=-radius; j<=radius; j+=step) {
    let k = (j+y)*w+x-radius;
    for (let i=-radius; i<=radius; i+=step, k+=step) {
      const value = blur[k];
      sum += value;
      square += value*value;
      dot += value*values[index++];
    }
  }
  const energy = square - sum*sum/index;
  return energy >= 12*12*index ? Math.min(1,dot/Math.sqrt(energy)) : -1;
}

function describe(tile) {
  const coarse = template(tile,3), fine = template(tile,1);
  return coarse && fine && distinct(tile) ? {coarse,fine} : null;
}

function locate(tile, pattern, range) {
  const {x,y,w,h} = tile;
  // Search every integer offset with a sparse 7x7 template. Skipping odd
  // offsets can hide equally plausible matches on repeating mullions.
  const peaks = [];
  let top = -1, sx, sy;
  for (let j=y-range; j<=y+range; j++) {
    if (j < MARGIN || j >= h-MARGIN) continue;
    for (let i=x-range; i<=x+range; i++) {
      if (i < MARGIN || i >= w-MARGIN) continue;
      const s = score(tile,i,j,pattern.coarse);
      if (s > top) { top=s; sx=i; sy=j; }
      if (s > .5) peaks.push([i,j,s]);
    }
  }
  if (top < .6) return null;
  let best=-1, bx, by;
  for (let j=sy-2; j<=sy+2; j++) for (let i=sx-2; i<=sx+2; i++) {
    if (i < MARGIN || i >= w-MARGIN || j < MARGIN || j >= h-MARGIN) continue;
    const s = score(tile,i,j,pattern.fine);
    if (s > best) { best=s; bx=i; by=j; }
  }
  if (best < MIN_SCORE || Math.hypot(bx-x,by-y) >= range) return null;
  // Reject plausible rivals at full resolution with a fixed work budget.
  let rivals = 0;
  for (const [px,py,s] of peaks) {
    if (s < top-.15 || (px-bx)**2+(py-by)**2 < 25) continue;
    if (++rivals > 240 || score(tile,px,py,pattern.fine) >= best-.055) return null;
  }
  // Subpixel peak of the local correlation parabola. A flat peak or a
  // higher neighbour means this is not a distinct interior maximum.
  function offset(dx,dy) {
    const a = score(tile,bx-dx,by-dy,pattern.fine);
    const b = score(tile,bx+dx,by+dy,pattern.fine);
    if (a > best || b > best || 2*best-a-b < .006) return NaN;
    return best > .99999 ? 0 : .5*(b-a)/(2*best-a-b);
  }
  const u = offset(1,0), v = offset(0,1);
  if (!Number.isFinite(u+v)) return null;
  return {cx:bx+tile.left,cy:by+tile.top,u,v,score:best};
}

// A local similarity is only a motion gate. Never substitute fitted corners
// for observations. The caller solves the actual perspective pose separately.
function consistent(from, to, initial) {
  const centre = points => [0,1].map(i => points.reduce((sum,p) => sum+p[i],0)/4);
  const [x,y] = centre(from), [u,v] = centre(to);
  let dot=0, cross=0, energy=0;
  for (let i=0; i<4; i++) {
    const dx = from[i][0]-x, dy = from[i][1]-y, du = to[i][0]-u, dv = to[i][1]-v;
    dot += dx*du+dy*dv;
    cross += dx*dv-dy*du;
    energy += dx*dx+dy*dy;
  }
  const a = dot/energy, b = cross/energy;
  if (Math.abs(Math.hypot(a,b)-1) > (initial ? .22 : .085) ||
      Math.abs(Math.atan2(b,a)) > (initial ? .25 : .12)) return false;
  const limit = initial ? Math.min(14, 3+.025*Math.sqrt(energy)) : Math.min(4,1.5+.006*Math.sqrt(energy));
  return from.every(([px,py],i) => Math.hypot(
    a*(px-x)-b*(py-y)+u-to[i][0], b*(px-x)+a*(py-y)+v-to[i][1]) <= limit);
}

/** Start from the tapped TL, TR, BR, BL on a frozen raw camera image.
 * The first missed match retires this tracker permanently. */
export function createTracker(imageData, corners) {
  if (!validFrame(imageData)) throw Error('Use an unmodified camera frame up to 4 megapixels.');
  const {width,height} = imageData;
  if (!validQuad(corners,width,height)) throw Error('Mark four corners clockwise, at least 24 pixels apart and 12 pixels inside the image.');
  const range = 2*Math.max(5,Math.min(18,Math.round(Math.min(width,height)*.03)));
  const start = corners.map(([x,y]) => [x,y]);
  let points = start, previous = start.map(([x,y]) => crop(imageData,Math.floor(x),Math.floor(y),range));
  const patterns = previous.map((tile,i) => {
    const pattern = describe(tile);
    if (!pattern) throw Error('Choose four high-contrast corners. Avoid flat areas and straight edges.');
    if (!locate(tile,pattern,range) || previous.slice(0,i).some(t => score(t,t.x,t.y,pattern.fine) > .95)) {
      throw Error('Choose distinct corners without repeated patterns.');
    }
    return pattern;
  });
  function track(frame) {
    if (!validFrame(frame) || frame.width !== width || frame.height !== height) return null;
    const next = [], observed = [];
    let confidence = 1;
    for (let i=0; i<4; i++) {
      const old = previous[i];
      const area = crop(frame,old.x+old.left,old.y+old.top,range);
      const match = locate(area,patterns[i],range);
      if (!match) return null;
      const tile = crop(frame,match.cx,match.cy,range);
      const pattern = describe(tile);
      const back = pattern && locate(old,pattern,range);
      if (!back || Math.hypot(back.cx+back.u-old.x-old.left,back.cy+back.v-old.y-old.top) > 1.25) return null;
      confidence = Math.min(confidence,match.score,back.score);
      next.push(tile);
      const [x,y] = start[i];
      observed.push([match.cx+match.u+x-Math.floor(x),match.cy+match.v+y-Math.floor(y)]);
    }
    if (!validQuad(observed,width,height) || !consistent(points,observed,false) || !consistent(start,observed,true)) return null;
    previous = next;
    points = observed;
    return {corners:observed.map(p=>p.slice()), confidence};
  }
  return frame => {
    if (!previous) return null;
    const hit = track(frame);
    if (!hit) previous = null;
    return hit;
  };
}
