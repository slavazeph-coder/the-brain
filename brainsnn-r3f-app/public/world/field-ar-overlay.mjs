/** Screen and pick coordinates are native image pixels. Geometry is a translucent
 * review of the same conservative boxes used in coordination, not hidden-line
 * removal, measured material thickness or inferred building services. */
import {routeSegments, TRADES} from './trade-coordination.mjs';
import {anchorCorners, worldToCamera} from './field-ar-pose.mjs';

const CYAN = '#6deaff', GREEN = '#69ffb7', RED = '#ff586f', INK = '#091320';
const NEAR = .025; // Do not project geometry through the eye.
const FACES = [[0,3,2,1],[4,5,6,7],[0,4,7,3],[1,2,6,5],[0,1,5,4],[3,7,6,2]];
const EDGES = [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]];
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const interpolate = (a, b, t) => a.map((n,i) => n + (b[i]-n)*t);
const average = pts => [0,1].map(i => pts.reduce((sum,p) => sum+p[i],0)/pts.length);
const inside = ([x,y], {width,height}) => x >= 0 && y >= 0 && x <= width && y <= height;
const project = ([x,y,z], c) => [c.fx*x/z+c.cx, c.fy*y/z+c.cy];

// Clip fills separately from the original twelve edges. Stroking the resulting
// polygon would add fictitious edges at the edge of the image or the near plane.
function clipFace(points, axis, bound, sign) {
  let a = points.at(-1);
  const out = [];
  for (const b of points) {
    const accept = sign*(b[axis]-bound) >= 0;
    if (accept !== (sign*(a[axis]-bound) >= 0)) {
      out.push(interpolate(a,b,(bound-a[axis])/(b[axis]-a[axis])));
    }
    if (accept) out.push(b);
    a = b;
  }
  return out;
}

function segment(a, b, camera) {
  if (a[2] < NEAR && b[2] < NEAR) return null;
  if (a[2] < NEAR) a = interpolate(a,b,(NEAR-a[2])/(b[2]-a[2]));
  if (b[2] < NEAR) b = interpolate(b,a,(NEAR-b[2])/(a[2]-b[2]));
  const p = project(a,camera), q = project(b,camera);
  if (inside(p,camera) && inside(q,camera)) return [p,q];
  let lo = 0, hi = 1;
  for (let i=0;i<2;i++) {
    const d = q[i]-p[i], max = i ? camera.height : camera.width;
    if (d === 0) {
      if (p[i] < 0 || p[i] > max) return null;
    } else {
      const start = -p[i]/d, end = (max-p[i])/d;
      lo = Math.max(lo, Math.min(start,end));
      hi = Math.min(hi, Math.max(start,end));
    }
  }
  return lo < hi ? [interpolate(p,q,lo), interpolate(p,q,hi)] : null;
}

function boxGeometry({min,max}, view, camera) {
  const vertices = [0,1,2,3,4,5,6,7].map(i => view([
    i%4===1 || i%4===2 ? max[0] : min[0],
    i&2 ? max[1] : min[1],
    i&4 ? max[2] : min[2]
  ]));
  if (vertices.every(v => v[2] < NEAR)) return null;
  const image = vertices.map(p => p[2] < NEAR ? null : project(p,camera));
  const contained = image.every(p => p && inside(p,camera));
  if (!contained && image.every(Boolean) && (image.every(p => p[0]<0) || image.every(p => p[1]<0)
    || image.every(p => p[0]>camera.width) || image.every(p => p[1]>camera.height))) return null;
  const faces = [];
  for (const indices of FACES) {
    let pts = indices.map(i => image[i]);
    if (!contained) {
      if (pts.includes(null)) {
        pts = clipFace(indices.map(i => vertices[i]), 2, NEAR, 1).map(v => project(v,camera));
      }
      pts = clipFace(clipFace(pts,0,0,1),0,camera.width,-1);
      pts = clipFace(clipFace(pts,1,0,1),1,camera.height,-1);
    }
    // The camera's Y axis points down. Keep outward, front-facing polygons.
    const area = pts.reduce((a,p,i) => a + p[0]*pts[(i+1)%pts.length][1]-p[1]*pts[(i+1)%pts.length][0],0);
    if (area < -.01) faces.push(pts);
  }
  const edges = EDGES.map(([i,j]) => contained ? [image[i],image[j]] : segment(vertices[i],vertices[j],camera)).filter(Boolean);
  if (!edges.length && !faces.length) return null;
  return {edges, faces, depth:(vertices[0][2]+vertices[6][2])/2,
    center:average(faces.length ? faces.flat() : edges.flat())};
}

