/** Review-gated local pose-graph correction for bounded retained scan sequences. */
import {align,checkedFrame} from './live-map-core.mjs';
function graphCore(align,checkedFrame){
 const finite=(p,n)=>Array.isArray(p)&&p.length===n&&p.every(Number.isFinite);
 const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0),add=(a,b)=>a.map((x,i)=>x+b[i]),sub=(a,b)=>a.map((x,i)=>x-b[i]),mul=(a,k)=>a.map(x=>x*k),norm=a=>Math.hypot(...a);
 const eye=[1,0,0,0,1,0,0,0,1],tr=R=>[R[0],R[3],R[6],R[1],R[4],R[7],R[2],R[5],R[8]];
 const mv=(R,v)=>[dot(R.slice(0,3),v),dot(R.slice(3,6),v),dot(R.slice(6,9),v)];
 const mm=(a,b)=>Array.from({length:9},(_,i)=>dot(a.slice(Math.floor(i/3)*3,Math.floor(i/3)*3+3),[b[i%3],b[3+i%3],b[6+i%3]]));
 const determinant=R=>R[0]*(R[4]*R[8]-R[5]*R[7])-R[1]*(R[3]*R[8]-R[5]*R[6])+R[2]*(R[3]*R[7]-R[4]*R[6]);
 const validR=R=>finite(R,9)&&Math.abs(determinant(R)-1)<1e-4&&mm(R,tr(R)).every((x,i)=>Math.abs(x-eye[i])<1e-4);
 const validPose=p=>p&&finite(p.t,3)&&norm(p.t)<10000&&validR(p.R);
 const compose=(a,b)=>({R:mm(a.R,b.R),t:add(a.t,mv(a.R,b.t))});
 const inverse=a=>({R:tr(a.R),t:mul(mv(tr(a.R),a.t),-1)});
 const relative=(a,b)=>compose(inverse(a),b);
 const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
 function quat(R){
   let w,x,y,z,s;const trace=R[0]+R[4]+R[8];
   if(trace>0){s=2*Math.sqrt(trace+1);w=.25*s;x=(R[7]-R[5])/s;y=(R[2]-R[6])/s;z=(R[3]-R[1])/s;}
   else if(R[0]>R[4]&&R[0]>R[8]){s=2*Math.sqrt(1+R[0]-R[4]-R[8]);w=(R[7]-R[5])/s;x=.25*s;y=(R[1]+R[3])/s;z=(R[2]+R[6])/s;}
   else if(R[4]>R[8]){s=2*Math.sqrt(1+R[4]-R[0]-R[8]);w=(R[2]-R[6])/s;x=(R[1]+R[3])/s;y=.25*s;z=(R[5]+R[7])/s;}
   else{s=2*Math.sqrt(1+R[8]-R[0]-R[4]);w=(R[3]-R[1])/s;x=(R[2]+R[6])/s;y=(R[5]+R[7])/s;z=.25*s;}
   const q=[w,x,y,z];return mul(q,1/norm(q));
 }
 function fromQuat(q){const [w,x,y,z]=mul(q,1/norm(q));return [1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w),2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w),2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y)];}
 const angle=R=>2*Math.acos(clamp(Math.abs(quat(R)[0]),0,1));
 const residual=(a,b)=>Math.hypot(norm(sub(a.t,b.t)),.5*angle(mm(tr(a.R),b.R)));
 const robust=r=>r<=.15?.5*r*r:.15*(r-.075);
 function cost(poses,edges){return edges.reduce((s,e)=>s+e.weight*robust(residual(relative(poses[e.i],poses[e.j]),e.measurement)),0);}
 function optimize(poses,edges,{iterations=240}={}){
   if(!Array.isArray(poses)||poses.length<2||poses.length>80||!poses.every(validPose)||!Array.isArray(edges)||edges.length>240||!Number.isInteger(iterations)||iterations<1||iterations>400)throw Error("Invalid pose-graph budget or pose.");
   const adjacency=poses.map(()=>[]),pairs=new Set();
   for(const e of edges){if(!e||!Number.isInteger(e.i)||!Number.isInteger(e.j)||e.i<0||e.j<=e.i||e.j>=poses.length||!validPose(e.measurement)||!Number.isFinite(e.weight)||e.weight<.1||e.weight>20||!["odometry","loop"].includes(e.kind)||pairs.has(e.i+":"+e.j))throw Error("Invalid graph edge.");pairs.add(e.i+":"+e.j);adjacency[e.i].push({node:e.j,measurement:inverse(e.measurement),weight:e.weight});adjacency[e.j].push({node:e.i,measurement:e.measurement,weight:e.weight});}
   const visited=new Set([0]),queue=[0];while(queue.length){for(const a of adjacency[queue.shift()])if(!visited.has(a.node)){visited.add(a.node);queue.push(a.node);}}if(visited.size!==poses.length)throw Error("Pose graph must connect every node to the anchor.");
   const original=poses.map(p=>({R:p.R.slice(),t:p.t.slice()})),before=cost(original,edges);let current=original,best=before,count=0;
   // Anchored robust block-coordinate relaxation of relative SE(3) factors.
   // Every update uses neighboring constraints; line search admits only a global cost decrease.
   for(let k=0;k<iterations;k++){
     const proposals=current.map((p,i)=>{
       if(i===0)return p;let q=quat(p.R),sumQ=[0,0,0,0],sumT=[0,0,0],weight=0;
       for(const a of adjacency[i]){const goal=compose(current[a.node],a.measurement),err=residual(p,goal),w=a.weight*Math.min(1,.15/Math.max(1e-9,err));let g=quat(goal.R);if(dot(g,q)<0)g=mul(g,-1);sumQ=add(sumQ,mul(g,w));sumT=add(sumT,mul(goal.t,w));weight+=w;}
       return {R:fromQuat(sumQ),t:mul(sumT,1/weight)};
     });
     let accepted=false;
     for(const alpha of [.8,.4,.2,.1,.05]){
       const trial=current.map((p,i)=>{if(i===0)return p;const q=quat(p.R);let q2=quat(proposals[i].R);if(dot(q,q2)<0)q2=mul(q2,-1);return{R:fromQuat(add(mul(q,1-alpha),mul(q2,alpha))),t:add(mul(p.t,1-alpha),mul(proposals[i].t,alpha))};});
       const value=cost(trial,edges);if(value<best-1e-12){const improvement=best-value;current=trial;best=value;count++;accepted=true;if(improvement<1e-10)return {poses:current,before,after:best,iterations:count};break;}
     }
     if(!accepted)break;
   }
   return {poses:current,before,after:best,iterations:count};
 }
 function evaluateLoop(sequence,history,voxel=.08){
   if(!sequence||!Array.isArray(sequence.frames)||!Array.isArray(history)||history.length!==sequence.frames.length||history.length<9||history.length>80||!Number.isFinite(voxel)||voxel<.03||voxel>.5)throw Error("Loop review needs a completed 9–80-frame replay.");
   const accepted=history.map((r,i)=>({...r,index:i})).filter(r=>r.accepted);
   if(accepted.length<9)throw Error("Too few accepted poses.");
   const poses=accepted.map(r=>({R:r.rotation,t:r.position}));if(!poses.every(validPose))throw Error("Invalid recorded pose.");
   const rows=accepted.map(r=>checkedFrame(sequence.frames[r.index],sequence.mode).rows);
   const candidates=[];for(let i=0;i<poses.length;i++)for(let j=i+8;j<poses.length;j++){const d=norm(sub(poses[i].t,poses[j].t));if(d<.8)candidates.push({i,j,d});}
   candidates.sort((a,b)=>a.d-b.d||b.j-b.i-(a.j-a.i));const loops=[];
   for(const {i,j} of candidates.slice(0,16)){
     if(loops.some(l=>Math.abs(l.i-i)<3&&Math.abs(l.j-j)<3))continue;
     const init=relative(poses[i],poses[j]),rev=inverse(init);
     const forward=align(rows[j],rows[i],init.R,init.t,.3),backward=align(rows[i],rows[j],rev.R,rev.t,.3);
     if(!forward.accepted||!backward.accepted||Math.min(forward.ratio,backward.ratio)<.75||Math.max(forward.rmse,backward.rmse)>.065)continue;
     const a={R:forward.R,t:forward.t},b={R:backward.R,t:backward.t},cycle=compose(a,b);
     if(norm(cycle.t)>.035||angle(cycle.R)>.045||residual(a,init)>.35)continue;
     loops.push({i,j,sourceFrames:[accepted[i].index,accepted[j].index],kind:"loop",measurement:a,weight:4,forwardOverlap:forward.ratio,reverseOverlap:backward.ratio,forwardRmse:forward.rmse,reverseRmse:backward.rmse,cycleMeters:norm(cycle.t),cycleRadians:angle(cycle.R)});
     if(loops.length>=3)break;
   }
   return {poses,rows,sourceFrames:accepted.map(r=>r.index),loops,voxel};
 }
 function rebuild(review,selected){
   if(!review||!Array.isArray(selected)||!selected.length||new Set(selected).size!==selected.length||selected.some(i=>!Number.isInteger(i)||i<0||i>=review.loops.length))throw Error("Choose reviewed loop constraints.");
   const odometry=review.poses.slice(1).map((p,i)=>({i,j:i+1,kind:"odometry",weight:1,measurement:relative(review.poses[i],p)}));
   const edges=[...odometry,...selected.map(i=>review.loops[i])],solved=optimize(review.poses,edges);
   if(solved.after>solved.before+1e-12)throw Error("Graph cost increased.");
   const maxCorrection=Math.max(...solved.poses.map((p,i)=>residual(p,review.poses[i])));
   if(maxCorrection>.6)throw Error("Global correction exceeds review bound.");
   const cells=new Map();for(let i=0;i<solved.poses.length;i++){const p=solved.poses[i];for(const row of review.rows[i]){const xyz=add(mv(p.R,row.xyz),p.t),key=xyz.map(v=>Math.floor(v/review.voxel)).join(",");if(!cells.has(key)){if(cells.size>=30000)throw Error("Corrected preview exceeds map capacity.");cells.set(key,{xyz,rgb:row.rgb});}}}
   return {points:[...cells.values()],receipt:{schema:"brainsnn.pose-graph-review.v1",poseGraphOptimized:solved.after<solved.before-1e-12,iterations:solved.iterations,costBefore:solved.before,costAfter:solved.after,maxCorrection,sourceFrames:review.sourceFrames,selectedLoops:selected.map(i=>review.loops[i]),poses:solved.poses,metricVerified:false,physicalValidated:false,visualOnly:true}};
 }
 return {optimize,evaluateLoop,rebuild,relative,compose,cost};
}
export const {optimize,evaluateLoop,rebuild,relative,compose,cost}=graphCore(align,checkedFrame);
