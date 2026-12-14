// Single-site optical target. Each rotation or reflection differs by at least
// 18 payload cells. Match the whole code rather than correcting uncertain bits.
const code = [
  '11111111', '11000101', '11001111', '11110001',
  '10110011', '10110111', '10011001', '11111111',
];
export function markerGrid() {
  return code.map(row => Array.from(row, Number));
}

/** The black square, excluding its white surround, defines the physical size. */
export function markerSVG(sizeMm = 160) {
  if (!Number.isFinite(sizeMm) || sizeMm < 60 || sizeMm > 170) {
    throw RangeError('Choose a target from 60 to 170 mm for A4 paper.');
  }
  const cells = markerGrid().flatMap((row, y) =>
    row.map((ink, x) => ink ? `M${x} ${y}h1v1h-1z` : '')).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="210mm" height="297mm" viewBox="0 0 210 297">
  <title>BrainSNN field target · ${sizeMm} mm</title>
  <rect width="210" height="297" fill="white"/>
  <g text-anchor="middle" font-family="Arial, sans-serif" fill="black">
    <text x="105" y="19" font-size="6" font-weight="bold">BrainSNN · Field target</text>
    <text x="105" y="29" font-size="4">Black square · ${sizeMm} mm per side</text>
    <path d="M105 38l-4 5h8z"/>
    <text x="105" y="49" font-size="3.5">TOP</text>
    <path fill-rule="nonzero" transform="translate(${105-sizeMm/2} ${148.5-sizeMm/2}) scale(${sizeMm/8})" d="${cells}"/>
    <text x="105" y="255" font-size="4">Print A4 at 100%. Measure the black square’s width and height.</text>
    <text x="105" y="263" font-size="4">Mount flat and upright. Leave the white margin clear.</text>
    <text x="105" y="277" font-size="3.5">Use one target in view. Verify alignment independently.</text>
  </g>
</svg>`;
}

// Threshold against neighbouring tiles so a shadow on part of the sheet
// need not darken the whole frame. The uniform black interior is optional.
function segment({data, width: w, height: h}) {
  const gray = new Uint8Array(w*h);
  const mask = new Uint8Array(w*h);
  const cols = Math.ceil(w/8), rows = Math.ceil(h/8);
  const low = new Uint8Array(cols*rows).fill(255), high = new Uint8Array(cols*rows);
  for (let y = 0, i = 0; y < h; y++) {
    const row = (y>>3)*cols;
    for (let x = 0; x < w; x++, i++) {
      const tile = row + (x>>3), p = i*4;
      const luma = (77*data[p] + 150*data[p+1] + 29*data[p+2]) >> 8;
      const value = data[p+3] < 192 ? 255 : luma;
      gray[i] = value;
      if (value < low[tile]) low[tile] = value;
      if (value > high[tile]) high[tile] = value;
    }
  }
  for (let by = 0; by < rows; by++) for (let bx = 0; bx < cols; bx++) {
    let min = 255, max = 0;
    for (let y = Math.max(0,by-1); y <= Math.min(rows-1,by+1); y++) {
      for (let x = Math.max(0,bx-1); x <= Math.min(cols-1,bx+1); x++) {
        min = Math.min(min, low[y*cols+x]);
        max = Math.max(max, high[y*cols+x]);
      }
    }
    if (max-min < 32) continue;
    const split = (max+min)/2;
    for (let y = 8*by; y < Math.min(8*by+8,h); y++) {
      for (let x = 8*bx; x < Math.min(8*bx+8,w); x++) {
        if (gray[y*w+x] < split) mask[y*w+x] = 1;
      }
    }
  }
  return {gray, mask};
}

const cross = (a,b,c) => (b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0]);
const distance = (a,b) => Math.hypot(a[0]-b[0], a[1]-b[1]);

// For each diagonal find the farthest vertex on each side.
// The two support points advance monotonically on a convex polygon.
function widestQuad(hull) {
  const n = hull.length;
  let result, best = -Infinity;
  for (let a = 0; a < n-3; a++) {
    let b = a+1, d = a+3;
    for (let c = a+2; c < n-1; c++) {
      const area = i => cross(hull[a],hull[i],hull[c]);
      d = Math.max(d,c+1);
      while (b+1 < c && area(b+1) >= area(b)) b++;
      while (d+1 < n && area(d+1) <= area(d)) d++;
      const total = area(b)-area(d);
      if (total > best) {
        result = [hull[a], hull[b], hull[c], hull[d]];
        best = total;
      }
    }
  }
  return result;
}

// Row extrema suffice for the convex hull. Find the largest inscribed
// quadrilateral, then fit its edges against the original grayscale image.
function quadrilateral(queue, count, width, top, bottom) {
  const left = new Int32Array(bottom-top+1).fill(width), right = new Int32Array(left.length);
  for (let i = 0; i < count; i++) {
    const index = queue[i], x = index%width, row = Math.floor(index/width)-top;
    left[row] = Math.min(left[row], x);
    right[row] = Math.max(right[row], x);
  }
  function chain(forward) {
    const hull = [];
    function add(x,y) {
      const p = [x+.5, y+.5];
      while (hull.length > 1 && cross(hull.at(-2), hull.at(-1), p) <= 0) hull.pop();
      hull.push(p);
    }
    for (let j = 0; j < left.length; j++) {
      const i = forward ? j : left.length-1-j;
      add(forward ? left[i] : right[i], top+i);
      if (left[i] !== right[i]) add(forward ? right[i] : left[i], top+i);
    }
    hull.pop();
    return hull;
  }
  const outline = chain(true).concat(chain(false));
  if (outline.length > 96 || outline.length < 4) return null;
  const hull = widestQuad(outline);
  const sides = hull.map((p,i) => distance(p,hull.at(i-1)));
  const min = Math.min(...sides);
  if (min < 31 || Math.max(...sides) > 3.5*min) return null;
  for (let i = 0; i < 4; i++) {
    const j = (i+1)%4;
    if (cross(hull.at(i-1), hull[i], hull[j]) < .4*sides[i]*sides[j]) return null;
  }
  return hull;
}

function refine(hull, sample) {
  const lines = [];
  const radius = Math.min(9, .047*Math.min(...hull.map((p,i) => distance(p,hull.at(i-1)))));
  for (let i = 0; i < 4; i++) {
    const [x,y] = hull[i], [u,v] = hull[(i+1)%4];
    const len = Math.hypot(u-x,v-y), dx = (u-x)/len, dy = (v-y)/len;
    // Clockwise on screen. The right side of each edge is the black ring.
    const points = [];
    for (let j = 0; j < 24; j++) {
      const t = len*(j-11.5)/30;
      const px = (x+u)/2 + t*dx, py = (y+v)/2 + t*dy;
      const alongNormal = s => sample(px-s*dy,py+s*dx);
      const outer = alongNormal(-radius), inner = alongNormal(radius);
      if (!(outer-inner >= 32)) continue;
      const mid = (outer+inner)/2;
      let a = -radius, b = radius;
      for (let step = 0; step < 8; step++) {
        const s = (a+b)/2;
        if (alongNormal(s) > mid) a = s;
        else b = s;
      }
      points.push([t,(a+b)/2]);
    }
    if (points.length < 20) return null;
    const mean = k => points.reduce((sum,p) => sum+p[k],0)/points.length;
    const mt = mean(0), ms = mean(1);
    const slope = points.reduce((sum,[t,s]) => sum+(t-mt)*(s-ms),0) /
      points.reduce((sum,[t]) => sum+(t-mt)**2,0);
    const intercept = ms-slope*mt;
    const error = Math.sqrt(points.reduce((sum,[t,s]) => sum+(s-intercept-t*slope)**2,0)/points.length);
    if (error > .75) return null;
    const a = -dy-slope*dx, b = dx-slope*dy;
    lines.push([a,b,a*(x+u)/2+b*(y+v)/2+intercept]);
  }
  const corners = lines.map(([a,b,c],i) => {
    const [d,e,f] = lines.at(i-1), det = a*e-d*b;
    return [(c*e-b*f)/det, (a*f-c*d)/det];
  });
  return corners.every((p,i) => distance(p,hull[i]) < 2*radius) ? corners : null;
}

// Project the centre of each target cell through a unit-square homography.
function decode(corners, sample) {
  const [[x,y],[a,b],[c,d],[e,f]] = corners;
  const k = x-a+c-e, l = y-b+d-f, det = (a-c)*(f-d)-(e-c)*(b-d);
  const g = (k*(f-d)-l*(e-c))/det, h = (l*(a-c)-k*(b-d))/det;
  function cell(i,j) {
    const u = (i+.5)/8, v = (j+.5)/8, z = 1 + g*u + h*v;
    return sample((x+((1+g)*a-x)*u+((1+h)*e-x)*v)/z,
      (y+((1+g)*b-y)*u+((1+h)*f-y)*v)/z);
  }
  const grid = Array.from({length:8}, (_,j) => Array.from({length:8}, (_,i) =>
    (cell(i-.12,j-.12)+cell(i+.12,j-.12)+cell(i-.12,j+.12)+cell(i+.12,j+.12))/4));
  let contrast = 255;
  for (let i = 0; i < 8; i++) {
    contrast = Math.min(contrast, cell(i,-.84)-grid[0][i], cell(i,7.84)-grid[7][i],
      cell(-.84,i)-grid[i][0], cell(7.84,i)-grid[i][7]);
  }
  if (!(contrast >= 32)) return null;
  let bits = [];
  for (let j = 1; j <= 6; j++) {
    bits.push([]);
    for (let i = 1; i <= 6; i++) {
      // Each 3x3 payload neighbourhood contains both ink and paper.
      let min = 255, max = 0;
      for (let row = j-1; row <= j+1; row++) for (let col = i-1; col <= i+1; col++) {
        min = Math.min(min, grid[row][col]);
        max = Math.max(max, grid[row][col]);
      }
      const delta = max+min-2*grid[j][i];
      if (!(max-min >= 36 && Math.abs(delta) > (max-min)*.18)) return null;
      contrast = Math.min(contrast, Math.abs(delta));
      bits[j-1].push(Number(delta > 0));
    }
  }
  for (let i = 0; i < 4; i++) {
    if (bits.every((row,j) => row.join('') === code[j+1].slice(1,7))) {
      // Minimum observed cell margin, not a metric pose uncertainty.
      return {corners:corners.slice(i).concat(corners.slice(0,i)), confidence:contrast/255};
    }
    bits = bits.map((_,j) => bits.map(row => row[5-j]));
  }
  return null;
}

/** Return outer corners in printed TL, TR, BR, BL order. Pixel centres are
 * (column + .5, row + .5). Never choose between two matching targets. */
export function detectMarker(imageData) {
  const {width:w, height:h, data} = imageData ?? {};
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 36 || h < 36 ||
      w*h > 4194304 || w > 8192 || h > 8192 ||
      !(data instanceof Uint8ClampedArray || data instanceof Uint8Array) || data.length !== 4*w*h) return null;
  const {gray,mask} = segment(imageData);
  function sample(px,py) {
    if (!(px >= .5 && px < w-.5 && py >= .5 && py < h-.5)) return NaN;
    const x = Math.floor(px-.5), y = Math.floor(py-.5);
    const i = y*w+x, u = px-x-.5, v = py-y-.5;
    return (1-v)*((1-u)*gray[i]+u*gray[i+1]) + v*((1-u)*gray[i+w]+u*gray[i+w+1]);
  }
  const queue = new Int32Array(w*h);
  let found = null, candidates = 0;
  for (let seed = 0; seed < mask.length; seed++) {
    if (!mask[seed]) continue;
    let count = 1, min = w, max = 0, end = seed;
    queue[0] = seed;
    mask[seed] = 0;
    for (let j = 0; j < count; j++) {
      const i = queue[j], x = i%w;
      min = Math.min(min,x);
      max = Math.max(max,x);
      end = Math.max(end,i);
      if (x && mask[i-1]) { mask[i-1] = 0; queue[count++] = i-1; }
      if (x+1 < w && mask[i+1]) { mask[i+1] = 0; queue[count++] = i+1; }
      if (i >= w && mask[i-w]) { mask[i-w] = 0; queue[count++] = i-w; }
      if (i < w*(h-1) && mask[i+w]) { mask[i+w] = 0; queue[count++] = i+w; }
    }
    const top = Math.floor(seed/w), bottom = Math.floor(end/w);
    if (count < 96 || max-min < 31 || bottom-top < 31 || min < 1 || top < 1 || max >= w-1 || bottom >= h-1) continue;
    if (++candidates > 256) return null;
    const hull = quadrilateral(queue,count,w,top,bottom);
    if (!hull) continue;
    const corners = refine(hull,sample);
    if (!corners) continue;
    const hit = decode(corners,sample);
    if (!hit) continue;
    if (found) return null;
    found = hit;
  }
  return found;
}
