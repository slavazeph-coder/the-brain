// One Y-up mesh description for a local software depth buffer and Blender.
// Coordinates are in metres. A video profile supports the front silhouette
// only. Its extrusion, occluded faces and template details are assumptions.
const rad = Math.PI/180;
const clamp = (x,lo,hi) => Math.max(lo,Math.min(hi,x));
const finite = (n,fallback=0) => Number.isFinite(n) ? n : fallback;
const extent = n => clamp(finite(n,1),.001,5000);
const colours = {floor:'#cddce2', pallet:'#dba658', load:'#be8650', forklift:'#efad2c',
  rack:'#3f6885', obstacle:'#df7250', object:'#51ac9d'};
const presets = {
  day:   {sky:'#f3f8fa',horizon:'#cbdfe6',ink:'#133c4d',sun:[-.45,.82,.36],rgb:[1,1,1],ambient:.61},
  warm:  {sky:'#fff8eb',horizon:'#e4cbb9',ink:'#543d30',sun:[.8,.51,-.31],rgb:[1.1,.94,.79],ambient:.57},
  night: {sky:'#142334',horizon:'#335166',ink:'#e3f2ff',sun:[-.13,.79,-.6],rgb:[.72,.9,1.12],ambient:.37},
};
const lighting = name => Object.hasOwn(presets,name) ? presets[name] : presets.day;
const cross = (a,b,c) => (b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0]);

// Ear clipping preserves the concave edges in a traced silhouette.
function triangulate(points) {
  const area = points.reduce((sum,p,i)=>sum+cross([0,0],p,points[(i+1)%points.length]),0);
  if (area<0) points.reverse();
  const left = points.map((_,i)=>i), faces=[];
  while (left.length>=3) {
    const at = left.findIndex((b,i)=>{
      const a = left[(i+left.length-1)%left.length], c=left[(i+1)%left.length];
      const A=points[a], B=points[b], C=points[c];
      if (cross(A,B,C)<=1e-10) return false;
      for (const k of left) {
        if (k===a || k===b || k===c) continue;
        const p=points[k];
        if (cross(A,B,p)>=0 && cross(B,C,p)>=0 && cross(C,A,p)>=0) return false;
      }
      faces.push([a,b,c]);
      return true;
    });
    if (at<0) return null;
    left.splice(at,1);
  }
  return faces;
}

