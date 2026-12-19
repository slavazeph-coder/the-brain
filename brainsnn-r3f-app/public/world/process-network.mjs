/** A directed, illustrative P&ID registered in a Y-up World. All valve changes
 * are scenarios. Neither pressure nor actual flow or field isolation is inferred.
 */
import { normalizeWorld, floorSegmentClear } from './core.mjs';

const SCHEMA = 'brainsnn.process-network.v1';
const TYPES = ['source', 'pump', 'valve', 'filter', 'tank', 'instrument', 'junction', 'outlet'];
const fail = message => { throw Error(message); };

export function sampleProcessNetwork() {
  const unit = (tag, type, label, sheet, x, z) => ({ tag, type, label, sheet, x, z, y: 1.2 });
  return {
    schema: SCHEMA,
    nodes: [
      unit('IN-101', 'source', 'Water inlet', 'P-101', 1.5, 3),
      unit('P-101', 'pump', 'Feed pump', 'P-101', 4, 3),
      unit('V-101', 'valve', 'Filter inlet', 'P-101', 6.5, 3),
      unit('F-101', 'filter', 'Strainer', 'P-101', 9, 3),
      unit('V-102', 'valve', 'Filter bypass', 'P-101', 6.5, 5),
      unit('T-201', 'tank', 'Holding tank', 'P-201', 12, 3),
      unit('FI-201', 'instrument', 'Flow indicator', 'P-201', 15, 3),
      unit('V-201', 'valve', 'Discharge valve', 'P-201', 15, 6.5),
      unit('OUT-201', 'outlet', 'Water outlet', 'P-201', 15, 9.5),
    ],
    edges: [
      ['IN-101', 'P-101'], ['P-101', 'V-101'], ['V-101', 'F-101'], ['F-101', 'T-201'],
      ['P-101', 'V-102'], ['V-102', 'T-201'], ['T-201', 'FI-201'], ['FI-201', 'V-201'],
      ['V-201', 'OUT-201'],
    ].map(([from, to]) => ({ from, to })),
    closed: ['V-102'],
  };
}

function shape(row, keys, optional = []) {
  if (!row || typeof row !== 'object' || Array.isArray(row)
      || keys.some(key => !Object.hasOwn(row, key))
      || Object.keys(row).some(key => !keys.includes(key) && !optional.includes(key)))
    fail('Use the documented process network fields.');
}
const id = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_.-]{0,31}$/i.test(value);
const plain = (s, max) => typeof s === 'string' && s.trim() && s.length <= max
  && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(s);
const within = (n, max) => Number.isFinite(n) && n >= 0 && n <= max;

// The same elbows drive the viewer and the bounds check. The hand-authored
// bypass leaves the main line perpendicular to it and returns at the tank.
function centerline(a, b) {
  const path = [[a.x, a.y, a.z]];
  if (a.x !== b.x && a.z !== b.z) path.push(a.z < b.z ? [a.x, a.y, b.z] : [b.x, a.y, a.z]);
  if (a.x !== b.x || a.z !== b.z) path.push([b.x, a.y, b.z]);
  if (a.y !== b.y) path.push([b.x, b.y, b.z]);
  if (path.length === 1) fail('Connected process assets must have distinct positions.');
  return path;
}

