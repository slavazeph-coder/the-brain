#!/usr/bin/env node
/* Reproduce the browser's authored study, keeping target truth out of input.json. */
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {makeAppearanceRepairExample} from '../../brainsnn-r3f-app/public/world/appearance-repair-example.mjs';
import {appearanceSha256} from '../../brainsnn-r3f-app/public/world/appearance-repair.mjs';

async function main(){
  if(process.argv.length!==4||process.argv[2]!=='--out')throw Error('Usage: example.mjs --out new-directory');
  const out=resolve(process.argv[3]),example=await makeAppearanceRepairExample();
  const input=JSON.parse(new TextDecoder().decode(example.inputBytes));
  const held={schema:'brainsnn.appearance-repair-holdout.v1',targetId:input.target.id,
    width:input.target.width,height:input.target.height,rgb:example.groundTruthRgb,
    inputSha256:await appearanceSha256(example.inputBytes),sourceSha256:input.source.sha256,
    referenceIds:input.views.map(view=>view.id).sort(),origin:'authored'};
  await mkdir(out,{recursive:false});
  await writeFile(join(out,example.sourceName),example.sourceBytes,{flag:'wx'});
  await writeFile(join(out,'input.json'),example.inputBytes,{flag:'wx'});
  await writeFile(join(out,'holdout.json'),JSON.stringify(held,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify({output:out,source:example.sourceName,inputSha256:held.inputSha256,origin:'authored'}));
}
main().catch(error=>{console.error('Appearance example refused: '+error.message);process.exitCode=2;});