function geometry(o) {
  const vertices=[], triangles=[], swatches=[];
  const colour = /^#[0-9a-f]{6}$/i.test(o.color) ? o.color :
    Object.hasOwn(colours,o.kind) ? colours[o.kind] : colours.object;
  // All templates fit a normalized footprint. Object transforms remain editable.
  const tri = (a,b,c,col) => {triangles.push([a,b,c]); swatches.push(col);};
  function prism(profile,z0,z1,col) {
    const caps = triangulate(profile);
    if (!caps) return false;
    const n=profile.length, p=vertices.length;
    for (const z of [z0,z1]) for (const [x,y] of profile) {
      vertices.push([(x-.5)*o.width,y*o.height,(z-.5)*o.depth]);
    }
    for (const [a,b,c] of caps) {
      tri(p+c,p+b,p+a,col); tri(p+n+a,p+n+b,p+n+c,col);
    }
    for(let i=0;i<n;i++){
      const a=p+i,b=p+(i+1)%n;
      tri(a,b,b+n,col); tri(a,b+n,a+n,col);
    }
    return true;
  }
  function box(x,y,z,w,h,d,col=colour) {
    prism([[x,y],[x+w,y],[x+w,y+h],[x,y+h]],z,z+d,col);
  }
  let silhouette=false;
  if (!o.template && Array.isArray(o.profile) && o.profile.length>=3 && o.profile.length<=128 &&
      o.profile.every(p=>Array.isArray(p) && p.length===2 &&
        p.every(v=>Number.isFinite(v) && v>=0 && v<=1))) {
    const profile=o.profile.slice();
    if (profile[0].every((v,i)=>v===profile.at(-1)[i])) profile.pop();
    if (profile.length>=3) silhouette=prism(profile,0,1,colour);
  }
  const ink='#284154', slate='#506b80';
  if (!silhouette) {
    switch(o.kind) {
      case 'forklift':
        for (const x of [.17,.51]) for (const z of [0,.82]) {
          const wheel=Array.from({length:16},(_,i)=>[x+.078*Math.cos(i*Math.PI/8),.11+.11*Math.sin(i*Math.PI/8)]);
          prism(wheel,z,z+.18,ink);
          prism(wheel.map(([u,v])=>[(u+x)/2,(v+.11)/2]),z-.002,z+.182,slate);
        }
        box(0,.13,.09,.58,.13,.82,ink);
        prism([[0,.26],[.57,.26],[.54,.47],[.11,.47],[0,.39]],.05,.95,colour);
        box(.03,.32,.045,.21,.048,.91,ink);
        box(.12,.47,.14,.16,.17,.72,slate);
        for(const z of [.09,.84]){
          box(.1,.43,z,.032,.47,.07,ink);
          box(.44,.43,z,.032,.47,.07,ink);
          box(.57,.08,z,.048,.92,.07,slate);
          box(.6,.07,z,.4,.032,.07,ink);
        }
        box(.07,.87,.06,.44,.064,.88);
        box(.18,.934,.43,.05,.057,.14,'#ee7926');
        box(.53,.13,.06,.12,.11,.88,ink);
        break;
      case 'pallet': {
        const base=o.height>.28 ? .15/o.height : 1;
        for(const z of [0,.445,.89]){
          box(0,0,z,1,.16*base,.11);
          for(const x of [0,.44,.88]) box(x,.16*base,z,.12,.58*base,.11,'#a46d37');
        }
        for(let i=0;i<7;i++) box(i*.145,.74*base,0,.13,.26*base,1);
        if(base<1){
          for(const x of [.035,.51]) for(const z of [.03,.51]) box(x,base,z,.455,1-base,.46);
          for(const x of [.24,.72]) box(x,base,.025,.042,1-base,.95,'#edd2a1');
        }
        break;
      }
      case 'rack':
        for(const z of [0,.92]) for(const x of [0,.96]) box(x,0,z,.04,1,.08);
        for(const y of [.035,.348,.663,.96]) box(.002,y,.002,.996,.04,.996,'#f59651');
        break;
      case 'load':
        for(const x of [0,.502]) for(const z of [0,.502]) for(const y of [0,.503])
          box(x,y,z,.498,.497,.498,colour);
        for(const x of [.23,.74]) box(x,0,-.002,.032,1.002,1.004,'#efd8a5');
        break;
      case 'floor': {
        box(0,0,0,1,1,1);
        if (o.route) {
          // Mark the planning centreline and assumed clear aisle independently
          // of the floor extent, which can also include off-route objects.
          const [distance,aisle]=o.route, start=.5-o.x/o.width, span=distance/o.width;
          const strip=.065/o.depth, zone=Math.min(1.65,aisle*.75)/o.depth;
          for(const sign of [-1,1]) box(0,1,.5+(sign*aisle/o.depth-strip)/2,1,.012,strip,'#fafcfd');
          const n=clamp(Math.round(distance/1.15),1,32);
          for(let i=0;i<n;i++) box(start+(i+.27)*span/n,1,.5-strip/2,.46*span/n,.014,strip,'#78a0ad');
          for(const [x,col] of [[start,'#75c9bb'],[start+span,'#85b8de']]){
            const wide=Math.min(1.2,distance*.4)/o.width;
            box(x-wide/2,1,.5-zone/2,wide,.021,zone,col);
          }
        }
        break;
      }
      default: box(0,0,0,1,1,1);
    }
  }
  return {vertices,triangles,swatches,silhouette};
}

