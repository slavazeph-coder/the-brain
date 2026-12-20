/**
 * "Download a Nav2 package": the reviewed room and the planned route as a site package a ROS 2 team can load into
 * Nav2, the standard ROS 2 navigation stack (docs.nav2.org). The download is one Python file. Run with plain python3,
 * it writes a folder with:
 *   nav2-map.pgm / nav2-map.yaml        an occupancy map in Nav2's map_server format (trinary, 5 cm cells)
 *   route-poses.json                    the route as poses in the map frame
 *   bt/navigate-route.<distro>.xml      Nav2's stock navigate-through-poses tree with this route's goal radius
 *   nav2-params-override.yaml           the robot footprint and inflation to merge into the team's own parameters
 *   run_route.py                        sends the route to a running Nav2; a dry run unless --execute is given
 *   README.txt, LICENSE.nav2.txt,       scope, Nav2 license and a SHA-256 for every file
 *   manifest.json
 * The same file checks a written folder later (--verify), so a changed map is caught before it reaches a robot.
 *
 * Nothing runs on BrainSNN's servers and BrainSNN sends no motor commands. The same gate as every other export
 * applies: a generated or unreviewed map is refused (planningGate).
 *
 * Coordinates: BrainSNN plans in metres with y up and the floor in x and z. ROS (REP-103) is z up, so a floor point
 * (x, z) is (x, -z) in the map frame, the same turn robotics/scene_compiler/nav2_export.py uses. The image's top row is
 * the room's z = 0 wall, so row = floor(z / resolution) and column = floor(x / resolution), inside a one-cell border.
 */
import { blockers, normalizeWorld, planningGate, planWorld, routeWorld } from './core.mjs';

export const NAV2_PACKAGE_SCHEMA = 'brainsnn.nav2-site-package.v1';
export const NAV2_RESOLUTION = 0.05;
export const PACKAGE_VERSION = '1.0.0';
export const CELL = Object.freeze({ free: 254, occupied: 0, unknown: 205 });
// Nav2's stock tree comes in two forms: BehaviorTree.CPP 3 (Humble) and 4 (Jazzy). Other distributions bring their own.
export const BT_DISTROS = Object.freeze(['humble', 'jazzy']);

const r3 = v => Math.round(v * 1000) / 1000;
const r4 = v => Math.round(v * 10000) / 10000;

// Complete Apache-2.0 text from SPDX license-list-data/text/Apache-2.0.txt; Nav2 declares this license in
// nav2_bt_navigator/package.xml. Keep the notice with the copied behavior trees in every downloadable package.
const NAV2_LICENSE_TEXT = "Nav2 behavior trees distributed in this BrainSNN site package\n\nUpstream: https://github.com/ros-navigation/navigation2\nFiles: nav2_bt_navigator/behavior_trees/navigate_through_poses_w_replanning_and_recovery.xml\nBranches: Humble and Jazzy. BrainSNN changes the RemovePassedGoals radius and header comment.\nLicense: Apache-2.0, declared by nav2_bt_navigator/package.xml.\nThe license below applies to the distributed Nav2 trees; it does not license customer source data.\n\nApache License\nVersion 2.0, January 2004\nhttp://www.apache.org/licenses/\n\nTERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION\n\n1. Definitions.\n\n\"License\" shall mean the terms and conditions for use, reproduction, and distribution as defined by Sections 1 through 9 of this document.\n\n\"Licensor\" shall mean the copyright owner or entity authorized by the copyright owner that is granting the License.\n\n\"Legal Entity\" shall mean the union of the acting entity and all other entities that control, are controlled by, or are under common control with that entity. For the purposes of this definition, \"control\" means (i) the power, direct or indirect, to cause the direction or management of such entity, whether by contract or otherwise, or (ii) ownership of fifty percent (50%) or more of the outstanding shares, or (iii) beneficial ownership of such entity.\n\n\"You\" (or \"Your\") shall mean an individual or Legal Entity exercising permissions granted by this License.\n\n\"Source\" form shall mean the preferred form for making modifications, including but not limited to software source code, documentation source, and configuration files.\n\n\"Object\" form shall mean any form resulting from mechanical transformation or translation of a Source form, including but not limited to compiled object code, generated documentation, and conversions to other media types.\n\n\"Work\" shall mean the work of authorship, whether in Source or Object form, made available under the License, as indicated by a copyright notice that is included in or attached to the work (an example is provided in the Appendix below).\n\n\"Derivative Works\" shall mean any work, whether in Source or Object form, that is based on (or derived from) the Work and for which the editorial revisions, annotations, elaborations, or other modifications represent, as a whole, an original work of authorship. For the purposes of this License, Derivative Works shall not include works that remain separable from, or merely link (or bind by name) to the interfaces of, the Work and Derivative Works thereof.\n\n\"Contribution\" shall mean any work of authorship, including the original version of the Work and any modifications or additions to that Work or Derivative Works thereof, that is intentionally submitted to Licensor for inclusion in the Work by the copyright owner or by an individual or Legal Entity authorized to submit on behalf of the copyright owner. For the purposes of this definition, \"submitted\" means any form of electronic, verbal, or written communication sent to the Licensor or its representatives, including but not limited to communication on electronic mailing lists, source code control systems, and issue tracking systems that are managed by, or on behalf of, the Licensor for the purpose of discussing and improving the Work, but excluding communication that is conspicuously marked or otherwise designated in writing by the copyright owner as \"Not a Contribution.\"\n\n\"Contributor\" shall mean Licensor and any individual or Legal Entity on behalf of whom a Contribution has been received by Licensor and subsequently incorporated within the Work.\n\n2. Grant of Copyright License. Subject to the terms and conditions of this License, each Contributor hereby grants to You a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable copyright license to reproduce, prepare Derivative Works of, publicly display, publicly perform, sublicense, and distribute the Work and such Derivative Works in Source or Object form.\n\n3. Grant of Patent License. Subject to the terms and conditions of this License, each Contributor hereby grants to You a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable (except as stated in this section) patent license to make, have made, use, offer to sell, sell, import, and otherwise transfer the Work, where such license applies only to those patent claims licensable by such Contributor that are necessarily infringed by their Contribution(s) alone or by combination of their Contribution(s) with the Work to which such Contribution(s) was submitted. If You institute patent litigation against any entity (including a cross-claim or counterclaim in a lawsuit) alleging that the Work or a Contribution incorporated within the Work constitutes direct or contributory patent infringement, then any patent licenses granted to You under this License for that Work shall terminate as of the date such litigation is filed.\n\n4. Redistribution. You may reproduce and distribute copies of the Work or Derivative Works thereof in any medium, with or without modifications, and in Source or Object form, provided that You meet the following conditions:\n\n     (a) You must give any other recipients of the Work or Derivative Works a copy of this License; and\n\n     (b) You must cause any modified files to carry prominent notices stating that You changed the files; and\n\n     (c) You must retain, in the Source form of any Derivative Works that You distribute, all copyright, patent, trademark, and attribution notices from the Source form of the Work, excluding those notices that do not pertain to any part of the Derivative Works; and\n\n     (d) If the Work includes a \"NOTICE\" text file as part of its distribution, then any Derivative Works that You distribute must include a readable copy of the attribution notices contained within such NOTICE file, excluding those notices that do not pertain to any part of the Derivative Works, in at least one of the following places: within a NOTICE text file distributed as part of the Derivative Works; within the Source form or documentation, if provided along with the Derivative Works; or, within a display generated by the Derivative Works, if and wherever such third-party notices normally appear. The contents of the NOTICE file are for informational purposes only and do not modify the License. You may add Your own attribution notices within Derivative Works that You distribute, alongside or as an addendum to the NOTICE text from the Work, provided that such additional attribution notices cannot be construed as modifying the License.\n\n     You may add Your own copyright statement to Your modifications and may provide additional or different license terms and conditions for use, reproduction, or distribution of Your modifications, or for any such Derivative Works as a whole, provided Your use, reproduction, and distribution of the Work otherwise complies with the conditions stated in this License.\n\n5. Submission of Contributions. Unless You explicitly state otherwise, any Contribution intentionally submitted for inclusion in the Work by You to the Licensor shall be under the terms and conditions of this License, without any additional terms or conditions. Notwithstanding the above, nothing herein shall supersede or modify the terms of any separate license agreement you may have executed with Licensor regarding such Contributions.\n\n6. Trademarks. This License does not grant permission to use the trade names, trademarks, service marks, or product names of the Licensor, except as required for reasonable and customary use in describing the origin of the Work and reproducing the content of the NOTICE file.\n\n7. Disclaimer of Warranty. Unless required by applicable law or agreed to in writing, Licensor provides the Work (and each Contributor provides its Contributions) on an \"AS IS\" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied, including, without limitation, any warranties or conditions of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A PARTICULAR PURPOSE. You are solely responsible for determining the appropriateness of using or redistributing the Work and assume any risks associated with Your exercise of permissions under this License.\n\n8. Limitation of Liability. In no event and under no legal theory, whether in tort (including negligence), contract, or otherwise, unless required by applicable law (such as deliberate and grossly negligent acts) or agreed to in writing, shall any Contributor be liable to You for damages, including any direct, indirect, special, incidental, or consequential damages of any character arising as a result of this License or out of the use or inability to use the Work (including but not limited to damages for loss of goodwill, work stoppage, computer failure or malfunction, or any and all other commercial damages or losses), even if such Contributor has been advised of the possibility of such damages.\n\n9. Accepting Warranty or Additional Liability. While redistributing the Work or Derivative Works thereof, You may choose to offer, and charge a fee for, acceptance of support, warranty, indemnity, or other liability obligations and/or rights consistent with this License. However, in accepting such obligations, You may act only on Your own behalf and on Your sole responsibility, not on behalf of any other Contributor, and only if You agree to indemnify, defend, and hold each Contributor harmless for any liability incurred by, or claims asserted against, such Contributor by reason of your accepting any such warranty or additional liability.\n\nEND OF TERMS AND CONDITIONS\n\nAPPENDIX: How to apply the Apache License to your work.\n\nTo apply the Apache License to your work, attach the following boilerplate notice, with the fields enclosed by brackets \"[]\" replaced with your own identifying information. (Don't include the brackets!)  The text should be enclosed in the appropriate comment syntax for the file format. We also recommend that a file or class name and description of purpose be included on the same \"printed page\" as the copyright notice for easier identification within third-party archives.\n\nCopyright [yyyy] [name of copyright owner]\n\nLicensed under the Apache License, Version 2.0 (the \"License\");\nyou may not use this file except in compliance with the License.\nYou may obtain a copy of the License at\n\nhttp://www.apache.org/licenses/LICENSE-2.0\n\nUnless required by applicable law or agreed to in writing, software\ndistributed under the License is distributed on an \"AS IS\" BASIS,\nWITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.\nSee the License for the specific language governing permissions and\nlimitations under the License.\n";