function validate(network, world) {
  shape(network, ['schema', 'nodes', 'edges'], ['closed']);
  if (network.schema !== SCHEMA) fail('Use a BrainSNN process network v1.');
  const { nodes, edges } = network;
  if (!Array.isArray(nodes) || nodes.length < 2 || nodes.length > 64
      || !Array.isArray(edges) || edges.length < 1 || edges.length > 128)
    fail('Use 2–64 process assets and 1–128 directed pipe segments.');
  const byTag = new Map(), sheets = new Set(), pipes = new Set();
  for (const node of nodes) {
    shape(node, ['tag', 'label', 'type', 'sheet', 'x', 'y', 'z'], ['objectId']);
    const { tag, label, type, sheet, x, y, z, objectId } = node;
    if (!id(tag) || byTag.has(tag) || !id(sheet)) fail('Use a unique process tag and valid sheet ID.');
    if (!TYPES.includes(type) || !plain(label, 100)) fail('Use a supported process type and plain label.');
    if (!within(x, world?.width ?? 80) || !within(z, world?.depth ?? 80) || !within(y, 20)
        || (world?.floor && !floorSegmentClear(node, node, world.floor, 0)))
      fail('Process asset outside World bounds.');
    if (Object.hasOwn(node, 'objectId')) {
      if (!plain(objectId, 160)) fail('Use a valid World object ID.');
      if (world) {
        const obj = world.objects.find(o => o.id === objectId);
        if (!obj || obj.kind !== 'obstacle' || x < obj.x || x > obj.x + obj.w || z < obj.z || z > obj.z + obj.d)
          fail('The linked World object must cover this process location.');
      }
    }
    byTag.set(tag, node);
    sheets.add(sheet);
  }
  if (sheets.size > 12) fail('Use at most 12 process sheets.');
  if (!nodes.some(n => n.type === 'source') || !nodes.some(n => n.type === 'outlet'))
    fail('Include a source and an outlet.');
  const checked = [];
  for (const edge of edges) {
    shape(edge, ['from', 'to']);
    const { from, to } = edge, a = byTag.get(from), b = byTag.get(to);
    if (!a || !b || from === to || pipes.has(from + '>' + to)) fail('Use distinct, valid pipe connections.');
    if (a.type === 'outlet' || b.type === 'source') fail('Pipe direction conflicts with a source or outlet.');
    const points = centerline(a, b);
    if (world?.floor) {
      const floorPoint = ([x, , z]) => ({ x, z });
      for (let i = 1; i < points.length; i++) {
        if (!floorSegmentClear(floorPoint(points[i - 1]), floorPoint(points[i]), world.floor, 0))
          fail('Process pipe outside World bounds.');
      }
    }
    pipes.add(from + '>' + to);
    checked.push({ from, to, points });
  }
  return { byTag, sheets: [...sheets], checked };
}

function valves(values, byTag) {
  if (!Array.isArray(values) || values.length > byTag.size || new Set(values).size !== values.length
      || values.some(tag => byTag.get(tag)?.type !== 'valve'))
    fail('Closed tags must identify distinct valves.');
  return new Set(values);
}

// Multi-source breadth-first search records one shortest explanation per outlet.
// Revisiting a junction never causes recursion or turns a cycle into its own feed.
function walk(starts, adjacency, shut) {
  const parents = new Map(), queue = [];
  for (const tag of starts) if (!shut.has(tag)) { parents.set(tag, null); queue.push(tag); }
  for (let i = 0; i < queue.length; i++) {
    const tag = queue[i];
    for (const next of adjacency.get(tag)) {
      if (shut.has(next) || parents.has(next)) continue;
      parents.set(next, tag);
      queue.push(next);
    }
  }
  return parents;
}

function trace(network, { selected, closed, world } = {}) {
  const { byTag, sheets, checked } = validate(network, world);
  const tags = [...byTag.keys()], ofType = type => tags.filter(tag => byTag.get(tag).type === type);
  const sources = ofType('source'), outlets = ofType('outlet');
  if (selected === undefined) selected = ofType('valve')[0] ?? sources[0];
  if (!byTag.has(selected)) fail('Select a process tag in this network.');
  const defaults = valves(Object.hasOwn(network, 'closed') ? network.closed : [], byTag);
  const shut = closed === undefined ? defaults : valves(closed, byTag);
  const forward = new Map(tags.map(tag => [tag, []])), reverse = new Map(tags.map(tag => [tag, []]));
  for (const { from, to } of checked) {
    forward.get(from).push(to);
    reverse.get(to).push(from);
  }
  const feeds = walk(sources, forward, shut), drains = walk(outlets, reverse, shut);
  const up = walk([selected], reverse, shut), down = walk([selected], forward, shut);
  const edges = checked.map(edge => {
    const { from, to } = edge;
    const blocked = shut.has(from) || shut.has(to);
    const fed = feeds.has(from) && !blocked;
    // 'active' denotes possible source-to-outlet connectivity, including
    // recirculation. It never implies positive flow or measured pressure.
    const active = fed && drains.has(to);
    const highlighted = active && (up.has(to) || down.has(from)) && feeds.has(selected) && drains.has(selected);
    return { ...edge, blocked, fed, active, highlighted };
  });
  const reachableOutlets = outlets.filter(tag => feeds.has(tag));
  const paths = reachableOutlets.map(outlet => {
    const path = [];
    for (let tag = outlet; tag !== null; tag = feeds.get(tag)) path.push(tag);
    return { outlet, tags: path.reverse() };
  });
  return {
    schema: 'brainsnn.process-analysis.v1', selected, closed: tags.filter(tag => shut.has(tag)), sheets,
    reachable: tags.filter(tag => feeds.has(tag)), isolated: tags.filter(tag => !shut.has(tag) && !feeds.has(tag)),
    upstream: tags.filter(tag => tag !== selected && up.has(tag)),
    downstream: tags.filter(tag => tag !== selected && down.has(tag)),
    reachableOutlets, isolatedOutlets: outlets.filter(tag => !feeds.has(tag)), paths, edges,
    qualification: { basis: 'directed-connectivity', hydraulics: false, fieldVerified: false, commandsSent: false },
  };
}

