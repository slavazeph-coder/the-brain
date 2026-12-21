import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const cli=fileURLToPath(new URL('../../scripts/phone-span-check.mjs',import.meta.url));
const source='arkit-plane';
function capture(first,second,start=1) {
  const sample=(x,cameraX,time)=>({point:[x,0,-1.5],camera:[cameraX,0,0],time,tracking:'normal',depthResidualM:null});
  return {schema:'brainsnn.phone-span.v1',source,sessionId:'639d4376-4fae-4ae9-82d4-e09cb9d932a0',units:'m',metricVerified:false,
    passes:[{a:sample(0,0,start),b:sample(first,0,start+1)},{a:sample(0,.5,start+3),b:sample(second,.5,start+4)}]};
}

function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'phone-check-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const write=(name,data)=>writeFileSync(join(dir,name),JSON.stringify(data));
  const run=rows=>{
    write('attempts.json',rows);
    return spawnSync(process.execPath,[cli,join(dir,'attempts.json')],{encoding:'utf8'});
  };
  return {write,run};
}

test('reports signed bias and absolute errors on matched attempts only, preserving rescans by source',t=>{
  const {write,run}=setup(t);
  write('a.json',capture(1,1.008));
  write('b.json',capture(1.02,1.012,10));
  write('moved.json',capture(1,1.1,20));
  const result=run([{source,referenceM:1.005,capture:'a.json'},{source,referenceM:1.007,capture:'b.json'},
    {source,referenceM:1,capture:'moved.json'},{source,referenceM:1,capture:null},
    {source:'webxr-plane',referenceM:2,capture:null}]);
  assert.equal(result.status,0,result.stderr);
  const report=JSON.parse(result.stdout),[phone,xr]=report.groups;
  assert.equal(report.metricVerified,false);
  assert.deepEqual([phone.source,phone.attempted,phone.accepted,phone.rescans,phone.noCapture], [source,4,2,2,1]);
  assert.equal(phone.rejected[0].attempt,3);
  assert.deepEqual(phone.passOne,{biasMm:4,maeMm:9,p95AbsoluteMm:13});
  assert.deepEqual(phone.twoPassMean,{biasMm:4,maeMm:5,p95AbsoluteMm:9});
  assert.deepEqual([xr.source,xr.accepted,xr.rescans,xr.passOne,xr.twoPassMean], ['webxr-plane',0,1,null,null]);
});

test('nearest-rank p95 is distinct from the worst observed error',t=>{
  const {write,run}=setup(t);
  const rows=Array.from({length:20},(_,i)=>{
    const file=`attempt-${i}.json`;
    write(file,capture(1,1,1+i*6));
    return {source,referenceM:1+(i+1)/1000,capture:file};
  });
  const result=run(rows);
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).groups[0].twoPassMean,{biasMm:-10.5,maeMm:10.5,p95AbsoluteMm:19});
});

test('mistyped references, mismatched sources, missing files and duplicates fail the analysis',t=>{
  const {write,run}=setup(t);
  const row={source,referenceM:1,capture:'a.json'};
  write('a.json',capture(1,1));
  for(const [rows,problem] of [[[{...row,referenceM:'1'}],/referenceM/],[[{...row,source:'webxr-plane'}],/source/],
    [[{...row,capture:'missing.json'}],/missing.json/],[[row,row],/duplicate/]]) {
    const result=run(rows);
    assert.equal(result.status,1);
    assert.match(result.stderr,problem);
    assert.equal(result.stdout,'');
  }
});
