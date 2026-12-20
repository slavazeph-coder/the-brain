/** Inspect last sightings beside the conservative, swept map extents.
 * Read-only. The mesh is a column approximation, including inferred sides. */
const mint='#85f3dc', amber='#ffb37f', white='#eef5fc', muted='#adbdce', navy='#0a1520';
const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
function label(ctx,value,x,y,px,color,max,align='left') {
  if(max<=0)return;
  ctx.fillStyle=color;
  ctx.font='550 '+px+'px Inter, system-ui, sans-serif';
  ctx.textAlign=align;
  ctx.textBaseline='middle';
  let text=String(value).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,' ');
  if(ctx.measureText(text).width>max) {
    while(text.length>1&&ctx.measureText(text+'…').width>max)text=text.slice(0,-1);
    text+='…';
  }
  ctx.fillText(text,x,y,max);
}
function line(ctx,x,y,X,Y,color) {
  ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(X,Y);ctx.strokeStyle=color;ctx.stroke();
}
function triangle(ctx,a,b,c,fill,stroke) {
  ctx.beginPath();ctx.moveTo(a[0],a[1]);ctx.lineTo(b[0],b[1]);ctx.lineTo(c[0],c[1]);
  ctx.closePath();ctx.fillStyle=fill;ctx.fill();
  if(stroke){ctx.strokeStyle=stroke;ctx.stroke();}
}
function extent(points) {
  let x=Infinity,y=Infinity,X=-Infinity,Y=-Infinity;
  for(const p of points){x=Math.min(x,p[0]);y=Math.min(y,p[1]);X=Math.max(X,p[0]);Y=Math.max(Y,p[1]);}
  return {x,y,X,Y,w:X-x,h:Y-y,cx:(x+X)/2,cy:(y+Y)/2};
}
function vertices(mesh) {
  const v=mesh.vertices, result=[];
  for(let i=0;i<v.length;i+=3)result.push([v[i],v[i+1],v[i+2]]);
  return result;
}
function tone(o){return o.status==='missing'?amber:o.status==='moved'?mint:'#a8ceff';}

