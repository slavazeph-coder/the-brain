/** Bounded multi-source site alignment and preview; not survey certification. */
import {rigid} from './live-map-core.mjs';
function siteCore(rigid){
  const MAX_SOURCES=12,MAX_INPUT=240000,MAX_OUTPUT=120000;
  const v3=v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite);
  const add=(a,b)=>a.map((x,i)=>x+b[i]),sub=(a,b)=>a.map((x,i)=>x-b[i]),mul=(a,s)=>a.map(x=>x*s),dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0),norm=a=>Math.hypot(...a);
  const apply=(R,p)=>[dot(R.slice(0,3),p),dot(R.slice(3,6),p),dot(R.slice(6,9),p)];
  const average=a=>mul(a.reduce(add,[0,0,0]),1/a.length);
  const dist=(a,b)=>norm(sub(a,b));
  const safePoint=p=>v3(p)&&norm(p)<=100000;
  const validColor=p=>v3(p)&&p.every(v=>Number.isInteger(v)&&v>=0&&v<=255);
  const ID=/^[a-zA-Z0-9_-]{1,48}$/;
  function alignment(pairs,estimated,tolerance){
    if(!Array.isArray(pairs)||pairs.length<6||pairs.length>40)throw Error("Supply at least four fit controls and two held-out check controls.");
    const seen=new Set();for(const p of pairs){if(!p||!ID.test(p.id)||seen.has(p.id)||!safePoint(p.local)||!safePoint(p.site)||!["fit","check"].includes(p.role))throw Error("Invalid or duplicate control point.");seen.add(p.id);}
    const fit=pairs.filter(p=>p.role==="fit"),check=pairs.filter(p=>p.role==="check");
    if(fit.length<4||check.length<2)throw Error("At least four fit and two independent check controls required.");
    for(let i=0;i<pairs.length;i++)for(let j=0;j<i;j++)if(dist(pairs[i].local,pairs[j].local)<.05||dist(pairs[i].site,pairs[j].site)<.05)throw Error("Controls must be distinct physical locations.");
    const src=fit.map(p=>p.local),dst=fit.map(p=>p.site),cs=average(src),ct=average(dst),a=src.map(p=>sub(p,cs)),b=dst.map(p=>sub(p,ct));
    // The rigid solver rejects degenerate controls. For a relative-scale input,
    // first solve the rotation on centered points, then solve the positive scale.
    const initial=rigid(a,b),R=initial.R;
    const denom=a.reduce((s,p)=>s+dot(p,p),0);
    if(denom<.04)throw Error("Control baseline too small.");
    const scale=estimated? a.reduce((s,p,i)=>s+dot(apply(R,p),b[i]),0)/denom:1;
    if(!Number.isFinite(scale)||scale<.001||scale>1000)throw Error("Invalid scale; confirm source units.");
    const t=sub(ct,mul(apply(R,cs),scale)),transform=p=>add(mul(apply(R,p),scale),t);
    const residuals=pairs.map(p=>({id:p.id,role:p.role,metres:dist(transform(p.local),p.site)}));
    const maximum=role=>Math.max(...residuals.filter(r=>r.role===role).map(r=>r.metres));
    const maxFit=maximum("fit"),maxCheck=maximum("check");
    if(maxFit>tolerance||maxCheck>tolerance)throw Error("Alignment rejected: "+Math.max(maxFit,maxCheck).toFixed(3)+" m control residual exceeds "+tolerance.toFixed(3)+" m.");
    return {R,t,scale,maxFit,maxCheck,residuals,transform};
  }
  function fuse(data){
    if(data?.schema!=="brainsnn.site-capture.v1"||!ID.test(data.siteId)||!Array.isArray(data.sources)||data.sources.length<2||data.sources.length>MAX_SOURCES)throw Error("Expected 2–12 site capture sources.");
    const {voxelMeters:voxel,toleranceMeters:tol}=data;
    if(!Number.isFinite(voxel)||voxel<.02||voxel>1||!Number.isFinite(tol)||tol<.005||tol>.5)throw Error("Voxel must be 2–100 cm; control tolerance 0.5–50 cm.");
    const ids=new Set(),cells=new Map(),receipts=[];let input=0;
    for(let i=0;i<data.sources.length;i++){
      const s=data.sources[i];if(!s||!ID.test(s.id)||ids.has(s.id)||!["aerial","bridge","exterior","interior","phone","robot"].includes(s.kind)||!["metric","relative"].includes(s.scaleBasis)||!Array.isArray(s.points)||s.points.length<30||s.points.length>MAX_INPUT)throw Error("Invalid source declaration or point count.");
      if(s.scaleBasis==="relative"&&!["phone","aerial"].includes(s.kind))throw Error("Relative scale allowed only for declared photogrammetry.");
      ids.add(s.id);input+=s.points.length;if(input>MAX_INPUT)throw Error("Preview input exceeds 240,000 points.");
      const a=alignment(s.controls,s.scaleBasis==="relative",tol);
      let added=0,overlap=0;
      for(const row of s.points){
        if(!Array.isArray(row)||row.length!==6||!safePoint(row.slice(0,3))||!validColor(row.slice(3)))throw Error("Invalid XYZRGB point in "+s.id+".");
        const xyz=a.transform(row.slice(0,3));if(!safePoint(xyz))throw Error("Rebase site coordinates into a local metric frame.");
        const key=xyz.map(v=>Math.floor(v/voxel)).join(",");
        if(cells.has(key)){const p=cells.get(key);if(!(p.mask&(1<<i)))overlap++;p.mask|=1<<i;continue;}
        if(cells.size>=MAX_OUTPUT)throw Error("Preview capacity exceeded. Increase voxel size or crop the source; no silent truncation.");
        cells.set(key,{xyz,rgb:row.slice(3),mask:1<<i});added++;
      }
      receipts.push({id:s.id,kind:s.kind,scaleBasis:s.scaleBasis,inputPoints:s.points.length,newVoxels:added,sharedVoxels:overlap,scale:a.scale,rotation:a.R,translation:a.t,fitMaxMeters:a.maxFit,checkMaxMeters:a.maxCheck,controls:a.residuals});
    }
    return {points:[...cells.values()],receipt:{schema:"brainsnn.site-fusion-receipt.v1",siteId:data.siteId,coordinateFrame:"operator-declared local site metres, Y-up",voxelMeters:voxel,toleranceMeters:tol,inputPoints:input,retainedVoxels:cells.size,sources:receipts,independentControlAttested:false,metricVerified:false,physicalValidated:false,visualOnly:true}};
  }
  function cut(points,{enabled=false,height=Infinity,mask=65535}={}){
    if(enabled&&!Number.isFinite(height))throw Error("Cut height required.");
    return points.filter(p=>(p.mask&mask)!==0&&(!enabled||p.xyz[1]<=height));
  }
  // Compact binary preview; preserves original float32 positions (not quantized),
  // RGB and source-membership bitmask. No Gaussian SH information is implied.
  function pack(points){
    if(!Array.isArray(points)||points.length>MAX_OUTPUT)throw Error("Invalid preview size.");
    const bytes=new Uint8Array(12+17*points.length),dv=new DataView(bytes.buffer);
    bytes.set([66,83,80,49]);dv.setUint32(4,points.length,true);dv.setUint32(8,17,true);
    points.forEach((p,i)=>{if(!safePoint(p.xyz)||!validColor(p.rgb)||!Number.isInteger(p.mask)||p.mask<1||p.mask>=1<<MAX_SOURCES)throw Error("Invalid fused row.");const o=12+i*17;p.xyz.forEach((v,j)=>dv.setFloat32(o+j*4,v,true));bytes.set(p.rgb,o+12);dv.setUint16(o+15,p.mask,true);});return bytes;
  }
  function unpack(bytes){
    if(!(bytes instanceof Uint8Array)||bytes.length<12||String.fromCharCode(...bytes.slice(0,4))!=="BSP1")throw Error("Invalid BSP1 header.");
    const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),n=v.getUint32(4,true);
    if(n>MAX_OUTPUT||v.getUint32(8,true)!==17||bytes.length!==12+n*17)throw Error("Invalid BSP1 length.");
    return Array.from({length:n},(_,i)=>{const o=12+i*17,xyz=[0,1,2].map(j=>v.getFloat32(o+j*4,true)),rgb=[...bytes.slice(o+12,o+15)],mask=v.getUint16(o+15,true);if(!safePoint(xyz)||mask<1||mask>=1<<MAX_SOURCES)throw Error("Invalid packed row.");return {xyz,rgb,mask};});
  }
  function fixture(){
    const points=[];const push=(x,y,z,c)=>points.push([x,y,z,...c]);
    const step=.2,wall=[197,184,162],roof=[118,143,171],floor=[150,122,92];
    for(let ix=0;ix<=40;ix++)for(let iz=0;iz<=30;iz++){const x=ix*step-4,z=iz*step-3;push(x,0,z,floor);push(x,3.2+(.7*(1-Math.abs(z)/3)),z,roof);}
    for(let iy=0;iy<=16;iy++)for(let ix=0;ix<=40;ix++){let x=ix*step-4,y=iy*step;for(const z of [-3,3])if(!(Math.abs(x)<.65&&y<2.2&&z===3))push(x,y,z,wall);}
    for(let iy=0;iy<=16;iy++)for(let iz=0;iz<=30;iz++){let z=iz*step-3,y=iy*step;for(const x of [-4,4])push(x,y,z,wall);}
    for(let iy=0;iy<=14;iy++)for(let iz=0;iz<=30;iz++)if(iz<11||iz>17||iy>10)push(0,iy*step,iz*step-3,[218,200,154]);
    const marks=[[-3.6,0,-2.6],[3.6,0,-2.6],[-3.6,2.8,2.6],[3.6,2.8,2.6],[1.2,1.4,-2],[-1.8,2.2,2.1]];
    const kinds=["aerial","bridge","exterior","interior","phone","robot"];
    const sources=kinds.map((kind,i)=>{
      const angle=.21*i,cs=Math.cos(angle),sn=Math.sin(angle),scale=kind==="phone"?2.3:1,offset=[i*.63,.07*i,-.37*i];
      const local=p=>{const q=mul(sub(p,offset),1/scale);return [cs*q[0]-sn*q[2],q[1],sn*q[0]+cs*q[2]];};
      const visible=p=>kind==="aerial"?p[1]>3:kind==="bridge"?p[1]>1.4&&p[1]<3.5:kind==="exterior"?Math.abs(p[0])>3.9||Math.abs(p[2])>2.9:kind==="interior"?p[1]<2.9&&Math.abs(p[0])<3.9&&Math.abs(p[2])<2.9:kind==="phone"?p[0]<1&&p[1]<2.8: p[0]>=0&&p[1]<1.5;
      return {id:kind,kind,scaleBasis:kind==="phone"?"relative":"metric",points:points.filter(visible).map(p=>[...local(p.slice(0,3)),...p.slice(3)]),controls:marks.map((site,j)=>({id:"mark-"+j,role:j<4?"fit":"check",site,local:local(site)}))};
    });
    return {schema:"brainsnn.site-capture.v1",siteId:"authored-building",voxelMeters:.15,toleranceMeters:.02,sources};
  }
  return {fuse,cut,pack,unpack,fixture,alignment};
}
export const {fuse,cut,pack,unpack,fixture,alignment}=siteCore(rigid);