// Only pass whitelisted primitive values into the downloadable artifact.
// Never copy image data, filenames, model credentials or raw scene metadata.
const label = (s,fallback) => typeof s==='string' && s ? s.slice(0,100).replace(/[\ud800-\udfff]/gu,'�').replace(/[\u0000-\u001f]/g,' ') : fallback;
function objectMesh(o) {
  const {x=0,y=0,z=0,yaw=0} = o;
  if (![x,y,z,yaw].every(n=>Number.isFinite(n) && Math.abs(n)<=1e5)) throw Error('Invalid object pose');
  const width=extent(o.width),depth=extent(o.depth),height=extent(o.height);
  const track = [];
  for (const p of o.track??[]) {
    if(track.length>=1000 || ![p.t,p.x,p.z,p.y??y].every(n=>Number.isFinite(n)&&Math.abs(n)<=1e5) ||
        p.t<0 || p.t>1 || (track.length && p.t<=track.at(-1).t)) throw Error('Invalid object motion');
    track.push({t:p.t,x:p.x,y:p.y??y,z:p.z});
  }
  const kind=label(o.kind,'object');
  return {id:label(o.id,''), label:label(o.label,kind), source:label(o.source,'inferred'), kind,
    x,y,z,yaw,width,depth,height,track,edited:o.edited===true,...geometry({...o,width,depth,height})};
}

function position(o,t) {
  const path=o.track;
  if (!path.length) return o;
  const j=path.findIndex(p=>p.t>=t);
  if (j<1) return j===0 ? path[0] : path.at(-1);
  const a=path[j-1], b=path[j], k=(t-a.t)/(b.t-a.t);
  return {x:a.x+k*(b.x-a.x),y:a.y+k*(b.y-a.y),z:a.z+k*(b.z-a.z)};
}

export function sceneMeshes(scene) {
  if (!Array.isArray(scene.objects) || scene.objects.length>128) throw Error('Invalid scene object count');
  const objects=scene.objects.map(objectMesh);
  let left=0,right=extent(scene.distanceM),edge=extent(scene.aisleM)/2,top=0;
  for(const o of objects) {
    const c=Math.abs(Math.cos(rad*o.yaw)),s=Math.abs(Math.sin(rad*o.yaw));
    const rx=(o.width*c+o.depth*s)/2,rz=(o.width*s+o.depth*c)/2;
    for (const p of [o,...o.track]) {
      left=Math.min(left,p.x-rx);
      right=Math.max(right,p.x+rx);
      edge=Math.max(edge,Math.abs(p.z)+rz);
      top=Math.max(top,p.y+o.height);
    }
  }
  const x=(left+right)/2, width=right-left+1.4, depth=edge*2+1.4;
  if (!objects.some(o=>o.kind==='floor')) {
    objects.unshift(objectMesh({kind:'floor',label:'Floor · inferred extent',x,y:-.085,z:0,width,depth,
      height:.085,route:[extent(scene.distanceM),extent(scene.aisleM)]}));
  }
  objects.sort((a,b)=>Number(b.kind==='floor')-Number(a.kind==='floor'));
  return {objects,x,y:top/2,z:0,width,height:top,depth,durationSec:clamp(finite(scene.durationSec,12),.1,3600)};
}

