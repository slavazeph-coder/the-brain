// The demo camera, replay and landmark guide use the same right-handed, Z-up models.
// +X faces forward, +Y is the driver's left. All dimensions are in metres.
export function viewMatrix(eye, target, f) {
  const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
  const unit = v => {
    const n = Math.hypot(...v);
    if (!(n > 1e-10)) throw Error('Choose a camera position away from the target.');
    return v.map(x => x/n);
  };
  const forward = unit(target.map((v, i) => v - eye[i]));
  const [x, y, z] = forward;
  const right = Math.hypot(x, y) < 1e-10 ? [1, 0, 0] : unit([y, -x, 0]);
  const down = [-z*right[1], z*right[0], x*right[1] - y*right[0]];
  const row = (axis, centre) => axis.map((v, i) => v*f + forward[i]*centre);
  return [row(right, 480), row(down, 270), forward].flatMap(v => [...v, -dot(v, eye)]);
}

const corners = ['Rear right', 'Front right', 'Front left', 'Rear left'];
export function landmarkNames(kind) {
  return kind === 'forklift' ? [
    ...corners.map(s => s + ' roof corner'), ...corners.map(s => s + ' wheel hub'),
    'Right fork tip, outer edge', 'Left fork tip, outer edge', 'Right mast top, outer edge',
    'Left mast top, outer edge', 'Rear right body corner', 'Rear left body corner', 'Rear grille centre',
  ] : [...corners.map(s => s + ' top corner'), ...corners.slice(0, 2).map(s => s + ' base corner'), 'Rear left base corner'];
}

export function modelPoints(kind, length, width, height) {
  const rectangle = (a, b, w, z) => [[a,-w,z], [b,-w,z], [b,w,z], [a,w,z]];
  const points = kind === 'forklift' ? [
    ...rectangle(-.32, .04, .46, .96), ...rectangle(-.36, .035, .5, .15),
    [.5,-.32,.08], [.5,.32,.08], [.16,-.4,1], [.16,.4,1],
    [-.5,-.44,.48], [-.5,.44,.48], [-.5,0,.34],
  ] : [...rectangle(-.5, .5, .5, 1), [-.5,-.5,0], [.5,-.5,0], [-.5,.5,0]];
  return points.map(([x,y,z]) => [x*length, y*width, z*height]);
}

// Axis-aligned solids in local model space. Palettes give the top, X and Y faces.
const ink = ['#526978','#172d3a','#273e4c'];
const steel = ['#92a7b3','#4e6777','#68818e'];
const gold = ['#ffcb4e','#d87e07','#f8a410'];
const white = ['#ffffff','#c2d0d8','#eff5f7'];
const teal = ['#8fded1','#207e79','#37a69a'];
const wood = ['#edcc90','#a76c37','#cc9455'];
const faces = [
  [0,3,2,1], [4,5,6,7], [0,4,7,3], [1,2,6,5], [0,1,5,4], [3,7,6,2],
];
function painter(ctx, project) {
  function front([a,b,c]) {
    return (b[0]-a[0])*(c[1]-a[1]) < (b[1]-a[1])*(c[0]-a[0]);
  }
  function draw(points, fill, stroke, width) {
    if (!points.length || points.includes(null)) return;
    ctx.beginPath();
    for (const [x,y] of points) ctx.lineTo(x,y);
    if (fill) {
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width;
      ctx.stroke();
    }
  }
  function block(x0,x1,y0,y1,z0,z1,colour) {
    const corners = [z0,z1].flatMap(z => [[x0,y0,z],[x1,y0,z],[x1,y1,z],[x0,y1,z]].map(project));
    if (corners.includes(null)) return;
    faces.forEach((indices, i) => {
      const poly = indices.map(j => corners[j]);
      if (front(poly)) draw(poly, colour[i >> 1], '#1a34452b', .6);
    });
  }
  const line = (points, stroke, width = 1) => draw(points.map(project), null, stroke, width);
  const visible = points => {
    const p = points.map(project);
    return !p.includes(null) && front(p);
  };
  const floor = (x0,x1,y0,y1,fill,stroke,width=1) =>
    draw([[x0,y0,0],[x1,y0,0],[x1,y1,0],[x0,y1,0]].map(project), fill, stroke, width);
  return {block,line,floor,visible,draw};
}

