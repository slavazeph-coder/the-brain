/** An authored scene for practicing alignment. Geometry and dimensions are illustrative.
 * The camera, drawn features and BIM overlay all share the same metre coordinates. */
import {COORDINATION_SCHEMA, normalizeCoordination} from './trade-coordination.mjs';
import {sha256} from './operational-twin.mjs';
import {markerGrid} from './field-ar-marker.mjs';

export async function demoRoom() {
  const anchor = {center: [0, 1.7, .005], size: .64, yaw: 0};
  const checkPoint = [-.60, 2.75, .07];
  const layers = [
    ['lining', 'Gypsum lining', -.125, -.1125, '#e6dbb9', 'board', '12.5 mm board on the far side'],
    ['studs', 'Steel studs', -.1125, -.0125, '#8bbefc', 'stud', '100 mm framing at 400 mm centres'],
    ['wool', 'Mineral wool', -.1125, -.0125, '#ffc65b', 'insulation', '100 mm infill between studs'],
    ['finish', 'Gypsum finish', -.0125, 0, '#f6e1c7', 'board', '12.5 mm room-side board'],
  ].map(([id, name, back, front, color, pattern, detail]) => ({
    id, name, min: [.74, .08, back], max: [3.39, 3.24, front], color, pattern, detail,
  }));
  const obstacles = [
    {id: 'partition', name: 'Studio partition', min: layers[0].min, max: layers.at(-1).max},
    {id: 'lintel', name: 'Window header', min: [-3.4, 2.75, -.18], max: [-.60, 3.11, .06]},
  ];
  const routes = [
    {id: 'supply', name: 'Supply duct', trade: 'hvac', points: [[-2.75, 2.95, 1.23], [2.75, 2.95, 1.23]],
      width: .40, height: .26, clearance: .10, locked: false, unitCost: null},
    {id: 'sprinkler', name: 'Sprinkler main', trade: 'fire', points: [[.33, 2.95, .25], [.33, 2.95, 2.75]],
      width: .10, height: .10, clearance: .08, locked: true, unitCost: null},
    {id: 'light', name: 'Lighting conduit', trade: 'lighting', points: [[-2.62, 3.28, .46], [2.62, 3.28, .46]],
      width: .05, height: .05, clearance: .05, locked: true, unitCost: null},
  ];
  const bounds = {min: [-3.65, 0, -.2], max: [3.65, 3.55, 6.5]};
  const source = {kind: 'authored', name: 'Studio bay · practice model', revision: 1,
    sha256: await sha256(JSON.stringify({bounds, obstacles, routes, layers, anchor, checkPoint})),
    units: 'm', coordinateFrame: 'right-handed-y-up', scaleStatus: 'Authored dimensions for practice'};
  const model = normalizeCoordination({schema: COORDINATION_SCHEMA, name: 'Studio bay', source, bounds,
    obstacles, routes, currency: 'CAD'});
  return {model, anchor, layers, checkPoint, checkName: 'Upper right corner of the black window frame',
    routeId: 'supply'};
}

// Level camera on a short arc with a lateral shift, eye height 1.54 m.
// Rotation is world to camera with image Y down and depth positive.
function viewpoint(width, height, phase) {
  if (!Number.isFinite(phase)) throw Error('Choose a finite camera position.');
  const t = Math.min(1, Math.max(0, phase)) - .5;
  const theta = .055 + .40 * t;
  const c = Math.cos(theta), s = Math.sin(theta), distance = 6.2, shift = -.9 * t;
  const pose = {rotation: [c, 0, -s, 0, -1, 0, -s, 0, -c], translation: [shift, 1.54, distance]};
  const focal = distance * Math.min(width / 8.45, height / 5.38);
  const camera = {width, height, fx: focal, fy: focal, cx: width / 2, cy: height * .55};
  const project = ([x, y, z]) => {
    const scale = focal / (distance - x * s - z * c);
    return [camera.cx + (x * c - z * s + shift) * scale, camera.cy + (1.54 - y) * scale];
  };
  return {pose, camera, project};
}

