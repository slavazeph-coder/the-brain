// BrainSNN original model-free anchored pose graph solver. No LoopMap code or weights.
const core=(function graphFactory(){
 const check=(v,m)=>{if(!v)throw Error(m)},finite=(v,a,b)=>Number.isFinite(v)&&v>=a&&v<=b,id=x=>typeof x==="string"&&/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,95}$/.test(x)&&!x.includes(".."),hex=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
 const vec=(v)=>{check(Array.isArray(v)&&v.length===3&&v.every(x=>finite(x,-1e6,1e6)),"Invalid bounded XYZ position.");return [...v];};
 const add=(a,b)=>a.map((v,i)=>v+b[i]),sub=(a,b)=>a.map((v,i)=>v-b[i]),scale=(a,s)=>a.map(v=>v*s),dot=(a,b)=>a.reduce((v,x,i)=>v+x*b[i],0),norm=a=>Math.hypot(...a);
 const qnorm=q=>{check(Array.isArray(q)&&q.length===4&&q.every(x=>finite(x,-1.000001,1.000001)),"Invalid XYZW quaternion.");const n=norm(q);check(Math.abs(n-1)<=1e-5,"Quaternion must be unit length.");return Math.abs(n-1)<=1e-14?[...q]:q.map(x=>x/n);};
 const unit=q=>{const n=norm(q);check(n>1e-12&&Number.isFinite(n),"Degenerate rotation.");return q.map(x=>x/n);};
 const mul=(a,b)=>unit([a[3]*b[0]+a[0]*b[3]+a[1]*b[2]-a[2]*b[1],a[3]*b[1]-a[0]*b[2]+a[1]*b[3]+a[2]*b[0],a[3]*b[2]+a[0]*b[1]-a[1]*b[0]+a[2]*b[3],a[3]*b[3]-a[0]*b[0]-a[1]*b[1]-a[2]*b[2]]);
 const inverse=q=>[-q[0],-q[1],-q[2],q[3]],cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
 const rotate=(q,v)=>{const u=q.slice(0,3),t=scale(cross(u,v),2);return add(v,add(scale(t,q[3]),cross(u,t)));};
 const angle=(a,b)=>2*Math.atan2(norm(sub(a,dot(a,b)<0?scale(b,-1):b)),norm(add(a,dot(a,b)<0?scale(b,-1):b)))*2;
 const pose=(p,q)=>({p,q}),compose=(a,b)=>pose(add(a.p,rotate(a.q,b.p)),mul(a.q,b.q));
 const inv=a=>{const q=inverse(a.q);return pose(rotate(q,scale(a.p,-1)),q);};
 const relative=(a,b)=>compose(inv(a),b);
 const mix=(a,b,t)=>{let q=b.q;if(dot(a.q,q)<0)q=scale(q,-1);return pose(add(scale(a.p,1-t),scale(b.p,t)),unit(add(scale(a.q,1-t),scale(q,t))));};
 function normalizeGraph(raw){
  check(raw&&raw.schema==="brainsnn-spatial-constraint-graph/v1"&&["authored","recorded"].includes(raw.origin)&&id(raw.graphId)&&id(raw.anchorId)&&["relative","declared-metres"].includes(raw.units),"Invalid spatial graph.");
  check(raw.units==="relative"?raw.scaleReference===null:id(raw.scaleReference),"Declare relative scale or an external measurement reference.");
  check(finite(raw.translationSigma,.000001,10000)&&finite(raw.rotationSigma,.000001,Math.PI),"Invalid residual normalization.");
  check(Array.isArray(raw.nodes)&&raw.nodes.length>=2&&raw.nodes.length<=2048&&Array.isArray(raw.edges)&&raw.edges.length<=8192,"Graph bounds exceeded.");
  const index=new Map(),sourceIds=new Set();
  const nodes=raw.nodes.map((n,i)=>{check(n&&id(n.id)&&id(n.sessionId)&&hex(n.sourceSha256)&&!index.has(n.id),"Invalid or duplicate node identity.");check(!sourceIds.has(n.sourceSha256),"Duplicate source frame digest.");sourceIds.add(n.sourceSha256);index.set(n.id,i);return {id:n.id,sessionId:n.sessionId,sourceSha256:n.sourceSha256,position:vec(n.position),quaternion:qnorm(n.quaternion)};});
  check(index.has(raw.anchorId),"Anchor frame missing.");
  const ids=new Set(),refs=new Set(),pairs=new Set(),adj=nodes.map(()=>[]);
  const edges=raw.edges.map(e=>{check(e&&id(e.id)&&id(e.referenceId)&&!ids.has(e.id)&&!refs.has(e.referenceId)&&["fit","holdout"].includes(e.split)&&index.has(e.from)&&index.has(e.to)&&e.from!==e.to&&finite(e.weight,.01,100),"Invalid, duplicate or unbound relative measurement.");
   const a=index.get(e.from),b=index.get(e.to),pair=[a,b].sort((x,y)=>x-y).join("/");
   check(!pairs.has(pair),"Repeated view pair; reserve distinct independent pairs for holdout.");pairs.add(pair);ids.add(e.id);refs.add(e.referenceId);
   if(e.split==="fit"){adj[a].push(b);adj[b].push(a);}
   return {id:e.id,referenceId:e.referenceId,split:e.split,from:e.from,to:e.to,translation:vec(e.translation),quaternion:qnorm(e.quaternion),weight:e.weight};
  });
  const seen=new Set([index.get(raw.anchorId)]),queue=[...seen];for(let i=0;i<queue.length;i++)for(const b of adj[queue[i]])if(!seen.has(b)){seen.add(b);queue.push(b);}
  check(seen.size===nodes.length,"Fit graph disconnected; independent inter-session constraints are required.");
  return {schema:"brainsnn-spatial-constraint-graph/v1",origin:raw.origin,graphId:raw.graphId,anchorId:raw.anchorId,units:raw.units,scaleReference:raw.scaleReference,translationSigma:raw.translationSigma,rotationSigma:raw.rotationSigma,nodes,edges};
 }
 function solve(input,options={}){
  const g=normalizeGraph(input),n=g.nodes.length,anchor=g.nodes.findIndex(x=>x.id===g.anchorId),idx=new Map(g.nodes.map((x,i)=>[x.id,i]));
  const maxPasses=options.maxPasses??80,delta=options.huber??2.5,tol=options.tolerance??1e-7;
  check(Number.isInteger(maxPasses)&&maxPasses>=1&&maxPasses<=200&&finite(delta,.1,20)&&finite(tol,1e-12,.01),"Invalid refinement options.");
  const edges=g.edges.map(e=>({...e,a:idx.get(e.from),b:idx.get(e.to),measurement:pose(e.translation,e.quaternion)})),fit=edges.filter(e=>e.split==="fit"),hold=edges.filter(e=>e.split==="holdout");
  const neighbors=Array.from({length:n},()=>[]);
  for(const e of fit){neighbors[e.a].push({other:e.b,local:inv(e.measurement),weight:e.weight});neighbors[e.b].push({other:e.a,local:e.measurement,weight:e.weight});}
  const initial=g.nodes.map(x=>pose(x.position,x.quaternion));let current=initial.slice();
  function error(pred,want){const position=norm(sub(pred.p,want.p)),rotation=angle(pred.q,want.q);return {position,rotation,normalized:Math.hypot(position/g.translationSigma,rotation/g.rotationSigma)};}
  function residual(states,e){return error(relative(states[e.a],states[e.b]),e.measurement);}
  const huber=x=>x<=delta?.5*x*x:delta*(x-.5*delta);
  function cost(states){let s=0,w=0;for(const e of fit){s+=e.weight*huber(residual(states,e).normalized);w+=e.weight;}return s/w;}
  const percentile=(values,q)=>values.length?[...values].sort((a,b)=>a-b)[Math.max(0,Math.ceil(q*values.length)-1)]:null;
  function metrics(states,set){const v=set.map(e=>residual(states,e));return {edges:v.length,translationMedian:percentile(v.map(x=>x.position),.5),translationP95:percentile(v.map(x=>x.position),.95),rotationP95Deg:v.length?percentile(v.map(x=>x.rotation*180/Math.PI),.95):null,normalizedP95:percentile(v.map(x=>x.normalized),.95)};}
  const beforeFit=metrics(initial,fit),beforeHoldout=metrics(initial,hold),history=[{pass:0,fitObjective:cost(initial)}];let termination="pass-budget";
  for(let pass=1;pass<=maxPasses;pass++){
   let accepted=null,acceptedCost=Infinity;
   for(const step of [.85,.425,.2125,.10625]){
    const next=current.slice();
    for(let j=0;j<n;j++){
     const i=pass%2?j:n-1-j;if(i===anchor)continue;
     const curr=next[i];let sumP=[0,0,0],sumQ=[0,0,0,0],total=0;
     for(const e of neighbors[i]){
      const pred=compose(next[e.other],e.local),err=error(curr,pred).normalized,w=e.weight*Math.min(1,delta/Math.max(err,1e-12));let q=pred.q;
      if(dot(q,curr.q)<0)q=scale(q,-1);sumP=add(sumP,scale(pred.p,w));sumQ=add(sumQ,scale(q,w));total+=w;
     }
     if(total>0&&norm(sumQ)>1e-12)next[i]=mix(curr,pose(scale(sumP,1/total),unit(sumQ)),step);
    }
    const v=cost(next);if(Number.isFinite(v)&&v<=history.at(-1).fitObjective+1e-12){accepted=next;acceptedCost=v;break;}
   }
   if(!accepted){termination="no-improving-step";break;}
   const gain=history.at(-1).fitObjective-acceptedCost;current=accepted;history.push({pass,fitObjective:acceptedCost});
   if(gain<=tol*Math.max(1,history.at(-2).fitObjective)){termination="converged";break;}
  }
  const afterFit=metrics(current,fit),afterHoldout=metrics(current,hold);
  // Holdout is not used for iteration or parameter selection. It is a separate
  // report gate; no source map, scale, mesh or robot command is changed.
  const improves=hold.length>=3&&beforeHoldout.normalizedP95>0&&afterHoldout.normalizedP95<beforeHoldout.normalizedP95*.99&&afterHoldout.translationP95<=beforeHoldout.translationP95+1e-9&&afterHoldout.rotationP95Deg<=beforeHoldout.rotationP95Deg+1e-9;
  return {schema:"brainsnn-spatial-refinement-review/v1",origin:g.origin,graphId:g.graphId,units:g.units,scaleReference:g.scaleReference,anchorId:g.anchorId,options:{maxPasses,huber:delta,tolerance:tol},nodeCount:n,sessionCount:new Set(g.nodes.map(x=>x.sessionId)).size,fitEdges:fit.length,holdoutEdges:hold.length,initial:{fit:beforeFit,holdout:beforeHoldout},refined:{fit:afterFit,holdout:afterHoldout},history,termination,disposition:improves?"candidate-for-human-review":"retain-original",poses:g.nodes.map((node,i)=>({id:node.id,sessionId:node.sessionId,position:current[i].p,quaternion:current[i].q})),metricVerified:false,geometryRegenerated:false,worldRegistrationVerified:false,dispatchAllowed:false,qualification:"Model-free optimization of declared relative pose measurements; independent measurement authenticity, geometry, scale and physical safety are not established."};
 }
 function demo(count=24){
  check(Number.isInteger(count)&&count>=12&&count<=256,"Demo supports 12–256 frames.");
  const trueP=Array.from({length:count},(_,i)=>{const t=2*Math.PI*i/count;return pose([3*Math.cos(t),2*Math.sin(t),.15*Math.sin(2*t)],[0,0,Math.sin(t/2),Math.cos(t/2)]);});
  const nodes=trueP.map((v,i)=>{const t=i/(count-1),drift=[1.1*t,-.65*t,.18*t],q=[0,0,Math.sin(.28*t/2),Math.cos(.28*t/2)];return {id:"frame-"+i,sessionId:i<count/2?"session-a":"session-b",sourceSha256:(i+1).toString(16).padStart(64,"0"),position:add(v.p,drift),quaternion:mul(v.q,q)};});
  const edges=[],used=new Set();
  const edge=(a,b,split)=>{const key=[a,b].sort((x,y)=>x-y).join("/");if(used.has(key)||a===b)return;used.add(key);const m=relative(trueP[a],trueP[b]);edges.push({id:"edge-"+edges.length,referenceId:"authored-measurement-"+edges.length,split,from:nodes[a].id,to:nodes[b].id,translation:m.p,quaternion:m.q,weight:1});};
  for(let i=0;i<count;i++){edge(i,(i+1)%count,"fit");edge(i,(i+3)%count,"fit");}
  for(let i=0;i<count;i+=Math.max(1,Math.floor(count/8)))edge(i,(i+Math.floor(count/2))%count,"holdout");
  return normalizeGraph({schema:"brainsnn-spatial-constraint-graph/v1",origin:"authored",graphId:"authored-loop-"+count,anchorId:nodes[0].id,units:"relative",scaleReference:null,translationSigma:.08,rotationSigma:.08,nodes,edges});
 }
 return {normalizeGraph,solve,demo};
})();
export const {normalizeGraph,solve,demo}=core;