// Orthographic scan conversion with a per-pixel depth and object ID. A pick
// hits exactly the visible surface, including gaps in the forks and shelving.
function raster(image) {
  const {width:w,height:h,data}=image;
  const pixels=new Uint32Array(data.buffer);
  const depth=new Float32Array(w*h), ids=new Int16Array(w*h);
  const little=new Uint8Array(new Uint32Array([1]).buffer)[0]===1;
  const rgba=(r,g,b)=>little ? (0xff000000 | b<<16 | g<<8 | r) : (r<<24 | g<<16 | b<<8 | 255);
  function clear(theme) {
    const a=parseInt(theme.sky.slice(1),16),b=parseInt(theme.horizon.slice(1),16);
    for(let i=0;i<h;i++){
      const channel=k=>Math.round((a>>k&255)*(1-i/h)+(b>>k&255)*i/h);
      pixels.fill(rgba(channel(16),channel(8),channel(0)),i*w,(i+1)*w);
    }
    ids.fill(-1);
    depth.fill(-Infinity);
  }
  function triangle(a,b,c,colour,id) {
    if (a[1]>b[1]) [a,b]=[b,a];
    if (b[1]>c[1]) [b,c]=[c,b];
    if (a[1]>b[1]) [a,b]=[b,a];
    const stop = Math.min(h,Math.ceil(c[1]));
    for (let y=Math.max(0,Math.ceil(a[1]));y<stop;y++){
      const lo=y<b[1]?a:b,hi=y<b[1]?b:c;
      const u=(y-a[1])/(c[1]-a[1]),v=(y-lo[1])/(hi[1]-lo[1]);
      let x0=a[0]+u*(c[0]-a[0]),x1=lo[0]+v*(hi[0]-lo[0]);
      let z0=a[2]+u*(c[2]-a[2]),z1=lo[2]+v*(hi[2]-lo[2]);
      if(x0>x1) { [x0,x1]=[x1,x0]; [z0,z1]=[z1,z0]; }
      const start=Math.max(0,Math.ceil(x0)), end=Math.min(w,Math.ceil(x1));
      const dz=(z1-z0)/(x1-x0);
      let d=z0+dz*(start-x0);
      for(let i=y*w+start;i<y*w+end;i++,d+=dz) {
        if(d>depth[i] && (id>=0 || ids[i]===0)) {
          depth[i]=d;
          pixels[i]=colour;
          ids[i]=id;
        }
      }
    }
  }
  function outline(index,colour,thick) {
    if (index<0) return;
    for(let i=0;i<ids.length;i++){
      if(ids[i]!==index) continue;
      for(const d of [-thick,thick,-thick*w,thick*w]){
        if(ids[i+d]!==index) {pixels[i]=colour;break;}
      }
    }
  }
  return {image,ids,clear,triangle,outline,rgba};
}

