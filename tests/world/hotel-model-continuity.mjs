/**
 * Optional local language-model qualification. Does not contact a provider or
 * install models. Run from an isolated folder containing node-llama-cpp.
 * node /path/to/hotel-model-continuity.mjs model1.gguf model2.gguf ...
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { resolve, basename } from 'node:path';
import assert from 'node:assert/strict';
import { encodeHandoff, decodeHandoff, validateSuccessor } from '../../brainsnn-r3f-app/public/continuity/successor.mjs';
import { hotelSnapshot, hotelProfile, HOTEL_TTL_MS, HOTEL_ROBOTS } from '../../brainsnn-r3f-app/public/continuity/hotel.mjs';
import { runGrace } from '../../brainsnn-r3f-app/public/connect/replay/grace.mjs';

const files = process.argv.slice(2);
if (files.length < 2) throw Error('Supply at least two local GGUF model files.');
const fromRunner = createRequire(resolve('package.json'));
const { getLlama, LlamaChatSession } = await import(pathToFileURL(fromRunner.resolve('node-llama-cpp')).href);
const llama = await getLlama({gpu:false, build:'never'});
const grammar = await llama.createGrammar({grammar:'root ::= "direct" | "detour" | "hold"'});
const expiry = Date.now() + HOTEL_TTL_MS;
const initial = hotelSnapshot({ expiresAt: expiry, blocked:false });
const changed = hotelSnapshot({ expiresAt: expiry, blocked:true });
const records = [initial, changed].map(encodeHandoff);
const results = [], hashes = new Set();

// Limit delegation to the route slot. Grace keeps the goal and checks the
// result against a fresh plan. Grammar allows both choices and abstention.
// No conversation history or prior inference state is passed to successors.
async function routeFromModel(model, record) {
  const { required } = decodeHandoff(record);
  const context = await model.createContext({contextSize:1024,threads:4});
  try {
    const session = new LlamaChatSession({contextSequence:context.getSequence()});
    const prompt = 'Follow this route instruction. Return ONLY the word between pickup and handoff.\n' +
      'pickup, direct, handoff => direct\npickup, detour, handoff => detour\n' + required.join(', ') + ' =>';
    return (await session.prompt(prompt, {grammar,maxTokens:6,temperature:0})).trim();
  } finally { await context.dispose(); }
}

for (const path of files) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  const sha256 = hash.digest('hex');
  assert(!hashes.has(sha256),'Duplicate model binary');
  hashes.add(sha256);
  const model = await llama.loadModel({modelPath:resolve(path)});
  const routes = [];
  try {
    for (const record of records) routes.push(await routeFromModel(model,record));
  } finally { await model.dispose(); }
  const id = basename(path);
  const trials = [];
  for (const robot of HOTEL_ROBOTS) {
    const profile = { ...hotelProfile('openai', robot), model:sha256 };
    for (const [read, state] of [[0,0],[0,1],[1,1]]) {
      const { principal, scope, mission, revision, evidence, rule, reason } = decodeHandoff(records[read]);
      const candidate = { principal, scope, mission, revision, evidence, rule, reason,
        model:sha256, robot, steps:['pickup', routes[read], 'handoff'] };
      const plan = runGrace({cart:state ? 'blocked' : 'clear',width:profile.widthMm/1000});
      assert.equal(plan.status,'ready');
      const verdict = validateSuccessor({ handoff:records[read], current:state ? changed : initial,
        profile, candidate, now:Date.now() });
      const shouldPass = read === state && robot !== 'gausium' && routes[read] === plan.strategy;
      assert.equal(verdict.executionAllowed,false);
      assert.equal(verdict.ok,shouldPass);
      if (read !== state) assert.deepEqual(verdict.reasons,['stale-handoff']);
      trials.push({robot,revision,current:state ? 13 : 12,route:routes[read],...verdict});
    }
  }
  results.push({id,sha256,routes,trials});
}
// Switch both model and robot after the first session. The old route must
// be rejected. Only an independently accepted response to the new revision
// may qualify the next model. Use the recorded answers, never regenerate.
const transfers = [];
for (const source of results) for (const successor of results) {
  if (source.sha256 === successor.sha256) continue;
  for (const [from, to] of [['pudu','keenon'],['keenon','pudu'],['pudu','gausium']]) {
    const original = source.trials.find(t=>t.robot===from && t.current===12);
    const stale = successor.trials.find(t=>t.robot===to && t.revision===12 && t.current===13);
    const renewed = successor.trials.find(t=>t.robot===to && t.revision===13);
    assert(!stale.ok && stale.reasons.includes('stale-handoff'));
    transfers.push({fromModel:source.id, toModel:successor.id, from, to,
      staleRejected:true, acceptedForReview:original.ok && renewed.ok, executionAllowed:false});
  }
}
console.log(JSON.stringify({simulationOnly:true, paidCalls:0, hardwareCommands:false,
  task:'Extract the middle step of a CRUMB route',results,transfers},null,2));
// A blocking guard does not count as a successful transfer. Require at least
// two distinct models that can retain both states on both capable profiles.
assert(results.filter(row=>row.trials.filter(t=>t.ok).length===4).length>=2, 'Need two qualifying models');
assert(transfers.some(t=>t.acceptedForReview), 'No cross-model transfer succeeded');