function inFace([x,y], face) {
  return face.every(([ax,ay],i) => {
    const [bx,by] = face[(i+1)%face.length];
    return (x-ax)*(by-ay) - (y-ay)*(bx-ax) >= -1e-5;
  });
}

function lines(ctx, pairs) {
  ctx.beginPath();
  for (const [a,b] of pairs) {
    ctx.moveTo(...a);
    ctx.lineTo(...b);
  }
}

// Batch dense models by colour. Repainting hundreds of overlapping translucent
// solids can turn a field image opaque and stall mobile canvas compositing.
function wireframes(ctx, items, muted, scale, opacity) {
  const styles = new Map();
  for (const {color,edges,kind,selected} of items) {
    if (selected || kind==='layer') continue;
    const key = kind+color;
    if (!styles.has(key)) styles.set(key,{color,kind,edges:[]});
    styles.get(key).edges.push(...edges);
  }
  ctx.lineCap = 'butt';
  for (const {color,kind,edges} of styles.values()) {
    ctx.strokeStyle = color;
    ctx.lineWidth = scale*(kind==='route' ? 1.2 : .8);
    ctx.globalAlpha = opacity*(kind==='structure' && muted ? .31 : .88);
    // Suppress repeated edges in overlapping projections to half-pixel bins.
    const seen = new Set();
    ctx.beginPath();
    for (const [[x,y],[u,v]] of edges) {
      const a = Math.round(2*x)*100000+Math.round(2*y);
      const b = Math.round(2*u)*100000+Math.round(2*v);
      const key = a<b ? a+','+b : b+','+a;
      if (seen.has(key)) continue;
      seen.add(key);
      ctx.moveTo(x,y);
      ctx.lineTo(u,v);
      if (seen.size%512===0) {
        ctx.stroke();
        ctx.beginPath();
      }
    }
    ctx.stroke();
  }
  ctx.lineCap = 'round';
}

// Display disjoint bands of an authored assembly. The array runs from the
// deepest layer to the finish. Only the face width changes, never the depth.
function section(layers, reveal, wallFace) {
  return layers.map((layer,i) => {
    const min = [...layer.min], max = [...layer.max];
    const inferred = max[0]-min[0] >= max[2]-min[2] ? 0 : 2;
    const axis = wallFace ? (wallFace.endsWith('X') ? 2 : 0) : inferred;
    const step = reveal*(max[axis]-min[axis])/layers.length;
    if (i+1 < layers.length) max[axis] = min[axis]+step*(i+1);
    min[axis] += step*i;
    return {...layer,min,max,axis,index:i,wallFace};
  }).filter(layer => layer.max[layer.axis] > layer.min[layer.axis]);
}