function draw(buffer,ctx,model,camera,options,dpr) {
  const {selected,progress,light}=options;
  const {width:w,height:h}=buffer.image;
  const index=model.objects.findIndex(o=>o.id && o.id===selected);
  const item=model.objects[index];
  let target=model;
  if(camera.focus && item) {
    const pos=position(item,progress);
    const ca=Math.abs(Math.cos(rad*item.yaw)),sa=Math.abs(Math.sin(rad*item.yaw));
    target={...pos,y:pos.y+item.height/2,
      width:Math.max(3,(item.width*ca+item.depth*sa)*2.4),
      depth:Math.max(2,(item.width*sa+item.depth*ca)*2.4),height:item.height*1.4};
  }
  const c=Math.cos(camera.yaw),s=Math.sin(camera.yaw),sp=Math.sin(camera.pitch),cp=Math.cos(camera.pitch);
  const span=target.width*Math.abs(c)+target.depth*Math.abs(s);
  const rise=(target.width*Math.abs(s)+target.depth*Math.abs(c))*sp+target.height*cp;
  const scale=Math.min(.91*w/span,.78*h/Math.max(.3,rise))*camera.zoom;
  function project(x,y,z) {
    x-=target.x; z-=target.z; y-=target.y;
    const d=x*s+z*c;
    return [w/2+scale*(c*x-s*z),h/2+scale*(d*sp-y*cp),d*cp+y*sp];
  }
  const theme=lighting(light), [lx,ly,lz]=theme.sun;
  function shade(col,amount) {
    const hex=parseInt(col.slice(1),16);
    const channel=i=>clamp(Math.round(((hex>>(16-8*i))&255)*theme.rgb[i]*amount),0,255);
    return buffer.rgba(channel(0),channel(1),channel(2));
  }
  buffer.clear(theme);
  const floor=model.objects.find(o=>o.kind==='floor');
  const ground=floor.y+floor.height+.003;
  for (const [i,object] of model.objects.entries()) {
    const pos=position(object,progress),ca=Math.cos(rad*object.yaw),sa=Math.sin(rad*object.yaw);
    const points=object.vertices.map(([a,b,d])=>[pos.x+ca*a-sa*d,pos.y+b,pos.z+sa*a+ca*d]);
    const projected=points.map(p=>project(...p));
    if(object.kind!=='floor' && camera.pitch>.02) {
      const shadow=points.map(([x,y,z])=>project(x-lx*(y-ground)/ly,ground,z-lz*(y-ground)/ly));
      const shadeColour=shade('#9baeb8',theme.ambient+.22);
      for (const [a,b,c] of object.triangles) {
        buffer.triangle(shadow[a],shadow[b],shadow[c],shadeColour,-1);
      }
    }
    for (const [j,[ia,ib,ic]] of object.triangles.entries()) {
      const a=projected[ia],b=projected[ib],c=projected[ic];
      if (cross(a,b,c)>=0) continue;
      const A=points[ia],B=points[ib],C=points[ic];
      const x=B[0]-A[0], y=B[1]-A[1], z=B[2]-A[2];
      const u=C[0]-A[0], v=C[1]-A[1], q=C[2]-A[2];
      const nx=y*q-z*v,ny=z*u-x*q,nz=x*v-y*u;
      const intensity=(lx*nx+ly*ny+lz*nz)/Math.hypot(nx,ny,nz);
      const amount=theme.ambient+Math.max(-.14,intensity*.5);
      buffer.triangle(a,b,c,shade(object.swatches[j],amount),i);
    }
  }
  buffer.outline(index,light==='night'?buffer.rgba(105,255,220):buffer.rgba(0,103,93),Math.max(1,Math.round(1.8*dpr)));
  ctx.putImageData(buffer.image,0,0);
  ctx.save();
  ctx.scale(dpr,dpr);
  const width=w/dpr,height=h/dpr;
  const unit=Math.pow(10,Math.floor(Math.log10(width*.22*dpr/scale)));
  const metres=[5,2,1].map(n=>n*unit).find(m=>m*scale/dpr<=width*.22)??unit;
  const right=width-16,x=right-metres*scale/dpr;
  ctx.strokeStyle=ctx.fillStyle=theme.ink;
  ctx.lineWidth=1.5;
  ctx.beginPath();
  ctx.moveTo(x,height-19);ctx.lineTo(x,height-14);
  ctx.lineTo(right,height-14);ctx.lineTo(right,height-19);ctx.stroke();
  ctx.font='600 11px system-ui';ctx.textAlign='right';
  ctx.fillText(Number(metres.toPrecision(2))+' m',right,height-24);
  if(item) {
    ctx.font='600 12px system-ui';ctx.textAlign='left';
    let name=item.label;
    while(name.length>1 && ctx.measureText(name).width>width-66) name=name.slice(0,-1);
    if(name!==item.label) name+='…';
    ctx.fillStyle='#075d55';
    ctx.beginPath();ctx.roundRect(12,12,ctx.measureText(name).width+22,26,7);ctx.fill();
    ctx.fillStyle='#ffffff';ctx.fillText(name,23,29);
  }
  ctx.restore();
}

