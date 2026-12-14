import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {
  loadFieldModel, reviewFieldModel, receiveFieldModel, sendFieldModel,
} from '../../brainsnn-r3f-app/public/world/field-ar-model.mjs';
import {coordinationExample} from '../../brainsnn-r3f-app/public/world/trade-coordination.mjs';
import {coordinationModelSha256} from '../../brainsnn-r3f-app/public/world/trade-coordination-export.mjs';
import {blankTradeContext} from '../../brainsnn-r3f-app/public/world/trade-design.mjs';

const file = value => new File([JSON.stringify(value)], 'model.json');
const saved = model => ({
  schema: 'brainsnn.trade-session.v1', model, modelSha256: coordinationModelSha256(model),
  journal: [{action: 'Checked model', at: '2026-12-14T12:00:00Z', model}], historyTruncated: false,
  // A copied review with forged results must never replace local geometry checks.
  report: {issues: [], codeCompliance: 'passed'}, codeCompliance: 'not-assessed',
});

test('AR ignores imported reports, rechecks the actual geometry and previews a detached reroute', async () => {
  const original = await coordinationExample();
  const model = await loadFieldModel(file(saved(original)));
  assert.deepEqual(model, await loadFieldModel(file(original)));
  const current = reviewFieldModel(model);
  assert.equal(current.proposal, null);
  assert.deepEqual(current.issues.map(i => [i.routeId, i.otherId]), [['duct-1','beam-1'], ['duct-1','water-1']]);
  const preview = reviewFieldModel(model, 'duct-1');
  assert.equal(preview.proposal.status, 'proposal');
  assert.deepEqual(preview.issues, []);
  assert.equal(preview.proposal.endpointsPreserved, true);
  assert.notDeepEqual(preview.model.routes[0].points, model.routes[0].points);
  assert.deepEqual(preview.model.source, original.source);
  assert.deepEqual(model, original);
  assert.throws(() => reviewFieldModel(model, 'power-1'), /Unlock/);
  assert.throws(() => reviewFieldModel(model, 'missing'), /Select a route/);
  model.routes[0].trade = 'drainage';
  assert.throws(() => reviewFieldModel(model, 'duct-1'), /continuous fall/);
});

test('a blocked endpoint keeps original geometry and conflicts', async () => {
  const input = await coordinationExample();
  input.routes[0].points[0] = [4.7, 2.5, 3];
  const result = reviewFieldModel(input, 'duct-1');
  assert.equal(result.proposal.status, 'unresolved');
  assert.deepEqual(result.model, input);
  assert.deepEqual(result.issues, reviewFieldModel(input).issues);
  assert.ok(result.issues.length);
});

test('saved reviews need a matching model, replay source and last snapshot', async () => {
  const input = saved(await coordinationExample());
  await assert.rejects(loadFieldModel(file({...input, modelSha256:'0'.repeat(64)})), /hash/);
  await assert.rejects(loadFieldModel(file({...input, journal:Array(33).fill(input.journal[0])})), /history/);
  const changed = structuredClone(input.model);
  changed.routes[0].width = .1;
  input.journal[0].model = changed;
  await assert.rejects(loadFieldModel(file(input)), /last replay step/);
  changed.source.revision++;
  await assert.rejects(loadFieldModel(file(input)), /same source/);
});

test('service designs are bound to the same revision as the overlay', async () => {
  const model = await coordinationExample();
  const design = {schema:'brainsnn.trade-design-state.v1', context:blankTradeContext(model),
    brief:'Check the beam', roles:[], receipts:[], historyTruncated:false};
  for (const schema of ['brainsnn.trade-session.v2','brainsnn.trade-design-package.v1']) {
    const source = {...saved(model), schema, design:structuredClone(design)};
    assert.deepEqual(await loadFieldModel(file(source)), model);
    source.design.context.sourceRevision++;
    await assert.rejects(loadFieldModel(file(source)), /different source/);
    delete source.design;
    await assert.rejects(loadFieldModel(file(source)), /service design/);
  }
});

