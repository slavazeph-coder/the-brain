import test from 'node:test';
import assert from 'node:assert/strict';
import { sampleProcessNetwork, analyzeProcessNetwork, processDiagramSVG } from '../../brainsnn-r3f-app/public/world/process-network.mjs';

const pipe = (analysis, a, b) => analysis.edges.find(edge => edge.from === a && edge.to === b);
const site = () => ({ schema: 'brainsnn.world.v1', width: 18, depth: 12, objects: [] });

test('a real directed trace crosses sheets and follows the selected filter branch', () => {
  const network = sampleProcessNetwork(), original = structuredClone(network);
  const result = analyzeProcessNetwork(network, {world: site()});
  assert.deepEqual(result.sheets, ['P-101', 'P-201']);
  assert.deepEqual(result.upstream, ['IN-101', 'P-101']);
  assert.deepEqual(result.downstream, ['F-101', 'T-201', 'FI-201', 'V-201', 'OUT-201']);
  assert.deepEqual(result.paths, [{ outlet: 'OUT-201', tags: ['IN-101', 'P-101', 'V-101', 'F-101', 'T-201', 'FI-201', 'V-201', 'OUT-201'] }]);
  assert.ok(pipe(result, 'F-101', 'T-201').highlighted);
  assert.equal(pipe(result, 'P-101', 'V-102').active, false);
  assert.deepEqual(result.qualification, { basis: 'directed-connectivity', hydraulics: false, fieldVerified: false, commandsSent: false });
  assert.deepEqual(network, original);
});

test('the modeled bypass can preserve a feed while the filter inlet is closed', () => {
  const network = sampleProcessNetwork();
  const blocked = analyzeProcessNetwork(network, {closed: ['V-101', 'V-102']});
  assert.deepEqual(blocked.isolatedOutlets, ['OUT-201']);
  assert.deepEqual(blocked.reachable, ['IN-101', 'P-101']);
  assert.equal(blocked.edges.some(e => e.active), false, 'a dead-end feed is not through-flow');
  assert.equal(pipe(blocked, 'IN-101', 'P-101').fed, true);
  const rerouted = analyzeProcessNetwork(network, {closed: ['V-101'], selected: 'V-102'});
  assert.deepEqual(rerouted.paths[0].tags, ['IN-101', 'P-101', 'V-102', 'T-201', 'FI-201', 'V-201', 'OUT-201']);
  assert.deepEqual(pipe(rerouted, 'V-102', 'T-201').points, [[6.5, 1.2, 5], [12, 1.2, 5], [12, 1.2, 3]]);
  assert.equal(pipe(rerouted, 'F-101', 'T-201').active, false);
  assert.ok(rerouted.isolated.includes('F-101'));
  const competing = analyzeProcessNetwork(network, {closed: [], selected: 'V-101'});
  assert.equal(pipe(competing, 'V-102', 'T-201').active, true);
  assert.equal(pipe(competing, 'V-102', 'T-201').highlighted, false);
  assert.ok(pipe(competing, 'V-101', 'F-101').highlighted);
  assert.deepEqual(network.closed, ['V-102']);
});

test('loops cannot create a source and a second feed serves only its downstream outlets', () => {
  const network = sampleProcessNetwork();
  network.edges.push({from:'FI-201',to:'T-201'});
  const closed = ['V-101', 'V-102'];
  const loop = analyzeProcessNetwork(network, {selected:'FI-201', closed});
  assert.deepEqual(loop.reachableOutlets, []);
  assert.equal(pipe(loop, 'FI-201', 'T-201').active, false);
  assert.equal(loop.upstream.includes(loop.selected), false);
  network.nodes.push({tag:'IN-301',sheet:'P-301',type:'source',label:'Secondary supply',x:12,z:8,y:2});
  network.nodes.push({tag:'OUT-301',sheet:'P-301',type:'outlet',label:'Second outlet',x:12,z:10,y:2});
  network.edges.push({from:'IN-301',to:'T-201'}, {from:'F-101',to:'OUT-301'});
  const other = analyzeProcessNetwork(network, {selected:'T-201', closed});
  assert.deepEqual(other.isolatedOutlets, ['OUT-301']);
  assert.deepEqual(other.paths, [{outlet:'OUT-201',tags:['IN-301','T-201','FI-201','V-201','OUT-201']}]);
  assert.equal(other.reachable.includes('F-101'), false);
  assert.match(processDiagramSVG(network, other), /data-from="FI-201" data-to="T-201" data-active="true"/);
});