const views = {iso:[-.46,.55],top:[0,Math.PI/2],front:[0,0],side:[Math.PI/2,0],focus:[-.5,.45]};
export function createMeshView(canvas,onSelect=()=>{}) {
  const ctx=canvas.getContext('2d',{alpha:false});
  const observer=new ResizeObserver(schedule);
  const abort=new AbortController(), fingers=new Map();
  let model, buffer, frame, camera, options, dragging=false;
  function schedule() {
    if(!frame && model) frame=requestAnimationFrame(()=>{
      frame=0;
      const w=canvas.clientWidth, h=canvas.clientHeight;
      if(!w || !h || !model) return;
      const dpr=Math.min(Math.max(1.25,window.devicePixelRatio),2,Math.sqrt(1100000/(w*h)));
      const width=Math.round(w*dpr),height=Math.round(h*dpr);
      if(!buffer || canvas.width!==width || canvas.height!==height) {
        canvas.width=width;canvas.height=height;
        buffer=raster(ctx.createImageData(width,height));
      }
      draw(buffer,ctx,model,camera,options,dpr);
    });
  }
  function view(name) {
    const [yaw,pitch]=Object.hasOwn(views,name)?views[name]:views.iso;
    camera={yaw,pitch,focus:name==='focus',zoom:1};
    schedule();
  }
  function zoom(factor) {
    camera.zoom=clamp(camera.zoom*factor,.35,12);
    schedule();
  }
  function orbit(dx,dy) {
    camera.yaw+=dx;
    camera.pitch=clamp(camera.pitch+dy,0,Math.PI/2);
    schedule();
  }
  function listen(name,fn) { canvas.addEventListener(name,fn,{signal:abort.signal,passive:false}); }
  const touchAction=canvas.style.touchAction;
  canvas.style.touchAction='none';
  listen('pointerdown',e=>{
    if(e.button!==0) return;
    canvas.focus({preventScroll:true});
    canvas.setPointerCapture(e.pointerId);
    fingers.set(e.pointerId,e);
    dragging=fingers.size>1;
  });
  listen('pointermove',e=>{
    const old=fingers.get(e.pointerId);
    if(!old) return;
    const delta=Math.hypot(e.clientX-old.clientX,e.clientY-old.clientY);
    if(!dragging && delta<4) return;
    dragging=true;
    fingers.set(e.pointerId,e);
    if(fingers.size===1) orbit((e.clientX-old.clientX)*.008,(e.clientY-old.clientY)*.007);
    else {
      const other=[...fingers.values()].find(p=>p.pointerId!==e.pointerId);
      const distance=p=>Math.max(1,Math.hypot(p.clientX-other.clientX,p.clientY-other.clientY));
      zoom(distance(e)/distance(old));
    }
  });
  listen('pointerup',e=>{
    if(!fingers.delete(e.pointerId) || dragging || !buffer || !model) return;
    const rect=canvas.getBoundingClientRect();
    const x=Math.floor((e.clientX-rect.left)*canvas.width/rect.width);
    const y=Math.floor((e.clientY-rect.top)*canvas.height/rect.height);
    const id=model.objects[buffer.ids[y*canvas.width+x]]?.id;
    if(id) onSelect(id);
  });
  listen('lostpointercapture',e=>fingers.delete(e.pointerId));
  listen('wheel',e=>{
    if(document.activeElement!==canvas && !e.ctrlKey) return;
    e.preventDefault();
    zoom(Math.exp(-.002*e.deltaY));
  });
  listen('keydown',e=>{
    if(e.ctrlKey || e.metaKey || e.altKey) return;
    switch(e.key){
      case 'ArrowLeft':orbit(-.14,0);break;
      case 'ArrowRight':orbit(.14,0);break;
      case 'ArrowUp':orbit(0,.14);break;
      case 'ArrowDown':orbit(0,-.14);break;
      case '+':case '=':zoom(1.2);break;
      case '-':zoom(1/1.2);break;
      case 'Home':view('iso');break;
      case 'f':case 'F':view('focus');break;
      default:return;
    }
    e.preventDefault();
  });
  view('iso');observer.observe(canvas);
  return {view,
    update(scene,{selected,light='day',progress=0}={}) {
      model=sceneMeshes(scene);
      options={selected,light,progress:clamp(finite(progress),0,1)};
      schedule();
    },
    destroy() {
      observer.disconnect();abort.abort();cancelAnimationFrame(frame);
      canvas.style.touchAction=touchAction;
      fingers.clear();buffer=model=null;
    }
  };
}