function painter(ctx, project, scale, eyeHeight) {
  function poly(color, vertices) {
    ctx.beginPath();
    for (const v of vertices) ctx.lineTo(...project(v));
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  }
  function line(color, weight, ...vertices) {
    ctx.beginPath();
    for (const v of vertices) ctx.lineTo(...project(v));
    ctx.strokeStyle = color;
    ctx.lineWidth = weight * scale;
    ctx.stroke();
  }
  function fade(a, b, ...colors) {
    const fill = ctx.createLinearGradient(...project(a), ...project(b));
    colors.forEach((color, index) => fill.addColorStop(index / (colors.length - 1), color));
    return fill;
  }
  function front(color, x1, y1, x2, y2, z) {
    poly(color, [[x1,y1,z], [x2,y1,z], [x2,y2,z], [x1,y2,z]]);
  }
  function flat(color, x1, z1, x2, z2, y) {
    poly(color, [[x1,y,z1], [x1,y,z2], [x2,y,z2], [x2,y,z1]]);
  }
  function side(color, z1, y1, z2, y2, x) {
    poly(color, [[x,y1,z1], [x,y1,z2], [x,y2,z2], [x,y2,z1]]);
  }
  function box(x, y, z, w, h, d, face, end, lid) {
    side(end, z, y, z+d, y+h, x);
    side(end, z, y, z+d, y+h, x+w);
    if (y+h < eyeHeight) flat(lid, x, z, x+w, z+d, y+h);
    if (y > eyeHeight) flat(end, x, z, x+w, z+d, y);
    front(face, x, y, x+w, y+h, z+d);
  }
  function oval(color, [x, y, z], rx, rz) {
    const p = [];
    for (let i = 0; i < 32; i++) {
      const a = i * Math.PI / 16;
      p.push([x + rx * Math.cos(a), y, z + rz * Math.sin(a)]);
    }
    poly(color, p);
  }
  return {poly, line, fade, front, flat, side, box, oval};
}

// The polygons are drawn in back-to-front groups. Perspective and surface
// patterns are tied to the wall and floor, even while the camera moves.
function architecture({flat, front, side, line, fade, poly, box}) {
  flat(fade([0,0,0], [0,0,4], '#514b45', '#b69776', '#9c805f', '#6f5646'), -4, 0, 4, 5, 0);
  for (let k = -17; k <= 17; k++) {
    const x = k * .22;
    line('#34232352', .8, [x,0,0], [x,0,4.6]);
    line('#ffe2be42', .8, [x+.006,0,0], [x+.006,0,4.6]);
    for (let z = (k+17) * 1.17 % 1.82; z < 4; z += 1.82) {
      line('#35211155', .9, [x,0,z], [x+.22,0,z]);
      if (k % 2) flat('#4f1d0917', x, z, x+.22, z+1.82, 0);
    }
  }
  // Sunlight through individual window panes.
  for (let i = 0; i < 4; i++) {
    const x = -3.33 + i * .675;
    for (const [a,b] of [[.48,1.26],[1.32,2.41],[2.48,3.7]]) {
      poly('#ffe1a667', [[x+a,0,a],[x+.62+a,0,a],[x+.62+b,0,b],[x+b,0,b]]);
    }
  }
  flat(fade([0,3.55,0], [0,3.55,4], '#4b463f', '#222a2e'), -4, 0, 4, 5, 3.55);
  for (let i = -16; i <= 16; i++) {
    const x = i * .235;
    line('#0b14188a', 2, [x,3.55,0], [x,3.55,4]);
    line('#e2c29833', 1, [x+.012,3.55,0], [x+.012,3.55,4]);
  }
  for (const z of [.12, 1.45, 2.78]) {
    box(-3.65, 3.36, z, 7.3, .19, .14, '#30363a', '#171e22', '#2e3840');
    flat('#ffd997', -2.9, z+.05, 2.9, z+.09, 3.36);
  }
  side(fade([-3.65,2,0],[-3.65,1,4],'#966754','#493632'), 0,0,5,3.55,-3.65);
  for (let k = 0; k < 36; k++) {
    const y = k*.1;
    line('#eed8b047', 1.5, [-3.65,y,0], [-3.65,y,4]);
    for (let z = k%2 * .14; z < 4; z += .28) {
      line('#eddac44a', 1.1, [-3.65,y,z], [-3.65,y+.1,z]);
    }
  }
  side(fade([3.65,2,0],[3.65,1,4],'#946643','#3d2a25'), 0,0,5,3.55,3.65);
  for (let i = 0; i < 45; i++) {
    side('#170c0a6b', i*.10, 0, i*.10+.034, 3.55, 3.65);
    line('#f7dcb13b', 1, [3.65,0,i*.1+.04], [3.65,3.55,i*.1+.04]);
  }

  front(fade([-2,3.55,0],[3.65,.15,0],'#a69c8c','#f2e6d2','#d2c2a9','#8e8374'), -3.65,0,3.65,3.55,0);
  front(fade([0,3.55,0],[0,2.78,0],'#302d2ccf','#42302327','#36211000'), -3.65,2.78,3.65,3.55,0);
  front(fade([0,0,0],[0,.75,0],'#28202295','#35251e00'), -3.65,0,3.65,.75,0);
  for (const x of [-3.4,-.60,.74,3.39]) line('#47312242', 1.2, [x,0,0],[x,3.55,0]);
  front('#433933', -3.65,0,3.65,.08,.015);
  line('#bfa98f', 1.4, [-3.65,.08,.015],[3.65,.08,.015]);
  // Fine shadow around the wall panel under inspection.
  front('#452d210c', .74,.08,3.39,3.24,0);
  line('#48321a33', 2, [.74,.08,0],[.74,3.24,0],[3.39,3.24,0]);
}

