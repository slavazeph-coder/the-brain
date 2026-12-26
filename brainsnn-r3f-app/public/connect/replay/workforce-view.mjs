// Distances are measured on the current site planner polyline. The crosswalk
// and moving dots are scheduling illustrations, not observed trajectories.
export function makeFloor(canvas, plan, custom) {
  const {world, additions} = plan.site, route = plan.current.route;
  const lengths = [0];
  for (let i = 1; i < route.length; i++) {
    const a = route[i-1], b = route[i];
    lengths.push(lengths[i-1] + Math.hypot(b.x-a.x,b.z-a.z));
  }
  const width = canvas.width, height = canvas.height;
  const s = Math.min((width-70)/world.width,(height-62)/world.depth);
  const X = x => (width-world.width*s)/2 + s*x, Z = z => (height-world.depth*s)/2 + s*z;
  function point(fraction) {
    const distance = fraction * lengths.at(-1);
    let lo = 0, hi = route.length-1;
    while (hi > lo+1) {
      const i = (lo+hi)>>1;
      if (lengths[i] < distance) lo=i; else hi=i;
    }
    const t = (distance-lengths[lo]) / (lengths[hi]-lengths[lo] || 1);
    return [X(route[lo].x*(1-t)+route[hi].x*t), Z(route[lo].z*(1-t)+route[hi].z*t)];
  }
  const layer = document.createElement('canvas');
  layer.width = width; layer.height = height;
  let ctx = layer.getContext('2d');
  const mint='#73ebd3', gold='#ffbe84', blue='#a1b8ff';
  function box(x,y,w,h,color,r=6) {
    ctx.fillStyle=color;ctx.beginPath();ctx.roundRect(x,y,w,h,r);ctx.fill();
  }
  function label(x,y,text,color='#c5dde5',size=20) {
    ctx.font='600 '+size+'px system-ui';ctx.fillStyle=color;
    ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(text,x,y);
  }
  function dot(x,y,r,color) {
    ctx.fillStyle=color;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();
  }
  function person(x,y,color) {
    dot(x,y,17,'#09151d'); box(x-14,y-8,28,18,color,9);
    dot(x,y-4,10,'#09151d'); dot(x,y-4,7,color);
  }
  box(X(0),Z(0),s*world.width,s*world.depth,'#122d39',10);
  const labels = {laundry:'Laundry', staff:'Staff room', office:'Office', stock:'Storage', dining:'Pantry', east:'Lifts'};
  for (const o of world.objects) {
    const x=X(o.x), y=Z(o.z), w=s*o.w, h=s*o.d;
    box(x,y,w,h,o.kind==='obstacle'?'#1c4050':'#594633');
    if (Math.min(w,h)>12) box(x+2,y+2,w-4,h-4,'#102635');
    if (!custom && Object.hasOwn(labels,o.id)) label(x+w/2,y+h/2,labels[o.id],'#93b1bf',21);
  }
  for (const o of additions) box(X(o.x),Z(o.z),s*o.w,s*o.d,'#a15438');
  if (!custom && additions.length) label(X(10.475),Z(7),'×','#fff',32);
  ctx.lineJoin='round';ctx.lineCap='round';ctx.lineWidth=6;ctx.strokeStyle='#529c99';
  ctx.beginPath();for (const p of route) ctx.lineTo(X(p.x),Z(p.z));ctx.stroke();
  for (const [at,name] of [[0,'Pickup'],[1,'Handoff']]) {
    const [x,y] = point(at);dot(x,y,9,mint);
    label(Math.max(60,Math.min(width-60,x)),y+(y>height-50?-35:35),name,mint,19);
  }
  const [cx,cy]=point(.76);
  const [ax,ay]=point(.7599), [bx,by]=point(.7601);
  const angle=Math.atan2(by-ay,bx-ax)-Math.PI/2;
  ctx.save();ctx.translate(cx,cy);ctx.rotate(angle);ctx.translate(-cx,-cy);
  box(cx-37,cy-21,74,42,'#7e5a36');
  for(let i=-3;i<=3;i++) box(cx+i*10-2,cy-16,4,32,gold,1);
  ctx.restore();
  ctx=canvas.getContext('2d');
  return (study,mode,time) => {
    const shift=study[mode], manual=mode==='baseline';
    ctx.clearRect(0,0,width,height);ctx.drawImage(layer,0,0);
    const t=time%60;
    for(const w of study.waves) if (t>=w.start && t<=w.end) {
      const offset=w.side*65*((t-w.start)/(w.end-w.start)-.5);
      person(cx+offset*Math.cos(angle),cy+offset*Math.sin(angle),gold);
    }
    const relay=study.input.station==='service' && !manual;
    if (relay) {
      const [x,y]=point(.2);dot(x,y,10,blue);label(x,y+36,'Relay',blue);
    }
    if (!manual) {
      for(const j of shift.jobs) if(time>=j.begin && time<=j.staffBack) {
        const pace = Math.max(0,time-j.begin-12);
        const fraction = relay ? .2*Math.min(pace, j.staffBack-time)/(j.depart-j.begin-12) : 0;
        person(...point(fraction),blue);
      }
    }
    for(const job of shift.jobs) {
      if(time < job.begin || time > job.returned) continue;
      const leg = shift.events.find(e=>e.task===job && time>=e.start && time<=e.end);
      let f = time<job.depart ? job.station : 1, waiting=false;
      if(leg) {
        const {from,to,arrival,start,end,enter}=leg;
        waiting=time>=arrival && time<enter;
        f = time<arrival ? from+(.76-from)*(time-start)/(arrival-start) :
          waiting ? .76 : .76+(to-.76)*(time-enter)/(end-enter);
      }
      // Draw a queued unit upstream so it doesn't cover a crossing guest.
      if (waiting) f += (leg.returning?1:-1)*Math.min(.1,68/(s*lengths.at(-1)));
      const [x,y]=point(f);
      if(waiting) {dot(x,y,28,'#ffbe845c');label(x,y-40,'Yield',gold);}
      if(manual) person(x,y,blue);
      else {
        box(x-20,y-20,40,40,'#07161e',12);box(x-16,y-16,32,32,mint,9);
        label(x,y,String(job.unit+1),'#092327');
      }
    }
  };
}
