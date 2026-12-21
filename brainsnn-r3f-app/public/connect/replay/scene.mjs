// The clock is illustrative. Positions always come from the selected planner
// polyline, never from a hand-drawn animation or an unreviewed floor.
import { normalizeWorld, planningGate } from '../../world/core.mjs';
import { createRoutePlayback } from '../../world/game-motion.mjs';

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const mint = '#6affdb', coral = '#ff997f';

export function sceneTrip({ site, baseline, current, strategy, config,
  clearanceSeconds = config?.clearanceSeconds ?? 90, speed = config?.speed, blocked,
  cart = true, cartState = config?.cart ?? (cart ? 'blocked' : 'clear') }) {
  const unknown = cartState === 'unknown';
  const active = cartState === 'clear' ? [] : site?.additions || [];
  if (config?.fault) return { active, unknown, reason: 'Simulation stopped' };
  const waiting = active.length > 0 && strategy === 'wait';
  const route = active.length && !waiting ? current : baseline;
  const world = site?.world;
  if (unknown || blocked || !world || !site?.robot || !site?.goal || planningGate(world) ||
      !route?.route?.length || (route.status && route.status !== 'planned')) {
    return { active, unknown, reason: unknown ? 'Last known position · replay held' : 'No route to preview' };
  }
  const path = createRoutePlayback(route.route);
  // Hold upstream of the first temporary obstacle. Even on a tangential
  // approach, never show the moving robot crossing an uncleared footprint.
  const robot = site.robot;
  const radius = Math.hypot(robot.width, robot.depth) / 2 + robot.margin + .15;
  const near = p => active.some(o => p.x >= o.x - radius && p.x <= o.x + o.w + radius &&
    p.z >= o.z - radius && p.z <= o.z + o.d + radius);
  let hold = 0;
  if (waiting) {
    const steps = Math.ceil(path.length / Math.min(.1, radius / 2));
    for (let i = 1; i <= steps; i++) {
      if (near(path.sample(i / steps))) break;
      hold = i / steps;
    }
    // Waiting is a policy assumption even if the obstruction sits off-route.
    if (hold === 1) hold = 0;
  }
  const travel = path.length / Math.max(.01, speed || robot.speed);
  const delay = waiting ? Math.max(0, clearanceSeconds) : 0;
  return {
    active, points: route.route, length: path.length, waiting,
    duration: clamp((travel + delay) / 5, 7, 20),
    sample(fraction) {
      const t = clamp(fraction, 0, 1), seconds = (travel + delay) * t;
      const elapsed = clamp(seconds - travel * hold, 0, delay);
      const paused = waiting && seconds >= travel * hold && elapsed < delay;
      const cleared = waiting && elapsed === delay && seconds >= travel * hold;
      const pose = path.sample(paused ? hold : t === 1 ? 1 : travel ? (seconds - elapsed) / travel : 0);
      return { ...pose, paused, cleared };
    },
  };
}