function wallPattern(ctx, layer, view, camera, scale, opacity) {
  const {axis,min,max,pattern} = layer;
  if (!['stud','insulation','board'].includes(pattern)) return;
  const d = 2-axis;
  const positive = layer.wallFace ? layer.wallFace.startsWith('+') :
    view(min)[2] > view(min.map((v,i) => i===d ? max[d] : v))[2];
  const front = positive ? max[d] : min[d];
  function at(u,v) {
    const p = [0,min[1]+v*(max[1]-min[1]),0];
    p[d] = front;
    p[axis] = min[axis]+u*(max[axis]-min[axis]);
    return view(p);
  }
  const stripes = [];
  const add = (x,y,u,v) => {
    const path = segment(at(x,y),at(u,v),camera);
    if (path) stripes.push(path);
  };
  if (pattern === 'insulation') {
    for (let i=0;i<24;i++) add(i%2,.04+i*.038,1-i%2,.04+(i+1)*.038);
  } else if (pattern === 'stud') {
    for (const x of [.08,.14,.86,.92]) add(x,0,x,1);
    for (const y of [.03,.97]) add(0,y,1,y);
  } else {
    add(0,.5,1,.5);
  }
  lines(ctx,stripes);
  ctx.strokeStyle = '#112134';
  ctx.lineWidth = scale*2;
  ctx.globalAlpha = opacity*.55;
  ctx.stroke();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = scale*.85;
  ctx.stroke();
}

function disc(ctx, pt, radius, color, alpha) {
  ctx.beginPath();
  ctx.arc(...pt,radius,0,Math.PI*2);
  ctx.fillStyle = color;
  ctx.globalAlpha = alpha;
  ctx.fill();
}

// Pack short leader labels around the actual clipped geometry, keeping them
// within the raster even when the target is along its edge.
function label(ctx, {pt,color,text,id,selected}, labels, {width,height}, scale, alpha) {
  const [x,y] = pt, pad = scale*8, h = scale*28;
  ctx.font = '600 '+(12*scale)+'px Inter, sans-serif';
  const limit = Math.min(width*.53,scale*216)-pad*3;
  if (ctx.measureText(text).width > limit) {
    const chars = Array.from(text);
    let lo = 0, hi = chars.length;
    while (lo+1 < hi) {
      const mid = (lo+hi)>>1;
      if (ctx.measureText(chars.slice(0,mid).join('')+'…').width > limit) hi = mid;
      else lo = mid;
    }
    text = chars.slice(0,lo).join('')+'…';
  }
  const w = ctx.measureText(text).width+pad*3;
  const sign = x>width*.55 ? -1 : 1;
  for (const offset of [-1.35,1.35,-2.6,2.6,0]) for (const side of [sign,-sign]) {
    const u = clamp(x+side*h-(side<0 ? w:0),pad,width-w-pad);
    const v = clamp(y+h*(offset-.5),pad,height-h-pad);
    if (labels.some(b => u < b.x+b.w+pad && u+w+pad > b.x && v < b.y+b.h+pad && v+h+pad > b.y)) continue;
    if (x>=u-pad && x<=u+w+pad && y>=v-pad && y<=v+h+pad) continue;
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.moveTo(x,y);
    ctx.lineTo(clamp(x,u,u+w),v+h/2);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.2*scale;
    ctx.stroke();
    ctx.beginPath();
    ctx.roundRect(u,v,w,h,6*scale);
    ctx.fillStyle = INK;
    ctx.fill();
    ctx.lineWidth = (selected ? 1.5 : .8)*scale;
    ctx.stroke();
    ctx.fillStyle = '#f8fcff';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(text,u+pad*1.5,v+h*.53);
    labels.push({x:u,y:v,w,h,id});
    return;
  }
}

/**
 * Draw on a frame that already contains the photo. Coordination input bounds
 * the view to 512 obstacles and 384 segments. Above 120 visible pieces use
 * wireframes except for the selection. Up to 32 on-screen issue pins and six
 * labels are shown. The complete issue list belongs in the inspector.
 * Systems animation follows point order, without suggesting measured flow.
 */
