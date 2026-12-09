/** Perspective geometric replay renderer; no photorealism or sensor synthesis claim.
 * Clip every face at the near plane, reuse static mesh geometry, cap display cost.
 */
const sub=(a,b)=>a.map((v,i)=>v-b[i]),dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit=a=>{const n=Math.hypot(...a);return n>1e-8?a.map(v=>v/n):null;};
const lerp=(a,b,t)=>a.map((v,i)=>v+(b[i]-v)*t);
const NEAR=.15,FAR=160,MAX_FACES=6000,MAX_SEGMENTS=5000;
const palette={cone:['#fa9739','#d66f2c','#ffbc6d'],vehicle:['#3b91ad','#28657e','#8dd9e9'],'work cart':['#b7a7e3','#675c99','#ded5fc'],pedestrian:['#bd8a78','#855e51','#f0c9b5']};
function boxFaces(state){
  const [l,h,w]=state.size,[x,y,z]=state.position,co=Math.cos(state.heading),si=Math.sin(state.heading);
  const point=(u,v,k)=>[x+co*u+si*k,y+v,z-si*u+co*k];
  const a=point(-l/2,-h/2,-w/2),b=point(l/2,-h/2,-w/2),c=point(l/2,-h/2,w/2),d=point(-l/2,-h/2,w/2),e=point(-l/2,h/2,-w/2),f=point(l/2,h/2,-w/2),g=point(l/2,h/2,w/2),j=point(-l/2,h/2,w/2);
  const colors=palette[state.category]??(state.kind==='unknown'?['#8a8b98','#646577','#b3b5c2']:['#b6a172','#82704b','#e4ce9c']);
  return [[a,b,f,e],[b,c,g,f],[c,d,j,g],[d,a,e,j],[e,f,g,j]].map((points,i)=>({points,fill:colors[i===4?2:i%2],stroke:'#111c28',ghost:state.basis!=='source-sample'}));
}
function clip(points){
  let prev=points.at(-1),inside=prev[2]>=NEAR,out=[];
  for(const cur of points){const next=cur[2]>=NEAR;if(inside!==next)out.push(lerp(prev,cur,(NEAR-prev[2])/(cur[2]-prev[2])));if(next)out.push(cur);prev=cur;inside=next;}
  return out;
}
function staticGeometry(scene){
  const faces=[],segments=[];
  for(const b of scene.buildings){const ring=b.ring,top=ring.map(([x,y,z])=>[x,y+b.height,z]);
    if(faces.length+ring.length+1>MAX_FACES)break;
    faces.push({points:top,fill:'#344b61',stroke:'#51677c'});
    for(let i=0;i<ring.length;i++){const j=(i+1)%ring.length;if(j===0&&ring[i].every((x,k)=>x===ring[j][k]))continue;faces.push({points:[ring[i],ring[j],top[j],top[i]],fill:i%2?'#29394c':'#3b4f62',stroke:'#506276'});}
  }
  for(const points of scene.lanes)for(let i=1;i<points.length&&segments.length<MAX_SEGMENTS;i++)segments.push([points[i-1],points[i]]);
  return {faces,segments};
}
export function createReplayRenderer(canvas){
  const ctx=canvas.getContext('2d',{alpha:false});if(!ctx)throw Error('Canvas renderer unavailable.');
  let width=1,height=1,dpr=1,geometry={faces:[],segments:[]},last=null,observer=null;
  function resize(){const rect=canvas.getBoundingClientRect();width=Math.max(1,rect.width);height=Math.max(1,rect.height);dpr=Math.min(2,devicePixelRatio||1);canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);ctx.setTransform(dpr,0,0,dpr,0,0);if(last)draw(...last);}
  function draw(frame,camera,{mode='chase',quality=1}={}){
    last=[frame,camera,{mode,quality}];
    const bg=ctx.createLinearGradient(0,0,0,height);bg.addColorStop(0,'#0f2940');bg.addColorStop(.48,'#324b59');bg.addColorStop(.49,'#25343d');bg.addColorStop(1,'#101820');ctx.fillStyle=bg;ctx.fillRect(0,0,width,height);
    if(!frame?.ego||!camera)return {faces:0,segments:0,truncated:false};
    const forward=unit(sub(camera.target,camera.eye)),right=forward&&unit(cross(forward,[0,1,0])),up=right&&cross(right,forward);
    if(!forward||!right||!up)return {faces:0,segments:0,truncated:false};
    const focal=height*.87;
    const view=p=>{const v=sub(p,camera.eye);return [dot(v,right),dot(v,up),dot(v,forward)];};
    const project=p=>[width/2+focal*p[0]/p[2],height/2-focal*p[1]/p[2]];
    const path=pts=>{ctx.beginPath();for(let i=0;i<pts.length;i++){const p=project(pts[i]);if(i===0)ctx.moveTo(...p);else ctx.lineTo(...p);}ctx.closePath();};
    function line(a,b,color,w=1){a=view(a);b=view(b);if(a[2]<NEAR&&b[2]<NEAR||Math.min(a[2],b[2])>FAR)return false;if(a[2]<NEAR)a=lerp(a,b,(NEAR-a[2])/(b[2]-a[2]));if(b[2]<NEAR)b=lerp(b,a,(NEAR-b[2])/(a[2]-b[2]));ctx.beginPath();ctx.moveTo(...project(a));ctx.lineTo(...project(b));ctx.strokeStyle=color;ctx.lineWidth=w;ctx.stroke();return true;}
    // The plane is a visual reference only. Lane paint remains a distinct source layer.
    const centre=frame.ego.position,span=120,step=5,x0=Math.floor(centre[0]/step)*step,z0=Math.floor(centre[2]/step)*step;
    const plane=clip([[x0-span,0,z0-span],[x0+span,0,z0-span],[x0+span,0,z0+span],[x0-span,0,z0+span]].map(view));
    if(plane.length>=3){path(plane);ctx.fillStyle='#202b33';ctx.fill();}
    for(let d=-60;d<=60;d+=step){line([x0+d,0,z0-60],[x0+d,0,z0+60],'#3c4c55');line([x0-60,0,z0+d],[x0+60,0,z0+d],'#3c4c55');}
    let segmentCount=0;for(const [a,b] of geometry.segments)if(line(a,b,'#c4ba88',2))segmentCount++;
    const dynamic=frame.objects.flatMap(boxFaces);if(mode!=='ego')dynamic.push(...boxFaces({...frame.ego,category:'vehicle',kind:'dynamic'}));
    const candidates=[...geometry.faces,...dynamic],limit=Math.round(MAX_FACES*Math.max(.25,Math.min(1,quality))),visible=[];
    for(const face of candidates){const pts=face.points.map(view);if(pts.every(p=>p[2]<NEAR)||pts.every(p=>p[2]>FAR))continue;const clipped=clip(pts);if(clipped.length<3)continue;const depth=clipped.reduce((s,p)=>s+p[2],0)/clipped.length;visible.push({clipped,depth,face});}
    visible.sort((a,b)=>b.depth-a.depth);
    // Nearest faces retain priority under display limits; actual frame evidence is not dropped.
    const chosen=visible.slice(Math.max(0,visible.length-limit));
    for(const {clipped,face} of chosen){path(clipped);ctx.fillStyle=face.fill;ctx.fill();ctx.strokeStyle=face.stroke;ctx.lineWidth=face.ghost?1.2:.75;if(face.ghost)ctx.setLineDash([4,3]);ctx.stroke();ctx.setLineDash([]);}
    ctx.fillStyle='rgba(9,15,22,.76)';ctx.fillRect(12,12,Math.min(width-24,260),42);ctx.fillStyle='#d8e7ed';ctx.font='600 12px system-ui';ctx.fillText('GEOMETRIC REPLAY · '+mode.toUpperCase(),22,28);ctx.font='12px system-ui';ctx.fillText(frame.t.toFixed(2)+' s · '+frame.objects.length+' visible tracks',22,45);
    return {faces:chosen.length,segments:segmentCount,truncated:visible.length>limit||geometry.faces.length>=MAX_FACES||geometry.segments.length>=MAX_SEGMENTS};
  }
  observer=new ResizeObserver(resize);observer.observe(canvas);resize();
  return {setScene(scene){geometry=staticGeometry(scene);last=null;},draw,dispose(){observer?.disconnect();last=null;geometry={faces:[],segments:[]};}};
}