// Orthographic view from +X, +Z and above. Sort the exposed triangles from
// back to front. Supplied colour is strongest on sampled tops and dimmer on
// inferred walls. The reported mesh stays in metric World coordinates.
function drawMesh(ctx,o,x,y,w,h) {
  if(w<=0||h<=0)return;
  const {triangles:t,topTriangles}=o.mesh;
  const source=vertices(o.mesh);
  const view=source.map(([X,Y,Z])=>[.8*X-.6*Z,.5*(.6*X+.8*Z)-.866*Y,.6*X+.8*Z+.577*Y]);
  const bounds=extent(view),scale=Math.min(w/bounds.w,h/bounds.h);
  for(const p of view){p[0]=x+w/2+scale*(p[0]-bounds.cx);p[1]=y+h/2+scale*(p[1]-bounds.cy);}
  const sides=[];
  for(let i=0;i<t.length;i+=3) {
    const a=view[t[i]],b=view[t[i+1]],c=view[t[i+2]];
    const cross=(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
    if(cross>=0)continue;
    const sideX=source[t[i]][0]===source[t[i+1]][0]&&source[t[i]][0]===source[t[i+2]][0];
    const shade=i<3*topTriangles ? 1 : sideX ? .63 : .79;
    sides.push({a,b,c,shade,depth:a[2]+b[2]+c[2]});
  }
  const rgb=o.material.color.slice(1).match(/../g).map(hex=>parseInt(hex,16));
  ctx.save();ctx.lineWidth=.65;ctx.lineJoin='round';
  for(const {a,b,c,shade} of sides.sort((p,q)=>p.depth-q.depth)) {
    const fill='rgb('+rgb.map(v=>Math.round(v*shade+13)).join(',')+')';
    triangle(ctx,a,b,c,fill,shade===1?'#f8fbff45':'#bbddf21c');
  }
  ctx.restore();
}

function drawPlan(ctx,report,index,rect,font) {
  const {world,objects}=report;
  const {x,y,w,h}=rect;
  if(w<=0||h<=0)return [];
  const limits=extent(objects.flatMap(({guard:g})=>[[g.x,g.z],[g.x+g.w,g.z+g.d]]));
  const scale=.79*Math.min(w/limits.w,h/limits.h);
  const X=v=>x+w/2+(v-limits.cx)*scale;
  const Z=v=>y+h/2+(v-limits.cy)*scale;
  const corners=world.floor??[[0,0],[world.width,0],[world.width,world.depth],[0,world.depth]];
  ctx.save();ctx.beginPath();ctx.rect(x,y,w,h);ctx.clip();
  ctx.fillStyle='#080f17';ctx.fillRect(x,y,w,h);
  ctx.beginPath();for(const [u,v] of corners)ctx.lineTo(X(u),Z(v));
  ctx.closePath();ctx.fillStyle='#112334';ctx.fill();ctx.strokeStyle='#395069';ctx.stroke();
  const target=w/(5*scale),unit=10**Math.floor(Math.log10(target));
  const step=(target/unit>=5?5:target/unit>=2?2:1)*unit;
  ctx.save();ctx.clip();ctx.lineWidth=1;
  const grid=(center,span,draw)=>{
    const a=Math.floor((center-span/(2*scale))/step);
    for(let k=0;k<Math.ceil(span/(scale*step))+2;k++)draw((a+k)*step);
  };
  grid(limits.cx,w,u=>line(ctx,X(u),y,X(u),y+h,'#23394d'));
  grid(limits.cy,h,v=>line(ctx,x,Z(v),x+w,Z(v),'#23394d'));
  const observed=new Set(objects.map(o=>o.id));
  for(const b of world.objects)if(!observed.has(b.id)){
    ctx.fillStyle=b.kind==='obstacle'?'#49617b55':'#a3764255';
    ctx.fillRect(X(b.x),Z(b.z),b.w*scale,b.d*scale);
  }
  ctx.restore();
  const hits=[];
  const order=objects.map((o,i)=>({o,i})).sort((a,b)=>Number(a.i===index)-Number(b.i===index));
  for(const {o,i} of order) {
    const active=i===index,b=o.guard;
    const points=vertices(o.mesh).map(([u,,v])=>[X(u),Z(v)]);
    const t=o.mesh.triangles,s=extent(points);
    const left=X(b.x),top=Z(b.z),width=b.w*scale,height=b.d*scale;
    ctx.fillStyle='#ffad5c16';ctx.fillRect(left,top,width,height);
    ctx.lineWidth=active?1.4:1;ctx.setLineDash([4,3]);ctx.strokeStyle=active?amber:'#c8a078';
    ctx.strokeRect(left,top,width,height);ctx.setLineDash([]);
    ctx.globalAlpha=active ? .92 : .61;
    for(let j=0;j<3*o.mesh.topTriangles;j+=3)
      triangle(ctx,points[t[j]],points[t[j+1]],points[t[j+2]],o.material.color,'#edf8ff35');
    ctx.globalAlpha=1;
    const radius=font*.87;
    const sx=clamp(s.cx,x+radius,x+w-radius),sy=clamp(s.cy,y+radius,y+h-radius);
    if(active||Math.min(s.w,s.h)>=radius*1.6||objects.length<=8){
      ctx.fillStyle=active?tone(o):'#0c1828';ctx.strokeStyle=tone(o);ctx.lineWidth=1.4;
      ctx.beginPath();ctx.arc(sx,sy,radius,0,Math.PI*2);ctx.fill();ctx.stroke();
      label(ctx,i+1,sx,sy,font,active?navy:white,radius*1.55,'center');
    }
    hits.push({i,sx,sy,left,top,width,height});
  }
  ctx.restore();
  const bar=step*scale;
  line(ctx,x,y+h+font*1.25,x+bar,y+h+font*1.25,muted);
  for(const u of [x,x+bar])line(ctx,u,y+h+font*1.25-3,u,y+h+font*1.25+3,muted);
  label(ctx,Number(step.toPrecision(3))+' m',x+bar+5,y+h+font*1.25,font,muted,w*.38);
  label(ctx,'Tap to select',x+w,y+h+font*1.25,font,muted,w*.44,'right');
  return hits;
}

/** Use the returned cleanup function before replacing the active capture. */
export function drawSiteCapture(canvas,report) {
  const ctx=canvas.getContext('2d');
  if(!ctx)return ()=>{};
  const {objects}=report;
  let index=0,hits=[],boundary,request=0;
  const attrs=['style','width','height','tabindex','title','role','aria-label','aria-valuemin','aria-valuemax','aria-valuenow','aria-valuetext'];
  const saved=attrs.map(key=>[key,canvas.getAttribute(key)]);
  Object.assign(canvas.style,{display:'block',width:'100%',height:'auto',aspectRatio:'2/1',
    cursor:objects.length>1?'pointer':'default',touchAction:'pan-y',borderRadius:'10px'});
  canvas.setAttribute('role',objects.length?'slider':'img');
  canvas.setAttribute('aria-label',objects.length?'Capture object. Use arrow keys to select a sighting.':'No objects above the floor.');
  if(objects.length){
    canvas.tabIndex=0;
    canvas.setAttribute('aria-valuemin','1');
    canvas.setAttribute('aria-valuemax',String(objects.length));
  }
  function paint(){
    request=0;
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if(!w||!h)return;
    const dpr=Math.min(window.devicePixelRatio||1,2,3200/w,1600/h);
    canvas.width=Math.max(1,Math.round(w*dpr));canvas.height=Math.max(1,Math.round(h*dpr));
    ctx.setTransform(canvas.width/w,0,0,canvas.height/h,0,0);
    ctx.fillStyle=navy;ctx.fillRect(0,0,w,h);
    const f=clamp(w/40,10,15),pad=w*.025;
    if(!objects.length){
      label(ctx,'No objects above the floor',w/2,h/2,f+1,muted,w-2*pad,'center');
      return;
    }
    const o=objects[index];
    boundary=Math.round(w*.59);
    const ix=boundary+pad,iw=w-ix-pad;
    ctx.fillStyle='#0f2030';ctx.fillRect(boundary,0,w-boundary,h);
    line(ctx,boundary,0,boundary,h,'#2c4052');
    const header=pad+f*.55, footer=h-pad-f*.5;
    label(ctx,'Sightings',pad,header,f,white,boundary*.45);
    ctx.setLineDash([4,3]);
    line(ctx,boundary-pad-f*4.9,header,boundary-pad-f*3.4,header,amber);ctx.setLineDash([]);
    label(ctx,'Guard',boundary-pad,header,f,amber,boundary*.34,'right');
    hits=drawPlan(ctx,report,index,{x:pad,y:header+f*1.25,w:boundary-pad*2,h:footer-header-2.5*f},f);
    label(ctx,o.id,ix,header,f,white,iw);
    const status=o.status[0].toUpperCase()+o.status.slice(1);
    label(ctx,status,ix,header+f*1.55,f,tone(o),iw*.60);
    label(ctx,(index+1)+'/'+objects.length+' ›',w-pad,header+f*1.55,f,white,iw*.40,'right');
    drawMesh(ctx,o,ix,header+f*2.8,iw,footer-header-f*4.2);
    label(ctx,o.mesh.triangles.length/3+' triangles',ix+iw/2,footer,f,muted,iw,'center');
    const desc=o.id+', '+status+', '+o.observedFrames+' frames. Dashed guard includes prior footprints. Mesh sides are inferred.';
    canvas.setAttribute('aria-valuenow',String(index+1));canvas.setAttribute('aria-valuetext',desc);
    canvas.title=desc+' Select a number or tap the mesh for the next object.';
  }
  function redraw(){if(!request)request=requestAnimationFrame(paint);}
  function select(value){index=(value+objects.length)%objects.length;redraw();}
  function click(e) {
    if(!objects.length)return;
    const r=canvas.getBoundingClientRect();
    const x=(e.clientX-r.left)*canvas.clientWidth/r.width,y=(e.clientY-r.top)*canvas.clientHeight/r.height;
    if(x>=boundary){select(index+1);return;}
    const options=hits.map(p=>({...p,dist:Math.hypot(p.sx-x,p.sy-y)}))
      .filter(p=>p.dist<=17||(x>=p.left&&x<=p.left+p.width&&y>=p.top&&y<=p.top+p.height))
      .sort((a,b)=>a.dist-b.dist);
    if(options.length)select(options[0].i);
  }
  function keyboard(e){
    if(!objects.length)return;
    const moves={ArrowLeft:index-1,ArrowDown:index-1,ArrowUp:index+1,ArrowRight:index+1,Home:0,End:objects.length-1};
    if(Object.hasOwn(moves,e.key)){e.preventDefault();select(moves[e.key]);}
  }
  const observer=new ResizeObserver(redraw);
  observer.observe(canvas);
  canvas.addEventListener('click',click);
  canvas.addEventListener('keydown',keyboard);
  paint();
  return ()=>{
    observer.disconnect();cancelAnimationFrame(request);
    canvas.removeEventListener('click',click);
    canvas.removeEventListener('keydown',keyboard);
    for(const [key,value] of saved)if(value===null)canvas.removeAttribute(key);else canvas.setAttribute(key,value);
  };
}