test('compiled scene binds exact file bytes, refuses missing coverage and accepts bounded maps', async () => {
  const bytes = readFileSync(new URL('../../brainsnn-r3f-app/public/world/fixtures/asbuilt-current.scene.json', import.meta.url));
  const compiled = await loadFieldModel(new File([bytes], 'scene.json'));
  assert.equal(compiled.source.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.ok(compiled.obstacles.length);
  const scene = JSON.parse(bytes);
  delete scene.unknown;
  await assert.rejects(loadFieldModel(file(scene)), /coverage/);
  const world = {schema:'brainsnn.world.v1', name:'Room', width:4, depth:5,
    objects:[{id:'cab', name:'Cabinet', x:2, z:2, w:.5, d:1, h:1.5}]};
  const floor = await loadFieldModel(file(world), {height:4.2});
  assert.deepEqual(floor.bounds.max, [4,4.2,5]);
  assert.deepEqual(floor.obstacles[0].max, [2.5,1.5,3]);
});

test('oversize, invalid and superseded files do not become models', async () => {
  const source = {size:16*1024**2 + 1, arrayBuffer:() => assert.fail('Read disallowed')};
  await assert.rejects(loadFieldModel(source), /16 MiB/);
  await assert.rejects(loadFieldModel(file({schema:'other'})), /coordination review/);
  await assert.rejects(loadFieldModel(new File(['{!'], 'bad.json')), /JSON/);
  const abort = new AbortController();
  const loading = loadFieldModel(file(await coordinationExample()), {signal:abort.signal});
  abort.abort();
  await assert.rejects(loading, {name:'AbortError'});
});

// Two separate endpoint harnesses let us inject stale tokens, wrong origins,
// wrong windows and duplicate messages on either side of the actual transfer.
function host() {
  const handlers = new Map(), messages = [];
  return {
    location: {origin:'https://example.org', pathname:'/world/field-ar.html', search:'?nosw=1', hash:''},
    history: {replaceState(_state, _title, url){this.url=url;}},
    crypto, messages, setTimeout, clearTimeout,
    addEventListener(type, fn) { handlers.set(type, fn); },
    removeEventListener(type, fn) { if (handlers.get(type) === fn) handlers.delete(type); },
    postMessage(data, origin) { assert.equal(origin, this.location.origin); messages.push(data); },
    dispatch(source, data, origin=this.location.origin) { handlers.get('message')?.({origin, source, data}); },
  };
}

function handoff(model, isCurrent=()=>true) {
  const parent=host(), child=host(), received=[];
  parent.open = (path, target) => {
    assert.equal(target, '_blank');
    const url = new URL(path, parent.location.origin);
    assert.equal(url.pathname, child.location.pathname);
    assert.equal(url.search, '');
    assert.match(url.hash, /^#trade=[\da-f-]{36}$/);
    child.location.hash=url.hash;
    child.opener=parent;
    return child;
  };
  const cancel = sendFieldModel(model, isCurrent, parent);
  const cleanup = receiveFieldModel((...args)=>received.push(args), child);
  assert.equal(child.history.url, '/world/field-ar.html?nosw=1');
  return {parent, child, received, cancel, cleanup, ready: parent.messages[0]};
}

test('same-origin sender, receiver and one-use token are checked in both directions', async t => {
  const model = await coordinationExample();
  const {parent,child,received,cancel,cleanup,ready} = handoff({...model, secret:'excluded'});
  t.after(()=>{cancel();cleanup();});
  parent.dispatch(child, ready, 'https://elsewhere.example');
  parent.dispatch({}, ready);
  parent.dispatch(child, {...ready, nonce:'stale'});
  assert.equal(child.messages.length, 0);
  parent.dispatch(child, ready);
  parent.dispatch(child, ready);
  assert.equal(child.messages.length, 1);
  const data = child.messages[0];
  assert.equal('secret' in data.model, false);
  child.dispatch(parent, data, 'https://elsewhere.example');
  child.dispatch({}, data);
  child.dispatch(parent, {...data, nonce:'stale'});
  assert.equal(received.length, 0);
  child.dispatch(parent, data);
  child.dispatch(parent, data);
  assert.deepEqual(received, [[model]]);
});

test('superseded designs, tampered payloads and closed field windows are refused', async t => {
  for (const mode of ['stale','tamper','closed']) {
    const {parent,child,received,cancel,cleanup,ready} = handoff(await coordinationExample(),()=>mode!=='stale');
    t.after(()=>{cancel();cleanup();});
    parent.dispatch(child, ready);
    const data=child.messages[0];
    if(mode==='tamper') data.model.bounds.max[1]++;
    if(mode==='stale') assert.equal('model' in data, false);
    if(mode==='closed') cleanup();
    child.dispatch(parent, data);
    if(mode==='closed') assert.deepEqual(received, []);
    else {
      assert.equal(received[0][0], null);
      assert.match(received[0][1].message, mode==='stale' ? /Reopen/ : /hash/);
    }
  }
});

test('blocked popups and expired links fail clearly without replacing normal entries', async () => {
  const tab = host(), received = [];
  const callback = (...args) => received.push(args);
  tab.open = () => null;
  const model = await coordinationExample();
  assert.throws(() => sendFieldModel(model, () => true, tab), /Allow a new tab/);
  tab.location.hash = '#setup';
  receiveFieldModel(callback, tab)();
  assert.deepEqual(received, []);
  assert.equal(tab.history.url, undefined);
  for (const hash of ['#trade=broken', '#trade=' + crypto.randomUUID()]) {
    tab.location.hash = hash;
    receiveFieldModel(callback, tab)();
    assert.equal(received.at(-1)[0], null);
    assert.match(received.at(-1)[1].message, /Reopen/);
    assert.equal(tab.history.url, '/world/field-ar.html?nosw=1');
  }
  assert.equal(received.length, 2);
});
