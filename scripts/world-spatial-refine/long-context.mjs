import {solve} from '../../brainsnn-r3f-app/public/world/spatial-refine-core.mjs';
import {writeFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
const count=Number(process.argv[2]??2048),output=process.argv[3];
if(!Number.isInteger(count)||count<32||count>2048||!output)throw Error('Usage: node scripts/world-spatial-refine/long-context.mjs 2048 OUTPUT.json');
const xyz=i=>[Math.cos(2*Math.PI*i/count)*10,Math.sin(2*Math.PI*i/count)*10,.2*Math.sin(4*Math.PI*i/count)];
const nodes=Array.from({length:count},(_,i)=>({id:'f'+i,sessionId:'session-'+Math.floor(i/256),sourceSha256:(i+1).toString(16).padStart(64,'0'),position:xyz(i).map((x,k)=>x+i/(count-1)*[.3,.2,.05][k]),quaternion:[0,0,0,1]}));
const edges=[],seen=new Set();
function edge(a,b,split){if(a===b)return;const key=[a,b].sort((x,y)=>x-y).join('/');if(seen.has(key))return;seen.add(key);edges.push({id:'e'+edges.length,referenceId:'r'+edges.length,split,from:'f'+a,to:'f'+b,translation:xyz(b).map((x,k)=>x-xyz(a)[k]),quaternion:[0,0,0,1],weight:1});}
for(let i=0;i<count;i++){edge(i,(i+1)%count,'fit');edge(i,(i+Math.floor(count/4))%count,'fit');edge(i,(i+Math.floor(count/8))%count,'fit');if(i%8===0)edge(i,(i+Math.floor(count/3))%count,'holdout');}
const g={schema:'brainsnn-spatial-constraint-graph/v1',origin:'authored',graphId:'long-context-'+count,anchorId:'f0',units:'relative',scaleReference:null,translationSigma:.08,rotationSigma:.08,nodes,edges};
const start=performance.now(),r=solve(g,{maxPasses:16}),elapsed=performance.now()-start;
if(r.nodeCount!==count||JSON.stringify(r.poses[0].position)!==JSON.stringify(nodes[0].position)||r.history.some((x,i)=>i&&x.fitObjective>r.history[i-1].fitObjective+1e-12)||r.metricVerified!==false)throw Error('Long-context contract failed');
const report={schema:'brainsnn-spatial-long-context-stress/v1',origin:'authored',nodes:count,fitEdges:r.fitEdges,holdoutEdges:r.holdoutEdges,elapsedMs:elapsed,peakRssBytes:process.memoryUsage.rss(),initial:r.initial,refined:r.refined,disposition:r.disposition,geometryRegenerated:false,qualification:'Synthetic pose graph capacity, not 2048 real images, SLAM or transformer inference.'};
writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(report));
