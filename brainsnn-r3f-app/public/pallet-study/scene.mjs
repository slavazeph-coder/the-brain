// Orthographic, site-independent 3D replay. Time and queue ownership come from
// the event model. The miniature and its normalized lanes are illustrative.
const PI = Math.PI;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a,b,t) => a + (b-a)*t;
function smooth(t) {
  t = clamp(t, 0, 1);
  return t*t*(3-2*t);
}
const colours = {agilox:'#f9b812', seegrid:'#e96927', visionnav:'#377bc6'};
const status = { pickup:'Lift', loaded:'Loaded', drop:'Drop', return:'Empty',
  wait:'Queue', charge:'Charge', downtime:'Stopped', idle:'Staged' };

// Binary search keeps scrubbing independent of the number of events per shift.
function elapsed(events, t) {
  let lo = 0, hi = events.length;
  while (lo < hi) {
    const mid = (lo+hi) >>> 1;
    if (events[mid].end <= t) lo = mid+1;
    else hi = mid;
  }
  return lo;
}

function pose(events, i, t) {
  const index = elapsed(events, t);
  const e = events[index];
  const phase = !e || t < e.start ? 'idle' : e.phase;
  const hint = phase === 'downtime' ? e.phaseHint : phase;
  const bay = {i, phase, x:-10+i*2, z:4.55, heading:-PI/2, loaded:false, lift:0};
  if (hint === 'idle' || hint === 'charge' || (hint === 'wait' && e.from === 0)) return bay;
  const step = (t-e.start) / (e.end-e.start);
  const f = lerp(e.progressStart??0, e.progressEnd??1, step);
  const p = lerp(e.from, e.to, step);
  let initial=index;
  while(initial && (events[initial-1].phaseHint??events[initial-1].phase)===hint) initial--;
  const previous = events[initial-1];
  if (hint === 'pickup') {
    const fromReturn = previous?.phase === 'return';
    const staged = events[initial].start>0;
    const moveIn = staged ? smooth(f/.43) : 1;
    const x = fromReturn ? -9 : bay.x;
    const z = fromReturn ? 1.52 : bay.z;
    const steer = smooth((moveIn-.29)/.71);
    return {i,phase,x:lerp(x,-9,steer),z:lerp(z,-1.52,moveIn),
      heading:lerp(fromReturn ? -PI : -PI/2,0,steer),loaded:moveIn===1,
      lift:.46*smooth((f-.52)/.41),picking:true};
  }
  if (hint === 'drop') return {i,phase,x:8.35,z:-1.52,heading:0, loaded:true,
    lift:.46*(1-smooth(f/.8))};
  const loaded = hint === 'loaded' || !!e.loaded;
  const x = lerp(-9,8.35,p);
  const lane = loaded ? -1.52 : 1.52;
  // Both directions share the center of the crossing. They peel off into
  // separate queue lanes on either side.
  const lateral = u => lane*smooth((Math.abs(u-.5)-.042)/.108);
  let z = lateral(p);
  let heading = Math.atan((lateral(p+.005)-lateral(p-.005))/.1735) + (loaded ? 0 : PI);
  if (!loaded && p > .87) {
    const bend = smooth((1-p)/.13);
    z = lerp(-1.52,1.52,bend);
    heading = PI*bend;
  }
  return {i,phase, x,z,heading,loaded,lift:loaded ? .46 : 0,
    since:e.start, direction:loaded ? 1 : -1};
}

function positions(tracks, time) {
  const trucks = tracks.map((events,i) => pose(events, i, time));
  // Place followers behind a stationary queue leader. The timing model uses
  // point resources, whereas each visual symbol has a physical footprint.
  for (const sign of [1,-1]) {
    const lane = trucks.filter(v => v.direction === sign || (sign===1 && v.phase==='drop'))
      .sort((a,b) => sign*(b.x-a.x) || (a.since??-1)-(b.since??-1));
    let front;
    for (const truck of lane) {
      if (front && (front.x-truck.x)*sign < 2.95) {
        truck.x = front.x - sign*2.95;
        truck.z = -sign*1.52;
        truck.heading = sign===1 ? 0 : PI;
      }
      front = truck;
    }
  }
  return trucks;
}

const shades = new Map();
function shade(colour, k) {
  const key = colour+k;
  if (!shades.has(key)) {
    const n = parseInt(colour.slice(1),16);
    shades.set(key,'rgb('+[16,8,0].map(s => Math.round(((n>>s)&255)*k)).join(',')+')');
  }
  return shades.get(key);
}

