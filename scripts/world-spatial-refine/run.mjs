import {readFileSync,writeFileSync,statSync} from 'node:fs';
import {demo,solve} from '../../brainsnn-r3f-app/public/world/spatial-refine-core.mjs';
import {createReview} from '../../brainsnn-r3f-app/public/world/spatial-refine-evidence.mjs';
const [source,out,passes='160']=process.argv.slice(2);
if(!source||!out)throw Error('Usage: node scripts/world-spatial-refine/run.mjs GRAPH.json|--authored OUTPUT.json [passes]');
if(source!=='--authored'&&statSync(source).size>8*1024*1024)throw Error('Source exceeds 8 MiB.');
const graph=source==='--authored'?demo():JSON.parse(readFileSync(source,'utf8'));
const bundle=createReview(graph,{maxPasses:Number(passes)});
writeFileSync(out,JSON.stringify(bundle,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({disposition:bundle.report.disposition,initial:bundle.report.initial,refined:bundle.report.refined,passes:bundle.report.history.length-1}));
