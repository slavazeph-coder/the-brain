import { projectPhonePoint } from './phone-room-pose.mjs';

function path(ctx,points,fill,stroke,closed=true){
  if(!points.length)return;
  ctx.beginPath();points.forEach((p,i)=>i?ctx.lineTo(p.u,p.v):ctx.moveTo(p.u,p.v));
  if(closed)ctx.closePath();
  if(fill){ctx.fillStyle=fill;ctx.fill();}
  if(stroke){ctx.strokeStyle=stroke;ctx.stroke();}
}

// An authored illustration, always rendered from the unchanged sample camera.
// Moving image marks changes the reconstruction, never this source image.
export function trainingFrame(sample,camera){
  const canvas=document.createElement('canvas');
  canvas.width=camera.width;canvas.height=camera.height;
  const c=canvas.getContext('2d');
  const p=(x,z,y=0)=>projectPhonePoint(camera,{x,z,y});
  const gradient=(a,b,y0=0,y1=640)=>{
    const g=c.createLinearGradient(0,y0,0,y1);g.addColorStop(0,a);g.addColorStop(1,b);return g;
  };
  c.fillStyle=gradient('#95aeb5','#605c56');c.fillRect(0,0,960,640);
  const face=(x1,x2,z,lo,hi,fill,line)=>path(c,[p(x1,z,lo),p(x2,z,lo),p(x2,z,hi),p(x1,z,hi)],fill,line);
  const side=(x,z1,z2,lo,hi,fill)=>path(c,[p(x,z1,lo),p(x,z2,lo),p(x,z2,hi),p(x,z1,hi)],fill);
  const horizontal=(x1,x2,z1,z2,y,fill,line)=>path(c,[p(x1,z1,y),p(x2,z1,y),p(x2,z2,y),p(x1,z2,y)],fill,line);
  horizontal(-2.5,3.5,-2.5,1.7,0,gradient('#8b8174','#e5d5ba',250,540));
  c.lineWidth=1.4;
  for(let i=-4;i<=5;i++)path(c,[p(i*.6,-2.5),p(i*.6,1.7)],null,'#4c454059',false);
  for(let i=-4;i<=2;i++)path(c,[p(-2.5,i*.6),p(3.5,i*.6)],null,'#4c454059',false);
  horizontal(0,.6,0,.6,0,'#b2a68a','#382f24');
  side(-2.5,-2.5,1.7,0,2.75,gradient('#c6d2ce','#97a298'));
  side(3.5,-2.5,1.7,0,2.75,gradient('#dee1cf','#a2a899'));
  face(-2.5,3.5,-2.5,0,2.75,gradient('#f2eee2','#b5b4a8',50,310));
  face(-2.5,3.5,-2.5,0,.095,'#656964');
  face(-1.99,-.91,-2.5,0,2.15,'#423f39');
  face(-1.95,-.95,-2.5,0,2.1,gradient('#654b39','#95735a'));
  face(-1.24,-1.07,-2.5,.94,.99,'#d3cebb');
  face(.59,2.61,-2.5,.895,2.26,'#314647');
  face(.65,2.55,-2.5,.95,2.2,gradient('#a3d3e5','#fff4d0',90,206));
  face(.65,2.55,-2.5,.95,1.26,'#7d9f92');face(1.58,1.62,-2.5,.95,2.2,'#314647');
  path(c,[p(.6,-2.5),p(2.43,-2.5),p(1.65,1.7),p(-.2,1.7)],'#fff6d229');
  horizontal(1,2.25,-1.37,-.5,.01,'#4c342d59');
  side(1.1,-1.35,-.55,0,1.05,'#755642');
  face(1.1,2.25,-.55,0,1.05,'#99694a');
  for(const y of [.3,.65])face(1.1,2.25,-.55,y,y+.025,'#533826');
  horizontal(1.1,2.25,-1.35,-.55,1.05,'#e1b488','#765236');
  c.fillStyle='#162732da';c.fillRect(0,584,960,56);
  c.fillStyle='#fff';c.font='500 19px system-ui';c.fillText(sample.name+'   /   Authored perspective   /   '+camera.timeMs+' ms',22,620);
  return canvas;
}

export function points(f){
  return [...(f.tile??[]).map((p,i)=>({p,label:'T'+(i+1)})),
    ...f.marks.flatMap(p=>[{p,label:p.id},...(p.top?[{p:p.top,label:p.id+'↑'}]:[])])];
}
export function drawPhoneMarks(canvas,image,input,f,pose,room,selected,pending){
  const c=canvas.getContext('2d');
  const scale=Math.min(1,1600/Math.max(input.width,input.height));
  canvas.width=Math.round(input.width*scale);canvas.height=Math.round(input.height*scale);
  if(image)c.drawImage(image,0,0,canvas.width,canvas.height);
  else{
    c.fillStyle='#102534';c.fillRect(0,0,canvas.width,canvas.height);c.fillStyle='#bed2e3';
    c.font=Math.max(9,canvas.width*.02)+'px system-ui';c.fillText('Marks only · Original pixels are not embedded',14,25);
  }
  c.scale(canvas.width/input.width,canvas.height/input.height);
  const unit=Math.max(1,input.width/Math.max(300,canvas.clientWidth))*.83;
  c.lineWidth=2*unit;
  if(pose&&room){
    const project=(a,y=0)=>projectPhonePoint(pose,{...a,y});
    room.outline.forEach((a,i)=>{
      const b=room.outline[(i+1)%room.outline.length];
      // A wall behind the camera may have no image footprint.
      try{path(c,[project(a),project(b),project(b,room.heightM),project(a,room.heightM)],null,'#94ffdcaa');}catch{}
    });
  }
  if(f.tile)path(c,f.tile,'#ffcf511b','#ffcf51',f.tile.length===4);
  const corners=input.outline.map(id=>f.marks.find(m=>m.id===id));
  for(let i=0;i<corners.length;i++){
    const p=corners[i],q=corners[(i+1)%corners.length];
    if(p&&q)path(c,[p,q],null,'#25fabb',false);
  }
  for(const p of f.marks)if(p.top)path(c,[p,p.top],null,'#80def7',false);
  for(const {p,label} of [...points(f),...(pending?[{p:pending,label:'Start'}]:[])]){
    const active=p===selected;
    const tone=active?'#ffffff':f.tile?.includes(p)?'#ffd96f':input.outline.includes(label)?'#3df9c2':'#a6e9ff';
    const r=(active?7:4.4)*unit;
    c.beginPath();c.arc(p.u,p.v,r,0,Math.PI*2);c.fillStyle=tone;c.fill();c.strokeStyle='#0e2835';c.stroke();
    c.font='600 '+(unit*12)+'px system-ui';
    const w=c.measureText(label).width+8*unit;
    const x=Math.max(0,Math.min(p.u+6*unit,input.width-w)),y=Math.max(20*unit,p.v-5*unit);
    c.fillStyle='#081928df';c.fillRect(x,y-16*unit,w,19*unit);c.fillStyle=tone;c.fillText(label,x+4*unit,y-2*unit);
  }
}