// Mesh primitives are local to an object. Rotate each rigid part, cull
// back faces and paint the visible faces from back to front.
function renderer(ctx,w,h,yaw,pitch,zoom) {
  const c=Math.cos(yaw), s=Math.sin(yaw), cp=Math.cos(pitch), sp=Math.sin(pitch);
  const span = 24*Math.abs(c)+13*Math.abs(s);
  const rise = (24*Math.abs(s)+13*Math.abs(c))*sp+3.65*cp;
  const scale = Math.min(w*.93/span, h*.86/rise)*zoom;
  const project = (x,y,z) => [
    w*.5+(x*c-z*s)*scale, h*.5+((x*s+z*c)*sp+(1.52-y)*cp)*scale,
    (x*s+z*c)*cp+y*sp
  ];
  function poly(vertices,fill,stroke) {
    ctx.beginPath();
    ctx.moveTo(vertices[0][0],vertices[0][1]);
    for(let i=1;i<vertices.length;i++) ctx.lineTo(vertices[i][0],vertices[i][1]);
    ctx.closePath();
    ctx.fillStyle=fill;
    ctx.fill();
    if (stroke) {ctx.strokeStyle=stroke;ctx.lineWidth=.45;ctx.stroke();}
  }
  function shape(x,z,a) {
    const cos=Math.cos(a),sin=Math.sin(a);
    const point=(u,y,v)=>project(x+u*cos-v*sin,y,z+u*sin+v*cos);
    const surfaces=[];
    // Extrude a convex counter-clockwise polygon up from y.
    function solid(outline,y,height,color) {
      const bottom=outline.map(([u,v])=>point(u,y,v));
      const top=outline.map(([u,v])=>point(u,y+height,v));
      const draw=(vs,k)=>surfaces.push({vs,fill:shade(color,k),d:vs.reduce((t,v)=>t+v[2],0)/vs.length});
      draw(top,1);
      for (let i=0;i<outline.length;i++) {
        const j=(i+1)%outline.length;
        if (top[j][0]>=top[i][0]) continue;
        const dx=outline[j][0]-outline[i][0],dz=outline[j][1]-outline[i][1];
        const normalX=(dz*cos+dx*sin)/Math.hypot(dx,dz);
        draw([bottom[i],bottom[j],top[j],top[i]],.80-.115*normalX);
      }
    }
    function box(u,y,v,l,height,b,color) {
      const [x0,x1,z0,z1]=[u-l/2,u+l/2,v-b/2,v+b/2];
      solid([[x0,z0],[x1,z0],[x1,z1],[x0,z1]],y,height,color);
    }
    function drum(u,y,v,r,height,color) {
      solid(Array.from({length:12},(_,k)=>[u+r*Math.cos(k*PI/6),v+r*Math.sin(k*PI/6)]),y,height,color);
    }
    function paint() {
      surfaces.sort((a,b)=>a.d-b.d);
      for (const face of surfaces) poly(face.vs,face.fill,face.fill);
    }
    return {box,solid,drum,paint,point};
  }
  const flat=(coords,colour,y=.01)=>poly(coords.map(([x,z])=>project(x,y,z)),colour);
  const rect=(x,z,l,b,colour)=>flat([[x-l/2,z-b/2],[x+l/2,z-b/2],[x+l/2,z+b/2],[x-l/2,z+b/2]],colour);
  function line(points,colour,width,dash=[]) {
    ctx.beginPath();
    for(const [x,z] of points) ctx.lineTo(...project(x,.03,z).slice(0,2));
    ctx.strokeStyle=colour;
    ctx.lineWidth=Math.max(.5,width*scale);
    ctx.lineJoin='round';
    ctx.setLineDash(dash.map(x=>x*scale));
    ctx.stroke();
    ctx.setLineDash([]);
  }
  function base() {
    const bg=ctx.createLinearGradient(0,0,0,h);
    bg.addColorStop(0,'#eef4f7'); bg.addColorStop(1,'#dbe7ed');
    ctx.fillStyle=bg;ctx.fillRect(0,0,w,h);
    ctx.save();
    ctx.shadowColor='rgba(35,63,85,.28)'; ctx.shadowBlur=scale*1.12;
    ctx.shadowOffsetY=scale*.62;
    rect(0,0,23.7,12.6,'#94adba');
    ctx.restore();
    const slab=shape(0,0,0);
    slab.box(0,-.41,0,24,.41,13,'#f9faf8');slab.paint();
    rect(0,0,23.72,12.7,'#e5eaec');
    for(let x=-10;x<=10;x+=2) line([[x,-6.3],[x,6.3]],'#d1dbdf',.02);
    for(let z=-6;z<=6;z+=2) line([[-11.75,z],[11.75,z]],'#d1dbdf',.02);
    rect(0,0,23.65,5.4,'#d5dfe1');
    rect(-8.6,-1.52,4.6,2.04,'#a3dcd3');
    rect(8.75,-1.52,4.6,2.04,'#b2d0ea');
    for (const z of [-2.73,2.73]) line([[-11.8,z],[11.8,z]],'#ffffff',.11);
    for (const x of [-9,-7,-5,-3]) {
      rect(x,4.55,1.83,3.23,'#bccdd4');
      line([[x-.86,3.07],[x-.86,6],[x+.86,6],[x+.86,3.07]],'#f7faf9',.071);
    }
    // Keep the shared crossing visually distinct from the two travel lanes.
    rect(-.32,0,4.5,3.6,'#f1e4c6');
    for (let x=-2.42;x<1.8;x+=.42) {
      for(const z of [-1,1]) line([[x,1.76*z],[x+.32,1.32*z]],'#d3a453',.13);
    }
    for(const dir of [1,-1]) {
      const z=-dir*1.52;
      const colour=dir===1?'#038575':'#7194aa';
      const lane=[[-9,z],[-3.05,z],[-1.18,0],[.55,0],[2.4,z],[8.35,z]];
      if (dir===1) line(lane,'#ffffff',.29);
      line(lane,colour,.115,dir===1 ? [] : [.3,.21]);
      for (const x of [-4.75,4.5,6]) {
        flat([[x+.33*dir,z],[x-.18*dir,z-.27],[x-.18*dir,z+.27]],colour);
      }
    }
    line([[8.35,-1.52],[9.3,-1.52],[9.9,-.81],[9.9,.86],[9.17,1.52],[8.35,1.52]],'#7194aa',.11,[.3,.21]);
    for(const x of [3.5,6.1,8.7]) rect(x,4.65,2.35,2.67,'#d1dade');
  }
  function stack(x,z,n) {
    const a=shape(x,z,0);
    const colour=['#edc899','#d9a675','#f4d6ab'][n%3];
    a.box(0,0,0,1.67,.13,1.34,'#a9835e');
    for(let row=0;row<2;row++) {
      for(const dx of [-.402,.402]) {
        a.box(dx,.14+row*.53,0,.772,.5,1.22,colour);
        a.box(dx,.643+row*.53,0,.104,.014,1.22,'#f6e2c1');
        a.box(dx+.15,.31+row*.53,.615,.235,.154,.016,'#f6f2e6');
      }
    }
    a.paint();
  }
  function rack(x,n) {
    const a=shape(x,-5,0);
    for(const u of [-1.68,1.68]) for(const v of [-.81,.81]) {
      a.box(u,0,v,.095,3.23,.095,'#375671');
      a.box(u,0,v,.16,.35,.16,'#ffbd40');
    }
    for (const y of [.16,1.65]) {
      a.box(0,y,0,3.42,.12,1.58,'#a0b3be');
      for(const v of [-.82,.82]) a.box(0,y,v,3.39,.105,.085,'#f89b45');
      for (const u of [-.79,.79]) {
        if (n===1 && u>0 && y>1) continue;
        const fill=['#ecc493','#e3ac74','#ddc4ac','#f4d6ab'][n+(u<0?0:1)];
        a.box(u,y+.14,0,1.42,.115,1.31,'#a38366');
        for (const level of [0,.544]) {
          a.box(u,y+.27+level,0,1.36,.516,1.24,fill);
          a.box(u,y+.278+level,0,.109,.51,1.25,'#f4d5a8');
          a.box(u-.39,y+.44+level,.635,.33,.19,.017,'#fffaf1');
        }
      }
    }
    a.paint();
  }
  function dock(x) {
    const a=shape(x,-5.88,0);
    a.box(0,0,0,3.41,3.45,.58,'#adbfc9');
    a.box(0,.03,.305,2.83,3,.12,'#527082');
    for(let i=0;i<10;i++) a.box(0,i*.277+.075,.39,2.54,.25,.135,'#adc1cb');
    for(const u of [-1.17,1.17]) {
      a.drum(u,0,1.4,.105,.73,'#ffba2e');
      a.drum(u,.44,1.4,.107,.11,'#354653');
    }
    a.box(0,3.11,.314,.75,.13,.054,'#f9f9f7');a.paint();
  }
  function forklift(v,body) {
    const a=shape(v.x,v.z,v.heading), dark='#21394c';
    const {box,drum}=a;
    box(-.22,.105,0,1.61,.25,1.06,dark);
    a.solid([[-1.02,-.35],[-.81,-.59],[.355,-.59],[.355,.59],[-.81,.59],[-1.02,.35]],.33,.62,body);
    for (const z of [-.57,.57]) {
      for(const x of [-.66,.27]) {
        box(x,.017,z,.39,.365,.17,'#243241');
        box(x,.097,z*1.15,.193,.184,.025,'#8597a4');
      }
      box(-.28,.64,z,.86,.14,.084,dark);
    }
    box(-.255,.966,0,1.25,.13,.97,dark);
    box(-.277,1.09,0,.83,.39,.73,'#f3f6f7');
    drum(-.29,1.475,0,.206,.126,dark);
    drum(-.29,1.6,0,.166,.087,v.phase==='wait'?'#fc9139':'#2be3c4');
    for(const z of [-.4,.4]) {
      box(.438,.115,z,.15,1.88,.127,dark);
      box(.51,.246+v.lift,z,.079,1.67,.082,'#708793');
      box(1.095,.052+v.lift,z,1.231,.053,.132,'#465864');
      box(.15,.8,z,.095,.195,.145,'#fff7cb');
    }
    box(.43,1.947,0,.19,.105,.91,dark);
    box(.51,.21+v.lift,0,.097,.273,.95,'#586a78');
    if(v.loaded) cargo(a,.108+v.lift);
    a.paint();
  }
  function cargo({box},h) {
    box(1.165,h,0,1.15,.104,1.14,'#a7835a');
    box(1.165,h+.12,0,1.095,.84,1.065,'#eec28e');
    for(const x of [.864,1.459]) box(x,h+.12,0,.064,.85,1.08,'#b68354');
    box(1.17,h+.49,.541,.28,.2,.018,'#f8f4e9');
  }
  function label(x,y,z,text,bg,fg,small=false) {
    const [u,v]=project(x,y,z);
    const font=Math.max(9,Math.min(13,w/(small?76:65)));
    ctx.font='600 '+font+'px system-ui,sans-serif';
    const width=ctx.measureText(text).width+font*1.4;
    const height=font*1.95;
    ctx.beginPath();
    if(ctx.roundRect) ctx.roundRect(u-width/2,v-height/2,width,height,height*.33);
    else ctx.rect(u-width/2,v-height/2,width,height);
    ctx.fillStyle=bg;ctx.fill();
    ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle=fg;
    ctx.fillText(text,u,v+.45);
  }
  function draw(trucks,profile) {
    base();
    const props=[];
    const add=(x,z,paint)=>props.push({d:project(x,0,z)[2],paint});
    for(let i=0;i<3;i++) {
      const x=[-9.38,-5.7,9.38][i];
      rect(x+.15,-4.86,3.6,2,'#c1cfd4');
      add(x,-5,()=>rack(x,i));
    }
    for(const x of [-1.87,1.78,5.46]) add(x,-5.88,()=>dock(x));
    for(const [i,x] of [3.5,6.1,8.7].entries()) add(x,4.65,()=>stack(x,4.65,i));
    if(trucks.some(v=>v.picking && !v.loaded)) add(-7.835,-1.52,()=>{
      const a=shape(-9,-1.52,0);
      cargo(a,.108);
      a.paint();
    });
    for(const v of trucks) {
      for(const k of [1,.76,.52]) {
        const shadow=Array.from({length:16},(_,i)=>[v.x+1.59*k*Math.cos(i*PI/8),v.z+1.03*k*Math.sin(i*PI/8)]);
        flat(shadow,'rgba(30,57,70,.085)');
      }
      add(v.x,v.z,()=>forklift(v,colours[profile.id] || '#ffb12c'));
    }
    for (const p of props.sort((a,b)=>a.d-b.d)) p.paint();
    const back=1.61*sp;
    label(-8.85-back*s,3.05,-1.52-back*c,'A  Pick up','#00786d','#ffffff');
    label(8.55-back*s,3.05,-1.52-back*c,'B  Drop off','#285881','#ffffff');
    for (const v of trucks) {
      const stopped=['charge','wait','downtime'].includes(v.phase);
      const labelText=(v.i+1)+(scale>=30?'  '+status[v.phase]:'');
      label(v.x+1.25*s,.04,v.z+1.25*c,labelText,stopped ? '#985222' : '#253d50','#ffffff',true);
    }
  }
  return draw;
}

