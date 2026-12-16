import test from 'node:test';
import assert from 'node:assert/strict';
import {readiness,estimate} from '../../brainsnn-r3f-app/scripts/grace-activation.mjs';
test('configuration never establishes live access or leaks key',()=>{
 const r=readiness({GEMINI_API_KEY:'synthetic-secret-not-real'});
 assert.equal(r.liveQualified,false);
 assert.ok(r.models.every(m=>m.availability==='unverified'));
 assert.ok(!JSON.stringify(r).includes('synthetic-secret-not-real'));
});
test('planning accounts for each permitted attempt and cache ceiling',()=>{
 const r=estimate({inputTokens:1000,outputTokens:1000,modelIds:['gemini-4-neon','gpt-6.3-astra'],attempts:3,runs:2});
 assert.deepEqual(r.rows.map(x=>x.costMicrousd),[18000,60000,60000]);
 assert.equal(r.totalMicrousd,276000);
});
test('invalid quantities and unreviewed models fail closed',()=>{
 const plan={inputTokens:1000,outputTokens:1000,modelIds:['gemini-4-neon'],attempts:1};
 for(const patch of [{attempts:4},{inputTokens:-1},{runs:Infinity},{modelIds:['unknown']},{modelIds:[]}]) assert.throws(()=>estimate({...plan,...patch}));
});