export function nav2FileName(worldInput) {
  return `brainsnn-${slug(worldInput)}-nav2.py`;
}
function slug(worldInput) {
  return String(worldInput?.name || 'room').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'room';
}

/** The x ranges of a horizontal line z = zc inside the floor polygon (even-odd rule), sorted. */
function floorSpans(polygon, zc) {
  const xs = [];
  for (let i = 0; i < polygon.length; i++) {
    const [x1, z1] = polygon[i], [x2, z2] = polygon[(i + 1) % polygon.length];
    if ((z1 <= zc && z2 > zc) || (z2 <= zc && z1 > zc)) xs.push(x1 + (zc - z1) * (x2 - x1) / (z2 - z1));
  }
  xs.sort((a, b) => a - b);
  const spans = [];
  for (let i = 0; i + 1 < xs.length; i += 2) spans.push([xs[i], xs[i + 1]]);
  return spans;
}

/**
 * The occupancy grid. A cell is free only when its centre is on the reviewed floor and it touches no object. Every
 * object is occupied whatever its kind: unknown areas and no-go zones too, because BrainSNN never plans through them and
 * Nav2's planners treat unknown cells as passable by default. Nav2 inflates the obstacles itself (inflation_radius).
 */
export function occupancyGrid(world, resolution = NAV2_RESOLUTION) {
  const nx = Math.ceil(world.width / resolution - 1e-9), nz = Math.ceil(world.depth / resolution - 1e-9);
  const width = nx + 2, height = nz + 2, cells = new Uint8Array(width * height).fill(CELL.occupied);
  const polygon = world.floor || [[0, 0], [world.width, 0], [world.width, world.depth], [0, world.depth]];
  for (let r = 0; r < nz; r++) {
    const zc = (r + 0.5) * resolution;
    for (const [x0, x1] of floorSpans(polygon, zc)) {
      const c0 = Math.max(0, Math.ceil(x0 / resolution - 0.5)), c1 = Math.min(nx - 1, Math.floor(x1 / resolution - 0.5));
      for (let c = c0; c <= c1; c++) cells[(r + 1) * width + c + 1] = CELL.free;
    }
  }
  const counts = { obstacle: 0, unknown: 0, 'no-go': 0 };
  for (const o of world.objects) {
    counts[o.kind] = (counts[o.kind] || 0) + 1;
    const c0 = Math.max(0, Math.floor(o.x / resolution)), c1 = Math.min(nx - 1, Math.ceil((o.x + o.w) / resolution) - 1);
    const z0 = Math.max(0, Math.floor(o.z / resolution)), z1 = Math.min(nz - 1, Math.ceil((o.z + o.d) / resolution) - 1);
    for (let r = z0; r <= z1; r++) for (let c = c0; c <= c1; c++) cells[(r + 1) * width + c + 1] = CELL.occupied;
  }
  let free = 0; for (const v of cells) if (v === CELL.free) free++;
  // The bottom-left pixel's corner in the map frame: one border cell left of x = 0 and below y = -(nz) cells.
  return { width, height, resolution, cells, origin: [r4(-resolution), r4(-(nz + 1) * resolution), 0], free, occupied: cells.length - free, objects: counts };
}
/** A floor point (BrainSNN x, z) as its cell in the image: row from the top, column from the left. */
export function cellOf(grid, p) {
  return { row: Math.floor(p.z / grid.resolution) + 1, col: Math.floor(p.x / grid.resolution) + 1 };
}