function windowBay({front, line, fade, flat, poly, box}, [x,y,z]) {
  // Black metal frame. Top right outside edge is the independent check point.
  front('#16222b', -3.4,.34,x,y,z);
  front(fade([-2,2.7,z],[-2,.38,z], '#72adcf','#d8eff2','#fff1d4','#95b1ab'), -3.34,.4,x-.06,y-.06,z);
  poly('#698da6', [[-3.34,.5,z],[-3.34,1.5,z],[-2.65,1.14,z],[-2.34,1.31,z],
    [-2.10,1.17,z],[-1.52,1.51,z],[-1.12,1.35,z],[x-.06,1.52,z],[x-.06,.5,z]]);
  for (let i=0; i<21; i++) {
    const left = -3.34 + i*.127;
    const height = .74 + .37*(1+Math.cos(i*5.08)) + (i===6 ? .46:0);
    front(i%2 ? '#89a1a8':'#b2bbb5', left,.4,left+.126,height,z);
    front('#647f8c', left,.4,left+.028,height-.022,z);
    for (let h=.53; h<height-.04; h+=.068) line('#dcecea99', 1.35,[left+.041,h,z],[left+.111,h,z]);
  }
  for (let i=0; i<14; i++) {
    const a=-3.34+i*.19, h=.65+.31*(1+Math.cos(i*3.72));
    poly(i%2 ? '#477574':'#628179', [[a,.4,z],[a+.035,h-.22,z],[a+.1,h,z],[a+.175,h-.25,z],[a+.19,.4,z]]);
  }
  poly('#ffffff31', [[-3.34,.4,z],[-3.34,1.08,z],[-2.32,2.69,z],[-1.89,2.69,z]]);
  poly('#e1f6ff26', [[-1.53,.4,z],[-1.75,.4,z],[-.66,2.43,z],[-.66,1.98,z]]);
  for (let i=1; i<4; i++) {
    const a = -3.35+i*.675;
    front('#182c34',a-.018,.4,a+.022,2.69,z);
    line('#bdc4bd',1,[a+.021,.4,z],[a+.021,2.69,z]);
  }
  for (const h of [1.00, 1.87, 2.46]) {
    front('#203037',-3.34,h-.018,-.66,h+.015,z);
    line('#a2b1b0',1,[-3.34,h+.015,z],[-.66,h+.015,z]);
  }
  box(-3.45,.295,0,2.90,.06,.24,'#6c5245','#4c382c','#f6d0a2');
  flat('#e9decc',-3.34,.10,-.66,.19,.356);
}