/** Supply a World whenever objectId bindings are present. Closed is a complete
 * replacement for the network's default list. Inputs are never modified. */
export function analyzeProcessNetwork(network, { selected, closed, world } = {}) {
  const site = world === undefined ? undefined : normalizeWorld(world);
  const result = trace(network, { selected, closed, world: site });
  if (!site && network.nodes.some(node => node.objectId !== undefined)) fail('Supply the linked World.');
  return result;
}

// Sheet layout is based on physical connections, never on valve state.
// A back edge is drawn as a return line instead of adding a column forever.
function sheetLayout(nodes, edges) {
  const ranks = new Map(), pending = new Set(), rows = new Map(), positions = new Map();
  const rank = tag => {
    if (ranks.has(tag)) return ranks.get(tag);
    pending.add(tag);
    let column = 0;
    for (const { from, to } of edges) {
      if (to === tag && !pending.has(from)) column = Math.max(column, rank(from) + 1);
    }
    pending.delete(tag);
    ranks.set(tag, column);
    return column;
  };
  for (const { tag } of nodes) {
    const col = rank(tag), row = rows.get(col) ?? 0;
    positions.set(tag, { x: 47 + col * 94, y: 47 + row * 94 });
    rows.set(col, row + 1);
  }
  const height = 94 * Math.max(...rows.values());
  const returns = edges.some(e => rank(e.from) >= rank(e.to));
  return { positions, width: 94 * (Math.max(...ranks.values()) + 1), height: height + (returns ? 24 : 0) };
}

const icon = {
  source: '<path d="M-11 -7H2V-12L13 0 2 12V7H-11Z"/>',
  outlet: '<path d="M-12 0H8M0 -8L8 0 0 8M13 -12V12"/>',
  tank: '<path d="M-11 -9V9C-11 15 11 15 11 9V-9M-11 4H11"/><ellipse cy="-9" rx="11" ry="4"/>',
  pump: '<circle r="12"/><path d="M-5 -6L7 0-5 6ZM-12 14H12"/>',
  valve: '<path d="M-13 -9L13 9V-9L-13 9ZM0 0V-13M-5 -13H5"/>',
  filter: '<path d="M-13 0L0 -13 13 0 0 13ZM-5 -5L5 5M-8 -2L2 8M-2 -8L8 2"/>',
  instrument: '<circle r="12"/><path d="M0 1L6 -5M-8 6H8M-8 -3V-5M0 -7V-9"/>',
  junction: '<circle r="5"/><path d="M-13 0H-5M5 0H13M0 5V13"/>',
};
const esc = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&apos;');
const short = id => id.length > 10 ? id.slice(0, 9) + '…' : id;