test('World registration checks links and the entire centerline against a concave floor', () => {
  const network = sampleProcessNetwork(), world = site();
  network.nodes[1].objectId = 'pump';
  assert.throws(() => analyzeProcessNetwork(network), /linked World/);
  assert.throws(() => analyzeProcessNetwork(network, {world}), /cover/);
  world.objects.push({id:'pump', x:3,z:2, w:2,d:2,h:1.6,kind:'unknown'});
  assert.throws(() => analyzeProcessNetwork(network, {world}), /cover/);
  world.objects[0].kind = 'obstacle';
  assert.equal(analyzeProcessNetwork(network, {world}).paths.length, 1);
  assert.throws(() => analyzeProcessNetwork(network, {world:{...world,width:14}}), /outside World/);
  world.objects[0].x = 7;
  assert.throws(() => analyzeProcessNetwork(network, {world}), /cover/);
  world.objects[0].x = 3;
  // All tags are inside, but a notch between the tank and indicator cuts a pipe.
  world.floor = [[0,0],[13,0],[13,4],[14,4],[14,0],[18,0],[18,12],[0,12]];
  assert.throws(() => analyzeProcessNetwork(network, {world}), /pipe outside World/);
});

test('malformed identities, unsupported state changes and oversized networks are rejected', () => {
  for (const mutate of [
    n => n.schema = 'v2',
    n => n.nodes[1].tag = n.nodes[0].tag,
    n => n.nodes[1].sheet = '"></svg>',
    n => n.nodes[1].tag = 'x" tabindex="0',
    n => n.nodes[2].type = 'motor',
    n => n.nodes[0].x = Infinity,
    n => n.nodes[0].y = -1,
    n => n.nodes[0].label = 'x'.repeat(101),
    n => n.nodes[0].extra = 'unsupported',
    n => n.edges[0].to = 'missing',
    n => n.edges[0].to = n.edges[0].from,
    n => n.edges.push({...n.edges[0]}),
    n => n.edges.push({from:'P-101', to:'IN-101'}),
    n => n.edges.push({from:'OUT-201', to:'V-201'}),
    n => n.closed = ['P-101'],
    n => n.closed = ['V-101','V-101'],
    n => n.nodes = Array(65).fill(n.nodes[0]),
    n => n.edges = Array(129).fill(n.edges[0]),
  ]) {
    const network = sampleProcessNetwork();
    mutate(network);
    assert.throws(() => analyzeProcessNetwork(network), Error, String(mutate));
  }
  const valid = sampleProcessNetwork();
  assert.throws(() => analyzeProcessNetwork(valid, {selected:'not-a-tag'}), /Select a process tag/);
  assert.throws(() => analyzeProcessNetwork(valid, {closed:['FI-201']}), /valves/);
  assert.throws(() => processDiagramSVG(valid, {}, 'missing'), /Select a sheet/);
});

test('schematics expose cross-sheet targets, trace state, and plain escaped labels only', () => {
  const network = sampleProcessNetwork();
  network.nodes[2].label = 'Feed "valve" & </title><script>alert(1)</script>';
  const result = analyzeProcessNetwork(network);
  // No rendering authority is delegated to saved output.
  result.edges[0].from = '"><image href="bad"';
  const first = processDiagramSVG(network, result);
  assert.match(first, /data-tag="V-101"[^>]*role="button" tabindex="0"[^>]*aria-pressed="true"/);
  assert.match(first, /data-tag="T-201" data-sheet="P-201"/);
  assert.match(first, /data-from="F-101" data-to="T-201" data-active="true" data-highlighted="true"/);
  assert.match(first, /&quot;valve&quot; &amp; &lt;\/title&gt;&lt;script&gt;/);
  assert.doesNotMatch(first, /<script|<image|data-tag="OUT-201"/);
  const next = processDiagramSVG(network, {selected:'T-201', closed:['V-201']});
  assert.match(next, /data-tag="F-101" data-sheet="P-101"/);
  assert.match(next, /data-tag="OUT-201"/);
  assert.doesNotMatch(next, /data-active="true"/);
});
