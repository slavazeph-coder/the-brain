/** Local, bounded research preview. No physical or metric certification. */
function liveCore(){
  const MAX_FRAME=4000, MAX_MAP=30000, MAX_FRAMES=600, MAX_RANGE=100;
  const finite3=p=>Array.isArray(p)&&p.length===3&&p.every(Number.isFinite);
  const add=(a,b)=>a.map((v,i)=>v+b[i]), sub=(a,b)=>a.map((v,i)=>v-b[i]), mul=(a,s)=>a.map(v=>v*s), dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0), norm=a=>Math.hypot(...a);
  const identity=()=>[1,0,0,0,1,0,0,0,1];
  const apply=(m,p)=>[m[0]*p[0]+m[1]*p[1]+m[2]*p[2],m[3]*p[0]+m[4]*p[1]+m[5]*p[2],m[6]*p[0]+m[7]*p[1]+m[8]*p[2]];
  const matmul=(a,b)=>Array.from({length:9},(_,i)=>{const r=Math.floor(i/3)*3,c=i%3;return a[r]*b[c]+a[r+1]*b[c+3]+a[r+2]*b[c+6];});
  const transpose=m=>[m[0],m[3],m[6],m[1],m[4],m[7],m[2],m[5],m[8]];
  function rotation(w,dt){const a=norm(w)*dt;if(Math.abs(a)<1e-12)return identity();const [x,y,z]=mul(w,1/norm(w)),c=Math.cos(a),s=Math.sin(a),d=1-c;return [c+x*x*d,x*y*d-z*s,x*z*d+y*s,y*x*d+z*s,c+y*y*d,y*z*d-x*s,z*x*d-y*s,z*y*d+x*s,c+z*z*d];}
  const color=c=>finite3(c)&&c.every(x=>Number.isInteger(x)&&x>=0&&x<=255);
  function checkedFrame(frame,mode){
    if(!frame||!Number.isFinite(frame.t)||frame.t<0||!Array.isArray(frame.points)||frame.points.length<30||frame.points.length>MAX_FRAME)throw Error("Expected 30–4000 finite returns and a nonnegative timestamp.");
    const g=frame.gyroRadS;
    if((["lidar-gyro","lidar-imu"].includes(mode)||g!==undefined)&&(!finite3(g)||norm(g)>20))throw Error("Calibrated gyro vector in radians/second required.");
    const acceleration=frame.accelMps2;
    if(mode==="lidar-imu"&&(!finite3(acceleration)||norm(acceleration)>100))throw Error("Calibrated accelerometer specific force in metres/second² required.");
    const rows=frame.points.map(p=>{
      if(!Array.isArray(p)||![3,6,7].includes(p.length)||!finite3(p.slice(0,3))||norm(p.slice(0,3))>MAX_RANGE||(p.length>=6&&!color(p.slice(3,6))))throw Error("Invalid XYZ/RGB return.");
      const offset=p.length===7?p[6]:0;
      if(!Number.isFinite(offset)||offset>0||offset<-.2||(offset!==0&&!g))throw Error("Return offsets must be in [-0.2,0] seconds, with calibrated gyro.");
      const xyz=offset?apply(rotation(g,offset),p.slice(0,3)):p.slice(0,3);
      return {xyz,rgb:p.length>=6?p.slice(3,6):[155,175,193]};
    });
    return {t:frame.t,gyro:g||[0,0,0],accel:acceleration||[0,0,0],rows,deskewed:frame.points.filter(p=>p.length===7&&p[6]!==0).length};
  }
  function key(p,size){return p.map(v=>Math.floor(v/size)).join(",");}
  function indexPoints(rows,size){const grid=new Map();for(const p of rows){const k=key(p.xyz,size);if(!grid.has(k))grid.set(k,[]);grid.get(k).push(p.xyz);}return grid;}
  function nearest(grid,p,r){const q=p.map(v=>Math.floor(v/r));let best=null,d2=r*r;for(let x=-1;x<=1;x++)for(let y=-1;y<=1;y++)for(let z=-1;z<=1;z++){const a=grid.get([q[0]+x,q[1]+y,q[2]+z].join(","));if(a)for(const b of a){const s=sub(b,p),d=dot(s,s);if(d<d2){d2=d;best=b;}}}return best?{xyz:best,d2}:null;}
  function rigid(a,b){
    const n=a.length,mean=v=>mul(v.reduce(add,[0,0,0]),1/n),ca=mean(a),cb=mean(b),h=Array(9).fill(0);let spread=0, maxCross=0,base=null;
    for(let i=0;i<n;i++){const u=sub(a[i],ca),v=sub(b[i],cb);spread+=dot(u,u);if(!base&&norm(u)>.05)base=u;if(base){const [x,y,z]=base,[r,s,t]=u;maxCross=Math.max(maxCross,norm([y*t-z*s,z*r-x*t,x*s-y*r]));}for(let j=0;j<3;j++)for(let k=0;k<3;k++)h[j*3+k]+=u[j]*v[k];}
    if(spread/n<.0025||maxCross<.0025)throw Error("Degenerate registration geometry.");
    const [xx,xy,xz,yx,yy,yz,zx,zy,zz]=h;
    const m=[[xx+yy+zz,yz-zy,zx-xz,xy-yx],[yz-zy,xx-yy-zz,xy+yx,zx+xz],[zx-xz,xy+yx,-xx+yy-zz,yz+zy],[xy-yx,zx+xz,yz+zy,-xx-yy+zz]];
    // Symmetric Jacobi eigensolver: largest algebraic eigenvector (Horn).
    const v=Array.from({length:4},(_,i)=>Array.from({length:4},(_,j)=>+(i===j)));
    for(let k=0;k<32;k++){let p=0,q=1;for(let i=0;i<4;i++)for(let j=i+1;j<4;j++)if(Math.abs(m[i][j])>Math.abs(m[p][q])){p=i;q=j;}if(Math.abs(m[p][q])<1e-10)break;
      const a=.5*Math.atan2(2*m[p][q],m[q][q]-m[p][p]),c=Math.cos(a),s=Math.sin(a),pp=m[p][p],qq=m[q][q],pq=m[p][q];
      for(let i=0;i<4;i++)if(i!==p&&i!==q){const ip=m[i][p],iq=m[i][q];m[i][p]=m[p][i]=c*ip-s*iq;m[i][q]=m[q][i]=s*ip+c*iq;}
      m[p][p]=c*c*pp-2*s*c*pq+s*s*qq;m[q][q]=s*s*pp+2*s*c*pq+c*c*qq;m[p][q]=m[q][p]=0;
      for(let i=0;i<4;i++){const ip=v[i][p],iq=v[i][q];v[i][p]=c*ip-s*iq;v[i][q]=s*ip+c*iq;}
    }
    let k=0;for(let i=1;i<4;i++)if(m[i][i]>m[k][k])k=i;const [w,x,y,z]=v.map(r=>r[k]);
    const R=[1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w),2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w),2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y)];
    return {R,t:sub(cb,apply(R,ca))};
  }
  function align(rows,map,R,t,r=.45){
    const grid=indexPoints(map,r), stride=Math.max(1,Math.ceil(rows.length/900)), sample=rows.filter((_,i)=>i%stride===0);
    function pairs(){const a=[],b=[],ds=[];for(const p of sample){const x=add(apply(R,p.xyz),t),hit=nearest(grid,x,r);if(hit){a.push(x);b.push(hit.xyz);ds.push(hit.d2);}}return {a,b,ds};}
    for(let i=0;i<12;i++){const {a,b}=pairs();if(a.length<Math.max(20,sample.length*.5))break;let d;try{d=rigid(a,b);}catch{break;}R=matmul(d.R,R);t=add(apply(d.R,t),d.t);if(norm(d.t)<.0005&&Math.abs(3-d.R[0]-d.R[4]-d.R[8])<1e-6)break;}
    const {a,b,ds}=pairs(),ratio=a.length/sample.length,rmse=ds.length?Math.sqrt(ds.reduce((s,d)=>s+d,0)/ds.length):null;
    let nondegenerate=false;if(a.length>=20)try{rigid(a,b);nondegenerate=true;}catch{}
    return {R,t,ratio,rmse,accepted:nondegenerate&&ratio>=.6&&rmse!==null&&rmse<=.12};
  }
  class LiveMap{
    constructor({mode="lidar",voxel=.08,gravity=null,initialVelocity=null}={}){if(!["lidar","lidar-gyro","lidar-imu","rgbd"].includes(mode)||!Number.isFinite(voxel)||voxel<.03||voxel>.5)throw Error("Unsupported mode or voxel.");if(mode==="lidar-imu"&&(!finite3(gravity)||norm(gravity)<9||norm(gravity)>10.5||!finite3(initialVelocity)||norm(initialVelocity)>5))throw Error("Full IMU mode requires externally calibrated gravity and declared initial velocity in the first sensor frame.");this.mode=mode;this.voxel=voxel;this.gravity=gravity?gravity.slice():null;this.velocity=initialVelocity?initialVelocity.slice():[0,0,0];this.cells=new Map();this.history=[];this.R=identity();this.t=[0,0,0];this.predR=identity();this.predT=[0,0,0];this.last=null;this.lastAccepted=null;this.lost=false;}
    points(){return [...this.cells.values()].map(p=>({xyz:[...p.xyz],rgb:[...p.rgb]}));}
    ingest(frame){
      if(this.history.length>=MAX_FRAMES)throw Error("Session limit reached. Export and reset.");
      const f=checkedFrame(frame,this.mode),dt=this.last===null?0:f.t-this.last;
      if(this.last!==null&&(dt<=0||dt>2))throw Error("Frames must be ordered with at most two seconds between samples.");
      this.last=f.t;
      if(this.mode==="lidar-imu"&&dt>0){const midR=matmul(this.predR,rotation(f.gyro,dt*.5)),a=add(apply(midR,f.accel),this.gravity);this.predT=add(this.predT,add(mul(this.velocity,dt),mul(a,.5*dt*dt)));this.velocity=add(this.velocity,mul(a,dt));}
      this.predR=matmul(this.predR,rotation(f.gyro,dt));
      const first=this.history.length===0;let fit;
      if(first){
        // Seed only when the initial scan has usable geometric spread.
        const a=f.rows.map(p=>p.xyz);try{rigid(a,a);fit={R:identity(),t:[0,0,0],ratio:1,rmse:0,accepted:true};}catch{fit={R:identity(),t:[0,0,0],ratio:0,rmse:null,accepted:false};}
      }else if(!this.cells.size){fit={R:this.R,t:this.t,ratio:0,rmse:null,accepted:false};}
      else fit=align(f.rows,[...this.cells.values()],this.predR,this.mode==="lidar-imu"?this.predT:this.t);
      if(fit.accepted&&norm(sub(fit.t,this.t))>.75)fit.accepted=false;
      const prior=this.history.filter(h=>h.accepted);
      const revisit=fit.accepted&&prior.length>8&&prior.slice(0,-6).some(h=>norm(sub(h.position,fit.t))<.22);
      if(fit.accepted){if(this.mode==="lidar-imu"&&this.lastAccepted!==null){const delta=f.t-this.lastAccepted,measured=mul(sub(fit.t,this.t),1/delta);this.velocity=add(mul(this.velocity,.65),mul(measured,.35));}this.lastAccepted=f.t;this.R=fit.R;this.t=fit.t;this.predR=fit.R;this.predT=fit.t;for(const p of f.rows){const xyz=add(apply(this.R,p.xyz),this.t),k=key(xyz,this.voxel);if(this.cells.size<MAX_MAP&&!this.cells.has(k))this.cells.set(k,{xyz,rgb:p.rgb});}this.lost=false;}else this.lost=true;
      const record={t:f.t,accepted:fit.accepted,position:[...this.t],rotation:[...this.R],overlap:fit.ratio,rmse:fit.rmse,deskewed:f.deskewed,revisitedMap:!!revisit,mapPoints:this.cells.size};this.history.push(record);return record;
    }
    receipt(){return {schema:"brainsnn.live-map-receipt.v1",mode:this.mode,units:"m (declared sensor input)",frame:"first sensor frame; orientation not independently verified",algorithm:"bounded point-to-map ICP; optional gyro orientation prior, rotational deskew and calibrated accelerometer prediction",poseGraphOptimized:false,accelerometerFused:this.mode==="lidar-imu",gravity:this.gravity,translationDeskew:false,imuBiasEstimated:false,metricVerified:false,physicalValidated:false,voxelMeters:this.voxel,mapLimitReached:this.cells.size>=MAX_MAP,frames:this.history.map(h=>({...h,position:[...h.position],rotation:[...h.rotation]})),points:this.cells.size};}
  }
  function fixture(){
    let seed=123456;const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
    const scene=Array.from({length:900},(_,i)=>{const x=rand()*5-2.5,y=rand()*2.4-1,z=rand()*5-2.5;const p=i%4===0?[x,-1,z]:i%4===1?[-2.5,y,z]:i%4===2?[x,y,-2.5]:[x*.55,y*.65,z*.55];return [...p,Math.floor(90+rand()*150),Math.floor(90+rand()*150),Math.floor(90+rand()*150)];});
    const truth=[],frames=[],w=[.025,.12,-.015],dt=.1;
    for(let i=0;i<25;i++){const theta=i/24*2*Math.PI,position=[.65*(1-Math.cos(theta)),.06*Math.sin(theta),.65*Math.sin(theta)],R=rotation(w,i*dt);truth.push(position);
      const points=scene.filter((p,j)=>(j+13*i)%11!==0 && (p[0] < .6+1.8*Math.sin(theta/2) || p[2] < -.35+1.2*Math.sin(theta))).map((p,j)=>{const offset=-.04*(j%31)/30;const local=apply(transpose(rotation(w,offset)),apply(transpose(R),sub(p.slice(0,3),position)));return [...local,...p.slice(3),offset];});
      frames.push({t:i*dt,gyroRadS:w,points});}
    return {schema:"brainsnn.live-scans.v1",mode:"lidar-gyro",source:"authored synthetic rotating scanner; no hardware",frames,truth};
  }
  function imuFixture(){const f=fixture(),gravity=[0,-9.81,0],w=f.frames[0].gyroRadS,dt=.1,omega=2*Math.PI/2.4;const velocity=[0,.06*omega,.65*omega];const frames=f.frames.map((frame,i)=>{const theta=(i-.5)*dt*omega;const a=[.65*omega*omega*Math.cos(theta),-.06*omega*omega*Math.sin(theta),-.65*omega*omega*Math.sin(theta)];const specific=apply(transpose(rotation(w,(i-.5)*dt)),sub(a,gravity));return {...frame,accelMps2:specific};});return {...f,mode:"lidar-imu",source:"authored synthetic six-axis IMU and rotating scanner; no hardware",gravity,initialVelocity:velocity,frames};}
  function rgbdFrame(d,t=0){
    if(!d||!Number.isInteger(d.width)||!Number.isInteger(d.height)||d.width<2||d.height<2||d.width>160||d.height>160||![d.fx,d.fy,d.cx,d.cy].every(Number.isFinite)||d.fx<=0||d.fy<=0||!Array.isArray(d.depthMeters)||d.depthMeters.length!==d.width*d.height||!Array.isArray(d.rgb)||d.rgb.length!==3*d.width*d.height||!d.rgb.every(v=>Number.isInteger(v)&&v>=0&&v<=255)||!d.depthMeters.every(v=>v===null||(Number.isFinite(v)&&v>=0&&v<=MAX_RANGE)))throw Error("Expected calibrated 2–160 pixel RGB-D raster, metres and RGB bytes.");
    const vertices=[],colors=[],uv=[],ids=Array(d.width*d.height).fill(-1),indices=[];
    for(let i=0;i<ids.length;i++){const z=d.depthMeters[i];if(z===null||z<=0)continue;const x=i%d.width,y=Math.floor(i/d.width);ids[i]=vertices.length/3;vertices.push((x-d.cx)*z/d.fx,-(y-d.cy)*z/d.fy,-z);colors.push(...d.rgb.slice(i*3,i*3+3));uv.push((x+.5)/d.width,(y+.5)/d.height);}
    const triangle=(a,b,c)=>{if([a,b,c].some(i=>ids[i]<0))return;const z=[a,b,c].map(i=>d.depthMeters[i]);if(Math.max(...z)-Math.min(...z)>.12)return;indices.push(ids[a],ids[b],ids[c]);};
    for(let y=0;y<d.height-1;y++)for(let x=0;x<d.width-1;x++){const a=y*d.width+x;triangle(a,a+d.width,a+1);triangle(a+1,a+d.width,a+d.width+1);}
    if(vertices.length<90)throw Error("Too few valid RGB-D returns.");
    const points=[];for(let i=0;i<vertices.length/3;i+=Math.max(1,Math.ceil(vertices.length/3/MAX_FRAME)))points.push([...vertices.slice(i*3,i*3+3),...colors.slice(i*3,i*3+3)]);
    return {frame:{t,points},vertices,uv,indices,rgb:d.rgb,width:d.width,height:d.height};
  }
  function depthFixture(){const width=48,height=32,depthMeters=[],rgb=[];for(let y=0;y<height;y++)for(let x=0;x<width;x++){depthMeters.push(x<30?2+.002*y:2.7+.001*y);rgb.push((x*9)%256,(y*13)%256,110+((x+y)%4)*30);}return {width,height,fx:50,fy:50,cx:23.5,cy:15.5,depthMeters,rgb};}
  function registeredPly(input,{metresPerUnit,up}){
    if(typeof input!=="string"||input.length>8*1024*1024||![1,.001,.01,.3048].includes(metresPerUnit)||!["y","z"].includes(up))throw Error("Choose supported units and axis for an ASCII PLY up to 8 MiB.");
    const lines=input.trim().split(/\r?\n/),end=lines.indexOf("end_header");if(lines[0]!=="ply"||lines[1]!=="format ascii 1.0"||end<3||end>50)throw Error("Expected ASCII PLY 1.0.");
    let count=null,properties=[];for(const l of lines.slice(2,end)){const p=l.trim().split(/\s+/);if(p[0]==="comment"||p[0]==="obj_info")continue;if(p[0]==="element"){if(p[1]!=="vertex"||count!==null||p.length!==3)throw Error("Only point-cloud vertex elements accepted.");count=Number(p[2]);}else if(p[0]==="property"&&p.length===3&&count!==null){if(!["x","y","z","red","green","blue"].includes(p[2])||properties.includes(p[2])||!["float","double","float32","float64","uchar","uint8","int","int32"].includes(p[1]))throw Error("Unexpected point property.");properties.push(p[2]);}else throw Error("Unsupported header.");}
    if(!Number.isInteger(count)||count<1||count>100000||lines.length-end-1!==count||!["x","y","z"].every(p=>properties.includes(p)))throw Error("Invalid vertex count or XYZ fields.");
    const rgb=["red","green","blue"].map(p=>properties.indexOf(p));if(rgb.some(i=>i<0)&&rgb.some(i=>i>=0))throw Error("Incomplete RGB fields.");
    const output=[];for(let i=0;i<count;i++){const a=lines[end+1+i].trim().split(/\s+/).map(Number);if(a.length!==properties.length||!a.every(Number.isFinite))throw Error("Invalid point row.");let p=["x","y","z"].map(k=>a[properties.indexOf(k)]*metresPerUnit);if(up==="z")p=[p[0],p[2],-p[1]];const c=rgb[0]<0?[155,175,193]:rgb.map(j=>a[j]);if(!color(c)||norm(p)>10000)throw Error("Invalid RGB or coordinates; rebase large coordinates.");output.push({xyz:p,rgb:c});}return output;
  }
  function ply(points,gaussian=false,voxel=.08){
    const head=["ply","format ascii 1.0","comment BrainSNN local preview; not independently qualified",`element vertex ${points.length}`,"property float x","property float y","property float z"];
    if(gaussian){head.push(...["nx","ny","nz","f_dc_0","f_dc_1","f_dc_2","opacity","scale_0","scale_1","scale_2","rot_0","rot_1","rot_2","rot_3"].map(p=>"property float "+p));}
    else head.push("property uchar red","property uchar green","property uchar blue");
    const s=Math.log(voxel*.55),rows=points.map(p=>gaussian?[...p.xyz,0,0,0,...p.rgb.map(c=>(c/255-.5)/.28209479177387814),0,s,s,s,1,0,0,0]:[...p.xyz,...p.rgb]);
    return [...head,"end_header",...rows.map(a=>a.join(" ")),""].join("\n");
  }
  function pngRGB(w,h,rgb){
    const raw=[];for(let y=0;y<h;y++)raw.push(0,...rgb.slice(y*w*3,(y+1)*w*3));const z=[0x78,0x01];let a=1,b=0;
    for(let i=0;i<raw.length;i+=65535){const data=raw.slice(i,i+65535),n=data.length;z.push(i+n===raw.length?1:0,n&255,n>>8,(~n)&255,((~n)>>8)&255);for(const x of data){z.push(x);a=(a+x)%65521;b=(b+a)%65521;}}
    const be=n=>[(n>>>24)&255,(n>>>16)&255,(n>>>8)&255,n&255];z.push(...be((b<<16)|a));
    const chunk=(type,bytes)=>{const t=[...type].map(x=>x.charCodeAt(0));let crc=0xffffffff;for(const x of [...t,...bytes]){crc^=x;for(let j=0;j<8;j++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return [...be(bytes.length),...t,...bytes,...be(crc^0xffffffff)];};
    const parts=[[137,80,78,71,13,10,26,10],chunk("IHDR",[...be(w),...be(h),8,2,0,0,0]),chunk("IDAT",z),chunk("IEND",[])];const bytes=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let offset=0;for(const p of parts){bytes.set(p,offset);offset+=p.length;}return bytes;
  }
  function texturedGLB(mesh){
    if(!mesh.indices.length)throw Error("No surface triangles survived depth discontinuity checks.");
    const views=[],chunks=[];let offset=0;function put(arr,component){const bytes=component===4?new Uint8Array(new Float32Array(arr).buffer):component===2?new Uint8Array(new Uint16Array(arr).buffer):arr;views.push({buffer:0,byteOffset:offset,byteLength:bytes.length});chunks.push(bytes);offset+=bytes.length;const pad=(4-offset%4)%4;if(pad)chunks.push(new Uint8Array(pad));offset+=pad;return views.length-1;}
    const pos=put(mesh.vertices,4),uv=put(mesh.uv,4),idx=put(mesh.indices,2),image=put(pngRGB(mesh.width,mesh.height,mesh.rgb),1);
    const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];for(let i=0;i<mesh.vertices.length;i++){const j=i%3;min[j]=Math.min(min[j],mesh.vertices[i]);max[j]=Math.max(max[j],mesh.vertices[i]);}
    const doc={asset:{version:"2.0",generator:"BrainSNN RGB-D preview"},extensionsUsed:["KHR_materials_unlit"],scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],meshes:[{primitives:[{attributes:{POSITION:0,TEXCOORD_0:1},indices:2,material:0}]}],materials:[{doubleSided:true,extensions:{KHR_materials_unlit:{}},pbrMetallicRoughness:{baseColorTexture:{index:0},metallicFactor:0,roughnessFactor:1}}],textures:[{source:0}],images:[{bufferView:image,mimeType:"image/png"}],buffers:[{byteLength:offset}],bufferViews:views,accessors:[{bufferView:pos,componentType:5126,count:mesh.vertices.length/3,type:"VEC3",min,max},{bufferView:uv,componentType:5126,count:mesh.uv.length/2,type:"VEC2"},{bufferView:idx,componentType:5123,count:mesh.indices.length,type:"SCALAR"}]};
    const json=JSON.stringify(doc),jl=Math.ceil(json.length/4)*4,total=12+8+jl+8+offset,bytes=new Uint8Array(total),dv=new DataView(bytes.buffer);
    dv.setUint32(0,0x46546c67,true);dv.setUint32(4,2,true);dv.setUint32(8,total,true);dv.setUint32(12,jl,true);dv.setUint32(16,0x4e4f534a,true);bytes.fill(32,20,20+jl);for(let i=0;i<json.length;i++)bytes[20+i]=json.charCodeAt(i);const b=20+jl;dv.setUint32(b,offset,true);dv.setUint32(b+4,0x004e4942,true);let p=b+8;for(const c of chunks){bytes.set(c,p);p+=c.length;}return bytes;
  }
  function videoMetrics(gray,w,h,previous=null){if(!Number.isInteger(w)||!Number.isInteger(h)||w<3||h<3||gray.length!==w*h||(previous&&previous.length!==gray.length))throw Error("Invalid frame.");let edge=0,mean=0,diff=0,n=0;for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){const i=y*w+x,g=gray[i];mean+=g;edge+=Math.abs(4*g-gray[i-1]-gray[i+1]-gray[i-w]-gray[i+w]);if(previous)diff+=Math.abs(g-previous[i]);n++;}return {brightness:mean/n,detail:edge/n,change:previous?diff/n:null};}
  return {LiveMap,fixture,imuFixture,rgbdFrame,depthFixture,registeredPly,ply,texturedGLB,videoMetrics,rigid,align,checkedFrame};
}
export const {LiveMap,fixture,imuFixture,rgbdFrame,depthFixture,registeredPly,ply,texturedGLB,videoMetrics,rigid,align,checkedFrame}=liveCore();