/** Run-length text for the grid: f = free, o = occupied, u = unknown, each followed by a count. */
function runLength(cells) {
  const letter = { [CELL.free]: 'f', [CELL.occupied]: 'o', [CELL.unknown]: 'u' };
  let out = '', prev = cells[0], n = 0;
  for (const v of cells) { if (v === prev) n++; else { out += letter[prev] + n; prev = v; n = 1; } }
  return out + letter[prev] + n;
}
function pgmBytes(grid) {
  const header = new TextEncoder().encode(`P5\n${grid.width} ${grid.height}\n255\n`), out = new Uint8Array(header.length + grid.cells.length);
  out.set(header); out.set(grid.cells, header.length); return out;
}

/** Poses closer than this to the one before are dropped: Nav2 plans its own path between poses, and a goal radius below
 *  a quarter metre would make it turn back for a pose it passed a little wide. */
export const MIN_POSE_SPACING = 0.5;

/** The route as poses in the map frame: straight runs collapsed to their ends, poses under MIN_POSE_SPACING apart
 *  thinned (the start and the goal always stay), each facing the way it was reached; the start faces the first leg. */
export function routePoses(route) {
  const pts = route.map(p => ({ x: p.x, y: -p.z })), turns = [];
  for (let i = 0; i < pts.length; i++) {
    if (i === 0 || i === pts.length - 1) { turns.push(pts[i]); continue; }
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x), dot = (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y);
    if (Math.abs(cross) > 1e-9 || dot < 0) turns.push(b);
  }
  const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y), keep = [turns[0]];
  for (let i = 1; i < turns.length - 1; i++) if (gap(turns[i], keep.at(-1)) >= MIN_POSE_SPACING) keep.push(turns[i]);
  const last = turns.at(-1);
  if (keep.length > 1 && gap(last, keep.at(-1)) < MIN_POSE_SPACING) keep.pop();
  if (turns.length > 1) keep.push(last);
  return keep.map((p, i) => {
    const from = i ? keep[i - 1] : p, to = i ? p : keep[1] || p;
    return { x: r3(p.x), y: r3(p.y), yaw: r4(Math.atan2(to.y - from.y, to.x - from.x)) };
  });
}

/**
 * The tightest point of the route: at each route point and segment midpoint, the widest circle that touches no wall,
 * unknown floor or object (the planner's own test, core.mjs blockers, which grows boxes square, so it errs tight),
 * less the robot's corner circle. This is the
 * clearance a team tunes Nav2's inflation and controller against; the planner keeps it at or above the margin.
 */
export function tightestPoint(world, route, radius) {
  let best = null;
  const probe = p => {
    let lo = 0, hi = Math.max(world.width, world.depth);
    if (blockers(world, p, 0).length) return { x: p.x, z: p.z, clear: 0 };
    for (let k = 0; k < 20; k++) { const mid = (lo + hi) / 2; if (blockers(world, p, mid).length) hi = mid; else lo = mid; }
    return { x: p.x, z: p.z, clear: lo };
  };
  for (let i = 0; i < route.length; i++) {
    const points = i ? [route[i], { x: (route[i].x + route[i - 1].x) / 2, z: (route[i].z + route[i - 1].z) / 2 }] : [route[i]];
    for (const p of points) { const c = probe(p); if (!best || c.clear < best.clear) best = c; }
  }
  return best && { x: r3(best.x), y: r3(-best.z), clearance_m: r3(best.clear - radius), why: blockers(world, best, best.clear + 0.02).map(b => b.name || b.kind).slice(0, 3) };
}

function hex(buffer) { return [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, '0')).join(''); }
async function sha256(bytes) { return hex(await globalThis.crypto.subtle.digest('SHA-256', bytes)); }

