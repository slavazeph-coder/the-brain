/** Export an editable reference layout and an independent authored example for Open Industry Project. */
import { LIMITS, normalizeWorld, planningGate } from './core.mjs';
import { sha256 } from './operational-twin.mjs';

export const OIP_REVISION = '69f40e81fa2327f6e209cb395a0c84cacce7e199';
const SHAPE_LIMIT_METRES = 40;
const MARKER_HEIGHT_METRES = 0.02;
const COLORS = Object.freeze({ obstacle: '#798da6', unknown: '#e7ad52', 'no-go': '#ee6a79' });

function project(name, parts) {
  return { version: 7, name, scene: { version: 4, units: 'metric', parts } };
}

function catalogPart(id, name, packageId, position, params, rotationY = 0) {
  return { id, type: 'part', name, packageId, position, rotationY, params };
}

function annotation(id, text, position, icon = 'info') {
  return { id, type: 'annotation', name: text, position, rotationY: 0, params: { text, icon } };
}

function shape(id, name, position, length, width, height, solid, color, rotationY = 0) {
  return catalogPart(id, name, 'oip.shape', position, { shape: 'box', length, width, height, solid, color }, rotationY);
}

/** Divide oversized spans without rounding or letting OIP silently clamp dimensions. */
function tiles(length) {
  const count = Math.ceil(length / SHAPE_LIMIT_METRES);
  return { count, length: length / count };
}

function footprints(item, index) {
  const id = `world-envelope-${index + 1}`;
  const xTiles = tiles(item.w), zTiles = tiles(item.d);
  const solid = item.kind === 'obstacle' && item.h >= MARKER_HEIGHT_METRES;
  const label = item.kind === 'unknown' ? 'Unknown area' : item.kind === 'no-go' ? 'Keep-out' : 'Obstacle envelope';
  const height = solid ? item.h : MARKER_HEIGHT_METRES;
  const parts = [];
  for (let xIndex = 0; xIndex < xTiles.count; xIndex++) {
    for (let zIndex = 0; zIndex < zTiles.count; zIndex++) {
      const x = item.x + (xIndex + 0.5) * xTiles.length;
      const z = item.z + (zIndex + 0.5) * zTiles.length;
      parts.push(shape(`${id}-${xIndex + 1}-${zIndex + 1}`, `${label} · ${item.name}`, [x, 0, z],
        xTiles.length, zTiles.length, height, solid, COLORS[item.kind]));
    }
  }
  if (!solid) parts.push(annotation(`${id}-label`,
    `${label} · ${item.name} · visual marker`, [item.x + item.w / 2, 0.16, item.z + item.d / 2], 'warning'));
  return { parts, mapping: { sourceObjectId: item.id, kind: item.kind, simulatedCollider: solid, partIds: parts.map(part => part.id) } };
}

function floorOutline(world) {
  const boundary = world.floor ?? [[0, 0], [world.width, 0], [world.width, world.depth], [0, world.depth]];
  return boundary.flatMap(([x1, z1], index) => {
    const [x2, z2] = boundary[(index + 1) % boundary.length];
    const dx = x2 - x1, dz = z2 - z1;
    const length = Math.hypot(dx, dz);
    if (length < MARKER_HEIGHT_METRES) return [];
    const span = tiles(length);
    return Array.from({ length: span.count }, (_, i) => {
      const fraction = (i + 0.5) / span.count;
      return shape(`world-edge-${index + 1}-${i + 1}`, 'World map boundary · visual marker',
        [x1 + fraction * dx, 0, z1 + fraction * dz], span.length, 0.03,
        MARKER_HEIGHT_METRES, false, '#68eaff', -Math.atan2(dz, dx));
    });
  });
}