// Orthographic cutaway. The fixed floor and its furnishings are drawn once
// per camera/size/plan so even a phone without WebGL can follow the robot.
function floorLayer({site, baseline, trip, width, height, camera, ratio}) {
  const {goal} = site;
  const robot = trip.stoppedRobot ?? site.robot;
  const world = normalizeWorld(site.world);
  const overhead = camera === 'Plan', follow = camera === 'Follow';
  const a = overhead ? 0 : .285;
  const sin = Math.sin(a), cos = Math.cos(a);
  const pitch = overhead ? 1 : .67, rise = Math.sqrt(1 - pitch * pitch);
  const size = Math.max(.1, Math.min((width - 18) / (world.width * cos + world.depth * sin),
    (height - 14) / ((world.depth * cos + world.width * sin) * pitch + 2.9 * rise)));
  const center = [width / 2, height / 2 + .7 * size * rise];
  const project = (x,z,y = 0) => [
    center[0] + ((x - world.width / 2) * cos - (z - world.depth / 2) * sin) * size,
    center[1] + (((z - world.depth / 2) * cos + (x - world.width / 2) * sin) * pitch - y * rise) * size,
  ];
  const zoom = follow ? 2.45 : 1;
  const scale = Math.min(ratio * zoom, 2400 / width, 1800 / height);
  const layer = document.createElement('canvas');
  layer.width = width * scale; layer.height = height * scale;
  let ctx = layer.getContext('2d');
  ctx.scale(scale, scale);
  function shape(points, color, stroke, line = 1, closed = true) {
    ctx.beginPath();
    for (const [x,y] of points) ctx.lineTo(x,y);
    if (closed) ctx.closePath();
    if (color) { ctx.fillStyle = color; ctx.fill(); }
    if (stroke) { ctx.lineWidth = line; ctx.strokeStyle = stroke; ctx.stroke(); }
  }
  function rect(x,z,w,d,y) {
    return [project(x,z,y),project(x+w,z,y),project(x+w,z+d,y),project(x,z+d,y)];
  }
  function prism(base, top, surface, front, side) {
    shape([base[1],base[2],top[2],top[1]], side);
    shape([base[2],base[3],top[3],top[2]], front);
    shape(top, surface, '#e1faff32', .65);
  }
  const box = (x,z,w,d,h,color,front='#395572',side='#203953',y=0) =>
    prism(rect(x,z,w,d,y),rect(x,z,w,d,y+h),color,front,side);
  function shadow(x,z,w,d,y=.01) {
    ctx.save();
    ctx.shadowColor = '#000b'; ctx.shadowBlur = Math.max(2, size * .28);
    shape(rect(x+.1,z+.17,w,d,y),'#02111d90'); ctx.restore();
  }
  function disc([x,y],r,fill,stroke) {
    ctx.beginPath(); ctx.arc(x,y,r,0,Math.PI*2); ctx.fillStyle=fill; ctx.fill();
    if (stroke) {ctx.strokeStyle=stroke; ctx.lineWidth=1; ctx.stroke();}
  }
  function line(points, stroke, w=1) { shape(points, null, stroke, w, false); }
  // The furniture below identifies only the authored hotel. Imported rooms
  // retain their own obstacle boxes, unknown guards and floor polygon.
  const hotel = world.name === 'Hotel service level / Linen run' && world.provenance === 'authored' &&
    world.width === 21 && world.depth === 14;
  function furnish(o) {
    const {x,z,w,d,id} = o;
    const height = z ? .65 : 1.9;
    box(x,z,w,d,.16,'#1e3a50');
    box(x,z,w,.15,height,'#88a9c2','#3c617e');
    box(x,z,.14,d,1.25,'#7096b0','#28445e','#335873');
    box(x+w-.14,z,.14,d,1.25,'#7096b0');
    box(x+.25,z+.16,w-.5,.04,.07,'#affdf3','#87ffed','#87ffed',height-.22);
    const glow = ctx.createRadialGradient(...project(x+w/2,z+.35,1),0,...project(x+w/2,z+.35,1),size*2.8);
    glow.addColorStop(0,'#64c4ff50'); glow.addColorStop(1,'#4abaff00');
    shape(rect(x+.16,z+.18,w-.32,Math.min(2,d-.2),.2),glow);
    if (id === 'laundry') {
      for (let i=0;i<4;i++) {
        const left=x+.43+i*1.18;
        box(left,z+.25,1.09,1,1.17,'#d4e4ed','#95aebe','#53748d',.16);
        disc(project(left+.54,z+1.26,.74),size*.32,'#253f59','#b2d2e6');
        disc(project(left+.54,z+1.26,.74),size*.19,'#507995');
      }
    } else if (id === 'east') {
      for (let i=0;i<2;i++) {
        const left=x+.54+i*2.41;
        box(left,z+1.37,1.93,.65,2.5,'#88a9c2','#183144','#102436',.16);
        for (const shift of [.12, .98]) box(left+shift,z+2.03,.83,.08,2,'#bdd2df','#7798b0','#42586c',.16);
        box(left+.77,z+2.03,.38,.12,.12,mint,mint,mint,2.3);
      }
    } else if (id === 'staff' || id === 'office') {
      for (const dx of [1, w-1.7]) {
        box(x+dx,z+.91,.68,.64,.61,'#6db5ad','#2c7973','#1d635e',.16);
        box(x+dx,z+.81,.68,.12,.89,'#85c9c0','#599e98','#427d77',.16);
      }
      box(x+.6,z+1.64,w-1.2,.97,.6,'#c19d78','#896e58','#645649',.16);
      if (id === 'office') box(x+w/2-.5,z+2.25,1,.1,.53,'#4bb7db','#86dafa','#4389be',.76);
    } else {
      for (let i=0;i<4;i++) {
        const left=x+.44+i*(w-.88)/4;
        box(left,z+.98,.83,.92,1.25,'#889db4','#52718d','#304e68',.16);
        for (const y of [.4,.87,1.34])
          box(left+.04,z+1.89,.74,.1,.06,'#c6d3df','#95b0c7','#5f7694',y);
      }
    }
    if (d > 5) {
      for (const offset of [.45,1.22,1.99]) box(x+offset,z+d-1,.69,.58,.63,'#c8dae5','#8aa8bc','#52718d',.16);
      box(x+w-.98,z+d-1,.57,.58,.6,'#72c8b0','#3d917f','#297567',.16);
    }
    box(x,z+d-.14,w,.14,.58,'#789bb7');
  }
  const plane = world.floor || [[0,0],[world.width,0],[world.width,world.depth],[0,world.depth]];
  const verts = plane.map(p=>project(...p));
  ctx.lineJoin='round';
  shape(plane.map(p=>project(...p,-.48)),'#12283e','#39526a');
  for (let i=0;i<verts.length;i++) {
    const j=(i+1)%verts.length;
    shape([verts[i],verts[j],project(...plane[j],-.48),project(...plane[i],-.48)],'#132b40');
  }
  const floor = ctx.createLinearGradient(0,0,0,height);
  floor.addColorStop(0,'#35566c'); floor.addColorStop(1,'#1d344a');
  shape(verts,floor,'#81a0be');
  ctx.save(); ctx.clip();
  for (let i=1;i<world.width;i++) line([project(i,0),project(i,world.depth)],'#a7efff20',.7);
  for (let i=1;i<world.depth;i++) line([project(0,i),project(world.width,i)],'#a7efff20',.7);
  ctx.restore();
  const ordered = [...world.objects].sort((a,b) => (a.z-b.z)*cos+(a.x-b.x)*sin);
  for (const o of ordered) {
    const {x,z,w,d} = o;
    if (o.kind === 'unknown' || o.kind === 'no-go') {
      shape(rect(x,z,w,d,0),'#101f30','#8093ad');
      ctx.save(); ctx.clip();
      for (let i=-d; i<w; i+=.35) line([project(x+i,z+d), project(x+i+d,z)],'#6e8aa8');
      ctx.restore(); continue;
    }
    shadow(x,z,w,d);
    if (hotel && w>4 && d>3) furnish(o);
    else box(x,z,w,d,Math.min(o.h??1,1.9),'#7492ad');
  }
  if (trip.points) {
    const pts = trip.points.map(p=>project(p.x,p.z));
    ctx.save(); ctx.lineCap='round';
    if (!trip.waiting && trip.active.length && baseline?.route?.length) {
      ctx.setLineDash([4,5]);
      line(baseline.route.map(p=>project(p.x,p.z)),'#f0f6ff9c',1.6);
      ctx.setLineDash([]);
    }
    line(pts,'#071c30',5.2);
    ctx.shadowBlur=10; ctx.shadowColor=mint;
    line(pts,mint,2.8);
    ctx.restore();
  }
  function endpoint(p) {
    const point = project(p.x,p.z);
    disc(point,5.8,'#0d3340',mint); disc(point,2.9,mint);
  }
  endpoint(world.start); endpoint(goal);
  function label(p,name,color,dy) {
    const [u,v] = project(p.x,p.z);
    const font=clamp(width*.018,11,14);
    ctx.font='600 '+font+'px Inter, Arial, sans-serif';
    const w=ctx.measureText(name).width+14, h=font+9;
    const x=clamp(u,w/2+3,width-w/2-3);
    const y=clamp(v+dy,h/2+3,height-h/2-3);
    line([[u,v+Math.sign(dy)*7],[x,y]],color,1);
    ctx.fillStyle='#061623ef';ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x-w/2,y-h/2,w,h,5);
    else ctx.rect(x-w/2,y-h/2,w,h);
    ctx.fill();
    ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle=color;
    ctx.fillText(name,x,y+.6);
  }
  function drawCart(o) {
    const {x,z,w,d} = o;
    shadow(x,z,w,d);
    if (trip.unknown) {
      ctx.save();ctx.setLineDash([3,2]);
      shape(rect(x,z,w,d,0),'#ff996a26',coral,1.7);ctx.restore();return;
    }
    if (!hotel) { box(x,z,w,d,Math.min(1.9,o.h??1),'#ffb494','#e47d5b','#873b32'); return; }
    for (const dz of [.18,.82]) disc(project(x+w,z+d*dz,.1),size*.12,'#09141b','#7290a9');
    box(x,z,w,d,.22,'#fc9f77','#b94e35','#843432');
    const height=Math.min(1.25,o.h??1);
    box(x+w*.08,z+d*.07,w*.84,d*.86,height,'#ffbb84','#ee7d57','#ae4938',.2);
    for (const dz of [.08,.86]) box(x+w*.9,z+d*dz,.06,.06,height+.12,'#fff0da','#f9ba95','#ae6144',.22);
    box(x+w*.9,z+d*.08,.07,d*.8,.06,'#fff0da','#f9ba95','#ae6144',height+.33);
    for (const t of [.1,.4,.7])
      box(x+w*.14,z+d*t,w*.72,d*.21,.07,'#ffe8c7','#f7a569','#faad77',height+.2);
  }
  function drawRobot(p) {
    const b = Math.cos(p.heading), s = Math.sin(p.heading);
    const w = robot.width/2, d = robot.depth/2;
    const foot = (y,scale) => [[-d,-w],[d,-w],[d,w],[-d,w]].map(([l,t]) =>
      project(p.x+(b*l-s*t)*scale,p.z+(s*l+b*t)*scale,y));
    const axis=project(p.x,p.z);
    ctx.save();ctx.lineJoin='round';
    disc(axis,Math.max(8,size*.7),'#28eac338',p.paused?coral:mint);

    shape(foot(0,1.05),'#011623');
    function body(y,h,k,color,side) {
      const bottom = foot(y,k), top = foot(y+h,k);
      for (let j=0;j<4;j++) {
        const next=(j+1)%4;
        if (bottom[j][0] > bottom[next][0])
          shape([bottom[j],bottom[next],top[next],top[j]],j===1?'#193752':side);
      }
      shape(top,color,'#0d273d',.4);
    }
    body(.05,.23,1,'#2f4b65','#16344a');
    body(.28,.7,.92,'#e8f5ff','#b1cbdb');
    body(.98,.2,.92,'#18344c','#102335');
    const sensor = foot(1.09,.94);
    if (sensor[1][0] > sensor[2][0]) line([sensor[1],sensor[2]],p.paused?coral:mint,1.5);
    body(1.18,.09,.86,'#fff','#c8ecfe');
    disc(project(p.x,p.z,1.34),Math.max(2.5,size*.15),p.paused?coral:'#037870',mint);
    ctx.restore();
  }
  return (out,pose) => {
    ctx=out;
    ctx.save();ctx.clearRect(0,0,width,height);
    if (follow && pose) {
      const [u,v]=project(pose.x,pose.z,.55);
      ctx.translate(width/2-u*zoom,height/2-v*zoom);ctx.scale(zoom,zoom);
    }
    ctx.drawImage(layer,0,0,width,height);
    if (trip.unknown || !pose?.cleared) for (const o of trip.active) drawCart(o);
    if (pose) drawRobot(pose);
    if (!follow || !pose) {
      if (hotel && width>=490) {
        for (const o of ordered) {
          if (o.d<=5) continue;
          const name = ({laundry:'Laundry',dining:'Pantry',staff:'Staff room',east:'Service lifts'})[o.id];
          if (!name) continue;
          const [x,y]=project(o.x+o.w/2,o.z+3.45,.16);
          ctx.font='600 '+clamp(width*.016,10,13)+'px Inter, Arial, sans-serif';
          ctx.textAlign='center'; ctx.textBaseline='middle'; ctx.fillStyle='#c6d7e6';
          ctx.fillText(name,x,y);
        }
      }
      const [sx,sy] = project(world.start.x,world.start.z);
      const [gx,gy] = project(goal.x,goal.z);
      const close = Math.abs(sx-gx)<94 && Math.abs(sy-gy)<45;
      label(world.start,'Pickup',mint,close && sy<=gy ? -30 : 30);
      label(goal,'Handoff',mint,close && sy>gy ? -30 : 30);
      if (trip.active.length && (trip.unknown || !pose?.cleared) && hotel) {
        const o=trip.active[0];
        label({x:o.x+o.w/2,z:o.z+o.d},trip.unknown?'Last seen':'Cart',coral,26);
      }
    }
    ctx.restore();
  };
}