function pipeSVG(edge, { positions, height }) {
  const a = positions.get(edge.from), b = positions.get(edge.to);
  const color = edge.highlighted ? '#73ffe0' : edge.active ? '#6fb8eb' : '#687c94';
  const x = a.x + 20, end = b.x - 25;
  let d;
  if (b.x <= a.x) {
    // The lower gutter holds the return for a recirculation loop.
    d = `M${x} ${a.y}h18V${height - 12}H${end - 13}V${b.y}H${end}`;
  } else if (a.y === b.y && b.x - a.x > 94) {
    // Skip intermediate symbols on a direct bypass.
    d = `M${x} ${a.y}h18V${a.y - 40}H${end - 13}V${b.y}H${end}`;
  } else {
    const turn = a.y > b.y ? end - 13 : x + 18;
    d = `M${x} ${a.y}H${turn}V${b.y}H${end}`;
  }
  return `<g data-from="${edge.from}" data-to="${edge.to}" data-active="${edge.active}" data-highlighted="${edge.highlighted}">
    <path d="${d}" stroke="${color}" stroke-width="${edge.highlighted ? 3 : 2}" ${edge.active ? '' : 'stroke-dasharray="4 4"'} fill="none" stroke-linejoin="round"/>
    <path d="M${end - 3} ${b.y - 4}l7 4-7 4Z" fill="${color}"/>
  </g>`;
}

/** Add delegated click/Enter/Space handling on [data-tag] in the host page.
 * Adjacent sheets appear as clickable, labelled ports. Recompute from the
 * network and control values so saved SVG cannot supply new markup or edges. */
export function processDiagramSVG(network, analysis = {}, sheet) {
  const result = trace(network, { selected: analysis.selected, closed: analysis.closed });
  const { selected, closed, reachable } = result;
  if (sheet === undefined) sheet = network.nodes.find(node => node.tag === selected).sheet;
  if (!result.sheets.includes(sheet)) fail('Select a sheet in this process network.');
  const local = new Set(network.nodes.filter(node => node.sheet === sheet).map(node => node.tag));
  const edges = result.edges.filter(edge => local.has(edge.from) || local.has(edge.to));
  const visible = new Set([...local, ...edges.flatMap(edge => [edge.from, edge.to])]);
  const nodes = network.nodes.filter(node => visible.has(node.tag));
  const layout = sheetLayout(nodes, edges);
  // Shared stubs keep the selected line visible even with a closed bypass.
  edges.sort((a, b) => (a.active - b.active) || (a.highlighted - b.highlighted));
  const units = nodes.map(node => {
    const { tag, type, label } = node, { x, y } = layout.positions.get(tag);
    const focus = selected === tag, remote = node.sheet !== sheet, shut = closed.includes(tag);
    const tone = shut ? '#ffad80' : reachable.includes(tag) ? '#83edd8' : '#94aac3';
    const state = shut ? 'closed' : type === 'valve' ? 'open' : type;
    const title = esc(`${tag} · ${label} · ${state} · ${node.sheet}`);
    return `<g data-tag="${tag}" data-sheet="${node.sheet}" transform="translate(${x} ${y})" role="button" tabindex="0" aria-label="${title}" aria-pressed="${focus}" cursor="pointer">
      <title>${title}</title>
      <rect x="-35" y="-33" width="70" height="74" rx="9" fill="transparent"/>
      <circle r="20" fill="${focus ? '#173d41' : '#111d2a'}" stroke="${focus ? '#f2fffc' : tone}" stroke-width="${focus ? 3 : 1.4}" ${remote ? 'stroke-dasharray="4 3"' : ''}/>
      <g stroke="${tone}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none">${icon[type]}</g>
      <text y="36" font-size="12" font-weight="600" fill="${focus ? '#f2fffc' : '#c8d9ec'}">${short(tag)}</text>
      ${remote || type === 'valve' ? `<text y="-26" font-size="10.5" fill="${tone}">${remote ? '↗ ' + short(node.sheet) : state.toUpperCase()}</text>` : ''}
    </g>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" role="group" aria-label="${sheet} process connectivity" viewBox="0 0 ${layout.width} ${layout.height}" width="100%" text-anchor="middle" font-family="ui-monospace,monospace">
    ${edges.map(edge => pipeSVG(edge, layout)).join('')}${units.join('')}
  </svg>`;
}