export function drawOverlay(ctx, {model, issues=[], layers=[], wallFace, mode='align', selectedId, trade='all',
  opacity=.85, reveal=1, phase=0, pose, camera, anchor, routeId, proposed=false}) {
  const empty = {pick:() => null, drawn:0, omitted:0};
  if (!pose || !camera || !model || !(opacity>0)) return empty;
  opacity = Math.min(1,opacity);
  const {width,height} = camera;
  const scale = clamp(width/clamp(ctx.canvas.clientWidth || width,300,900),.7,Math.min(width,height)/125);
  const view = p => worldToCamera(p,pose);
  const items = [], routes = [], labels = [], pins = [], tags = [];
  // Protect the printed marker, not a manually picked area such as a whole wall.
  if (anchor && anchor.height===undefined) {
    const points = anchorCorners(anchor).map(view).filter(v => v[2] >= NEAR).map(p => project(p,camera));
    if (points.length===4) {
      const x = points.map(p => p[0]), y = points.map(p => p[1]);
      labels.push({x:Math.min(...x), y:Math.min(...y), w:Math.max(...x)-Math.min(...x),
        h:Math.max(...y)-Math.min(...y)});
    }
  }
  const wall = mode==='wall', clash = mode==='clash', systems = mode==='systems';
  function add(box, color, kind, id=box.id) {
    const geometry = boxGeometry(box,view,camera);
    if (!geometry) return;
    items.push({...geometry, box, id, kind, color, selected:id===selectedId});
  }
  if (wall && layers.length) {
    for (const layer of section(layers,clamp(reveal,0,1),wallFace)) add(layer,layer.color,'layer');
  } else {
    for (const obstacle of model.obstacles) add(obstacle,CYAN,'structure');
  }
  if (!wall) for (const route of model.routes) {
    if (trade !== 'all' && trade !== route.trade) continue;
    const color = proposed && routeId===route.id ? GREEN : mode==='align' ? CYAN : TRADES[route.trade].color;
    const pieces = routeSegments(route);
    for (const box of pieces) add({...box,name:route.name}, color, 'route',route.id);
    const path = pieces.map(s => segment(view(s.start),view(s.end),camera)).filter(Boolean);
    if (path.length) {
      const length = ([a,b]) => Math.hypot(b[0]-a[0],b[1]-a[1]);
      const [a,b] = path.reduce((best,s) => length(s)>length(best) ? s : best);
      const t = Math.abs(a[0]-b[0]) > Math.abs(a[1]-b[1]) ? [.24,.52,.76][routes.length%3] : .24;
      routes.push({id:route.id,color,path,pt:interpolate(a,b,t)});
    }
  }
  // X-ray overlays deliberately place service routes above the architecture.
  items.sort((a,b) => Number(a.kind==='route')-Number(b.kind==='route') || b.depth-a.depth);
  ctx.save();
  try {
    ctx.lineJoin = ctx.lineCap = 'round';
    const dense = items.length>120;
    if (dense) wireframes(ctx,items,systems || clash,scale,opacity);
    const labeled = new Set();
    for (const item of items) {
      const {edges,faces,kind,color,box,selected,id,center} = item;
      const layer = kind==='layer', service = kind==='route';
      if (!labeled.has(id) && (selected || layer || systems && service)) {
        labeled.add(id);
        let pt = center;
        if (layer) {
          const dy = (box.index-(layers.length-1)/2) * height*.56/layers.length;
          const candidate = [center[0],center[1]+dy];
          if (faces.some(face=>inFace(candidate,face))) pt = candidate;
        }
        if (service) pt = routes.find(r => r.id===id)?.pt ?? center;
        tags.push({pt,id,color,text:box.name,selected});
      }
      if (dense && !selected && !layer) continue;
      const muted = !selected && !service && !layer && (systems || clash);
      ctx.fillStyle = color;
      if (!muted) {
        ctx.beginPath();
        for (const face of faces) {
          ctx.moveTo(...face[0]);
          for (let i=1;i<face.length;i++) ctx.lineTo(...face[i]);
          ctx.closePath();
        }
        ctx.globalAlpha = opacity*(layer ? .83 : selected ? .32 : service ? .19 : .065);
        ctx.fill();
      }
      if (layer) wallPattern(ctx,box,view,camera,scale,opacity);
      lines(ctx,edges);
      if (selected || layer || service) {
        ctx.lineWidth = scale*(selected ? 3.5 : 2.6);
        ctx.strokeStyle = INK;
        ctx.globalAlpha = opacity*.54;
        ctx.stroke();
      }
      ctx.strokeStyle = selected && layer ? '#fff' : color;
      ctx.lineWidth = scale*(selected ? 2 : muted ? .7 : 1.15);
      ctx.globalAlpha = opacity*(muted ? .28 : .96);
      ctx.stroke();
    }
    if (systems || clash) for (const {id,color,path} of routes) {
      lines(ctx,path);
      ctx.globalAlpha = opacity*.6;
      ctx.strokeStyle = INK;
      ctx.lineWidth = scale*(id===selectedId ? 6 : 4);
      ctx.stroke();
      ctx.globalAlpha = opacity;
      ctx.strokeStyle = color;
      ctx.lineWidth = scale*(id===selectedId ? 4 : 2.5);
      ctx.stroke();
      if (systems) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = scale*1.5;
        ctx.setLineDash([7*scale,16*scale]);
        ctx.lineDashOffset = -(phase*34%23)*scale;
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.lineDashOffset = 0;
      }
    }
    // Only markers whose actual coordination point is in front and on screen.
    let omitted = 0;
    if (clash) for (const issue of issues) {
      if (trade !== 'all' && issue.trade!==trade && issue.otherTrade!==trade) continue;
      const v = view(issue.point);
      if (v[2] < NEAR) continue;
      const pt = project(v,camera);
      if (!inside(pt,camera)) continue;
      if (pins.length>=32) { omitted++; continue; }
      const id = trade!=='all' && issue.trade!==trade ? issue.otherId : issue.routeId;
      const text = issue.kind==='clearance' ? 'Clearance' : issue.kind==='outside-bounds' ? 'Outside bounds' : 'Clash';
      const color = text==='Clash' ? RED : '#ffbe66';
      pins.push({pt,id,color,text});
      disc(ctx,pt,21*scale,color,opacity*.27);
      disc(ctx,pt,12*scale,INK,opacity);
      disc(ctx,pt,10*scale,color,opacity);
      ctx.fillStyle = INK;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '800 '+(14*scale)+'px Inter, sans-serif';
      ctx.fillText('!',pt[0],pt[1]+scale);
    }
    tags.sort((a,b) => Number(b.selected)-Number(a.selected));
    const captions = [...pins.slice(0,tags[0]?.selected ? 5 : 6),...tags];
    for (const tag of captions.slice(0,6)) {
      if (!pins.includes(tag)) {
        disc(ctx,tag.pt,4.4*scale,INK,opacity);
        disc(ctx,tag.pt,3.1*scale,tag.color,opacity);
      }
      label(ctx,tag,labels,camera,scale,Math.min(1,opacity*1.45));
    }
    function pick(x,y) {
      if (!inside([x,y],camera)) return null;
      for (const b of labels) if (b.id && x>=b.x && x<=b.x+b.w && y>=b.y && y<=b.y+b.h) return b.id;
      for (const pin of pins) if (Math.hypot(pin.pt[0]-x,pin.pt[1]-y)<15*scale) return pin.id;
      // Small conduits may project to a single pixel. Use the nearest visible
      // centreline within a short tap radius, before testing wider faces.
      let best = null, minDistance = 6*scale;
      for (const {id,path} of routes) for (const [[ax,ay],[bx,by]] of path) {
        const dx=bx-ax, dy=by-ay;
        const t=clamp(((x-ax)*dx+(y-ay)*dy)/(dx*dx+dy*dy || 1),0,1);
        const distance=Math.hypot(x-ax-t*dx,y-ay-t*dy);
        if (distance<minDistance) {minDistance=distance; best=id;}
      }
      if (best) return best;
      for (let i=items.length-1;i>=0;i--) if (items[i].faces.some(f => inFace([x,y],f))) return items[i].id;
      return null;
    }
    return {pick,drawn:items.length,omitted};
  } finally {
    ctx.restore();
  }
}