export function createScene(container) {
  const doc=container.ownerDocument;
  const element = (parent,tag,cls,text='') => {
    const el=doc.createElement(tag);el.className=cls;el.textContent=text;parent.append(el);return el;
  };
  const root=element(container,'div','trip-view');
  const bar=element(root,'div','trip-bar');
  const status=element(bar,'span','trip-status','Preparing route');
  const cameras=element(bar,'div','trip-cameras');
  cameras.setAttribute('role','group'); cameras.setAttribute('aria-label','Replay camera');
  const canvas=element(root,'canvas','trip-floor');
  canvas.setAttribute('role','img');
  const controls=element(root,'div','trip-controls');
  const play=element(controls,'button','trip-toggle','Play');
  play.type='button';
  const slider=element(controls,'input','trip-position');
  slider.type='range';slider.min='0';slider.max='1000';slider.step='1';
  slider.setAttribute('aria-label','Seek through simulated trip');
  const distance=element(controls,'span','trip-distance');
  const ctx=canvas.getContext('2d');
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  let camera='3D', data, trip, render, pose, progress=0, frame=0, last, visible=true;
  let autoplay=!reduced.matches;
  function draw() {
    if (trip?.sample) pose=trip.sample(progress);
    render?.(ctx,pose);
    const note = !ctx?'Plan view unavailable':trip?.reason || (progress>=1?'At handoff':
      pose?.paused?'Waiting for staff':pose?.cleared?'Cleared in model':
      !trip?.active?.length?'Clear path':trip.waiting?'Wait for clearance':'Taking detour');
    if (status.textContent!==note) status.textContent=note;
    play.disabled=slider.disabled=!ctx || !trip?.sample;
    cameras.lastElementChild.disabled=!ctx || !pose;
    const text=play.disabled?'Play':autoplay?'Pause':progress>=1?'Replay':'Play';
    if (play.textContent!==text) play.textContent=text;
    slider.value=String(Math.round(progress*1000));
    slider.setAttribute('aria-valuetext',Math.round(progress*100)+' percent, '+note);
    distance.textContent=pose ? pose.distanceM.toFixed(1)+' / '+trip.length.toFixed(1)+' m' : '—';
  }
  function tick(now) {
    if (last!=null) progress=Math.min(1,progress+Math.min(now-last,100)/(trip.duration*1000));
    last=now;
    if (progress===1) autoplay=false;
    draw();
    frame=autoplay?requestAnimationFrame(tick):0;
  }
  function refresh() {
    cancelAnimationFrame(frame);frame=0;last=null;
    draw();
    if (visible && autoplay && !play.disabled) frame=requestAnimationFrame(tick);
  }
  function layout() {
    if (!data) return;
    const width=canvas.clientWidth,height=canvas.clientHeight;
    if (!width || !height) return;
    const ratio=Math.min(2,window.devicePixelRatio||1);
    canvas.width=width*ratio;canvas.height=height*ratio;
    ctx?.setTransform(ratio,0,0,ratio,0,0);
    render=ctx && data.site?.world && data.site?.goal ?
      floorLayer({...data,trip,width,height,camera,ratio}) : null;
    refresh();
  }
  function selectCamera(name) {
    camera=name;
    for (const b of cameras.children) b.setAttribute('aria-pressed',String(b.textContent===name));
  }
  for (const name of ['3D','Plan','Follow']) {
    const button=element(cameras,'button','',name);
    button.type='button';button.setAttribute('aria-pressed',String(name===camera));
    button.onclick=()=>{
      selectCamera(name);
      layout();
    };
  }
  play.onclick=()=>{
    if (play.disabled) return;
    if (progress>=1) progress=0;
    autoplay=!autoplay;refresh();
  };
  slider.oninput=()=>{
    if (slider.disabled) return;
    autoplay=false;progress=slider.valueAsNumber/1000;refresh();
  };
  const resize = new ResizeObserver(layout);
  resize.observe(canvas);
  const intersection = new IntersectionObserver(([entry])=>{
    visible=entry.isIntersecting;refresh();
  });
  intersection.observe(root);
  const stopMotion=()=>{if (reduced.matches) {autoplay=false;refresh();}};
  reduced.addEventListener('change',stopMotion);
  return {
    update(next) {
      cancelAnimationFrame(frame);
      const nextTrip=sceneTrip(next);
      // Keep the last rendered pose, not an interpolation along a new plan.
      // The cart, robot settings and policy can change on the same floor.
      if (next.config?.fault) autoplay=false;
      if (next.config?.fault && pose && data.site?.world &&
          JSON.stringify([data.site.world,data.site.goal]) === JSON.stringify([next.site?.world,next.site?.goal])) {
        nextTrip.stoppedRobot=trip.stoppedRobot ?? data.site.robot;
        nextTrip.length=trip.length;
        nextTrip.reason='Stopped in place';
        pose={...pose,paused:true};
      } else {
        pose=undefined;
        progress=0;
      }
      data=next;
      trip=nextTrip;
      if (!trip.sample && !pose && camera==='Follow') selectCamera('3D');
      canvas.setAttribute('aria-label',trip.reason || 'Illustrative one-way route from pickup to handoff. '+
        (trip.active.length ? trip.waiting?'Wait for modeled clearance.':'Take the planned detour.':'Follow the direct route.'));
      render=null;
      layout();
    },
    destroy() {
      autoplay=false;cancelAnimationFrame(frame);resize.disconnect();intersection.disconnect();
      reduced.removeEventListener('change',stopMotion);data=null;render=null;root.remove();
    },
  };
}