/** Accept original map bytes so the evidence digest binds the input and the native project download. */
export async function exportFactoryLayout(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > LIMITS.json) {
    throw Error('Choose a BrainSNN World map JSON file up to 2 MiB.');
  }
  let input;
  try {
    input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw Error('The map is not valid UTF-8 JSON.');
  }
  const world = normalizeWorld(input);
  const reason = planningGate(world);
  if (reason) throw Error(reason);
  const sourceDigest = await sha256(bytes);
  const placements = world.objects.map(footprints);
  const layout = project(`${world.name} · BrainSNN reference`, [
    ...floorOutline(world),
    ...placements.flatMap(object => object.parts),
    annotation('brainsnn-origin', `${world.provenance === 'authored' ? 'Authored' : 'Reviewed'} BrainSNN reference · map ${sourceDigest.slice(0, 12)}`,
      [world.start.x, 0.25, world.start.z]),
  ]);
  const projectText = JSON.stringify(layout, null, 2) + '\n';
  return {
    projectText,
    receipt: {
      schema: 'brainsnn.factory-layout-handoff.v1',
      basis: world.provenance, units: 'metres', frame: 'Y-up, identical X/Z map coordinates',
      name: world.name, sourceMapSha256: sourceDigest, projectSha256: await sha256(projectText),
      openIndustryProject: { revision: OIP_REVISION, projectVersion: 7, sceneVersion: 4 },
      originalFloor: world.floor ?? null, extent: { width: world.width, depth: world.depth },
      objectMapping: placements.map(object => object.mapping),
      plcProgramIncluded: false, surveyAccuracyValidated: false, physicalOperationValidated: false,
    },
  };
}

const program = `(* Authored BrainSNN packaging cell. Run and pause inputs are simulation controls. *)
VAR_INPUT
  RunRequest : BOOL := TRUE;
  PauseFeed : BOOL;
  PackedCount : INT;
END_VAR
VAR_OUTPUT
  BeltRunning : BOOL;
  FeedRunning : BOOL;
END_VAR

BeltRunning := RunRequest;
FeedRunning := RunRequest AND NOT PauseFeed;
`;

export function createPackagingExample() {
  const model = project('BrainSNN · Conveyor packaging cell', [
    catalogPart('belt', 'Packaging belt', 'oip.belt-conveyor', [0, 0.8, 0],
      { segments: [[4, 0]], standHeight: 0.8, speed: 1, runTag: 'BeltRunning' }),
    catalogPart('infeed', 'Carton feeder', 'oip.box-spawner', [0.42, 1.25, 0],
      { boxesPerMinute: 30, runTag: 'FeedRunning' }),
    catalogPart('discharge', 'Discharge counter', 'oip.despawner', [3.55, 0.8, 0],
      { length: 0.35, width: 1.1, height: 0.65, showReadout: true, countTag: 'PackedCount' }),
    annotation('example-source', 'Authored teaching cell · simulated conveyor and carton count', [0.6, 1.7, 0], 'flag'),
  ]);
  return {
    ...model, stProgram: program, stScanMs: 20, simHz: 60,
    tests: [
      { name: 'Normal flow reaches the discharge counter', duration: 12, inputs: [], checks: [
        { always: true, from: 0.1, tag: 'FeedRunning', equals: true },
        { at: 11.5, tag: 'PackedCount', min: 4 },
        { eventually: true, probe: { passed: { zone: { min: [2.8, 0.76, -0.5], max: [3.15, 1.5, 0.5] } } }, min: 4 },
      ] },
      { name: 'Pausing the carton feed reduces throughput', duration: 12, inputs: [
        { at: 2.5, tag: 'PauseFeed', value: true }, { at: 8.5, tag: 'PauseFeed', value: false },
      ], checks: [
        { at: 4, tag: 'FeedRunning', equals: false },
        { at: 9, tag: 'FeedRunning', equals: true },
        { at: 11.5, tag: 'PackedCount', min: 1 },
        { at: 11.5, tag: 'PackedCount', max: 3 },
      ] },
    ],
  };
}