function warehouse(ctx, project, {width:w, depth:d, bays}, labels) {
  const {block,line,floor} = painter(ctx, project);
  floor(-.06,w+.15,-.18,d,'#839bab42');
  block(0,w,0,d,-.14,0,['#dbe5e9','#8ca2af','#a0b5c1']);
  const step = Math.max(1, Math.ceil(Math.max(w,d)/60));
  for (let x = step; x < w; x += step) line([[x,0,0],[x,d,0]],'#aec1cb',.75);
  for (let y = step; y < d; y += step) line([[0,y,0],[w,y,0]],'#aec1cb',.75);
  floor(0,w,Math.max(0,d-.55),d,'#748ea030');
  block(0,w,d,d+.14,0,3.35,white);
  block(0,w,d-.03,d+.14,3.3,3.35,steel);
  for (const bay of bays) {
    const l = bay.x - bay.width/2, r = l + bay.width, y = d - bay.depth;
    floor(l,r,y,d,'#829ca93a');
    line([[l,d,0],[l,y,0],[r,y,0],[r,d,0]],'#fdfefd',3);
    line([[l,d,0],[l,y,0],[r,y,0],[r,d,0]],'#ac8336',1);
    const trim = Math.min(.15, bay.width/10);
    block(l,r,d-.1,d,0,2.7,ink);
    block(l+trim,r-trim,d-.12,d-.1,.09,2.58,['#ccdce2','#809aa9','#a9bfcc']);
    for (let z = .27; z < 2.58; z += .21)
      line([[l+trim,d-.12,z],[r-trim,d-.12,z]],'#6a8799',.8);
    for (const x of [l,r-trim]) {
      block(x,x+trim,d-.21,d-.1,0,.8,gold);
      for (const z of [.16,.45]) block(x,x+trim,d-.22,d-.21,z,z+.13,ink);
    }
    if (!labels) continue;
    const label = project([bay.x,d-.14,2.99]);
    const edge = project([r,d-.14,2.99]);
    if (label && edge && Math.abs(edge[0]-label[0]) > 9) {
      ctx.fillStyle = '#304958';
      ctx.font = 'bold 19px system-ui';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(bay.id, ...label, Math.min(110,Math.abs(edge[0]-label[0])*1.8));
    }
  }
}

function forklift({block, visible, draw, line}, project, {length, height}) {
  const side = visible([[0,0,0],[1,0,0],[0,0,1]]) ? -1 : 1;
  const rear = visible([[0,0,0],[0,0,1],[0,1,0]]);
  function wheels(s, innerEdge) {
    for (const x of [-.36,.035]) {
      // Compensate for the different X and Z scales so tyres are circular.
      const ring = (offset, radius) => Array.from({length:20}, (_,i) => {
        const a = i*Math.PI/10;
        return project([x+radius*Math.cos(a)*Math.min(height/length, .8), offset*s, .15+radius*Math.sin(a)]);
      });
      const inner = ring(innerEdge,.15), outer = ring(.5,.15);
      draw(inner, '#14252e');
      outer.forEach((p,i) => {
        const j = (i+1)%outer.length;
        draw([p,inner[i],inner[j],outer[j]], '#263b44','#122835',.6);
      });
      draw(outer, '#152732');
      draw(ring(.5,.093), '#78909b');
      draw(ring(.5,.062), '#374d5a');
      draw(ring(.5,.033), '#d9e5e9');
    }
  }
  function mast() {
    for (const y of [.11, .24, .91]) block(.12,.16,-.4,.4,y,y+.045,ink);
    for (const s of [-side,side]) {
      block(.1,.16,s*.34-.06,s*.34+.06,.06,1,ink);
      line([[.16,s*.4,.07],[.16,s*.4,1]],'#9db3bf',1.1);
      if (!rear) block(.16,.18,s*.26-.06,s*.26+.06,.08,.26,steel);
    }
  }
  if (rear) mast();
  wheels(-side,.32);
  wheels(side,.32);
  block(-.48,.11,-.44,.44,.13,.34,gold);
  block(-.49,.11,-.45,.45,.2,.24,ink);
  block(-.3,.1,-.42,.42,.34,.37,ink);
  function counterweight() {
    block(-.5,-.29,-.44,.44,.24,.48,gold);
    if (!rear) return;
    block(-.5,-.5,-.29,.29,.28,.4,ink);
    for (const z of [.31,.34,.37]) line([[-.5,-.25,z],[-.5,.25,z]],'#687e88');
    for (const y of [-.37,.37]) block(-.5,-.5,y-.055,y+.055,.39,.45,['#ff8971','#c53327','#fa4f3c']);
  }
  if (!rear) counterweight();
  function uprights(s) {
    for (const x of [-.3,.02]) block(x-.014,x+.014,.41*s-.035,.41*s+.035,.37,.915,ink);
  }
  uprights(-side);
  block(-.24,-.1,-.21,.21,.37,.52,steel);
  block(-.24,-.08,-.22,.22,.52,.56,ink);
  block(-.24,-.21,-.22,.22,.52,.71,ink);
  block(-.025,.015,-.15,.15,.37,.6,ink);
  block(-.045,.02,-.16,.16,.59,.61,steel);
  uprights(side);
  if (rear) counterweight();
  // Only the part of the tyre outside the body panel can cover its surface.
  if (visible([[0,.45*side,0],[-side,.45*side,0],[0,.45*side,1]])) wheels(side,.45);
  block(-.32,.04,-.46,.46,.91,.96,gold);
  for (const x of [-.25,-.19,-.13,-.07])
    line([[x,-.37,.96],[x,.37,.96]],'#cd850c',1.4);
  if (!rear) mast();
}