// Use a fresh scene in the current .blend, without deleting existing objects
// or saving files. A quoted JSON string separates scene data from Python code.
export function blenderScript(scene,{light='day'}={}) {
  const payload=JSON.stringify({...sceneMeshes(scene),light:lighting(light)},
    (_,v)=>typeof v==='number'?Number(v.toFixed(7)):v);
  return `# Grace • editable pallet rehearsal • Blender 4.3+
# Run in the Scripting workspace. Switch to the new scene and Save As a .blend.
# Assumed depth and unverified motion. No video frames or hardware commands.
import bpy, json, math
from mathutils import Vector
data = json.loads(${JSON.stringify(payload.replace(/[^\x20-\x7e]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0')))})
scene = bpy.data.scenes.new("Grace • Pallet rehearsal")
scene.unit_settings.system = "METRIC"
scene.render.fps = 24
scene.frame_end = 1 + round(scene.render.fps * data["durationSec"])
scene.render.resolution_x = 1600
scene.render.resolution_y = 900
scene.world = bpy.data.worlds.new("Grace • Studio")
scene.world.color = tuple(v*data["light"]["ambient"] for v in data["light"]["rgb"])
materials = {}
def material(s):
    if s not in materials:
        mat = bpy.data.materials.new("Grace " + s)
        rgba = [pow(int(s[k:k+2],16)/255,2.2) for k in (1,3,5)] + [1]
        mat.diffuse_color = rgba
        mat.use_nodes = True
        shader = mat.node_tree.nodes.get("Principled BSDF")
        if shader:
            shader.inputs["Base Color"].default_value = rgba
        materials[s] = mat
    return materials[s]
def link(name, data_block):
    obj = bpy.data.objects.new(name, data_block)
    scene.collection.objects.link(obj)
    return obj
def xyz(p):
    return (p["x"], -p["z"], p["y"])
for m in data["objects"]:
    mesh = bpy.data.meshes.new(m["label"])
    mesh.from_pydata([(x,-z,y) for x,y,z in m["vertices"]], [], m["triangles"])
    mesh.update()
    slots = {}
    for face, swatch in zip(mesh.polygons, m["swatches"]):
        if swatch not in slots:
            slots[swatch] = len(slots)
            mesh.materials.append(material(swatch))
        face.material_index = slots[swatch]
    obj = link(m["label"], mesh)
    for key in ("id", "source", "kind", "label", "edited"):
        obj["grace_"+key] = m[key]
    obj["geometry"] = "Front silhouette + inferred depth" if m["silhouette"] else "Inferred template"
    obj.location = xyz(m)
    obj.rotation_euler.z = -math.radians(m["yaw"])
    for p in m["track"]:
        obj.location = xyz(p)
        obj.keyframe_insert(data_path="location",frame=1+p["t"]*(scene.frame_end-1))
    if obj.animation_data:
        action = obj.animation_data.action
        if hasattr(action,"fcurves"):
            curves = action.fcurves
        else:
            curves = action.layers[0].strips[0].channelbag(obj.animation_data.action_slot).fcurves
        for curve in curves:
            for point in curve.keyframe_points:
                point.interpolation = "LINEAR"
sun = link("Key", bpy.data.lights.new("Grace • Sun", "SUN"))
sun.data.energy = 3.0
sun.data.color = tuple(v/max(data["light"]["rgb"]) for v in data["light"]["rgb"])
sun.data.angle = math.radians(9)
sx, sy, sz = data["light"]["sun"]
sun.rotation_euler = Vector((-sx, sz, -sy)).to_track_quat("-Z", "Y").to_euler()
center = Vector(xyz(data))
w, h, d = data["width"], data["height"], data["depth"]
for name, yaw, pitch in [("Overview",-.46,.55),("Plan",0,math.pi/2),("Elevation",0,0)]:
    cam = link(name,bpy.data.cameras.new(name))
    cam.data.type="ORTHO"
    cam.data.clip_end=50000
    c,s,sp,cp = math.cos(yaw),math.sin(yaw),math.sin(pitch),math.cos(pitch)
    cam.data.ortho_scale = 1.14*max(w*abs(c)+d*abs(s), ((w*abs(s)+d*abs(c))*sp+h*cp)*16/9)
    cam.location = center + Vector((s*cp,-c*cp,sp))*(w+h+d+5)
    cam.rotation_euler = (math.pi/2-pitch,0,yaw)
    if name=="Overview":
        scene.camera = cam
scene.frame_set(1)
if bpy.context.window:
    bpy.context.window.scene = scene
`;
}
