// Orthographic millimetre model for Grace’s installation rehearsal. The
// rendering is an illustration. Only the planner may decide room eligibility.
const mint = '#79ffda', gold = '#ffca79', coral = '#ff845f';
const finite = (n, fallback) => Number.isFinite(n) ? n : fallback;
const bounded = (n, fallback, min, max) => Math.max(min, Math.min(max, finite(n, fallback)));
const textures = new WeakMap();

// Small deterministic quarter-sawn oak texture, generated once per canvas.
function oak(ctx) {
  if (textures.has(ctx)) return textures.get(ctx);
  const canvas = ctx.canvas.ownerDocument?.createElement('canvas') ??
    (typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1) : null);
  if (!canvas) return null;
  const w = canvas.width = 420, h = canvas.height = 620;
  const c = canvas.getContext('2d');
  const image = c.createImageData(w, h);
  let seed = 307;
  for (let y = 0; y < h; ++y) {
    for (let x = 0; x < w; ++x) {
      const i = 4 * (y * w + x);
      const t = x + Math.sin(y * .022 + x * .11) * .56 + 1.8 * Math.sin(y * .007 + x * .039);
      const saw = Math.sin(t * .78 + Math.sin(t * .11) * 8);
      const noise = ((seed = Math.imul(1664525, seed) + 1013904223 | 0) >>> 24) / 256;
      const v = 18 * Math.sin(t * .095) + 8 * Math.sin(1.9 * t) + 17 * saw +
        17 * Math.sin(t * .19) + (noise - .5) * 32 - (saw > .932 ? 40 : 0);
      image.data.set([180 + v, 122 + .89 * v, 70 + .69 * v, 255], i);
    }
  }
  c.putImageData(image, 0, 0);
  textures.set(ctx, canvas);
  return canvas;
}

/**
 * Draw an illustrative hotel minibar cutaway in the current canvas transform.
 * Dimensions are millimetres. +Z faces out of the niche, +Y points up.
 * placement 0..1 slides the appliance along Z. swing 0..1 rotates the door.
 */