function pallet({block, line, visible}) {
  block(-.5,.5,-.5,.5,0,.025,wood);
  for (const y of [-.44,0,.44]) block(-.5,.5,y-.06,y+.06,.025,.105,wood);
  block(-.5,.5,-.5,.5,.105,.14,wood);
  block(-.5,.5,-.5,.5,.14,1,teal);
  for (const y of [-.5,.5]) {
    if (!visible([[0,y,0],[-y,y,0],[0,y,1]])) continue;
    for (const z of [.42,.7]) line([[-.5,y,z],[.5,y,z]],'#1759579e');
    for (const x of [-.27,.27]) block(x-.022,x+.022,y,y,.14,1,white);
  }
  for (const x of [-.5,.5]) {
    if (!visible([[x,0,0],[x,x,0],[x,0,1]])) continue;
    for (const z of [.42,.7]) line([[x,-.5,z],[x,.5,z]],'#1759579e');
  }
  for (const x of [-.27,.27]) block(x-.022,x+.022,-.5,.5,1,1,white);
}

export function drawDock(ctx, {dock,tracks,poses,trails=[],project,labels=true}) {
  const {width,height} = ctx.canvas;
  ctx.save();
  ctx.lineJoin = ctx.lineCap = 'round';
  const sky = ctx.createLinearGradient(0,0,0,height);
  sky.addColorStop(0,'#e3edf4');
  sky.addColorStop(1,'#f8fbfc');
  ctx.fillStyle = sky;
  ctx.fillRect(0,0,width,height);
  if (dock) warehouse(ctx,project,dock,labels);
  const objects = [];
  tracks.forEach((track,i) => {
    const pose = poses[i];
    if (!pose) return;
    const {x,y,z,yaw} = pose;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const local = ([u,v,h]) => {
      const a = u*track.length, b = v*track.width;
      return project([x+c*a-s*b, y+s*a+c*b, h*track.height+z]);
    };
    const base = project([x,y,0]);
    if (!base) return;
    const colour = track.kind === 'forklift' ? '#ac6000' : '#006f6c';
    if (labels && trails[i]?.length) {
      const {line} = painter(ctx,project);
      line(trails[i],'#ffffffb0',5);
      line(trails[i],colour,2.5);
    }
    const shadow = painter(ctx,([u,v]) => local([u,v,-z/track.height]));
    const end = track.kind === 'forklift' ? .18 : .5;
    shadow.floor(-.54,end+.04,-.55,.55,'#1b384729');
    shadow.floor(-.5,end,-.5,.5,'#1b384739');
    objects.push({track,local,colour,depth:base[1]});
  });
  objects.sort((a,b) => a.depth-b.depth);
  // A lifted pallet sits above the blades even when its centre is farther away.
  for (const {track,local} of objects) {
    if (track.kind !== 'forklift') continue;
    const {block} = painter(ctx,local);
    for (const y of [-.26,.26]) block(.16,.5,y-.06,y+.06,.055,.08,steel);
  }
  for (const {track,local} of objects) {
    const paint = painter(ctx,local);
    if (track.kind === 'forklift') forklift(paint,local,track);
    else pallet(paint);
  }
  if (labels) {
    ctx.font = '600 22px system-ui';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const placed = [];
    for (const {track,local,colour} of objects) {
      const anchor = local([track.kind === 'forklift' ? -.14 : 0,0,1]);
      if (!anchor) continue;
      const [x,y] = anchor;
      const w = Math.min(150,ctx.measureText(track.id).width)+24;
      let cx = Math.max(w/2+4,Math.min(width-w/2-4,x));
      let cy = Math.max(20,y-48);
      for (const p of placed) {
        const spacing = (w+p.w)/2+8;
        if (Math.abs(cx-p.x) >= spacing || Math.abs(cy-p.y) >= 39) continue;
        const shift = p.x+(cx < p.x ? -spacing : spacing);
        if (shift > w/2+4 && shift < width-w/2-4) cx = shift;
        else cy = Math.max(20,p.y-39);
      }
      placed.push({x:cx,y:cy,w});
      ctx.beginPath();
      ctx.moveTo(x,y);
      ctx.lineTo(cx,cy);
      ctx.strokeStyle = colour;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.beginPath();
      ctx.roundRect(cx-w/2,cy-17,w,34,6);
      ctx.fillStyle = colour;
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.fillText(track.id,cx,cy,150);
    }
  }
  ctx.restore();
}
