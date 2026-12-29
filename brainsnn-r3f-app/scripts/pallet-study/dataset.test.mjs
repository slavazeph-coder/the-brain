import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {clipKey} from '../../public/pallet-study/labels.mjs';
import {dataset} from '../../public/pallet-study/dataset.mjs';
import {replayScenario,actionTruth} from '../../public/pallet-study/scenarios.mjs';
import {defaults,profiles} from '../../public/pallet-study/engine.mjs';

const cli = fileURLToPath(new URL('./make-dataset.mjs',import.meta.url));
const renderer = fileURLToPath(new URL('./blender_pallet.py',import.meta.url));
const read = path => JSON.parse(readFileSync(path,'utf8'));
const temp = t => {
  const base = mkdtempSync(join(tmpdir(),'pallet-dataset-'));
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  return base;
};

test('dataset selects a complete synthetic move, preserves the service interruption and omits private data', () => {
  const trial = replayScenario(defaults,profiles,42,2);
  const row = trial.rows.find(r=>r.profile.id==='visionnav' && r.size===1);
  const d = dataset(trial,row);
  assert.equal(d.source,'simulation');
  assert.equal(d.simulationOnly,true);
  assert.equal(d.move,9);
  assert.ok(d.actions.some(a=>a.cause==='drop-recovery'));
  assert.deepEqual(d.knots[0],[0,0,0]);
  assert.deepEqual(d.knots.at(-1),[d.durationSec,0,0]);
  assert.equal(d.shiftStartSec,actionTruth(row,d.truck,d.move)[0].startSec);
  assert.equal(d.actions[0].startSec,0);
  assert.equal(d.actions.at(-1).endSec,d.durationSec);
  assert.doesNotMatch(JSON.stringify(d),/approved|evidence|priceUsd|laborUsd|manualSec|https:|filename|blob:/);
  const excluded = replayScenario({...defaults,loadKg:3500},profiles,42,2);
  assert.throws(()=>dataset(excluded,excluded.rows[0]),/eligible/);
  assert.throws(()=>dataset(trial,{...row}),/eligible/);
  const partial = replayScenario({...defaults,shiftHours:1,downtimePct:99},profiles,42,1);
  assert.throws(()=>dataset(partial,partial.rows[0]),/return/);
});

test('offline manifests and browser exports are identical and a previous run is never overwritten', t => {
  const target = join(temp(t),'trials');
  const run = count => execFileSync(process.execPath,
    [cli,'--out',target,'--seed','0','--count',count,'--model','agilox','--size','2'],{stdio:'pipe'});
  assert.throws(()=>run('1001'));
  run('3');
  assert.deepEqual(readdirSync(target).sort(),['move-0000.json','move-0001.json','move-0002.json']);
  assert.throws(()=>run('3'));
  for (let i=0;i<3;i++) {
    const trial = replayScenario(defaults,profiles,0,i);
    const row = trial.rows.find(r=>r.profile.id==='agilox' && r.size===2);
    assert.deepEqual(read(join(target,`move-000${i}.json`)),dataset(trial,row));
  }
});

test('Blender renders a decodable clip with action, pallet and truck labels for every frame',
  {skip:process.env.BLENDER_DATASET!=='1'}, async t => {
    const base = temp(t), source = join(base,'test.json'), target = join(base,'output');
    const trial = replayScenario(defaults,profiles,0,0);
    const row = trial.rows.find(r=>r.profile.id==='visionnav' && r.size===1);
    const manifest = dataset(trial,row);
    const render = () => execFileSync('blender',['-b','--factory-startup','--python-exit-code','1','-t','3',
      '-P',renderer,'--',source,'--out',target,'--preview','--frames','24','--fps','6'],
      {stdio:'pipe',timeout:120000,maxBuffer:8*1024*1024});
    writeFileSync(source,JSON.stringify({...manifest,source:'local-video'}));
    assert.throws(render);
    writeFileSync(source,JSON.stringify(manifest));
    render();
    assert.throws(render);
    const clip = join(target,'move.mp4');
    const info = JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',clip])).streams[0];
    assert.equal(info.codec_name,'h264');
    assert.equal(await clipKey(new File([readFileSync(clip)],'renamed.mp4')),'synthetic');
    assert.equal(Number(info.nb_frames),24);
    execFileSync('ffmpeg',['-v','error','-xerror','-i',clip,'-f','null','-']);
    const labels = read(join(target,'labels.json'));
    assert.deepEqual(labels.manifest,manifest);
    assert.equal(labels.frames.length,24);
    assert.equal(labels.fps,6);
    assert.equal(new Set(labels.frames.map(f=>f.action)).size,manifest.actions.length);
    for (const [i,f] of labels.frames.entries()) {
      const a = manifest.actions[f.action];
      assert.equal(f.label,a.label);
      assert.equal(f.frame,i);
      assert.equal(f.timeSec,i/6);
      assert.ok(f.sourceSec>=a.startSec && f.sourceSec<a.endSec);
      for (const [x,y,w,h] of [f.palletBox,f.truckBox]) {
        assert.ok(x>=0 && y>=0 && w>0 && h>0 && x+w<=1.00001 && y+h<=1.00001);
      }
    }
    const first = labels.frames[0], last = labels.frames.at(-1);
    assert.ok(last.palletBox[0] > first.palletBox[0]+.4);
    assert.ok(last.truckBox[0] < last.palletBox[0]-.3);
  });
