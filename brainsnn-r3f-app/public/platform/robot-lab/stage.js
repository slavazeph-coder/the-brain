// Orthographic projection of the actual receipt. The clamp icon follows the tool centre,
// with no synthetic arm joints or interpolation between unknown states.
function drawTabletop(canvas, run, frame, overhead) {
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height || !run) return;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const pixels = Math.round(width * ratio), lines = Math.round(height * ratio);
  if (canvas.width !== pixels || canvas.height !== lines) {
    canvas.width = pixels;
    canvas.height = lines;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.lineJoin = ctx.lineCap = 'round';
  const { bounds: [bx, by], pick, place, obstacles, radius } = run.scene;
  const { actions, passed } = run.receipt.result;
  const points = [[...run.request.start, 0], ...actions];
  const tool = points[frame], [x, y, z, closed] = tool;
  const rise = overhead ? 0 : 0.82;
  const depth = overhead ? 1 : 0.57;
  const yaw = overhead ? 0 : 0.39;
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  const raw = ([a,b,c]) => [a*cos + b*sin, (a*sin - b*cos)*depth - c*rise];
  const corners = (x1,y1,x2,y2,z) => [[x1,y1,z],[x2,y1,z],[x2,y2,z],[x1,y2,z]];
  const fit = [
    ...corners(0,0,bx,by,-0.022), ...corners(0,0,bx,by,0),
    ...obstacles.flatMap(([a,b,,d,e,f]) => corners(a,b,d,e,f)),
    ...points.map(([a,b,c]) => [a,b,c+0.1]), pick, place
  ].map(raw);
  const us = fit.map(p => p[0]), vs = fit.map(p => p[1]);
  const left = Math.min(...us), right = Math.max(...us), low = Math.max(...vs), high = Math.min(...vs);
  const k = Math.min((width - 50)/(right-left), (height - 36)/(low-high));
  const project = p => {
    const [u,v] = raw(p);
    return [width/2 + k*(u-(left+right)/2), height/2 + k*(v-(high+low)/2) - 5];
  };
  function shape(vertices, stroke, fill, line = 1) {
    ctx.beginPath();
    vertices.forEach((p,i) => {
      const xy = project(p);
      if (i) ctx.lineTo(...xy);
      else ctx.moveTo(...xy);
    });
    if (fill) {
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = line;
      ctx.stroke();
    }
  }
  function block([x1,y1,z1,x2,y2,z2], [front,side,top,edge]) {
    const bottom = corners(x1,y1,x2,y2,z1), cap = corners(x1,y1,x2,y2,z2);
    if (!overhead) {
      for (const i of [0,1]) {
        shape([bottom[i],bottom[i+1],cap[i+1],cap[i]],edge,i ? side : front);
      }
    }
    shape(cap, edge, top);
  }
  function dot(p, size, fill, stroke) {
    ctx.beginPath();
    ctx.arc(...project(p), size, 0, Math.PI*2);
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }
  function legend(p, value, rotation) {
    ctx.save();
    ctx.translate(...project(p));
    ctx.rotate(rotation);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#a8b6c6';
    ctx.font = '11px ui-monospace, monospace';
    ctx.fillText(value, 0, 0);
    ctx.restore();
  }
  // Metric work surface. Choose a grid interval that stays legible across site sizes.
  const grid = Math.max(bx,by) / 12;
  const step = [0.01,0.02,0.05,0.1,0.2,0.5,1].find(v => v >= grid) || grid;
  block([0,0,-0.016,bx,by,0],['#172532','#101b26','#1c2e3c','#486077']);
  for (let a = step; a < bx; a += step) shape([[a,0,0],[a,by,0]], '#2e4659');
  for (let b = step; b < by; b += step) shape([[0,b,0],[bx,b,0]], '#2e4659');
  shape([...corners(0,0,bx,by,0),[0,0,0]], '#658198');
  const angle = Math.atan2(sin*depth, cos);
  legend([bx/2,-20/k,-0.016], `${Math.round(bx*1000)} mm`, angle);
  legend([-14/k,by/2,0], `${Math.round(by*1000)} mm`, Math.atan2(-cos*depth,sin));
  // Pick and release footprints stay visible during playback.
  const [px,py] = pick, [tx,ty] = place, r = radius;
  shape(corners(px-1.65*r,py-1.65*r,px+1.65*r,py+1.65*r,0),'#68eaff80','#68eaff14');
  const w = 2.45*r;
  block([tx-w,ty-w,0,tx+w,ty+w,0.007],['#57488c','#463f79','#453e73','#bba8ff']);
  shape(corners(tx-w*0.82,ty-w*0.82,tx+w*0.82,ty+w*0.82,0.008),'#bba8ff','#2a2652');
  for (const box of [...obstacles].sort((a,b) => raw(a)[1]-raw(b)[1])) {
    const [a,b,,d,e,f] = box;
    block(box, ['#a7622dc9','#8c5125c9','#e7a64fce','#ffc67b']);
    for (let j = 0; j < 8; j++) {
      shape([[a,b+(e-b)*j/8,f],[d,b+(e-b)*(j+1)/8,f]], '#704326', 0, 1.5);
    }
  }
  // X-ray path overlay for comparing accepted and rejected proposals.
  const tint = passed ? '#68eaff' : '#ffaaa1';
  const lineWidth = width > 500 ? 2.7 : 2;
  ctx.setLineDash([2,6]);
  shape(points.map(([a,b]) => [a,b,0]),'#9eb9c790',null,1.5);
  ctx.setLineDash([6,5]);
  shape(points,tint,null,lineWidth);
  ctx.setLineDash([]);
  if (frame) shape(points.slice(0,frame+1),tint,null,lineWidth+1);
  for (const p of [points[0], pick, place]) dot(p,4,'#122130',tint);
  if (!overhead) {
    ctx.setLineDash([3,4]);
    shape([tool,[x,y,0]], '#c9d4e4');
    ctx.setLineDash([]);
  }
  dot([x,y,0], 7,'#06060a4d');
  // No claim about drop location. Failed runs show only the proposed tool motion.
  const firstGrip = points.findIndex(p => p[3] === 1);
  const released = firstGrip !== -1 && frame > firstGrip && !closed;
  const [ox,oy,oz] = !passed ? pick : (closed ? tool : (released ? place : pick));
  block([ox-r,oy-r,oz-r,ox+r,oy+r,oz+r],['#22aec4','#16869d','#8deefe','#adf5ff']);
  const gap = r + (closed ? 0 : 0.009);
  const metal = ['#99adbf','#647789','#e8f3fb','#e4f1fb'];
  const graphite = ['#354355','#202f42','#42556d','#91a4b8'];
  for (const side of [-1,1]) {
    const a = x+side*gap, b = a+side*0.009;
    block([Math.min(a,b),y-0.011,z-r/2,Math.max(a,b),y+0.011,z+0.045],metal);
  }
  if (!overhead) {
    block([x-gap-0.012,y-0.016,z+0.045,x+gap+0.012,y+0.016,z+0.068],graphite);
    block([x-0.015,y-0.012,z+0.068,x+0.015,y+0.012,z+0.09],metal);
    shape([[x-0.008,y-0.016,z+0.055],[x+0.008,y-0.016,z+0.055]],tint,null,3);
  } else {
    dot(tool,3,'#fcfcff');
  }
}