export function createScene(canvas,onFrame=()=>{}) {
  const ctx=canvas.getContext('2d');
  const motion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  const listeners=[];
  let duration=0,time=0,speed=8,playing=false,last=0,reported=-Infinity;
  let row,tracks=[],drops=[],raf=null,disconnected=false;
  let yaw=.38,pitch=.65,zoom=1;
  let width=0,height=0,draw;
  function project() {draw=renderer(ctx,width,height,yaw,pitch,zoom);}
  function render(report=true) {
    if (!row || disconnected) return;
    const trucks=positions(tracks,time);
    if (width && height) draw(trucks,row.profile);
    if(report) onFrame({time,duration,speed,playing,completed:elapsed(drops,time),
      waiting:trucks.filter(t=>t.phase==='wait').length,loaded:trucks.filter(t=>t.loaded).length});
  }
  function resize() {
    width=canvas.clientWidth;height=canvas.clientHeight;
    const dpr=Math.min(2,globalThis.devicePixelRatio || 1);
    canvas.width=Math.round(width*dpr);
    canvas.height=Math.round(height*dpr);
    ctx.setTransform(dpr,0,0,dpr,0,0);
    project();render(false);
  }
  function tick(now) {
    raf=null;
    if (!playing || disconnected) return;
    if(last) time=Math.min(duration,time+Math.min(.25,(now-last)/1000)*speed);
    last=now;
    if (time>=duration) playing=false;
    const report=now-reported>=200 || !playing;
    if(report) reported=now;
    render(report);
    if(playing) raf=requestAnimationFrame(tick);
  }
  function schedule() {
    if(raf!==null) cancelAnimationFrame(raf);
    last=0;
    if(playing && !disconnected) raf=requestAnimationFrame(tick);
    render();
  }
  const observer=new ResizeObserver(resize);
  observer.observe(canvas);
  resize();
  const listen=(event,fn,opts)=>{canvas.addEventListener(event,fn,opts);listeners.push(()=>canvas.removeEventListener(event,fn,opts));};
  const fingers=new Map();
  const distance=()=>{const [a,b]=[...fingers.values()];return Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);};
  const oldTouch=canvas.style.touchAction;
  canvas.style.touchAction='none';
  listen('pointerdown',e=>{canvas.setPointerCapture(e.pointerId);fingers.set(e.pointerId,e);});
  listen('lostpointercapture',e=>fingers.delete(e.pointerId));
  listen('pointermove',e=>{
    const old=fingers.get(e.pointerId);
    if(!old) return;
    const prev=fingers.size===2 ? distance() : 0;
    fingers.set(e.pointerId,e);
    if (prev) zoom=clamp(zoom*distance()/prev,.67,2.75);
    else {
      yaw-=(e.clientX-old.clientX)*.009;
      pitch=clamp(pitch+(e.clientY-old.clientY)*.008,.22,PI/2);
    }
    project();render(false);
  });
  listen('wheel',e=>{
    e.preventDefault();
    zoom=clamp(zoom*Math.exp(-.0012*e.deltaY),.67,2.75);project();render(false);
  },{passive:false});
  function view(mode) {
    [yaw,pitch]=({top:[0,PI/2],side:[0,.38],iso:[.38,.65]})[mode] || [.38,.65];
    zoom=1;project();render(false);
  }
  return {
    setScenario(result) {
      row=result;
      tracks=Array.from({length:row.size},()=>[]);drops=[];duration=0;
      for(const event of row.events) {
        tracks[event.truck].push(event);
        if(event.phase==='drop' && event.finished!==false) drops.push(event);
        duration=Math.max(duration,event.end);
      }
      for(const events of [...tracks,drops]) events.sort((a,b)=>a.end-b.end);
      time=0;playing=duration>0 && !motion?.matches;schedule();
    },
    play() {if(time===duration) time=0;playing=duration>0;schedule();},
    pause() {playing=false;schedule();},
    seek(seconds) {time=clamp(Number(seconds)||0,0,duration);last=0;render();},
    speed(multiplier) {speed=clamp(Number(multiplier)||1,.1,2000);render();},
    view,
    reset() {time=0;view('iso');schedule();},
    destroy() {
      disconnected=true;playing=false;
      if (raf!==null) cancelAnimationFrame(raf);
      observer.disconnect();listeners.forEach(f=>f());
      canvas.style.touchAction=oldTouch;
    }
  };
}
