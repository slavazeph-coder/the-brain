#!/usr/bin/env node
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {normalizeCapture,analyzeFrame,driftCheck} from '../../brainsnn-r3f-app/public/world/touch-core.mjs';
import {makeBundle,verifyBundle} from '../../brainsnn-r3f-app/public/world/touch-evidence.mjs';
const c=normalizeCapture(JSON.parse(readFileSync(process.argv[2],'utf8')));
assert.equal(c.origin,'simulated');assert.equal(c.sourceKind,'mujoco');assert.equal(c.frames.length,100);assert.equal(c.profile.taxels.length,2);
const d=driftCheck(c.profile,c.unloaded),rows=c.frames.map(f=>analyzeFrame(c.profile,f,d));
assert.ok(rows.some(r=>r.contacts.length===0),'Expected an unloaded observation');
for(const taxel of c.profile.taxels)assert.ok(rows.some(r=>r.readings.some(x=>x.id===taxel.id&&x.active)),'Expected physical-engine contact on '+taxel.id);
const index=rows.findIndex(r=>r.contacts.length===2&&r.unknown===0);assert.ok(index>=0,'Expected a simultaneous two-pad contact');
assert.equal(verifyBundle(makeBundle(c,index)).review.observation.contacts.length,2);
console.log(JSON.stringify({schema:'brainsnn-touch-native-smoke/v1',origin:'simulated',frames:c.frames.length,twoPadFrames:rows.filter(r=>r.contacts.length===2).length,qualification:'Native authored MuJoCo simulation only; not hardware accuracy.'}));
