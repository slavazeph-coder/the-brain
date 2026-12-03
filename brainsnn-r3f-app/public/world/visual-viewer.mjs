import { MAX_POINTS, STRIDE, bounds, frameBounds } from './visual-geometry.mjs';
import { BRAND_3D, rgb01 } from '../brand/brand-3d.mjs';
const CLEAR = rgb01(BRAND_3D.dark.background);
// First-party appearance viewer. Gaussian files use DC colour only (no higher-order SH).
// Plain point clouds retain their identity: display footprints are not trained Gaussians.
const VERT = `#version 300 es
precision highp float;
layout(location=0) in vec3 pos;
layout(location=1) in vec3 scale;
layout(location=2) in vec4 color;
layout(location=3) in vec4 quat;
layout(location=4) in float selected;
layout(location=5) in vec3 materialNormal;
layout(location=6) in vec3 materialAlbedo;
layout(location=7) in vec4 materialParameters;
uniform mat4 view; uniform mat4 projection; uniform vec2 viewport; uniform float focal; uniform float size; uniform int mode; uniform bool cloud;
uniform bool lampEnabled;
uniform vec3 lampPosition;
uniform vec3 lampTint;
uniform float lampRadius;
uniform float lampStrength;
uniform int materialMode;
uniform vec3 materialEye;
uniform vec3 materialLightDirection;
uniform vec3 materialLightColor;
uniform float materialIntensity;
uniform float materialAmbient;
out vec2 local; out vec4 tint;
vec3 displayLinear(vec3 value){
 value=clamp(value,0.,1.);
 return mix(12.92*value,1.055*pow(value,vec3(1./2.4))-.055,step(vec3(.0031308),value));
}
vec3 partColor(float index){
 return .25+.7*fract(vec3(.61803399,.38196601,.75487767)*(index+1.));
}
// Supplied linear albedo and oriented normals only. One unoccluded directional
// light: Lambert diffuse, GGX distribution, separable Smith visibility, Schlick Fresnel.
// This is a direct-light preview, without recovered illumination, shadows or indirect light.
vec3 materialColor(){
 if(materialParameters.z<.5)return vec3(.85,.15,.7);
 vec3 n=normalize(materialNormal),albedo=materialAlbedo;
 float roughness=materialParameters.x,metallic=materialParameters.y;
 if(materialMode==2)return displayLinear(albedo);
 if(materialMode==3)return vec3(roughness);
 if(materialMode==4)return vec3(metallic);
 if(materialMode==5)return .5+.5*n;
 if(materialMode==6)return partColor(materialParameters.w);
 if(materialMode==7)return materialParameters.z>1.5?vec3(.2,.75,1.):vec3(.2,.85,.55);
 vec3 delta=materialEye-pos;
 if(dot(delta,delta)<1e-24)return displayLinear(albedo*(1.-metallic)*materialAmbient);
 vec3 v=normalize(delta),l=materialLightDirection;
 float nv=clamp(dot(n,v),0.,1.),nl=clamp(dot(n,l),0.,1.);
 vec3 result=albedo*(1.-metallic)*materialAmbient;
 if(nv>0.&&nl>0.&&dot(v+l,v+l)>1e-24){
   vec3 h=normalize(v+l);
   float nh=clamp(dot(n,h),0.,1.),vh=clamp(dot(v,h),0.,1.);
   float alpha=pow(max(roughness,.045),2.),a2=alpha*alpha;
   float denominator=nh*nh*(a2-1.)+1.;
   float distribution=a2/(3.141592653589793*denominator*denominator);
   float gv=2.*nv/(nv+sqrt(a2+(1.-a2)*nv*nv));
   float gl=2.*nl/(nl+sqrt(a2+(1.-a2)*nl*nl));
   vec3 f0=mix(vec3(.04),albedo,metallic);
   vec3 fresnel=f0+(1.-f0)*pow(1.-vh,5.);
   vec3 diffuse=(1.-fresnel)*(1.-metallic)*albedo/3.141592653589793;
   vec3 specular=fresnel*distribution*gv*gl/max(4.*nv*nl,1e-8);
   result+=(diffuse+specular)*nl*materialLightColor*materialIntensity;
 }
 return displayLinear(result);
}
void main(){
 vec2 corners[6]=vec2[6](vec2(-1.,-1.),vec2(1.,-1.),vec2(1.,1.),vec2(-1.,-1.),vec2(1.,1.),vec2(-1.,1.));
 vec4 q=normalize(quat); float x=q.x,y=q.y,z=q.z,w=q.w;
 mat3 R=mat3(1.-2.*(y*y+z*z),2.*(x*y+z*w),2.*(x*z-y*w),2.*(x*y-z*w),1.-2.*(x*x+z*z),2.*(y*z+x*w),2.*(x*z+y*w),2.*(y*z-x*w),1.-2.*(x*x+y*y));
 mat3 A=mat3(view)*R*mat3(scale.x,0.,0.,0.,scale.y,0.,0.,0.,scale.z);
 vec4 p=view*vec4(pos,1.); vec4 clip=projection*p;
 if(clip.w<=0. || clip.z < -clip.w || clip.z > clip.w){gl_Position=vec4(2.,2.,2.,1.);local=vec2(20.);tint=vec4(0.);return;}
 vec3 Jx=vec3(focal/-p.z,0.,focal*p.x/(p.z*p.z));
 vec3 Jy=vec3(0.,focal/-p.z,focal*p.y/(p.z*p.z));
 vec3 ax=transpose(A)*Jx, ay=transpose(A)*Jy;
 float a=dot(ax,ax)+.22,b=dot(ax,ay),c=dot(ay,ay)+.22;
 float mid=.5*(a+c), delta=sqrt(max(0.,.25*(a-c)*(a-c)+b*b));
 vec2 v1=abs(b)>.00001?normalize(vec2(b,mid+delta-a)):(a>=c?vec2(1.,0.):vec2(0.,1.));
 vec2 v2=vec2(-v1.y,v1.x); vec2 corner=corners[gl_VertexID];
 float extent=cloud?1.4:3.;
 vec2 offset=extent*size*(corner.x*sqrt(clamp(mid+delta,.2,4096.))*v1+corner.y*sqrt(clamp(mid-delta,.2,4096.))*v2);
 clip.xy+=offset*2./viewport*clip.w; gl_Position=clip; local=corner*extent;
 tint=color;
 // A view-only colour lift around Gaussian centres; there is no material or lighting model.
 if(lampEnabled){
   float falloff=1.-smoothstep(0.,1.,length((pos-lampPosition)/lampRadius));
   tint.rgb+=(1.-tint.rgb)*lampTint*(.82*lampStrength*falloff);
 }
 if(materialMode>0)tint.rgb=materialColor();
 if(mode==1){float t=clamp((-p.z-1.)/14.,0.,1.);tint.rgb=mix(vec3(.408,.918,1.),vec3(.58,.486,1.),t);}
 if(mode==2){tint.rgb=mix(tint.rgb,vec3(.408,.918,1.),.5);}
 if(selected>.5){tint.rgb=mix(tint.rgb,vec3(1.,.78,.15),.8);}
}`;
const FRAG = `#version 300 es
precision highp float;
in vec2 local; in vec4 tint; out vec4 outColor; uniform bool cloud;
void main(){float r=dot(local,local);if(r>(cloud?1.96:9.))discard;float a=tint.a*(cloud?(1.-smoothstep(1.,1.96,r)):exp(-.5*r));if(a<.004)discard;outColor=vec4(tint.rgb,a);}`;
const norm = v => { const n = Math.hypot(...v) || 1; return v.map(x => x / n); };
const cross = (a,b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const dot = (a,b) => a.reduce((s,x,i)=>s+x*b[i],0);
function lookAt(eye, target) { const z=norm(eye.map((v,i)=>v-target[i])), x=norm(cross(Math.abs(z[1])>.999999?[0,0,1]:[0,1,0],z)), y=cross(z,x);return new Float32Array([x[0],y[0],z[0],0,x[1],y[1],z[1],0,x[2],y[2],z[2],0,-dot(x,eye),-dot(y,eye),-dot(z,eye),1]); }
function perspective(aspect,n,far,fov){const f=1/Math.tan(fov*Math.PI/360);return new Float32Array([f/aspect,0,0,0,0,f,0,0,0,0,(far+n)/(n-far),-1,0,0,2*far*n/(n-far),0]);}
function checkedView(value) {
  const vector=v=>Array.isArray(v)&&v.length===3&&v.every(n=>Number.isFinite(n)&&Math.abs(n)<=1e6);
  if(!vector(value?.eye)||!vector(value?.target)||!Number.isFinite(value?.fov)||value.fov<15||value.fov>100||Math.hypot(...value.eye.map((n,i)=>n-value.target[i]))<=1e-6)throw Error('Use a finite camera position and distinct target, with a field of view from 15° to 100°.');
  return {eye:value.eye.slice(),target:value.target.slice(),fov:value.fov};
}
function checkedAppearanceLamp(value) {
  const {position, tint, radius, strength} = value ?? {};
  const vector = (v, valid) => Array.isArray(v) && v.length === 3 && v.every(n => Number.isFinite(n) && valid(n));
  if (!vector(position, n => Math.abs(n) <= 5e7) || !vector(tint, n => n >= 0 && n <= 1) ||
      !Number.isFinite(radius) || radius < 1e-6 || radius > 5e7 ||
      !Number.isFinite(strength) || strength < 0 || strength > 1) {
    throw Error('Use a finite lamp position, colour, size and brightness.');
  }
  return {position:position.slice(), tint:tint.slice(), radius, strength};
}
const MATERIAL_MODES = Object.freeze(['original','lit','albedo','roughness','metallic','normals','parts','coverage']);
const MATERIAL_DEFAULTS = Object.freeze({mode:'original',lightDirection:[.45,.6,1],lightColor:[1,1,1],intensity:3,ambient:.03});
const MATERIAL_STRIDE = 10; // supplied normal xyz, linear albedo rgb, roughness/metallic/coverage/part
/** Copies validated material values in the exact setPoints order. Unknown rows stay explicit. */
export function validateGaussianMaterialBuffers(value, count) {
  if(!Number.isInteger(count)||count<1||count>MAX_POINTS)throw Error('Use a bounded Gaussian preview for material review.');
  const result=new Float32Array(count*MATERIAL_STRIDE);
  for(const [key,size] of [['normals',3],['linearAlbedo',3],['roughness',1],['metallic',1],['partIndex',1]]){
    if(!(value?.[key] instanceof Float32Array)||value[key].length!==count*size||!value[key].every(Number.isFinite))throw Error(`Material ${key} must match every retained Gaussian.`);
  }
  if(!(value.coverage instanceof Uint8Array)||value.coverage.length!==count||!value.coverage.every(n=>n===0||n===1||n===2))throw Error('Material coverage must identify every retained Gaussian.');
  for(let i=0;i<count;i++){
    const normal=value.normals.subarray(i*3,i*3+3),albedo=value.linearAlbedo.subarray(i*3,i*3+3);
    if(albedo.some(n=>n<0||n>1)||value.roughness[i]<0||value.roughness[i]>1||value.metallic[i]<0||value.metallic[i]>1||!Number.isInteger(value.partIndex[i])||value.partIndex[i]<-1||value.partIndex[i]>65535)throw Error('Material values are outside their supported ranges.');
    if(value.coverage[i]&&Math.abs(Math.hypot(...normal)-1)>1e-3)throw Error('Covered material rows require supplied unit normals.');
    if(normal.some(n=>Math.abs(n)>1.001))throw Error('Material normals are outside their supported range.');
    const at=i*MATERIAL_STRIDE;result.set(normal,at);result.set(albedo,at+3);
    result.set([value.roughness[i],value.metallic[i],value.coverage[i],value.partIndex[i]],at+6);
  }
  return result;
}
export function validateGaussianMaterialView(value={}) {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!Object.hasOwn(MATERIAL_DEFAULTS,k)))throw Error('Unsupported material preview settings.');
  const next={...MATERIAL_DEFAULTS,...value};
  const vector=(v,valid)=>Array.isArray(v)&&v.length===3&&v.every(n=>Number.isFinite(n)&&valid(n));
  if(!MATERIAL_MODES.includes(next.mode)||!vector(next.lightDirection,n=>Math.abs(n)<=1e6)||Math.hypot(...next.lightDirection)<1e-8||!vector(next.lightColor,n=>n>=0&&n<=1)||!Number.isFinite(next.intensity)||next.intensity<0||next.intensity>10||!Number.isFinite(next.ambient)||next.ambient<0||next.ambient>1)throw Error('Use a finite light direction, colour, brightness and ambient fill.');
  return {...next,lightDirection:norm(next.lightDirection),lightColor:next.lightColor.slice()};
}
/** Screen rectangle selection of retained sample centres, through all depths. This is not object segmentation. */
export function selectVisualRectangle(points, view, projection, rectangle, viewport, {minY=-Infinity,maxY=Infinity}={}) {
  if(!(points instanceof Float32Array)||points.length%STRIDE||points.length/STRIDE>MAX_POINTS)throw Error('Invalid visual point buffer.');
  if(!points.length)return [];
  if(!view||!projection||view.length!==16||projection.length!==16||![...view,...projection].every(Number.isFinite))throw Error('Invalid selection camera.');
  if(!rectangle||!['left','top','right','bottom'].every(k=>Number.isFinite(rectangle[k]))||!viewport||!['left','top','width','height'].every(k=>Number.isFinite(viewport[k]))||viewport.width<=0||viewport.height<=0)throw Error('Use a finite selection rectangle and viewport.');
  if(!(Number.isFinite(minY)||minY===-Infinity)||!(Number.isFinite(maxY)||maxY===Infinity)||minY>maxY)throw Error('Use an ordered vertical selection range.');
  const left=Math.max(viewport.left,Math.min(rectangle.left,rectangle.right)),right=Math.min(viewport.left+viewport.width,Math.max(rectangle.left,rectangle.right));
  const top=Math.max(viewport.top,Math.min(rectangle.top,rectangle.bottom)),bottom=Math.min(viewport.top+viewport.height,Math.max(rectangle.top,rectangle.bottom));
  if(left>right||top>bottom)return [];
  const m=new Float64Array(16),selection=[];
  for(let i=0;i<4;i++)for(let j=0;j<4;j++){let v=0;for(let k=0;k<4;k++)v+=projection[k*4+i]*view[j*4+k];m[j*4+i]=v;}
  for(let at=0,index=0;at<points.length;at+=STRIDE,index++){
    const x=points[at],y=points[at+1],z=points[at+2];if(y<minY||y>maxY)continue;
    const w=m[3]*x+m[7]*y+m[11]*z+m[15],cx=m[0]*x+m[4]*y+m[8]*z+m[12],cy=m[1]*x+m[5]*y+m[9]*z+m[13],cz=m[2]*x+m[6]*y+m[10]*z+m[14];
    if(!(w>0)||![w,cx,cy,cz].every(Number.isFinite)||cx < -w||cx>w||cy < -w||cy>w||cz < -w||cz>w)continue;
    const px=viewport.left+(cx/w+1)*viewport.width/2,py=viewport.top+(1-cy/w)*viewport.height/2;
    if(px>=left&&px<=right&&py>=top&&py<=bottom)selection.push(index);
  }
  return selection;
}
export function createVisualViewer(canvas, onInfo = () => {}) {
  const gl=canvas.getContext('webgl2',{alpha:false,antialias:false,preserveDrawingBuffer:true,powerPreference:'low-power'});
  if(!gl) throw Error('3D preview requires WebGL2. Use a device/browser with WebGL2 enabled.');
  function shader(type,src){const s=gl.createShader(type);gl.shaderSource(s,src);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s));return s;}
  const program=gl.createProgram(), vs=shader(gl.VERTEX_SHADER,VERT), fs=shader(gl.FRAGMENT_SHADER,FRAG);
  gl.attachShader(program,vs);gl.attachShader(program,fs);gl.linkProgram(program);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
  gl.deleteShader(vs);gl.deleteShader(fs);
  const buffer=gl.createBuffer(), vao=gl.createVertexArray();gl.bindVertexArray(vao);gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
  [[0,3,0],[1,3,3],[2,4,6],[3,4,10]].forEach(([i,n,o])=>{gl.enableVertexAttribArray(i);gl.vertexAttribPointer(i,n,gl.FLOAT,false,STRIDE*4,o*4);gl.vertexAttribDivisor(i,1);});
  const selectionBuffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,selectionBuffer);gl.enableVertexAttribArray(4);gl.vertexAttribPointer(4,1,gl.FLOAT,false,4,0);gl.vertexAttribDivisor(4,1);
  const materialBuffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,materialBuffer);
  for(const [index,size,offset] of [[5,3,0],[6,3,3],[7,4,6]]){gl.enableVertexAttribArray(index);gl.vertexAttribPointer(index,size,gl.FLOAT,false,MATERIAL_STRIDE*4,offset*4);gl.vertexAttribDivisor(index,1);}
  const uniforms=Object.fromEntries(['view','projection','viewport','focal','size','mode','cloud','lampEnabled','lampPosition','lampTint','lampRadius','lampStrength','materialMode','materialEye','materialLightDirection','materialLightColor','materialIntensity','materialAmbient'].map(n=>[n,gl.getUniformLocation(program,n)]));
  let points=new Float32Array(), sorted=new Float32Array(), order=[], yaw=.65, pitch=.5, distance=13, target=[0,1,0], fov=60, mode=0, pointSize=1, disposed=false, frame=0, auto=false, last=0, sway=null;
  let walking=false, sortDirty=true, visible=true, gesture=null, cloud=true, radius=1, sourcePhoto=false, lost=false, markers=[], markerCount=0, uploaded=false, lastSort=0, settle=0;
  let selectionMask=new Uint8Array(),selectionSorted=new Float32Array(),selectionDirty=true;
  let appearanceLamp = null, renderedLamp = false, appearanceFrame = null;
  let gaussianMaterials=null,sortedMaterials=new Float32Array(),materialDirty=true,materialView=validateGaussianMaterialView(),renderedMaterials=false;
  function discardGaussianMaterials(){gaussianMaterials=null;materialView=validateGaussianMaterialView();materialDirty=true;}
  // Picked reference points for scale calibration: drawn larger, in cyan, after the scene.
  const markerBuffer=gl.createBuffer(), markerVao=gl.createVertexArray();gl.bindVertexArray(markerVao);gl.bindBuffer(gl.ARRAY_BUFFER,markerBuffer);
  [[0,3,0],[1,3,3],[2,4,6],[3,4,10]].forEach(([i,n,o])=>{gl.enableVertexAttribArray(i);gl.vertexAttribPointer(i,n,gl.FLOAT,false,STRIDE*4,o*4);gl.vertexAttribDivisor(i,1);});
  function updateMarkers(){const data=new Float32Array(markers.length*STRIDE);markerCount=0;
    for(const index of markers){const at=index*STRIDE;if(!Number.isInteger(index)||at<0||at+STRIDE>points.length)continue;data.set(points.subarray(at,at+STRIDE),markerCount*STRIDE);data.set([.408,.918,1,1],markerCount*STRIDE+6);markerCount++;}
    gl.bindBuffer(gl.ARRAY_BUFFER,markerBuffer);gl.bufferData(gl.ARRAY_BUFFER,data.subarray(0,markerCount*STRIDE),gl.DYNAMIC_DRAW);schedule();}
  const eyePosition=()=>[target[0]+distance*Math.sin(yaw)*Math.cos(pitch),target[1]+distance*Math.sin(pitch),target[2]+distance*Math.cos(yaw)*Math.cos(pitch)];
  const camera=()=>({view:lookAt(eyePosition(),target),projection:perspective(canvas.width/canvas.height,Math.max(.00001,radius/10000),Math.max(10,radius*100,distance*10),fov)});
  const originalTouchAction=canvas.style.touchAction;
  canvas.style.touchAction='none';
  const listeners=[], pointers=new Map();
  const listen=(el,event,fn,opts)=>{el.addEventListener(event,fn,opts);listeners.push(()=>el.removeEventListener(event,fn,opts));};
  function schedule(){if(!disposed&&!frame)frame=requestAnimationFrame(render);}
  function resize(){const r=canvas.getBoundingClientRect(),dpr=Math.min(devicePixelRatio||1,1.5);const w=Math.max(1,Math.round(r.width*dpr)),h=Math.max(1,Math.round(r.height*dpr));if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;sortDirty=true;}schedule();}
  function render(now,force=false){frame=0;if(disposed||lost||(!force&&(!visible||document.hidden)))return;
    // A sway turns the view out to each side and back to where it started (one sine period), then stops; any input cancels it.
    if(auto&&!matchMedia('(prefers-reduced-motion: reduce)').matches){if(sway){const t=(now-sway.start)/sway.ms;yaw=sway.base+(t<1?sway.amp*Math.sin(2*Math.PI*t):0);if(t>=1){auto=false;sway=null;}}else yaw+=Math.min(40,now-(last||now))*.00008;sortDirty=true;}last=now;
    const {view,projection}=camera();
    // Large clouds: a full back-to-front sort every frame of a drag or orbit blocks the main thread on phones. Re-sort them
    // at most every 200 ms while the view moves, and once more when it settles.
    const at=performance.now(),large=points.length/STRIDE>20000;
    if(sortDirty&&points.length&&uploaded&&large&&at-lastSort<200){clearTimeout(settle);settle=setTimeout(schedule,200-(at-lastSort));}
    else if(sortDirty&&points.length){lastSort=at;uploaded=true;order.sort((a,b)=>{const ai=a*STRIDE,bi=b*STRIDE;return (points[ai]-points[bi])*view[2]+(points[ai+1]-points[bi+1])*view[6]+(points[ai+2]-points[bi+2])*view[10];});for(let i=0;i<order.length;i++)sorted.set(points.subarray(order[i]*STRIDE,order[i]*STRIDE+STRIDE),i*STRIDE);gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.bufferData(gl.ARRAY_BUFFER,sorted,gl.DYNAMIC_DRAW);sortDirty=false;selectionDirty=true;materialDirty=true;}
    if(selectionDirty){for(let i=0;i<order.length;i++)selectionSorted[i]=selectionMask[order[i]];gl.bindBuffer(gl.ARRAY_BUFFER,selectionBuffer);gl.bufferData(gl.ARRAY_BUFFER,selectionSorted,gl.DYNAMIC_DRAW);selectionDirty=false;}
    if(materialDirty){
      if(sortedMaterials.length!==order.length*MATERIAL_STRIDE)sortedMaterials=new Float32Array(order.length*MATERIAL_STRIDE);
      if(gaussianMaterials)for(let i=0;i<order.length;i++)sortedMaterials.set(gaussianMaterials.subarray(order[i]*MATERIAL_STRIDE,(order[i]+1)*MATERIAL_STRIDE),i*MATERIAL_STRIDE);
      else sortedMaterials.fill(0);
      gl.bindBuffer(gl.ARRAY_BUFFER,materialBuffer);gl.bufferData(gl.ARRAY_BUFFER,sortedMaterials,gl.DYNAMIC_DRAW);materialDirty=false;
    }
    gl.viewport(0,0,canvas.width,canvas.height);gl.clearColor(...CLEAR,1);gl.clear(gl.COLOR_BUFFER_BIT);gl.disable(gl.DEPTH_TEST);gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);gl.useProgram(program);gl.bindVertexArray(vao);
    gl.uniformMatrix4fv(uniforms.view,false,view);gl.uniformMatrix4fv(uniforms.projection,false,projection);gl.uniform2f(uniforms.viewport,canvas.width,canvas.height);gl.uniform1f(uniforms.focal,canvas.height/(2*Math.tan(fov*Math.PI/360)));gl.uniform1f(uniforms.size,mode===2?pointSize*.5:pointSize);gl.uniform1i(uniforms.mode,mode);gl.uniform1i(uniforms.cloud,cloud?1:0);
    const lamp = !cloud && mode === 0 ? appearanceLamp : null;
    gl.uniform1i(uniforms.lampEnabled, lamp ? 1 : 0);
    if (lamp) {
      gl.uniform3fv(uniforms.lampPosition, lamp.position);
      gl.uniform3fv(uniforms.lampTint, lamp.tint);
      gl.uniform1f(uniforms.lampRadius, lamp.radius);
      gl.uniform1f(uniforms.lampStrength, lamp.strength);
    }
    const materialMode=!cloud&&gaussianMaterials&&mode===0?MATERIAL_MODES.indexOf(materialView.mode):0;
    gl.uniform1i(uniforms.materialMode,materialMode);
    if(materialMode){
      gl.uniform3fv(uniforms.materialEye,eyePosition());gl.uniform3fv(uniforms.materialLightDirection,materialView.lightDirection);
      gl.uniform3fv(uniforms.materialLightColor,materialView.lightColor);gl.uniform1f(uniforms.materialIntensity,materialView.intensity);gl.uniform1f(uniforms.materialAmbient,materialView.ambient);
    }
    gl.drawArraysInstanced(gl.TRIANGLES,0,6,points.length/STRIDE);
    if(markerCount){gl.bindVertexArray(markerVao);gl.uniform1f(uniforms.size,pointSize*3);gl.uniform1i(uniforms.mode,0);gl.uniform1i(uniforms.cloud,1);gl.uniform1i(uniforms.lampEnabled,0);gl.uniform1i(uniforms.materialMode,0);gl.drawArraysInstanced(gl.TRIANGLES,0,6,markerCount);}
    renderedLamp = Boolean(lamp);
    renderedMaterials=Boolean(materialMode);
    if(auto)schedule();
  }
  function zoom(value){distance=Math.max(radius*.01,Math.min(radius*50,value));}
  function pan(dx,dy){const speed=distance/Math.max(1,canvas.clientHeight);target[0]-=dx*Math.cos(yaw)*speed;target[2]+=dx*Math.sin(yaw)*speed;target[1]+=dy*speed;}
  listen(canvas,'pointerdown',e=>{canvas.focus({preventScroll:true});canvas.setPointerCapture(e.pointerId);pointers.set(e.pointerId,[e.clientX,e.clientY]);gesture=null;auto=false;});
  listen(canvas,'pointermove',e=>{if(!pointers.has(e.pointerId))return;const old=pointers.get(e.pointerId);pointers.set(e.pointerId,[e.clientX,e.clientY]);if(pointers.size===2){const[a,b]=[...pointers.values()],gap=Math.hypot(a[0]-b[0],a[1]-b[1]),center=[(a[0]+b[0])/2,(a[1]+b[1])/2];if(gesture&&gap>1){zoom(distance*gesture.gap/gap);pan(center[0]-gesture.center[0],center[1]-gesture.center[1]);}gesture={gap,center};}else if(e.shiftKey||e.buttons===2){pan(e.clientX-old[0],e.clientY-old[1]);}else{yaw-=(e.clientX-old[0])*.006;pitch=Math.max(-1.4,Math.min(1.4,pitch+(e.clientY-old[1])*.005));}sortDirty=true;schedule();});
  for(const type of ['pointerup','pointercancel','lostpointercapture'])listen(canvas,type,e=>{pointers.delete(e.pointerId);gesture=null;});
  listen(canvas,'contextmenu',e=>e.preventDefault());
  listen(canvas,'wheel',e=>{if(e.ctrlKey)return;e.preventDefault();zoom(distance*Math.exp(e.deltaY*.001));auto=false;sortDirty=true;schedule();},{passive:false});
  listen(canvas,'keydown',e=>{if(!['w','a','s','d','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','+','=','-','0'].includes(e.key))return;e.preventDefault();auto=false;if(e.key==='0'){fit(sourcePhoto);return;}if(['+','=','-'].includes(e.key))zoom(distance*(e.key==='-'?1.1:1/1.1));const forward=e.key==='w'||e.key==='ArrowUp'?1:e.key==='s'||e.key==='ArrowDown'?-1:0,side=e.key==='d'||e.key==='ArrowRight'?1:e.key==='a'||e.key==='ArrowLeft'?-1:0;const speed=distance*.025;target[0]+=(-Math.sin(yaw)*forward+Math.cos(yaw)*side)*speed;target[2]+=(-Math.cos(yaw)*forward-Math.sin(yaw)*side)*speed;sortDirty=true;schedule();});
  listen(canvas,'webglcontextlost',e=>{e.preventDefault();lost=true;cancelAnimationFrame(frame);frame=0;onInfo('3D context lost. Reload the page to restore the preview; use a smaller asset.');});
  // GPU resource handles are invalid after restoration; do not report a blank scene as successful.
  listen(canvas,'webglcontextrestored',()=>onInfo('Graphics memory was reset. Reload the page to restore the preview.'));
  listen(document,'visibilitychange',()=>{if(!document.hidden)schedule();});
  const resizeObserver=new ResizeObserver(resize);resizeObserver.observe(canvas);
  const observer=new IntersectionObserver(entries=>{visible=entries[0]?.isIntersecting??true;if(visible)schedule();});observer.observe(canvas);resize();
  const framing = () => appearanceFrame ??= frameBounds(points);
  function fit(photo=false){if(!points.length)return;fov=60;const b=framing();radius=b.radius;target=b.center.slice();const aspect=Math.max(.1,canvas.width/canvas.height);distance=b.radius/Math.sin(Math.atan(Math.tan(Math.PI/6)*Math.min(1,aspect)))*(b.trimmed?.9:1.15);yaw=.35;pitch=.18;if(photo){target=[0,0,-2.6];distance=2.6;yaw=0;pitch=0;}sortDirty=true;schedule();}
  return {
    setPoints(p,{photo=false,kind='point-cloud',orbit=false,preserveView=false}={}){if(disposed||lost)throw Error('Reload the page to restore the visual viewer.');bounds(p);if(!['point-cloud','gaussian-splat'].includes(kind))throw Error('Unknown visual representation.');appearanceLamp=appearanceFrame=null;discardGaussianMaterials();points=p.slice();cloud=kind==='point-cloud';sourcePhoto=photo;walking=false;sorted=new Float32Array(p.length);order=Array.from({length:p.length/STRIDE},(_,i)=>i);selectionMask=new Uint8Array(order.length);selectionSorted=new Float32Array(order.length);selectionDirty=true;uploaded=false;markers=[];updateMarkers();if(!preserveView)fit(photo);sortDirty=true;sway=null;auto=orbit&&!matchMedia('(prefers-reduced-motion: reduce)').matches;schedule();},
    clear(){appearanceLamp=appearanceFrame=null;discardGaussianMaterials();points=new Float32Array();sorted=new Float32Array();order=[];selectionMask=new Uint8Array();selectionSorted=new Float32Array();selectionDirty=true;markers=[];updateMarkers();auto=false;sortDirty=true;gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.bufferData(gl.ARRAY_BUFFER,0,gl.DYNAMIC_DRAW);schedule();},
    setMode(m){mode=Number.isInteger(m)?Math.max(0,Math.min(2,m)):0;schedule();},
    setSize(n){if(Number.isFinite(n))pointSize=Math.max(.25,Math.min(3,n));schedule();},
    reset(){fit(sourcePhoto);},photoCamera(){fit(true);},
    /** Local Y-up, no-roll camera. View coordinates use the displayed asset's unverified units. */
    getView(){return {eye:eyePosition(),target:target.slice(),fov};},
    /** Turn around the current target without moving it or changing the camera distance. */
    rotateYaw(radians){if(disposed||lost)throw Error('Reload the page to restore the visual viewer.');if(!Number.isFinite(radians))throw Error('Use a finite camera rotation.');auto=false;sway=null;yaw=(yaw+radians%(2*Math.PI))%(2*Math.PI);sortDirty=true;schedule();},
    rotatePitch(radians){if(disposed||lost)throw Error('Reload the page to restore the visual viewer.');if(!Number.isFinite(radians))throw Error('Use a finite camera rotation.');auto=false;sway=null;pitch=Math.max(-1.4,Math.min(1.4,pitch+radians));sortDirty=true;schedule();},
    setView(value){if(disposed||lost)throw Error('Reload the page to restore the visual viewer.');const view=checkedView(value),offset=view.eye.map((v,i)=>v-view.target[i]);distance=Math.hypot(...offset);target=view.target;fov=view.fov;yaw=Math.atan2(offset[0],offset[2]);pitch=Math.asin(Math.max(-1,Math.min(1,offset[1]/distance)));auto=false;sway=null;walking=false;pointers.clear();gesture=null;sortDirty=true;lastSort=-Infinity;clearTimeout(settle);cancelAnimationFrame(frame);frame=0;render(performance.now(),true);},
    getCanvas(){return disposed?null:canvas;},
    getCaptureCanvas(){return disposed||lost||appearanceLamp||renderedLamp||materialView.mode!=='original'||renderedMaterials?null:canvas;},
    setGaussianMaterials(value){
      if(value===null){
        const restore=materialView.mode!=='original'||renderedMaterials;
        discardGaussianMaterials();
        if(restore&&!disposed&&!lost){cancelAnimationFrame(frame);frame=0;render(performance.now(),true);}
        return;
      }
      if(disposed||lost||cloud||!points.length)throw Error('Open an original Gaussian asset for material review.');
      gaussianMaterials=validateGaussianMaterialBuffers(value,points.length/STRIDE);materialDirty=true;schedule();
    },
    setGaussianMaterialView(value){
      if(disposed||lost)throw Error('Reload the page to restore material preview.');
      const next=validateGaussianMaterialView(value);
      if(next.mode!=='original'&&(cloud||!gaussianMaterials))throw Error('Open a matching material file before changing this view.');
      const restore=next.mode==='original'&&(materialView.mode!=='original'||renderedMaterials);
      materialView=next;
      if(next.mode!=='original')appearanceLamp=null;
      if(restore){cancelAnimationFrame(frame);frame=0;render(performance.now(),true);}else schedule();
    },
    getGaussianMaterialView(){return {...materialView,lightDirection:materialView.lightDirection.slice(),lightColor:materialView.lightColor.slice()};},
    getAppearanceLampFrame(){
      if (disposed || lost || cloud || !points.length) return null;
      const {center, radius: extent} = framing();
      return {center:center.slice(), radius:extent};
    },
    getAppearancePoint(index){
      if (disposed || lost || cloud || !Number.isInteger(index) || index < 0 || index >= points.length / STRIDE) return null;
      return Array.from(points.subarray(index * STRIDE, index * STRIDE + 3));
    },
    setAppearanceLamp(value){
      if (value === null) {
        const restore = appearanceLamp || renderedLamp;
        appearanceLamp = null;
        if (restore && !disposed && !lost) {
          cancelAnimationFrame(frame); frame = 0;
          render(performance.now(), true);
        }
        return;
      }
      if (disposed || lost || cloud || !points.length) throw Error('Open a Gaussian splat to use the preview lamp.');
      appearanceLamp = checkedAppearanceLamp(value);
      materialView={...materialView,mode:'original'};
      schedule();
    },
    getBounds(){return points.length?bounds(points):null;},
    selectRectangle(rectangle,options){if(disposed||lost)throw Error('Reload the page to restore the visual viewer.');const {view,projection}=camera(),r=canvas.getBoundingClientRect();return selectVisualRectangle(points,view,projection,rectangle,{left:r.left,top:r.top,width:r.width,height:r.height},options);},
    selectPointsRectangle(source,rectangle,options){
      if(disposed||lost)throw Error('Reload the page to restore the visual viewer.');
      if(!(source instanceof Float32Array)||source.length%STRIDE||source.length/STRIDE>200000)throw Error('Source selection exceeds its point budget.');
      const {view,projection}=camera(),r=canvas.getBoundingClientRect(),viewport={left:r.left,top:r.top,width:r.width,height:r.height},selected=[];
      for(let at=0;at<source.length;at+=MAX_POINTS*STRIDE)for(const index of selectVisualRectangle(source.subarray(at,at+MAX_POINTS*STRIDE),view,projection,rectangle,viewport,options))selected.push(at/STRIDE+index);
      return selected;
    },
    setSelection(indices=[]){if(disposed||lost)throw Error('Reload the page to restore the visual viewer.');if(!(Array.isArray(indices)||indices instanceof Uint32Array)||indices.length>order.length)throw Error('Use at most one selection index per retained sample.');const mask=new Uint8Array(order.length);for(const index of indices){if(!Number.isInteger(index)||index<0||index>=order.length)throw Error('Selection index is outside the retained preview.');mask[index]=1;}selectionMask=mask;selectionDirty=true;schedule();},
    flip(){appearanceLamp=appearanceFrame=null;discardGaussianMaterials();for(let i=0;i<points.length;i+=STRIDE){points[i+1]*=-1;points[i+2]*=-1;const x=points[i+10],y=points[i+11],z=points[i+12],w=points[i+13];points[i+10]=w;points[i+11]=-z;points[i+12]=y;points[i+13]=-x;}sourcePhoto=false;updateMarkers();fit();},
    orbit(on=!auto){auto=!!on;sway=null;schedule();return auto;},
    sway(degrees=25,ms=4000){if(matchMedia('(prefers-reduced-motion: reduce)').matches)return false;sway={start:performance.now(),base:yaw,amp:degrees*Math.PI/180,ms};auto=true;schedule();return true;},
    walk(){walking=!walking;if(walking){pitch=0;distance=Math.min(distance,radius*.5);sortDirty=true;schedule();}else fit();return walking;},
    /** Look from a point along a direction (a capture camera): the eye lands exactly there, orbit controls keep working around a target just ahead. */
    lookFrom(eye,forward,{ahead=null}={}){if(!points.length||!Array.isArray(eye)||!Array.isArray(forward))return false;const n=Math.hypot(...forward);if(!(n>1e-6)||eye.some(v=>!Number.isFinite(v)))return false;const f=forward.map(v=>v/n),d=Number.isFinite(ahead)&&ahead>0?ahead:Math.max(radius*.02,.05);
      walking=true;sway=null;auto=false;distance=d;target=[eye[0]+f[0]*d,eye[1]+f[1]*d,eye[2]+f[2]*d];yaw=Math.atan2(-f[0],-f[2]);pitch=Math.asin(Math.max(-1,Math.min(1,-f[1])));sortDirty=true;schedule();return true;},
    snapshot(){if(appearanceLamp||renderedLamp)throw Error('Turn off the preview lamp before taking a source snapshot.');if(materialView.mode!=='original'||renderedMaterials)throw Error('Return to original appearance before taking a source snapshot.');return canvas.toDataURL('image/png');},
    /** Index (in setPoints order) of the point under a client position, or -1 if none is within `tolerance` CSS pixels.
     * Of the points within 4 px of the nearest one, the closest to the camera wins: the surface you see, not one behind it. */
    pick(clientX,clientY,tolerance=14){if(!points.length)return -1;const r=canvas.getBoundingClientRect(),{view,projection}=camera(),m=new Float32Array(16),hits=[];
      for(let i=0;i<4;i++)for(let j=0;j<4;j++){let v=0;for(let k=0;k<4;k++)v+=projection[k*4+i]*view[j*4+k];m[j*4+i]=v;}
      let nearest=tolerance;
      for(let i=0,n=0;i<points.length;i+=STRIDE,n++){const x=points[i],y=points[i+1],z=points[i+2],w=m[3]*x+m[7]*y+m[11]*z+m[15];if(w<=0)continue;
        const d=Math.hypot(r.left+((m[0]*x+m[4]*y+m[8]*z+m[12])/w+1)/2*r.width-clientX,r.top+(1-(m[1]*x+m[5]*y+m[9]*z+m[13])/w)/2*r.height-clientY);
        if(d<=tolerance){hits.push([n,d,w]);nearest=Math.min(nearest,d);}}
      let best=-1,depth=Infinity;for(const [n,d,w] of hits)if(d<=nearest+4&&w<depth){depth=w;best=n;}
      return best;},
    /** Highlight points by index (e.g. picked scale references); they follow flips and clear with new points. */
    setMarkers(indices=[]){markers=indices.slice(0,16);updateMarkers();},
    destroy(){disposed=true;cancelAnimationFrame(frame);clearTimeout(settle);listeners.forEach(fn=>fn());resizeObserver.disconnect();observer.disconnect();canvas.style.touchAction=originalTouchAction;gl.deleteBuffer(buffer);gl.deleteBuffer(selectionBuffer);gl.deleteBuffer(materialBuffer);gl.deleteBuffer(markerBuffer);gl.deleteVertexArray(vao);gl.deleteVertexArray(markerVao);gl.deleteProgram(program);}
  };
}