export function drawCabinet(ctx, width, height, options = {}) {
  if (!(width > 0 && height > 0)) return;
  const { mode = 'fit', time = 0 } = options;
  const W = bounded(options.opening, 460, 240, 1200), a = W / 2;
  const U = bounded(options.unit, 405, 200, 1000), b = U / 2;
  const H = bounded(options.height, 560, 300, 1200);
  const D = bounded(options.depth, 500, 250, 1100);
  const h = bounded(options.unitHeight, U <= 390 ? 520 : 550, 250, 1150);
  const d = bounded(options.unitDepth, U <= 390 ? 446 : 466, 150, 1000);
  const pose = bounded(options.placement, 1, 0, 1);
  const sweep = bounded(options.swing, 0, 0, 1);
  const angle = bounded(options.angle, .43, -.76, .76);
  const scan = mode === 'scan', fault = mode === 'fail', inspect = mode === 'air';
  const travel = scan ? 0 : (1 - pose) * (d + 42);
  const z = 5 + travel, back = z - d + 25;
  const wall = 30, outer = a + wall;
  const c = Math.cos(angle), s = Math.sin(angle);
  const q = .337 + (mode === 'door' ? .13 : 0), r = Math.sqrt(1 - q * q);
  const side = angle > 0 ? 1 : -1;
  const open = sweep * Math.PI / 2;
  const dx = Math.cos(open), dz = Math.sin(open);
  const doorEnd = [-b + U * dx, 0, z + 25 + U * dz];
  const project = ([x, y, depth]) => [x * c - depth * s, (depth * c + x * s) * q - y * r];
  const bounds = [];
  for (const dir of [1, -1]) {
    for (const deep of [-D - 20, 14]) {
      for (const y of [-64, H + 52]) bounds.push(project([dir * (outer + 12), y, deep]));
    }
    for (const y of [0, h]) bounds.push(project([dir * b, y, z + 55]));
  }
  bounds.push(project(doorEnd), project([doorEnd[0], h, doorEnd[2]]));
  if (inspect) bounds.push(project([-side * .62 * a, H + 115, -D + 28]));
  const xs = bounds.map(p => p[0]), ys = bounds.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const scale = Math.min(width * .90 / (x1 - x0), height * .90 / (y1 - y0));
  ctx.save();
  ctx.translate((width - (x1 + x0) * scale) / 2, (height - (y1 + y0) * scale) / 2);
  ctx.scale(scale, scale);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const grain = oak(ctx);
  const fill = (x,y,w,k,color) => { ctx.fillStyle = color; ctx.fillRect(x,y,w,k); };
  function gradient(x,y,x2,y2,...colors) {
    const g = ctx.createLinearGradient(x,y,x2,y2);
    colors.forEach((v, i) => g.addColorStop(i / (colors.length - 1), v));
    return g;
  }
  const horiz = (w,...colors) => gradient(0,0,w,0,...colors);
  const vert = (k,...colors) => gradient(0,0,0,k,...colors);
  function stroke(pts,color,size=1.4,dash=[]) {
    ctx.beginPath();
    for (const p of pts) ctx.lineTo(...p);
    ctx.strokeStyle = color; ctx.lineWidth = size; ctx.setLineDash(dash);
    ctx.stroke(); ctx.setLineDash([]);
  }
  const line = (pts,...style) => stroke(pts.map(project),...style);
  function dot(x, y, radius, color) {
    ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x,y,radius,0,Math.PI*2); ctx.fill();
  }
  // Map a local 2D plane into the shared camera coordinates.
  function face(position, axisU, axisV, draw) {
    const p = project(position), u = project(axisU), v = project(axisV);
    if (Math.abs(u[0] * v[1] - u[1] * v[0]) < .001) return;
    ctx.save(); ctx.transform(...u,...v,...p); draw(); ctx.restore();
  }
  const down = [0,-1,0], across = [1,0,0], away = [0,0,-1];
  const front = (x,y,t,draw) => face([x,y,t],across,down,draw);
  const top = (x,y,t,draw) => face([x,y,t],across,away,draw);
  const panel = (x,y,t,draw) => face([x,y,t],away,down,draw);
  const brass = k => vert(k,'#f1d4a0','#ad8452','#624a32');
  function wood(w,k,shade) {
    if (grain) ctx.drawImage(grain,0,0,w,k);
    else fill(0,0,w,k,'#ba8254');
    fill(0,0,w,k,shade);
  }
  function outline(x,y,t,w,k,color) {
    const nodes = [[x,y,t],[x+w,y,t],[x+w,y+k,t],[x,y+k,t]];
    line([...nodes,nodes[0]],color,2.4);
    for (const p of nodes) { dot(...project(p),6,'#081921'); dot(...project(p),4,color); }
  }

  // Cast contact shadow and recessed plinth.
  top(0,-64,-D/2,()=>{
    ctx.save(); ctx.scale(W*.85, D*.85);
    const shadow = ctx.createRadialGradient(0,0,.28,0,0,1);
    shadow.addColorStop(0,'#01060be0'); shadow.addColorStop(1,'#01060b00');
    fill(-1,-1,2,2,shadow); ctx.restore();
  });
  panel(side*(outer-14),-20,-20,()=>fill(0,0,D-10,44,'#16191c'));
  front(14-outer,-20,-20,()=>{
    fill(0,0,2*outer-28,44,vert(44,'#141211','#52453b','#211b17'));
    fill(0,38,2*outer-28,2,'#b68f68');
  });
  // Back of the niche, ventilated base and power connection.
  front(-a,H,-D,()=>{
    wood(W,H,horiz(W,'#120a06ec','#2b1a0cbc','#130f0cee'));
    fill(0,0,W,H,vert(H,'#100d0ccc','#2b1f0900','#0606066b'));
    const x=W*.18, y=H*.39;
    fill(x-2,y,70,92,'#171b20'); fill(x,y,68,89,horiz(68,'#6b685e','#aaa79b'));
    for(const h of [23,65]) {
      dot(x+34,y+h,18,'#303339');
      for(const d of [-7,7]) fill(x+33+d,y+h-7,3,9,'#0e0c0a');
      dot(x+34,y+h+6,2.8,'#060a0b');
    }
    fill(W*.22,20,W*.56,43,'#130e0b');
    for(let i=0;i<6;i++) fill(W*.22,23+i*6,W*.56,2,'#726356');
  });
  panel(-side*a,H,0,()=>wood(D,H,horiz(D,'#42210e77','#0e0705ef')));
  top(-a,0,0,()=>wood(W,D,vert(D,'#71442855','#190f09e6','#110a08e5')));
  front(-outer,0,0,()=>{
    fill(0,0,2*outer,27,vert(27,'#dbaf7d','#83563c'));
    fill(wall+8,4,W-16,17,'#171819');
    for(let k=wall+13;k<wall+W-12;k+=7) fill(k,5,2.2,15,'#977658');
    fill(0,25,2*outer,2,'#f4c99c88');
  });
  function jamb(x) {
    front(x,H+20,0,()=>{
      wood(wall,H+20,horiz(wall,'#ffe3b659','#3e210c43'));
      fill(1,0,1.4,H+20,'#ffe7c7b7'); fill(wall-1.6,0,1.6,H+20,'#382312c0');
    });
  }
  jamb(side > 0 ? -outer : a);
  if(!scan) {
    if (travel > 30) {
      for (const sign of [-1,1]) line([[b*sign,3,0],[b*sign,3,z]],mint,2,[8,9]);
    }
    // Cabinet chassis and rear fins.
    top(-b,h,z,()=>{
      fill(0,0,U,z-back,vert(z-back,'#4e5a60','#27343c','#10171d'));
      for(let j=0;j<11;j++) fill(20,z-back-110+j*8,U-40,4,'#080d12');
    });
    panel(side*b,h,z,()=>{
      fill(0,0,z-back,h-4,horiz(z-back,'#334149','#111820','#212a31'));
      fill(0,0,z-back,h-4,vert(h,'#d7edff2b','#19252d00','#06070966'));
      for (let i=0;i<9;i++) fill(z-back-112+i*9,h-113,4,71,'#070b0e');
      fill(0,0,2,h-4,'#ffffff30');
    });
    // Interior, wire racks and bottles beneath the glass.
    front(-b,h,z,()=>{
      fill(0,0,U,h,horiz(U,'#24313a','#687884','#16222c'));
      fill(4,3,U-8,h-9,'#070d13');
      fill(18,22,U-36,h-84,vert(h,'#91a7b4','#2f5262','#172937'));
      fill(18,22,U-36,h-84,horiz(U,'#02111de6','#08273435','#02111dd5'));
      fill(U*.24,23,U*.52,5,'#defaf9');
      const rack=U/7.9;
      for(let j=0;j<2;j++){
        const y=(h-75)*(.53+.47*j);
        for(let i=0;i<6;i++){
          const x=(i-2.5)*rack+U/2, l=(h-75)*(.27+.019*((i+j)%3)), k=rack*.37;
          const color=['#60b0af','#cd883c','#74b7c2','#80998c'][(j*2+Math.floor(i/2))%4];
          ctx.save(); ctx.translate(x,y);
          const glass = gradient(-k,0,k,0,'#122327',color,'#162f32');
          fill(-k*.35,-l*1.35,.7*k,.5*l,glass);
          ctx.fillStyle=glass; ctx.beginPath();ctx.roundRect(-k,-l,2*k,l,[k,k,5,5]);ctx.fill();
          fill(-k*.49,-l*1.36,k*.98,l*.093,'#d4c5a3');
          fill(-k,-l*.68,2*k,l*.39,i===2?'#ba874f':'#c6d0c8');
          dot(0,-l*.54,4,'#557078');
          fill(-k*.68,-l*.90,2.5,l*.83,'#e5ffff59');
          ctx.restore();
        }
        fill(15,y,U-30,8,vert(8,'#b4cdd5','#4b626c','#18323d'));
      }
      for(let j=0;j<6;j++) fill(25,h-52+j*7,U-50,3,'#34454c');
      for(const k of [15,U-25]) fill(k,h-3,12,3,'#21232a');
    });
  }
  // Near cabinet wall occludes the inserted body. Air mode is an X-ray.
  ctx.save(); if(inspect) ctx.globalAlpha=.31;
  panel(side*outer,H+20,0,()=>{
    wood(D,H+46,horiz(D,'#2d15065b','#23130693','#3a1f0e57'));
    for(let j=9;j<D;j+=19) {
      fill(j,0,4,H+46,'#28160bb0');
      fill(j+4,0,1.5,H+46,'#ffe4b487');
    }
    fill(0,0,D,H+46,vert(H,'#1208019e','#00000000','#0000004a'));
  });
  ctx.restore();
  jamb(side>0 ? a : -outer);
  // Stone top with a narrow metal reveal and an exhaust slot.
  const half=outer+11;
  panel(side*half,H+52,12,()=>fill(0,0,D+27,32,vert(32,'#585c61','#25272b')));
  front(-half,H+52,12,()=>{
    fill(0,0,2*half,32,vert(32,'#76777b','#3c4044','#262b30'));
    fill(0,30,2*half,4,brass(4)); fill(0,0,2*half,1.7,'#faf0e0a6');
  });
  front(-a,H+20,0,()=>fill(0,0,W,20,horiz(W,'#68452c','#bd8a5a','#644328')));
  top(-half,H+52,12,()=>{
    fill(0,0,half*2,D+27,gradient(0,0,2*half,D,'#3f484e','#777c7e','#444b50'));
    ctx.save();ctx.beginPath();ctx.rect(0,0,2*half,D+27);ctx.clip();
    for(let i=0;i<17;i++){
      const x=22+120*Math.sin(i*34)+i*61;
      stroke(Array.from({length:32},(_,j)=>[x-13*j+9*Math.sin(i+j*.5)+4*Math.cos(j*2.8),j*42]),'#f3f8fc28',.6+i%3);
    }
    ctx.restore();
    fill(half*.37,D-38,half*1.26,43,'#11191f');
    for(let i=0;i<5;i++) fill(half*.37,D-36+i*8,half*1.26,3,'#70777b');
  });
  if (!scan) {
    // Door rotates around a left hinge, including its glass and pull.
    const tangent=[dx,0,dz], normal=[-dz,0,dx];
    const hinge=(u,v,t)=>[-b+dx*u-dz*t,v,z+dz*u+dx*t];
    if (mode==='door') {
      const arc=Array.from({length:56},(_,i)=>[U*Math.cos(i*Math.PI/110)-b,-10,z+U*Math.sin(i*Math.PI/110)]);
      line(arc,mint,3,[9,7]);
      line([arc[0],[-b,-10,z],arc.at(-1)],'#76ffdc77',1.6);
    }
    const plane = (u,v,t,f) => face(hinge(u,v,t),tangent,down,f);
    const frontVisible = Math.cos(angle+open)>=0;
    plane(0,h,frontVisible?25:0,()=>{
      fill(0,0,U,h-5,gradient(0,0,U,h,'#a1cbd465','#20303d80','#020b1685','#61819155'));
      const glass=gradient(0,0,U,h,'#f6ffff26','#7fc6d818','#ffffff25','#69889103','#d4ecff14');
      glass.addColorStop(.37,'#def6ff45');glass.addColorStop(.373,'#d6f7ff00');
      fill(0,0,U,h-5,glass);
      const rail=32;
      const metal=gradient(0,0,U,h,'#50616a','#131d23','#0a1119','#26343d','#070d10');
      fill(0,0,U,rail,metal);fill(0,h-67,U,62,metal);
      fill(0,0,rail,h-5,metal);fill(U-rail,0,rail,h-5,metal);
      stroke([[rail,rail],[U-rail,rail],[U-rail,h-67],[rail,h-67],[rail,rail]],'#ccede987',1.35);
      fill(0,0,U,2,'#a2b1b4');fill(0,0,2,h-5,'#98a7ac');
      for(let i=0;i<5;i++)fill(20,h-51+6*i,U-40,2.7,'#0008');
      fill(25,11,26,10,'#07161d');dot(30,16,2.5,mint);
      if(frontVisible){
        fill(U-30,h*.2,21,h*.38,'#05090a91');
        fill(U-28,h*.208,13,h*.36,horiz(U,'#695344','#bea477'));
        fill(U-28,h*.208,3,h*.36,'#f5ddb0');
      }
    });
    const nearEdge=Math.sin(angle+open)>0?U:0;
    face(hinge(nearEdge,h,0),normal,down,()=>fill(0,0,25,h-5,horiz(25,'#090d14','#43515a','#131a20')));
    face(hinge(0,h,0),tangent,normal,()=>fill(0,0,U,25,vert(25,'#11171c','#52636e')));
  }

  // Animated inspection overlays. They describe inspection intent only.
  if(scan){
    outline(-a,0,0,W,H,mint);
    const y=(.5+.46*Math.sin(time*2.8))*H;
    top(-a,y,0,()=>fill(0,0,W,D,vert(D,'#57ffd65b','#72ffe11c')));
    line([[-a,y,0],[a,y,0]],mint,3.2);
    line([[-a,y,0],[-a,y,-D],[a,y,-D],[a,y,0]],'#67ffd499',1.6);
    for (let i=-a+10;i<a;i+=22) {
      for(let j=14;j<H;j+=25){
        const diff=Math.abs(j-y);
        if(diff<100) dot(...project([i,j,-D]),2.4-diff*.015,'#88fbe5a1');
      }
    }
    const p=project([-a,H*.55,0]),v=project([a,H*.55,0]);
    stroke([p,v],mint,2.5);
    dot(...p,5,mint); dot(...v,5,mint);
    ctx.save();
    ctx.translate((p[0]+v[0])/2,(p[1]+v[1])/2);
    ctx.rotate(Math.atan2(v[1]-p[1],v[0]-p[0]));
    ctx.font='600 30px Inter, sans-serif';
    // Avoid labelling a clamped drawing dimension as a real opening.
    const txt=options.opening == null && 'opening' in options ? '—' :
      Math.round(finite(options.opening,W))+' mm';
    const size=ctx.measureText(txt).width+34;
    ctx.fillStyle='#081921f7';ctx.beginPath();ctx.roundRect(-size/2,-25,size,50,9);ctx.fill();
    ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle=mint;ctx.fillText(txt,0,1);
    ctx.restore();
  }
  if(inspect) {
    const x=side*(outer+2);
    const airPath=[[x,-14,0],[x,-14,-D+44],[x,12,-D+18],[x,H+56,-D+18]];
    const flow=(pts,color)=>{
      line(pts,'#04142099',10);line(pts,color,4);
      let offset=time*105;
      for(let i=1;i<pts.length;i++){
        const [ax,ay]=project(pts[i-1]),[bx,by]=project(pts[i]);
        const dist=Math.hypot(bx-ax,by-ay);
        for(let d=(offset%80+80)%80;d<dist;d+=80){
          const u=ax+(bx-ax)*d/dist,v=ay+(by-ay)*d/dist;
          ctx.save();ctx.translate(u,v);ctx.rotate(Math.atan2(by-ay,bx-ax));
          stroke([[-9,-9],[1,0],[-9,9]],color,5);ctx.restore();
        }
        offset-=dist;
      }
    };
    flow(airPath,mint);
    for(const k of [-.62,0,.62])flow([[k*a,H+56,-D+28],[k*a,H+115,-D+28]],gold);
  }
  if(fault||mode==='done'){
    const color=fault?coral:mint;
    if(fault){
      const offset=U>W?W:U;
      for (const dir of [-1,1]){
        const loc=dir*offset*.5;
        front(loc-8,h,z+29,()=>fill(0,0,16,h,'#ff4a154d'));
      }
    }
    outline(-b,0,z+25,U,h,color);
    const [x,y]=project([b*.77,h*.18,z+25]);
    const radius=U*.106;
    dot(x,y,radius+7,'#041624d0');dot(x,y,radius,color);
    ctx.save();ctx.translate(x,y);ctx.scale(radius,radius);
    if(fault) {
      stroke([[-.35,-.35],[.35,.35]],'#441709',.16);
      stroke([[.35,-.35],[-.35,.35]],'#441709',.16);
    }else stroke([[-.46,0],[-.13,.34],[.5,-.35]],'#063527',.17);
    ctx.restore();
  }
  ctx.restore();
}
