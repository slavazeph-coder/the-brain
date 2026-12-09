const fail=(x,m)=>{if(!x)throw Error(m);},int=Number.isSafeInteger;
export function size(box,w,h){const a=Math.min((box[2]-box[0])/w,(box[3]-box[1])/h);return a<.01?'tiny':a<.03?'small':a<.10?'medium':'large';}
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export function validateEvidence(r){
 fail(r?.schema==='brainsnn.dense-object-evidence.v1'&&r.geometryVerified===false&&r.metricVerified===false&&r.dispatchAllowed===false&&r.origin==='registered-camera'&&sha(r.ledgerSha256),'Choose a registered 2-D evidence receipt.');
 fail(Array.isArray(r.frames)&&r.frames.length>=1&&r.frames.length<=16,'Invalid frames.');
 const frames=new Set();
 for(const f of r.frames){
  const w=f.width,h=f.height;fail(typeof f.frameId==='string'&&!frames.has(f.frameId)&&sha(f.imageSha256)&&int(w)&&int(h)&&w>0&&h>0&&w*h<=24000000&&Math.max(w,h)<=8192,'Invalid bound raster.');frames.add(f.frameId);
  fail(f.geometryVerified===false&&f.metricVerified===false&&f.dispatchAllowed===false,'Unexpected geometry or dispatch claim.');
  fail(Array.isArray(f.instances)&&f.instances.length<=1024&&Array.isArray(f.calls)&&f.calls.length>0&&f.calls.length<=64,'Invalid detection ledger.');
  const within=(b,W,H)=>Array.isArray(b)&&b.length===4&&b.every(int)&&b[0]>=0&&b[1]>=0&&b[0]<b[2]&&b[1]<b[3]&&b[2]<=W&&b[3]<=H;
  let pixels=0;for(const [i,c] of f.calls.entries()){fail(c.id===i&&within(c.box,w,h)&&c.pixels===(c.box[2]-c.box[0])*(c.box[3]-c.box[1]),'Invalid crop.');pixels+=c.pixels;}
  fail(JSON.stringify(f.calls[0].box)===JSON.stringify([0,0,w,h])&&pixels===f.inputPixels&&pixels<=f.inferenceBudget?.pixels&&f.calls.length<=f.inferenceBudget?.calls,'Invalid crop budget.');
  const ids=new Set();
  for(const o of f.instances){
   fail(typeof o.id==='string'&&!ids.has(o.id)&&typeof o.label==='string'&&o.label.length>0&&o.label.length<=100&&Number.isFinite(o.score)&&o.score>=0&&o.score<=1&&within(o.box,w,h),'Invalid object.');ids.add(o.id);
   const c=f.calls[o.sourceCall],b=o.box;fail(int(o.sourceCall)&&c&&c.box[0]<=b[0]&&c.box[1]<=b[1]&&c.box[2]>=b[2]&&c.box[3]>=b[3],'Unbound crop.');
   fail(Array.isArray(o.supportingCalls)&&o.supportingCalls.includes(o.sourceCall)&&o.supportingCalls.every(i=>int(i)&&!!f.calls[i]),'Invalid crop references.');
   fail(typeof o.partial==='boolean'&&Array.isArray(o.ambiguousLabels)&&o.ambiguousLabels.every(x=>typeof x==='string'&&x.length<=100),'Invalid uncertainty.');
   let end=0,area=0;fail(Array.isArray(o.runs)&&o.runs.length>0&&o.runs.length<=200000,'Invalid runs.');
   for(const run of o.runs){fail(Array.isArray(run)&&run.length===2&&run.every(int)&&run[0]>=end&&run[1]>0&&run[0]+run[1]<=(b[2]-b[0])*(b[3]-b[1]),'Mask outside crop.');end=run[0]+run[1];area+=run[1];}
   fail(area===o.area,'Mask area mismatch.');
  }
 }
 return r;
}
export function filtered(f,band,score,uncertain){return f.instances.filter(o=>(band==='all'||size(o.box,f.width,f.height)===band)&&o.score>=score&&(!uncertain||o.partial||o.ambiguousLabels.length));}
export function authoredFrame(){const objects=[];for(let y=0;y<21;y++)for(let x=0;x<21;x++){const a=27+x*95,b=27+y*95;objects.push({id:String(objects.length+1),label:'marker',score:.9,box:[a,b,a+8,b+8],partial:false,ambiguousLabels:[]});}return {width:2048,height:2048,frameId:'authored-grid',instances:objects};}