// An oversized example target. Real jobs must use their measured black edge.
function printTarget({front}, {center: [x,y,z], size}) {
  const grid = markerGrid(), pitch = size / grid.length;
  const left=x-size/2, top=y+size/2, pad=pitch*1.3;
  front('#28242147', left-pad+.02, top-size-pad-.02, left+size+pad+.02, top+pad-.02, z);
  front('#fff', left-pad, top-size-pad, left+size+pad, top+pad, z);
  front('#101012', left, top-size, left+size, top, z);
  grid.forEach((row, i) => row.forEach((black, j) => {
    // Overlap adjacent light cells to avoid antialiasing seams inside a run.
    if (black) return;
    front('#fff', left+j*pitch, top-(i+1)*pitch, left+(j+1+(row[j+1] ? 0 : .25))*pitch, top-i*pitch, z);
    if (!grid[i+1][j]) front('#fff', left+j*pitch, top-(i+1.25)*pitch, left+(j+1)*pitch, top-(i+.75)*pitch, z);
  }));
}

function printOnWall({poly, front, line}) {
  // Framed study of a terracotta arch, in front of the wall assembly.
  const x = 1.79;
  front('#3d282030',x-.53,1.10,x+.69,2.50,.02);
  front('#443730',x-.59,1.15,x+.59,2.55,.03);
  front('#ece1cf',x-.566,1.174,x+.566,2.526,.035);
  front('#ba6242',x-.46,1.28,x+.46,2.42,.036);
  function arch(a, radius, fill) {
    const p = [[a+radius,1.28,.04]];
    for (let i=0; i<=24; i++) {
      const t = Math.PI * i / 24;
      p.push([a + radius*Math.cos(t), 1.88+radius*Math.sin(t), .04]);
    }
    p.push([a-radius,1.28,.04]);
    poly(fill,p);
  }
  arch(x, .34, '#edc793');
  arch(x-.045, .295, '#3b5b60');
  arch(x, .25, '#f4e3bd');
  for (let i=0; i<7; i++) {
    const y = 1.28+.054*i;
    front('#447377',x-.25+.04*i,y,x+.25,y+.054,.045);
    line('#153f48',1.5,[x-.25+.04*i,y,.045],[x+.25,y,.045]);
  }
  poly('#ffffff12', [[x-.566,1.22,.05],[x-.566,2.526,.05],[x+.41,2.526,.05]]);
}

function plant({poly, oval, fade, line}) {
  const x=2.92, z=.69;
  oval('#2b190d4a',[x-.06,0,z-.04],.62,.39);
  oval('#231b1777',[x,0,z],.38,.31);
  const ceramic = fade([x-.34,0,z],[x+.34,0,z],'#a7937a','#ebd2b0','#d8bd9a','#a68d73','#665547');
  poly(ceramic,[[x-.34,.57,z],[x-.275,.035,z],[x+.275,.035,z],[x+.34,.57,z]]);
  oval(ceramic,[x,.035,z],.275,.275);
  oval('#f2ddbf',[x,.57,z],.34,.34);
  oval('#403831',[x,.57,z],.305,.305);
  for (let i=0; i<24; i++) {
    const angle=i*2.4, radius=.22+.54*(1-i/24);
    const dx=radius*Math.cos(angle), dz=radius*Math.sin(angle);
    const tip=[x+dx,.93+.07*i+.22*Math.cos(i*2.1),z+dz];
    const mid=[x+dx*.48, .57+(tip[1]-.57)*.8, z+dz*.46];
    const root=[x+dx*.12,.57,z+dz*.12];
    const left=[mid[0]-.118,mid[1]+dx*.39,mid[2]+.02];
    const right=[mid[0]+.118,mid[1]-dx*.39,mid[2]-.02];
    const stem=[mid[0]-.04,mid[1]-.30,mid[2]-.04];
    line('#314732',2.5,root,stem,mid);
    poly(i%2 ? '#4b7145':'#718746',[stem,left,tip,mid]);
    poly(i%3 ? '#22463a':'#3c623b',[stem,mid,tip,right]);
  }
}

