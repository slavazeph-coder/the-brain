// The learner supplies time, sequence and rhythm, never world positions.
// Both views and keyboard scrubbing use this same stateless sample function.
export function frameAt(lesson, time) {
  const at=Math.min(lesson.durationMs, Math.max(0,time));
  const index=at===lesson.durationMs ? lesson.steps.length-1 : lesson.steps.findIndex(s=>s.endMs>at);
  const step=lesson.steps[index];
  const t=(at-step.startMs)/(step.endMs-step.startMs);
  const u=t*(step.trace.length-1), k=Math.min(step.trace.length-2,Math.floor(u));
  const progress=(step.trace[k]+(u-k)*(step.trace[k+1]-step.trace[k]))/1000;
  return {index,profile:lesson.profile,skill:step.skill,held:step.status==='hold',progress,trace:step.trace,
    completed:lesson.steps.slice(0,index).filter(s=>s.status==='simulated').map(s=>s.skill)};
}

// A small plan view for devices without WebGL. No camera frame enters 3D.
function planView(canvas) {
  const c=canvas.getContext('2d');
  const points={towel:[185,217,325,308],waste:[458,230,420,300],supplies:[480,310,470,165],
    pillow:[206,106,129,94],wipe:[469,133,469,63],personal:[470,190,470,190]};
  const colours={towel:'#6acdf0',waste:'#67747b',supplies:'#f1c465',pillow:'#fef9ea',wipe:'#76e4b9',personal:'#ff8569'};
  return {render({skill,progress,held,completed,teacher,profile}){
    const h=canvas.clientHeight,w=canvas.clientWidth;
    if(!w || !h)return;
    canvas.width=w*1.5; canvas.height=h*1.5;
    const s=Math.min(canvas.width/540,canvas.height/360);
    c.setTransform(s,0,0,s,(canvas.width-540*s)/2,(canvas.height-360*s)/2);
    function box(x,y,b,d,color,r=10) {
      c.fillStyle=color;c.beginPath();c.roundRect(x,y,b,d,r);c.fill();
    }
    box(6,6,528,348,'#233941');box(17,17,506,326,'#456064');
    box(47,52,188,210,'#eee5d4');box(47,155,188,92,'#99acb2');
    box(433,31,76,175,'#d4c3a1');box(288,283,73,51,'#786047');
    box(385,287,112,47,'#c0b3a5');box(434,218,53,43,'#19252a');
    let target;
    for(const [name,[x,y,x2,y2]] of Object.entries(points)){
      const t=completed.includes(name)?1:(name===skill&&!held?progress:0);
      const a=x+(x2-x)*t,b=y+(y2-y)*t;
      if(name===skill)target=[a,b];
      box(a-16,b-10,32,20,colours[name],5);
    }
    const [x,y]=target, direction=x<250?1:-1;
    c.strokeStyle=held?'#ffb27c':'#66ffdb';c.lineWidth=3;
    c.beginPath(); c.arc(x,y,24,0,Math.PI*2);c.stroke();
    const cx=x+direction*65;
    const gripper=!teacher&&profile==='limited';
    const accent=gripper?'#ffa844':'#43ded2';
    box(cx-22,y-28,44,56,teacher?'#277b81':gripper?'#263748':'#e0eff1',gripper?5:15);
    for (const offset of [-1,1]) {
      const wrist=held?cx+direction*18:x+direction*(teacher?16:25);
      c.beginPath();c.moveTo(cx, y+offset*19);
      c.lineTo(wrist,y+offset*12);
      c.lineWidth=10;c.lineCap='round';c.strokeStyle=teacher?'#d49d73':gripper?'#728196':'#b3c1d0';c.stroke();
      if(!teacher){
        box(cx-7,y+offset*22-6,14,12,accent,gripper?3:6);
        box(wrist-4,y+offset*12-7,8,14,accent,3);
        const tip=wrist+(held?1:-1)*direction*6;
        for(const k of (gripper?[-6,6]:[-5,0,5]))box(tip-5,y+offset*12+k-1.5,10,3,accent,1);
      }
    }
    box(cx-14,y-14,28,28,teacher?'#613e31':'#131f30',gripper?4:14);
    if(gripper)box(cx-10,y-2,20,4,accent,2);
    else if(!teacher)for(const s of [-1,1])box(cx+s*5-2,y-4,4,8,accent,2);
  },dispose(){}};
}

export function roomView(canvas, onFallback) {
  let surface=canvas, last, disposed=false;
  let drawing=planView(canvas);
  function fallback(){
    if (disposed) return;
    const next=surface.cloneNode(false);
    surface.replaceWith(next);
    surface=next;
    drawing=planView(surface);
    onFallback();
    if(last) drawing.render(last);
  }
  // Probe in a detached surface so context creation failure cannot break
  // the already working 2D renderer.
  import('/world/vendor/room-lesson-3d.js').then(({createRoomView})=>{
    if(disposed)return;
    const next=canvas.cloneNode(false);
    const renderer=createRoomView(next);
    surface.replaceWith(next);
    surface=next;
    drawing=renderer;
    surface.addEventListener('webglcontextlost',fallback,{once:true});
    if(last)drawing.render(last);
  }).catch(fallback);
  return {
    render(state){last=state;if(!disposed)drawing.render(state);},
    dispose(){disposed=true; surface.removeEventListener('webglcontextlost',fallback);drawing.dispose();}
  };
}
