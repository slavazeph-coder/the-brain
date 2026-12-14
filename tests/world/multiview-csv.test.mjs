import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, writeFile, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {convertMeasurements} from '../../scripts/world-demo/multiview-csv.mjs';
import {authoredRecovery, verifyRecovery, recoverMultiview} from '../../brainsnn-r3f-app/public/world/multiview-recovery.mjs';

const hash = x => createHash('sha256').update(x).digest('hex');
const bytes = x => Buffer.from(JSON.stringify(x));
const {frames,...rig} = await authoredRecovery();
const header = 'view,group,clock,name,"x,pixel",y,quality,"comment""text"';
const rows = frames.flatMap((f,i)=>f.points.flatMap(p=>p.observations.map(o=>[
  o.cameraId,i,o.videoTimeS*1000,p.id,...o.pixel,.92,'"ignored, note"'].join(','))));
const csv = [header,...rows].join('\r\n')+'\r\n';
const config = {
  schema:'brainsnn.multiview-csv.v1',rig,csvSha256:hash(csv),timeUnit:'ms',minConfidence:.6,sigmaPx:1,
  referenceCameraIds:['cam-a','cam-b'],holdoutCameraId:'cam-d',ignoreColumns:['comment"text'],
  columns:{cameraId:'view',groupId:'group',videoTime:'clock',pointId:'name',pixelX:'x,pixel',pixelY:'y',confidence:'quality'},
};
function parse(text, options={}) {
  return convertMeasurements(bytes({...config,csvSha256:hash(text),...options}),Buffer.from(text));
}

test('convert and replay the authored four-camera CSV through the CLI, including unknown initial pose', async t=>{
  const dir = await mkdtemp(join(tmpdir(),'brainsnn-csv-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const cfg=structuredClone(config);
  cfg.rig.cameras[2].centreM=cfg.rig.cameras[2].cameraToWorldRotation=null;
  await writeFile(join(dir,'input.csv'),csv);
  await writeFile(join(dir,'mapping.json'),bytes(cfg));
  const cli=fileURLToPath(new URL('../../scripts/world-demo/multiview-csv.mjs',import.meta.url));
  const run=()=>execFileSync(process.execPath,[cli,'mapping.json','input.csv','result'],{cwd:dir,stdio:'pipe'});
  assert.match(run().toString(),/Converted 1121 observations/);
  const output = name=>readFile(join(dir,'result',name+'.json'),'utf8');
  const source=await output('evidence'), report=JSON.parse(await output('report')), receipt=JSON.parse(await output('receipt'));
  assert.deepEqual(await verifyRecovery(source,report),report);
  assert.equal(report.recovery.corrections,2);
  assert.equal(report.recovery.initializations,1);
  assert.equal(report.metrics.holdoutWithinGate,288);
  assert.equal(receipt.imageBytesVerified,false);
  assert.equal(receipt.reportSha256,report.reportSha256);
  assert.equal(receipt.evidenceSha256,hash(source));
  assert.equal(report.measurementSource.basis,'csv-observation-group');
  assert.equal(report.measurementSource.csvSha256,hash(csv));
  assert.equal(report.measurementSource.mappingSha256,hash(bytes(cfg)));
  assert.deepEqual(report.measurementSource,receipt.measurementSource);
  const obs=JSON.parse(source).frames[0].points[0].observations[0];
  assert.equal(obs.frameSha256,receipt.samples[0].observationGroupSha256);
  assert.notEqual(obs.frameSha256,frames[0].points[0].observations[0].frameSha256);
  assert.throws(run,/EEXIST/);
  const altered=JSON.parse(source);
  altered.measurementSource.basis='image';
  await assert.rejects(recoverMultiview(JSON.stringify(altered),cfg.referenceCameraIds),/measurement source/);
});

test('low scores get counted and filtered, explicit master clock and an absent witness remain distinct',async()=>{
  const records=rows.slice(0,72).filter(row=>!row.startsWith('cam-d,')).map(row=>row+',0');
  records[0]=records[0].replace(',0.92,',',0.2,');
  const fields={...config.columns,masterTime:'master'};
  const withoutHeld=structuredClone(rig);withoutHeld.cameras.pop();
  const result=await parse([header+',master',...records].join('\n'),
    {columns:fields,rig:withoutHeld,holdoutCameraId:undefined});
  assert.equal(result.receipt.droppedByConfidence,1);
  assert.equal(result.receipt.retained,53);
  assert.equal(result.report.metrics.holdoutViewCount,0);
  assert.equal(JSON.parse(result.sourceText).frames[0].points.find(p=>p.id==='target-00').observations.length,2);
});

test('invalid units, authorization, clocks, uncertainty, role overlap and unpinned input fail closed',async()=>{
  const text=[header,...rows.slice(0,72)].join('\n');
  for (const bad of [
    {timeUnit:'frames'},{sigmaPx:0},{minConfidence:-1},{csvSha256:'0'.repeat(64)},
    {referenceCameraIds:['cam-a','cam-a']},{holdoutCameraId:'cam-b'},
    {ignoreColumns:[]},{columns:{...config.columns,pixelX:'y'}},{unknown:true},
    {rig:{...rig,authorization:{...rig.authorization,authorizedRecording:false}}},
  ]) await assert.rejects(parse(text,bad));
  await assert.rejects(convertMeasurements(new Uint8Array(128*1024+1),Buffer.from(csv)),/budget/);
  await assert.rejects(convertMeasurements(bytes(config),new Uint8Array(8*1024*1024+1)),/budget/);
});

test('reject malformed measurements before confidence filtering and enforce group binding',async()=>{
  const text=[header,...rows.slice(0,72)].join('\n');
  for(const bad of [
    text+'\n'+rows[0],text+'\n'+rows[0].replace('cam-a,0,','cam-a,2,'),
    text.replace('cam-a,0,0,','cam-a,0,1,'),text.replace('cam-a,','unknown,'),
    text.replace('0.92,','NaN,'),text.replace('0.92,','1.1,'),
    text.replace(/target-00,[^,]+,[^,]+,0\.92,/,'target-00,9000,0,.01,'),
    text.replaceAll('cam-c,0,40,','cam-c,0,250,'),
    text.replace('view,','group,'), text+'\n\n', text+'\n"broken',text+'\nview',
  ]) await assert.rejects(parse(bad));
});