function draftingTable({box, poly, line, flat, oval, fade}) {
  const iron = ['#293638','#132124','#597371'];
  oval('#38271940',[-.94,.001,1.38],1.75,.8);
  poly('#1f1b1666',[[-2.29,.001,.88],[.37,.001,.88],[1.14,.001,2.58],[-1.47,.001,2.58]]);
  for (const x of [-2.05,.095]) {
    for (const z of [1.05,1.67]) {
      box(x,0,z,.088,.71,.088,...iron);
    }
    box(x,.024,1.05,.088,.065,.69,...iron);
  }
  box(-2.27,.71,.91,2.65,.065,.98,'#a57142','#704933',
    fade([-2.27,.775,1.3],[.38,.775,1.4],'#f6d7a7','#bc8751'));
  for (let i=0; i<12; i++) {
    const z=.935+.08*i;
    line('#723a1a40',.85,[-2.27,.775,z],[.38,.775,z]);
  }
  // Study maquette and plan sheets.
  poly('#6f452c63', [[-1.74,.776,1.58],[-1.31,.776,1.79],[-.26,.776,1.79],[-.68,.776,1.03]]);
  line('#ffe5b8',1.5,[-2.27,.775,1.89],[.38,.775,1.89]);
  box(-1.74,.775,1.025,1.07,.024,.57,'#ad9574','#8d7a60','#efe5d0');
  const plaster=['#e9ddbf','#c3ac85','#fff6dc'];
  for (const [x,w,h] of [[-1.67,.22,.18],[-1.39,.26,.36],[-1.07,.31,.22]]) {
    box(x,.8,1.10,w,h,.27,...plaster);
    box(x-.025,.8+h,1.075,w+.05,.02,.32,...plaster);
    for (let y=.845; y<.78+h; y+=.067) {
      line('#7c786e',2.4,[x+.02,y,1.371],[x+w-.02,y,1.371]);
    }
  }
  flat('#5d432e5c',-.57,1.15,.094,1.73,.776);
  flat('#eae5d7',-.6,1.125,.064,1.705,.776);
  for (let i=0; i<5; i++) {
    const z=1.185+.10*i;
    line('#618392',1,[-.52,.778,z],[-.09,.778,z]);
  }
  for (const x of [-.52,-.34,-.25,-.09]) line('#618392',1,[x,.778,1.185],[x,.778,1.585]);

  // Pivoting desk lamp and a small task chair.
  oval('#1b2427',[-2,.785,1.28],.154,.145);
  line('#283236',5,[-2,.8,1.28],[-2.21,1.24,1.28],[-1.82,1.57,1.28]);
  line('#455957',3,[-1.96,.8,1.28],[-2.16,1.25,1.28],[-1.8,1.53,1.28]);
  poly('#263b3d',[[-1.91,1.55,1.28],[-1.79,1.63,1.28],[-1.56,1.45,1.28],[-1.84,1.29,1.28]]);
  line('#ffdf9e',4,[-1.83,1.29,1.28],[-1.56,1.45,1.28]);
  oval('#291a1742',[-.55,.001,2.25],.52,.36);
  for (const x of [-.78,-.32]) {
    line('#162a2d',6,[x,.54,2.35],[x,0,2.5]);
    line('#282c2d',6,[x,.54,2.18],[x,0,1.98]);
  }
  box(-.84,.44,1.94,.58,.10,.5,'#305552','#143637','#467773');
  box(-.85,.54,2.36,.60,.46,.12,
    fade([-.85,1,2.48],[-.32,.54,2.48],'#366a63','#204e4c','#133a3c'),'#183838','#4d7870');
  line('#4c7a72',1.8,[-.82,.57,2.48],[-.82,.97,2.48],[-.28,.97,2.48],[-.28,.57,2.48]);
}

export function drawRoom(ctx, room, phase = .5) {
  const {width, height} = ctx.canvas;
  const {pose, camera, project} = viewpoint(width, height, phase);
  const paint = painter(ctx, project, camera.fx / 900, pose.translation[1]);
  ctx.save();
  ctx.fillStyle = '#372e2c';
  ctx.fillRect(0, 0, width, height);
  architecture(paint);
  windowBay(paint, room.checkPoint);
  printOnWall(paint);
  plant(paint);
  draftingTable(paint);
  printTarget(paint, room.anchor);
  ctx.restore();
  return {pose, camera};
}
