import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {verifyRecord} from '../../brainsnn-r3f-app/public/world/embodied-evidence.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const source=JSON.parse(await readFile(new URL('../../brainsnn-r3f-app/public/world/examples/embodied/mujoco-study.json',import.meta.url),'utf8'));

// This authored import fixture borrows a trace solely to exercise source-hash
// verification. It is not evidence that the trace came from this bundle.
function episode(bundle,hash){
  const result=structuredClone(source.episodes[0]);
  delete result.runtime.modelXml;
  Object.assign(result.runtime,{engine:'sorosimpp',modelBundle:bundle,modelSha256:hash,modelFormat:'hurdf-world-bundle/v1'});
  return result;
}
function pythonHashes(bundles){
  const script=`import json,sys
from robotics.embodied.contracts import content_hash
print(json.dumps([content_hash(bundle) for bundle in json.load(sys.stdin)]))`;
  const run=spawnSync(process.env.BRAINSNN_TEST_PYTHON??'python3',['-c',script],{cwd:root,input:JSON.stringify(bundles),encoding:'utf8',timeout:10000});
  assert.equal(run.status,0,run.stderr||String(run.error));
  return JSON.parse(run.stdout);
}

test('browser bundle digest matches Python canonical bytes including Unicode, escapes and key order',async()=>{
  const bundles=[
    {'before.world':'<world friction="0.8"/>\n','grasp.urdf':'<robot name="authored"/>','after.world':'<world friction="0.35"/>\n'},
    {'\ue000.world':'private use key','🧠.world':'astral key','é.urdf':'<robot name="α 🧠"/>\n\t\u007f\u0080\u2028\\"/','0':'numeric key text'},
  ];
  const hashes=pythonHashes(bundles);
  for(let i=0;i<bundles.length;i++){
    const e=episode(bundles[i],hashes[i]);
    await assert.doesNotReject(()=>verifyRecord(e));
    const reordered=Object.fromEntries(Object.entries(bundles[i]).reverse());
    await assert.doesNotReject(()=>verifyRecord(episode(reordered,hashes[i])));
  }
});

test('altered or omitted bundle source cannot retain an old model hash',async()=>{
  const bundle={'before.world':'<world/>','grasp.urdf':'<robot/>'},[hash]=pythonHashes([bundle]);
  const altered=episode({...bundle,'grasp.urdf':'<changed robot/>'},hash);
  await assert.rejects(()=>verifyRecord(altered),/hash differs from its retained bundle/);
  const missing=episode({'before.world':'<world/>'},hash);
  await assert.rejects(()=>verifyRecord(missing),/hash differs from its retained bundle/);
  await assert.rejects(()=>verifyRecord(episode(null,hash)),/Model bundle must map/);
  await assert.rejects(()=>verifyRecord(episode({'grasp.urdf':3},hash)),/Model bundle must map/);
});

test('present empty or non-text XML cannot bypass its retained source digest',async()=>{
  const e=structuredClone(source.episodes[0]);
  e.runtime.modelXml='';
  await assert.rejects(()=>verifyRecord(e),/hash differs from its retained source/);
  e.runtime.modelXml=null;
  await assert.rejects(()=>verifyRecord(e),/Retained physics source must be text/);
});