/** Text that is safe on one line of a comment, docstring or XML comment. */
const lineText = value => String(value).replace(/[\\"'<>&\u0000-\u001f\u007f-\u009f\u2028\u2029-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);

/**
 * Every file of the package, with its bytes and hash, and the manifest. Async because hashing uses Web Crypto.
 * `result` is the route on screen (a coverage run or a route to a chosen goal); without one, the coverage route is planned.
 */
export async function nav2Package(worldInput, robotInput, result = null, { now = new Date() } = {}) {
  const world = normalizeWorld(worldInput), gate = planningGate(world);
  if (gate) throw new Error(gate);
  // Recompute with the current reviewed map and numeric robot settings. A caller-supplied result is a cache, not
  // authority to export a stale path, bypass footprint validation or inject strings into generated Python/YAML.
  const planned = result?.goal ? routeWorld(world, robotInput, result.goal) : planWorld(world, robotInput);
  if (result !== null && (!Array.isArray(result?.route) || result.route.length !== planned.route.length
      || result.route.some((p, i) => p?.x !== planned.route[i].x || p?.z !== planned.route[i].z)
      || result.algorithm !== planned.algorithm
      || ['width', 'depth', 'speed', 'margin'].some(k => result.robot?.[k] !== planned.robot[k]))) {
    throw new Error('This route does not match the current map and robot. Run the planning preview again.');
  }
  if (planned.route.length < 2) throw new Error('A Nav2 package needs a route with at least two distinct points.');
  const robot = { name: String(robotInput?.name || 'Robot').slice(0, 80), ...planned.robot };
  const grid = occupancyGrid(world), poses = routePoses(planned.route);
  const spacing = poses.slice(1).reduce((m, p, i) => Math.min(m, Math.hypot(p.x - poses[i].x, p.y - poses[i].y)), Infinity);
  // RemovePassedGoals drops a goal once the robot is this close: half the closest spacing, between 0.25 m and Nav2's
  // own 0.7 m, so a goal is neither skipped early nor chased after the robot passed it a little wide.
  const goalRadius = r3(Math.min(0.7, Math.max(0.25, (Number.isFinite(spacing) ? spacing : 1.4) / 2)));
  const radius = Math.hypot(robot.width, robot.depth) / 2, name = lineText(world.name) || 'Room';
  const tight = tightestPoint(world, planned.route, radius);
  const route = { frame_id: 'map', algorithm: planned.algorithm, distance_m: r3(planned.distance), seconds_at_planned_speed: Math.round(planned.travelSeconds * 10) / 10, goal: planned.goal ? { x: r3(planned.goal.x), y: r3(-planned.goal.z) } : null, start: poses[0], poses };
  const text = {
    'nav2-map.yaml': `image: nav2-map.pgm\nmode: trinary\nresolution: ${grid.resolution}\norigin: [${grid.origin[0]}, ${grid.origin[1]}, 0.0]\nnegate: 0\noccupied_thresh: 0.65\nfree_thresh: 0.196\n`,
    'route-poses.json': JSON.stringify(route, null, 2) + '\n',
    'bt/navigate-route.jazzy.xml': behaviourTree('jazzy', goalRadius, name),
    'bt/navigate-route.humble.xml': behaviourTree('humble', goalRadius, name),
    'nav2-params-override.yaml': paramsOverride(robot, radius, name),
    'LICENSE.nav2.txt': NAV2_LICENSE_TEXT,
  };
  const files = [{ path: 'nav2-map.pgm', bytes: pgmBytes(grid), encoding: 'pgm-rle' }];
  for (const [path, value] of Object.entries(text)) files.push({ path, bytes: new TextEncoder().encode(value), encoding: 'text', text: value });
  for (const f of files) f.sha256 = await sha256(f.bytes);
  // The runner carries the original executable-input checksums. Rehashing an edited folder manifest cannot make
  // a different route/map pass this check. The original download also anchors the complete manifest for --verify.
  const inputs = files.map(f => ({ path: f.path, bytes: f.bytes.length, sha256: f.sha256 }));
  const extra = {
    'run_route.py': RUNNER.replace('__EXPECTED_INPUTS__', () => JSON.stringify(inputs)),
    'README.txt': readmeText({ world, name, robot, radius, grid, route, goalRadius, now, tight }),
  };
  for (const [path, value] of Object.entries(extra)) {
    const bytes = new TextEncoder().encode(value);
    files.push({ path, bytes, encoding: 'text', text: value, sha256: await sha256(bytes) });
  }
  const list = files.map(f => ({ path: f.path, bytes: f.bytes.length, sha256: f.sha256 }));
  const build = (await sha256(new TextEncoder().encode(list.map(f => `${f.sha256}  ${f.path}\n`).join('')))).slice(0, 12);
  const manifest = {
    schema: NAV2_PACKAGE_SCHEMA, version: `${PACKAGE_VERSION}+${build}`, exportedAt: now.toISOString(), source: 'BrainSNN Workspace', folder: `brainsnn-${slug(world)}-nav2`,
    site: { name: world.name, provenance: world.provenance, scaleReviewed: world.scaleReviewed, mapReviewed: world.mapReviewed, width_m: world.width, depth_m: world.depth, objects: grid.objects },
    map: { frame_id: 'map', resolution_m: grid.resolution, pixels: [grid.width, grid.height], origin: grid.origin, convention: 'ROS x = BrainSNN x, ROS y = -BrainSNN z (REP-103, z up). A one-cell occupied border surrounds the room.', freeCells: grid.free, occupiedCells: grid.occupied, encoding: { floor: 'free', obstacle: 'occupied', unknown: 'occupied', 'no-go': 'occupied', outsideFloor: 'occupied' } },
    robot: { ...robot, footprint_m: footprint(robot), inflation_radius_m: r3(radius + robot.margin) },
    checks: { tightestPoint: tight, marginPlanned_m: robot.margin, note: 'Clearance beyond the circle through the robot corners, at the tightest route point or segment midpoint.' },
    route: { kind: route.goal ? 'goal' : 'coverage', algorithm: route.algorithm, poses: poses.length, minSpacing_m: MIN_POSE_SPACING, distance_m: route.distance_m, goalRadius_m: goalRadius },
    behaviourTrees: { source: "Nav2's navigate_through_poses_w_replanning_and_recovery.xml (Apache-2.0), RemovePassedGoals radius changed", distros: BT_DISTROS, licenseFile: 'LICENSE.nav2.txt' },
    files: list,
    // nav2Executed is about this package: BrainSNN never runs a customer's export. formatTested is what BrainSNN ran.
    claims: { nav2Executed: false, physicalRobotValidated: false, safetyCertified: false, motorCommandsFromBrainSNN: false },
    formatTested: FORMAT_TESTED,
    limitations: limitations(route),
  };
  const manifestText = JSON.stringify(manifest, null, 2) + '\n';
  return { manifest, manifestText, grid, route, files, fileName: nav2FileName(world) };
}

// What BrainSNN has run, end to end: tests/world/nav2_loopback_run.sh. Update it when you run it again.
export const FORMAT_TESTED = Object.freeze({ date: '2026-12-15', sourceCommit: 'accfaa2dfcc638518c660bf14c6cd366bc4c67a8', ros: 'Jazzy', nav2: 'nav2_bringup tb3_loopback_simulation (no physics)', room: 'BrainSNN sample room, route to a goal', result: 'SUCCEEDED in 91 s, no recoveries', runnerUpdate: 'Original recorded loopback run predates the input-integrity and execution-deadline guards; those guards have executable stand-in regressions.', notTested: ['Humble', 'a physical robot', 'a coverage route end to end', 'the updated guarded runner in native Nav2'] });

const LIMITATIONS = [
  "Built from BrainSNN's reviewed planning map: boxes with the measured footprint, not scanned surfaces. Check the map against the building before a run.",
  'Unknown areas, no-go zones and everything outside the reviewed floor are occupied cells, as in the BrainSNN planner.',
  'BrainSNN ran a package made this way in Nav2 (ROS 2 Jazzy, loopback simulator, no physics) and the route succeeded. This package has not been run, and none has been run on Humble or on a robot.',
  'Nav2 plans its own path between the poses with your planner and controller; it can differ from the BrainSNN route.',
  'The runner sends nothing unless --execute is given. A person must watch the robot with the emergency stop in reach.',
  'Not a safety certification.',
];

const COVERAGE_NOTE = "This is BrainSNN's floor-coverage preview, thinned to poses at least 0.5 m apart. Nav2 drives from pose to pose; it is not a coverage controller.";
const limitations = route => (route.goal ? LIMITATIONS : [COVERAGE_NOTE, ...LIMITATIONS]);

function footprint(robot) {
  const x = r3(robot.depth / 2), y = r3(robot.width / 2);
  return [[x, y], [x, -y], [-x, -y], [-x, y]];
}

function paramsOverride(robot, radius, name) {
  const fp = JSON.stringify(footprint(robot)).replace(/,/g, ', '), inflation = r3(radius + robot.margin);
  const costmap = which => `${which}:\n  ${which}:\n    ros__parameters:\n      footprint: "${fp}"\n      footprint_padding: 0.0\n      inflation_layer:\n        inflation_radius: ${inflation}\n`;
  return `# BrainSNN robot settings for ${name}. Merge these into your own Nav2 parameters file; this is not a full
# Nav2 configuration. Footprint: ${robot.width} m wide by ${robot.depth} m long, base_link at its centre, x forward.
# Inflation: the corners' circle (${r3(radius)} m) plus the ${robot.margin} m clearance margin BrainSNN planned with.
# BrainSNN timed the route at ${robot.speed} m/s; set your controller's maximum speed to match before comparing times.
${costmap('local_costmap')}${costmap('global_costmap')}`;
}

/** Nav2's stock navigate-through-poses tree for the distro, with this route's goal radius. Only that value changes. */
function behaviourTree(distro, goalRadius, name) {
  const head = `<!--\n  BrainSNN route for ${name}: Nav2's navigate_through_poses_w_replanning_and_recovery.xml (${distro},\n  Apache-2.0, github.com/ros-navigation/navigation2) with RemovePassedGoals radius set to ${goalRadius} m: half the\n  closest spacing between this route's poses, kept between 0.25 m and 0.7 m. Nothing else is changed.\n-->\n`;
  if (distro === 'humble') return `${head}<root main_tree_to_execute="MainTree">
  <BehaviorTree ID="MainTree">
    <RecoveryNode number_of_retries="6" name="NavigateRecovery">
      <PipelineSequence name="NavigateWithReplanning">
        <RateController hz="0.333">
          <RecoveryNode number_of_retries="1" name="ComputePathThroughPoses">
            <ReactiveSequence>
              <RemovePassedGoals input_goals="{goals}" output_goals="{goals}" radius="${goalRadius}"/>
              <ComputePathThroughPoses goals="{goals}" path="{path}" planner_id="GridBased"/>
            </ReactiveSequence>
            <ClearEntireCostmap name="ClearGlobalCostmap-Context" service_name="global_costmap/clear_entirely_global_costmap"/>
          </RecoveryNode>
        </RateController>
        <RecoveryNode number_of_retries="1" name="FollowPath">
          <FollowPath path="{path}" controller_id="FollowPath"/>
          <ClearEntireCostmap name="ClearLocalCostmap-Context" service_name="local_costmap/clear_entirely_local_costmap"/>
        </RecoveryNode>
      </PipelineSequence>
      <ReactiveFallback name="RecoveryFallback">
        <GoalUpdated/>
        <RoundRobin name="RecoveryActions">
          <Sequence name="ClearingActions">
            <ClearEntireCostmap name="ClearLocalCostmap-Subtree" service_name="local_costmap/clear_entirely_local_costmap"/>
            <ClearEntireCostmap name="ClearGlobalCostmap-Subtree" service_name="global_costmap/clear_entirely_global_costmap"/>
          </Sequence>
          <Spin spin_dist="1.57"/>
          <Wait wait_duration="5"/>
          <BackUp backup_dist="0.30" backup_speed="0.05"/>
        </RoundRobin>
      </ReactiveFallback>
    </RecoveryNode>
  </BehaviorTree>
</root>
`;
  return `${head}<root BTCPP_format="4" main_tree_to_execute="MainTree">
  <BehaviorTree ID="MainTree">
    <RecoveryNode number_of_retries="6" name="NavigateRecovery">
      <PipelineSequence name="NavigateWithReplanning">
        <ControllerSelector selected_controller="{selected_controller}" default_controller="FollowPath" topic_name="controller_selector"/>
        <PlannerSelector selected_planner="{selected_planner}" default_planner="GridBased" topic_name="planner_selector"/>
        <RateController hz="0.333">
          <RecoveryNode number_of_retries="1" name="ComputePathThroughPoses">
            <ReactiveSequence>
              <RemovePassedGoals input_goals="{goals}" output_goals="{goals}" radius="${goalRadius}"/>
              <ComputePathThroughPoses goals="{goals}" path="{path}" planner_id="{selected_planner}" error_code_id="{compute_path_error_code}"/>
            </ReactiveSequence>
            <Sequence>
              <WouldAPlannerRecoveryHelp error_code="{compute_path_error_code}"/>
              <ClearEntireCostmap name="ClearGlobalCostmap-Context" service_name="global_costmap/clear_entirely_global_costmap"/>
            </Sequence>
          </RecoveryNode>
        </RateController>
        <RecoveryNode number_of_retries="1" name="FollowPath">
          <FollowPath path="{path}" controller_id="{selected_controller}" error_code_id="{follow_path_error_code}"/>
          <Sequence>
            <WouldAControllerRecoveryHelp error_code="{follow_path_error_code}"/>
            <ClearEntireCostmap name="ClearLocalCostmap-Context" service_name="local_costmap/clear_entirely_local_costmap"/>
          </Sequence>
        </RecoveryNode>
      </PipelineSequence>
      <Sequence>
        <Fallback>
          <WouldAControllerRecoveryHelp error_code="{follow_path_error_code}"/>
          <WouldAPlannerRecoveryHelp error_code="{compute_path_error_code}"/>
        </Fallback>
        <ReactiveFallback name="RecoveryFallback">
          <GoalUpdated/>
          <RoundRobin name="RecoveryActions">
            <Sequence name="ClearingActions">
              <ClearEntireCostmap name="ClearLocalCostmap-Subtree" service_name="local_costmap/clear_entirely_local_costmap"/>
              <ClearEntireCostmap name="ClearGlobalCostmap-Subtree" service_name="global_costmap/clear_entirely_global_costmap"/>
            </Sequence>
            <Spin spin_dist="1.57" error_code_id="{spin_error_code}"/>
            <Wait wait_duration="5.0"/>
            <BackUp backup_dist="0.30" backup_speed="0.15" error_code_id="{backup_error_code}"/>
          </RoundRobin>
        </ReactiveFallback>
      </Sequence>
    </RecoveryNode>
  </BehaviorTree>
</root>
`;
}

function readmeText({ world, name, robot, radius, grid, route, goalRadius, now, tight }) {
  const kinds = world.objects.reduce((m, o) => (m[o.kind] = (m[o.kind] || 0) + 1, m), {});
  return `BrainSNN Nav2 site package: ${name}
Made by the BrainSNN Workspace on ${now.toISOString().slice(0, 10)} from ${/^[aeiou]/.test(world.provenance) ? 'an' : 'a'} ${world.provenance}, reviewed map.

WHAT IS HERE
  nav2-map.pgm, nav2-map.yaml   Occupancy map for Nav2's map_server: ${grid.width} x ${grid.height} cells of ${grid.resolution} m.
                                The room is ${world.width} m x ${world.depth} m with ${world.objects.length} objects (${Object.entries(kinds).map(([k, n]) => `${n} ${k}`).join(', ') || 'none'}).
  route-poses.json              The BrainSNN route as ${route.poses.length} poses in the map frame (${route.distance_m} m, ${route.algorithm}).
  bt/navigate-route.jazzy.xml   Nav2's stock navigate-through-poses behaviour tree for Jazzy (BehaviorTree.CPP 4),
  bt/navigate-route.humble.xml  and for Humble (BehaviorTree.CPP 3), with the goal radius set to ${goalRadius} m.
  nav2-params-override.yaml     The robot footprint (${robot.width} x ${robot.depth} m) and inflation (${r3(radius + robot.margin)} m) to merge
                                into your own Nav2 parameters.
  LICENSE.nav2.txt              Nav2 attribution, changes and the complete Apache-2.0 license for its behavior trees.
  run_route.py                  Checks its original route/map inputs, then sends the route to a running Nav2.
                                It is a dry run unless you add --execute; --timeout bounds startup and execution.
  manifest.json                 The SHA-256 of every file above. Check the folder at any time:
                                  python3 <the .py file you downloaded> --verify <this folder>

TIGHTEST POINT
  ${tight ? `${tight.clearance_m} m of clearance beyond the robot's corners at x ${tight.x}, y ${tight.y}${tight.why.length ? ` (next to ${tight.why.map(lineText).join(', ')})` : ''}.
  BrainSNN planned with a ${robot.margin} m margin. If your controller swings wider than this in turns, test this spot first.` : 'No route point to check.'}

COORDINATES
  The map frame's origin is the room's corner at BrainSNN X 0, Z 0. ROS x is BrainSNN X; ROS y is minus BrainSNN Z
  (REP-103, z up). The robot starts at x ${route.start.x}, y ${route.start.y}, facing yaw ${route.start.yaw} rad.

RUN IT (ROS 2 Humble or Jazzy, with Nav2 installed)
  1. Merge nav2-params-override.yaml into your Nav2 parameters, then start Nav2 with this map:
       ros2 launch nav2_bringup bringup_launch.py map:=$PWD/nav2-map.yaml params_file:=<your merged params>
  2. Put the robot at the start pose above. Check the plan without moving anything:
       python3 run_route.py
  3. With a person watching the robot and the emergency stop in reach:
       python3 run_route.py --execute
     It sets the start pose, waits for Nav2, sends the poses with the tree for your ROS_DISTRO and writes
     run-report.json. Use --mode waypoints to visit the poses one at a time instead. --timeout defaults to 1800 s;
     a timeout requests cancellation, then stops the runner after at most 4 s of cleanup. External Nav2 keeps
     running, so a timed-out report is not proof that a physical robot stopped; retain its local watchdog and stop.
     Nav2 stops starting up if it gets no start pose within about a minute, so start the runner first or within
     that minute; it waits for Nav2. Without AMCL (another localizer, or a simulator), add --localizer robot_localization.

TRY IT IN SIMULATION FIRST (ROS 2 Jazzy)
  Nav2's loopback simulator runs the whole stack on this map with no robot and no physics:
       ros2 launch nav2_bringup tb3_loopback_simulation.launch.py map:=$PWD/nav2-map.yaml params_file:=<your merged params> use_rviz:=False
       python3 run_route.py --execute --localizer robot_localization

WHAT THIS IS NOT
${limitations(route).map(l => `  - ${l}`).join('\n')}
`;
}

// The runner the package writes. It imports ROS 2 only after --execute, so a dry run needs plain python3.
const RUNNER = String.raw`#!/usr/bin/env python3
"""Send the BrainSNN route in this folder to a running Nav2 (ROS 2 Humble or Jazzy).

    python3 run_route.py                 # dry run: prints the poses, sends nothing
    python3 run_route.py --execute       # sets the start pose, waits for Nav2, sends the route
    python3 run_route.py --execute --mode waypoints     # visit the poses one at a time (FollowWaypoints)
    python3 run_route.py --execute --bt my_tree.xml     # your own behaviour tree
    python3 run_route.py --help

Exit codes: 0 finished (or dry run), 2 bad arguments or files, 3 Nav2 did not finish the route.
"""
import argparse
import hashlib
import json
import math
import os
import pathlib
import signal
import subprocess
import sys
import time

HERE = pathlib.Path(__file__).resolve().parent
TREES = {'humble': 'humble', 'jazzy': 'jazzy'}
EXPECTED_INPUTS = json.loads(r'''__EXPECTED_INPUTS__''')


def verify_inputs():
    """Bind navigation inputs to the original export before importing ROS or sending anything."""
    try:
        manifest = json.loads((HERE / 'manifest.json').read_text(encoding='utf-8'))
        files = manifest['files']
        expected_paths = [item['path'] for item in EXPECTED_INPUTS] + ['run_route.py', 'README.txt']
        if manifest.get('schema') != 'brainsnn.nav2-site-package.v1' or [item['path'] for item in files] != expected_paths:
            raise ValueError('the manifest file list does not match the original export')
        for expected, declared in zip(EXPECTED_INPUTS, files):
            if declared != expected:
                raise ValueError(f"{expected['path']}: manifest differs from the original export")
        for item in files:
            file = (HERE / item['path']).resolve()
            if HERE not in file.parents or not file.is_file() or file.stat().st_size != item['bytes']:
                raise ValueError(f"{item['path']}: missing, unsafe or changed size")
            if not isinstance(item['bytes'], int) or not 0 <= item['bytes'] <= 16 * 1024 * 1024:
                raise ValueError('invalid file size')
            if hashlib.sha256(file.read_bytes()).hexdigest() != item['sha256']:
                raise ValueError(f"{item['path']}: checksum changed")
        build = hashlib.sha256(''.join(f"{item['sha256']}  {item['path']}\n" for item in files).encode()).hexdigest()[:12]
        if manifest.get('version') != '1.0.0+' + build:
            raise ValueError('the manifest version does not match its files')
        return manifest
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise ValueError(f'Package integrity check failed: {error}. Export the package again.') from error


def load_route():
    return json.loads((HERE / 'route-poses.json').read_text(encoding='utf-8'))


def run_report(args, route, manifest, outcome, started, tree):
    report = {'schema': 'brainsnn.nav2-run.v1', 'result': outcome, 'seconds': round(time.monotonic() - started, 1),
              'mode': args.mode, 'distro': args.distro, 'behaviourTree': tree, 'poses': len(route['poses']),
              'package': manifest['version']}
    (HERE / 'run-report.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')


def stop_child(child):
    """Give cancellation a bounded chance, then stop only this runner's child process group."""
    if child.poll() is not None:
        return
    for sig, wait in ((signal.SIGINT, 2.0), (signal.SIGTERM, 1.0), (getattr(signal, 'SIGKILL', signal.SIGTERM), 1.0)):
        try:
            if os.name == 'posix':
                os.killpg(child.pid, sig)
            elif sig == signal.SIGINT:
                child.terminate()
            else:
                child.kill()
            child.wait(timeout=wait)
            return
        except ProcessLookupError:
            return
        except subprocess.TimeoutExpired:
            continue


def supervise(argv, args, route, manifest, tree):
    # BasicNavigator's startup/server waits are blocking. Bound the entire ROS process, including startup,
    # cancellation and cleanup, instead of promising a timeout that only starts after an action is accepted.
    started = time.monotonic()
    env = dict(os.environ, BRAINSNN_NAV2_WORKER='1')
    run_report(args, route, manifest, 'STARTING', started, tree)
    child = subprocess.Popen([sys.executable, str(pathlib.Path(__file__).resolve()), *argv, '--_worker'],
                             env=env, start_new_session=(os.name == 'posix'))
    try:
        code = child.wait(timeout=args.timeout)
        if code not in (0, 2, 3):
            run_report(args, route, manifest, 'ERROR', started, tree)
            return 3
        if code == 2:
            run_report(args, route, manifest, 'INPUT_REJECTED', started, tree)
        return code
    except subprocess.TimeoutExpired:
        outcome = 'TIMED_OUT'
        print('Timed out: requesting cancellation and stopping the route runner.', file=sys.stderr)
    except KeyboardInterrupt:
        outcome = 'CANCELED'
        print('Interrupted: requesting cancellation and stopping the route runner.', file=sys.stderr)
    stop_child(child)
    run_report(args, route, manifest, outcome, started, tree)
    return 3


def tree_for(distro, override):
    if override:
        if not pathlib.Path(override).is_file():
            raise ValueError(f'No behaviour tree file at {override!r}.')
        return str(pathlib.Path(override).resolve())
    family = TREES.get((distro or '').lower())
    if not family:
        raise ValueError(f'No packaged behaviour tree for ROS distro {distro!r}. This package has Humble and Jazzy trees; '
                         'pass --distro humble or --distro jazzy, or --bt with a tree for your distro.')
    return str(HERE / 'bt' / f'navigate-route.{family}.xml')


def send_start_pose(nav, pose, localizer, wait=120.0):
    """Set the start pose so that it arrives.

    BasicNavigator publishes it once, and a message sent before anything subscribes is lost. With AMCL it sends it
    again until AMCL answers; with any other localizer it never does, and Nav2 gives up starting after about a minute
    without a map frame. So wait for a subscriber (Nav2 may still be starting), then send it, three times when no AMCL
    will confirm it."""
    publisher = getattr(nav, 'initial_pose_pub', None)
    deadline = time.time() + wait
    while publisher is not None and publisher.get_subscription_count() == 0 and time.time() < deadline:
        time.sleep(0.2)
    for _ in range(1 if localizer == 'amcl' else 3):
        nav.setInitialPose(pose)
        time.sleep(0.3)


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    ap = argparse.ArgumentParser(description='Send the BrainSNN route to a running Nav2. A dry run unless --execute.')
    ap.add_argument('--execute', action='store_true', help='send the route; a person must watch the robot')
    ap.add_argument('--mode', choices=['through-poses', 'waypoints'], default='through-poses')
    ap.add_argument('--distro', default=os.environ.get('ROS_DISTRO', 'jazzy'), help='humble or jazzy (default: $ROS_DISTRO)')
    ap.add_argument('--bt', help='a behaviour tree file to use instead of the packaged one')
    ap.add_argument('--localizer', default='amcl', help="the localizer Nav2 waits for (default amcl). Use robot_localization when nothing runs AMCL, as in Nav2's loopback simulator")
    ap.add_argument('--no-initial-pose', action='store_true', help='do not set the start pose (the robot is already localized)')
    ap.add_argument('--timeout', type=float, default=1800.0, help='deadline for startup and route execution, 0 < seconds <= 86400 (default 1800)')
    ap.add_argument('--_worker', action='store_true', help=argparse.SUPPRESS)
    args = ap.parse_args(argv)
    if not math.isfinite(args.timeout) or not 0 < args.timeout <= 86400:
        ap.error('--timeout must be finite, greater than zero and at most 86400 seconds')
    if args._worker and (not args.execute or os.environ.get('BRAINSNN_NAV2_WORKER') != '1'):
        ap.error('the internal worker must be started by the bounded runner')
    try:
        manifest = verify_inputs()
        route = load_route()
    except (OSError, ValueError) as error:
        print(error, file=sys.stderr)
        return 2
    poses = route['poses']
    if route.get('frame_id') != 'map' or len(poses) < 2:
        print('route-poses.json needs at least two poses in the map frame.', file=sys.stderr)
        return 2
    try:
        tree = tree_for(args.distro, args.bt) if args.mode == 'through-poses' else None
    except ValueError as error:
        print(error, file=sys.stderr)
        return 2
    if args.execute and not args._worker:
        return supervise(argv, args, route, manifest, tree)
    print(f"BrainSNN route: {len(poses)} poses, {route['distance_m']} m ({route['algorithm']}). Mode: {args.mode}.")
    if tree:
        print(f'Behaviour tree: {tree}')
    if not args.execute:
        for i, p in enumerate(poses[:12]):
            print(f"  {i:4d}  x {p['x']:8.3f}  y {p['y']:8.3f}  yaw {p['yaw']:7.4f}")
        if len(poses) > 12:
            print(f'  ... and {len(poses) - 12} more')
        print('Dry run: nothing was sent. Add --execute when a person is watching the robot and the emergency stop is in reach.')
        return 0

    import rclpy
    from geometry_msgs.msg import PoseStamped
    from nav2_simple_commander.robot_navigator import BasicNavigator, TaskResult

    rclpy.init()
    nav = BasicNavigator()

    def stamped(p):
        ps = PoseStamped()
        ps.header.frame_id = 'map'
        ps.header.stamp = nav.get_clock().now().to_msg()
        ps.pose.position.x = float(p['x'])
        ps.pose.position.y = float(p['y'])
        ps.pose.orientation.z = math.sin(p['yaw'] / 2)
        ps.pose.orientation.w = math.cos(p['yaw'] / 2)
        return ps

    started = time.monotonic()
    outcome = 'UNKNOWN'
    try:
        if not args.no_initial_pose:
            send_start_pose(nav, stamped(route['start']), args.localizer)
        nav.waitUntilNav2Active(localizer=args.localizer)
        goals = [stamped(p) for p in poses[1:]]
        if args.mode == 'waypoints':
            nav.followWaypoints(goals)
        else:
            nav.goThroughPoses(goals, behavior_tree=tree)
        while not nav.isTaskComplete():
            if time.monotonic() - started > args.timeout:
                nav.cancelTask()
                outcome = 'TIMED_OUT'
                print('Timed out: the route was cancelled.', file=sys.stderr)
                break
            time.sleep(0.5)
        result = nav.getResult()
        if outcome != 'TIMED_OUT':
            outcome = result.name if hasattr(result, 'name') else str(result)
        print(f'Nav2 result: {outcome} after {time.monotonic() - started:.0f} s.')
        return 0 if result == TaskResult.SUCCEEDED and outcome != 'TIMED_OUT' else 3
    except KeyboardInterrupt:
        outcome = 'CANCELED'
        nav.cancelTask()
        return 3
    finally:
        run_report(args, route, manifest, outcome, started, tree)
        nav.destroy_node() if hasattr(nav, 'destroy_node') else None
        rclpy.shutdown()


if __name__ == '__main__':
    sys.exit(main())
`;

/** The downloadable Python file: writes the package folder, or checks one (--verify). Standard library only. */
export async function nav2Script(worldInput, robotInput, result = null, options = {}) {
  const pkg = await nav2Package(worldInput, robotInput, result, options);
  const embedded = {
    manifest: pkg.manifestText,
    files: pkg.files.map(f => f.encoding === 'pgm-rle'
      ? { path: f.path, encoding: 'pgm-rle', width: pkg.grid.width, height: pkg.grid.height, data: runLength(pkg.grid.cells) }
      : { path: f.path, encoding: 'text', data: f.text }),
  };
  const json = JSON.stringify(embedded).replace(/'/g, '\\u0027');
  const m = pkg.manifest;
  const header = `"""BrainSNN Nav2 site package: ${lineText(m.site.name) || 'Room'} (version ${m.version})

Made by the BrainSNN Workspace on ${m.exportedAt.slice(0, 10)} from ${/^[aeiou]/.test(m.site.provenance) ? 'an' : 'a'} ${m.site.provenance}, reviewed map, ${m.site.width_m} m x ${m.site.depth_m} m.
Robot: ${lineText(m.robot.name)}, ${m.robot.width} x ${m.robot.depth} m. Route: ${m.route.poses} poses, ${m.route.distance_m} m.`;
  return `#!/usr/bin/env python3\n${header}\n${PY_BODY.replaceAll('THIS_FILE.py', pkg.fileName).replace('__FOLDER__', m.folder).replace('__PACKAGE_JSON__', () => json)}`;
}

const PY_BODY = String.raw`
What this does: it writes a folder a ROS 2 team can load into Nav2: the occupancy map, the route as poses, Nav2's
behaviour tree for Humble and Jazzy, the robot footprint, a runner and a manifest with the SHA-256 of every file.
It needs only python3. Nothing here moves a robot; run_route.py in the folder sends the route only with --execute.

    python3 THIS_FILE.py                   # writes ./__FOLDER__ and checks every file against the manifest
    python3 THIS_FILE.py --out DIR         # writes DIR instead
    python3 THIS_FILE.py --verify DIR      # checks a written folder: exit 1 if any file is missing or changed
    python3 THIS_FILE.py --check           # checks this file's contents without writing anything

Then read README.txt in the folder.
"""
import argparse
import hashlib
import json
import pathlib
import re
import sys

PACKAGE = json.loads(r'''__PACKAGE_JSON__''')
MANIFEST = json.loads(PACKAGE['manifest'])
VALUES = {'f': 254, 'o': 0, 'u': 205}


def file_bytes(spec):
    if spec['encoding'] == 'text':
        return spec['data'].encode('utf-8')
    if spec['encoding'] == 'pgm-rle':
        cells = bytearray()
        for letter, count in re.findall(r'([fou])(\d+)', spec['data']):
            cells += bytes([VALUES[letter]]) * int(count)
        if len(cells) != spec['width'] * spec['height']:
            raise ValueError(f"{spec['path']}: {len(cells)} cells, expected {spec['width'] * spec['height']}")
        return f"P5\n{spec['width']} {spec['height']}\n255\n".encode('ascii') + bytes(cells)
    raise ValueError(f"unknown encoding {spec['encoding']!r}")


def build():
    """Every file's bytes, checked against the manifest's SHA-256 before anything is written."""
    out, expected = {}, {f['path']: f for f in MANIFEST['files']}
    for spec in PACKAGE['files']:
        data = file_bytes(spec)
        want = expected.get(spec['path'])
        if not want or hashlib.sha256(data).hexdigest() != want['sha256'] or len(data) != want['bytes']:
            raise ValueError(f"{spec['path']} does not match the manifest")
        out[spec['path']] = data
    if set(out) != set(expected):
        raise ValueError('the manifest and the files disagree')
    out['manifest.json'] = PACKAGE['manifest'].encode('utf-8')
    return out


def safe_path(root, rel):
    target = (root / rel).resolve()
    if root.resolve() not in target.parents:
        raise ValueError(f'unsafe path in package: {rel!r}')
    return target


def verify(folder):
    root = pathlib.Path(folder)
    try:
        manifest = json.loads((root / 'manifest.json').read_text(encoding='utf-8'))
    except (OSError, ValueError) as error:
        print(f'{root}: no readable manifest.json ({error}).', file=sys.stderr)
        return 1
    if manifest != MANIFEST:
        print(f'{root}: manifest.json differs from the original download. Do not run this package.', file=sys.stderr)
        return 1
    problems = []
    for entry in manifest.get('files', []):
        path = safe_path(root, entry['path'])
        if not path.is_file():
            problems.append(f"missing  {entry['path']}")
            continue
        data = path.read_bytes()
        if len(data) != entry['bytes'] or hashlib.sha256(data).hexdigest() != entry['sha256']:
            problems.append(f"changed  {entry['path']}")
    for line in problems:
        print(line, file=sys.stderr)
    if problems:
        print(f"{root}: {len(problems)} of {len(manifest.get('files', []))} files fail the check. Do not run this package.", file=sys.stderr)
        return 1
    print(f"{root}: all {len(manifest['files'])} files match manifest {manifest.get('version')}.")
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description='Write or check a BrainSNN Nav2 site package.')
    ap.add_argument('--out', default=MANIFEST['folder'], help='folder to write (default: %(default)s)')
    ap.add_argument('--verify', metavar='DIR', help='check a written folder against its manifest')
    ap.add_argument('--check', action='store_true', help="check this file's contents without writing")
    ap.add_argument('--force', action='store_true', help='overwrite files in an existing folder')
    args = ap.parse_args(argv)
    if args.verify:
        return verify(args.verify)
    try:
        files = build()
    except ValueError as error:
        print(f'This file is damaged: {error}. Download it again.', file=sys.stderr)
        return 1
    if args.check:
        print(f"OK: {len(files) - 1} files match manifest {MANIFEST['version']}.")
        return 0
    root = pathlib.Path(args.out)
    if root.exists() and any(root.iterdir()) and not args.force:
        print(f'{root} already has files. Use --out for a new folder or --force to overwrite.', file=sys.stderr)
        return 2
    for rel, data in files.items():
        path = safe_path(root, rel)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    (root / 'run_route.py').chmod(0o755)
    status = verify(root)
    if status == 0:
        print(f'Wrote {root}. Read {root / "README.txt"} next.')
    return status


if __name__ == '__main__':
    sys.exit(main())
`;
