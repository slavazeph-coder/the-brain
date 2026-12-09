/** Operator-only CLI for the same local graph/query implementation used in the browser. */
import {readFile,stat} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {buildGraph,answer,verifyAnswer,compileQuestion,querySchema,MAX_BYTES} from '../../brainsnn-r3f-app/public/world/spatial-knowledge-multisource.mjs';

const {values:v}=parseArgs({options:{toronto:{type:'boolean'},world:{type:'string'},schema:{type:'boolean'},graph:{type:'boolean'},query:{type:'string'},question:{type:'string'},kind:{type:'string'},verify:{type:'string'}},strict:true});
async function read(path){const info=await stat(path);if(!info.isFile()||info.size>MAX_BYTES)throw Error('Input must be a bounded regular file.');const b=await readFile(path);if(b.length>MAX_BYTES)throw Error('Input exceeds budget.');return b;}
const base=new URL('../../brainsnn-r3f-app/public/world/street/assets/reference/',import.meta.url);
async function main(){
  if(v.schema){console.log(JSON.stringify(querySchema(),null,2));return;}
  const inputs=[];
  if(v.toronto)inputs.push({format:'toronto-massing',bytes:await read(new URL('municipal-massing-2025.geojson',base)),provenanceBytes:await read(new URL('municipal-source-provenance.json',base))});
  if(v.world)inputs.push({format:'world-map',bytes:await read(v.world)});
  const graph=await buildGraph(inputs);
  if([v.graph,v.query,v.question,v.verify].filter(Boolean).length!==1)throw Error('Choose exactly one of --graph, --query FILE, --question TEXT, --verify FILE.');
  let output;
  if(v.graph)output=graph;
  else if(v.verify)output=await verifyAnswer(inputs,JSON.parse((await read(v.verify)).toString('utf8')));
  else if(v.query)output=await answer(graph,JSON.parse((await read(v.query)).toString('utf8')));
  else{
    if(graph.sources.length!==1)throw Error('Use one source for a question or specify the exact scope in typed JSON.');
    const src=graph.sources[0],kind=v.kind??querySchema().kindsByFormat[src.format][0];
    output=await answer(graph,compileQuestion(src.id,kind,v.question));
  }
  console.log(JSON.stringify(output,null,2));
}
main().catch(e=>{console.error('Spatial query refused: '+e.message);process.exitCode=1;});
