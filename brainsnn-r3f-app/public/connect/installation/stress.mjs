/**
 * Independent simulated fault injections. Each case starts from a fresh
 * fixture, observes a real rule and reruns it after a simulated correction.
 * Resolution here means passing that rule only. No site data or work orders.
 */
import { checks, phonePreview, planRooms, requirements } from './planner.mjs';
import { acknowledgeField, approveField, openField, photoSha256, recordField } from './field.mjs';

const survey = (room, override = {}) => ({
  room, sourceId: 'drill-' + room, dimensions: {
    width: 440 + room % 21, height: 585 + room % 35, depth: 540 + room % 17, swing: 480 + room % 40,
    vent: 60 + room % 10, service: 650 + room % 60, route: 620 + room % 45, ...override,
  },
});
const nextRoom = room => room % 100 === 10 ? room - 1 : room + 1;

// A thrown error counts only when it matches the expected validation rule.
// Unexpected exceptions propagate instead of being reported as a success.
function rejected(attempt, expected) {
  try {
    attempt();
  } catch (error) {
    if (!expected.test(error.message)) throw error;
    return error.message;
  }
  return '';
}

function capture(room) {
  const width = survey(room).dimensions.width / 1000;
  const hit = (x, time) => ({ point: [x, 0, 0], camera: [x + (time > 2 ? .4 : 0), 0, 1],
    time, tracking: 'normal', depthResidualM: .006 });
  return { schema: 'brainsnn.phone-span.v1', source: 'arkit-lidar', units: 'm', metricVerified: false,
    sessionId: '78d263b6-b39c-41da-85de-' + String(room).padStart(12, '0'),
    passes: [{ a: hit(0, 1), b: hit(width, 2) }, { a: hit(0, 3), b: hit(width, 4) }] };
}

function captureDrills(add) {
  const cases = [
    ['Tracking lost at the right edge', 'Wait for normal tracking and repeat both views.', /Tracking/,
      r => { r.passes[0].b.tracking = 'limited'; }],
    ['Camera inside 35 cm', 'Step back until both endpoints are in range.', /35 cm/,
      r => { r.passes[0].a.camera[2] = .25; }],
    ['Back edge more than 3 m away', 'Move closer before marking the back edge.', /35 cm/,
      r => { r.passes[1].b.camera[2] = 3.2; }],
    ['LiDAR return 45 mm off the surface', 'Aim at the solid face away from the recess.', /depth/,
      r => { r.passes[0].a.depthResidualM = .045; }],
    ['Missing LiDAR depth check', 'Recapture both ends with depth available.', /depth/,
      r => { r.passes[1].a.depthResidualM = null; }],
    ['Plane capture carries LiDAR data', 'Use the matching sensor export.', /depth/,
      r => { r.source = 'arkit-plane'; }],
    ['Only one camera pass', 'Measure left to right from a second viewpoint.', /two-pass/,
      r => { r.passes.pop(); }],
    ['Both views from the same position', 'Shift sideways at least 20 cm.', /sideways/,
      r => { r.passes[1].a.camera = [0, 0, 1]; }],
    ['Camera moved straight back', 'Change the viewing angle with a lateral step.', /sideways/,
      r => { r.passes[1].b.camera = [r.passes[1].b.point[0], 0, 1.5]; }],
    ['Right target shifted 35 mm', 'Use the same right jamb on both passes.', /endpoints moved/,
      r => { r.passes[1].b.point[0] += .035; }],
    ['Views disagree by 18 mm', 'Rescan the two finished edges in better light.', /disagree/,
      r => { r.passes[1].b.point[0] -= .018; }],
    ['Timestamps out of sequence', 'Record A then B twice in one session.', /in order/,
      r => { r.passes[1].a.time = 1.5; }],
    ['Survey paused for two minutes', 'Restart and finish the passes within 90 seconds.', /90 seconds/,
      r => { r.passes[1].b.time = 123; }],
    ['Millimetres sent as phone units', 'Export the original coordinates in metres.', /metres/,
      r => { r.units = 'mm'; }],
    ['Span below the 20 cm pilot limit', 'Measure the full opening instead of the trim.', /0.20/,
      r => { for (const p of r.passes) p.b.point[0] = .14; }],
    ['Phone estimate labelled verified', 'Preserve estimate status for independent review.', /two-pass/,
      r => { r.metricVerified = true; }],
    ['Capture missing its session identifier', 'Restore the complete capture session.', /two-pass/,
      r => { r.sessionId = ''; }],
    ['Cropped 3D endpoint', 'Use the original three coordinates.', /position is invalid/,
      r => { r.passes[0].a.point.pop(); }],
    ['Second pass missing its last hit', 'Capture the final corner before exporting.', /fields/,
      r => { delete r.passes[1].b; }],
    ['Typed distances added to the raw capture', 'Supply the unedited two-pass camera file.', /fields/,
      r => { r.lengthsM = [.43, .43]; }],
  ];
  for (const [fault, remedy, expected, inject] of cases) {
    add(fault, remedy, room => {
      const raw = capture(room);
      inject(raw);
      const finding = rejected(() => phonePreview(raw), expected);
      const retake = capture(room);
      const preview = phonePreview(retake);
      const span = { digest: photoSha256(new TextEncoder().encode(JSON.stringify(retake))),
        source: preview.source, lengthMm: preview.widthMm, spreadMm: preview.spreadMm };
      const plan = planRooms([{ ...survey(room), spans: { width: span } }]);
      return [finding, plan.rows[0].spans.width.digest === span.digest && preview.metricVerified === false &&
        !plan.physicalValidated && !plan.hold];
    });
  }
}

function fitDrills(add) {
  for (const [key, fault, remedy] of [
    ['width', 'Filler hides the left jamb', 'Confirm the minimum finished width.'],
    ['height', 'Top rail absent from the scan', 'Check the lowest underside of the rail.'],
    ['depth', 'Plug projection unmeasured', 'Record usable depth with the plug in place.'],
    ['swing', 'Door sweep not observed', 'Check the full opening arc beside the wall.'],
    ['vent', 'Rear air gap out of view', 'Check the gap from a second side.'],
    ['service', 'Maintenance space omitted', 'Confirm clear access in front of the unit.'],
    ['route', 'Lift entrance not surveyed', 'Check the narrowest delivery opening.'],
  ]) {
    add(fault, remedy, room => {
      const before = planRooms([survey(room, { [key]: null })]).rows[0];
      const after = planRooms([survey(room)]).rows[0];
      return [before.action === 'recheck' && before.missing.includes(key) && before.issue,
        after.action === 'direct' && after.dimensions[key] >= requirements.M40[key]];
    });
  }
  // Exercise both compact substitution and proposed changes beyond compact fit.
  for (const [fault, dimensions, action, remedy] of [
    ['Trim leaves 412 mm clear', { width: 412 }, 'stock', 'Reserve the narrower M30.'],
    ['Low stone apron', { height: 554 }, 'stock', 'Select the shorter M30.'],
    ['Shallow built-in return', { depth: 507 }, 'stock', 'Use the shallower M30.'],
    ['Adjacent handle limits swing', { swing: 435 }, 'stock', 'Check the smaller door arc and reserve M30.'],
    ['Air gap below M40 minimum', { vent: 44 }, 'stock', 'Match the 44 mm gap to the compact specification.'],
    ['Desk reduces front access', { service: 565 }, 'stock', 'Reserve M30 to retain service space.'],
    ['Narrow delivery turn', { route: 529 }, 'stock', 'Allocate the smaller transport envelope.'],
    ['Both models wider than the bay', { width: 398 }, 'modify', 'Price a 32 mm opening increase for review.'],
    ['Plinth too high for either model', { height: 515 }, 'modify', 'Review 55 mm of extra height in the design.'],
    ['Back panel blocks both models', { depth: 479 }, 'modify', 'Review a 41 mm deeper recess.'],
    ['Door hits a fixed stile', { swing: 399 }, 'modify', 'Review a 51 mm increase in sweep clearance.'],
    ['Vent grille reduces the air path', { vent: 28 }, 'modify', 'Review a 22 mm increase in rear clearance.'],
    ['Narrow bay and blocked door', { width: 391, swing: 395 }, 'modify', 'Review both width and door changes together.'],
  ]) {
    add(fault, remedy, room => {
      const row = planRooms([survey(room, dimensions)], { stock: 0 }).rows[0];
      const corrected = action === 'stock' ? dimensions :
        Object.fromEntries(Object.keys(dimensions).map(key => [key, requirements.M40[key]]));
      const after = planRooms([survey(room, corrected)]).rows[0];
      const model = action === 'stock' ? 'M30' : 'M40';
      const recovered = action === 'stock' ? after.action === 'stock' && Boolean(after.stockId) :
        row.action === 'modify' && after.action === 'direct';
      return [!row.alternatives[0].feasible && row.issue, recovered && after.model === model &&
        Object.entries(after.dimensions).every(([key, mm]) => mm >= requirements[model][key])];
    });
  }
}

function allocationDrills(add) {
  // Test inventory, budget, repricing and alternative scopes in one- and
  // two-room batches. A recovery has to remove every hold and cost exactly
  // the revised allowance, with one unique allocation per compact unit.
  for (const [fault, rooms, failed, revised, cost, remedy] of [
    ['Service bay needs a compact with none left', [{ service: 570 }], { stock: 0 },
      { stock: 1 }, 45, 'Release one M30 from reserve.'],
    ['Two tight transport paths share one spare', [{ route: 530 }, { route: 535 }], { stock: 1 },
      { stock: 2 }, 90, 'Source a second compact for the other route.'],
    ['Doorway and front access compete for one unit', [{ route: 528 }, { service: 580 }], { stock: 1 },
      { stock: 2, moveCost: 52 }, 104, 'Confirm two units at C$52 per move.'],
    ['Move quote exceeds the allowance', [{ service: 552 }], { moveCost: 95, budget: 80 },
      { moveCost: 75, budget: 80 }, 75, 'Reprice the transfer at C$75.'],
    ['Spare reserved for another floor', [{ width: 410 }], { stock: 0, budget: 100 },
      { stock: 1, budget: 100 }, 45, 'Return the spare to this floor before pricing work.'],
    ['Cabinet quote exceeds the room cap', [{ height: 522 }], { modifyCost: 710, budget: 690 },
      { modifyCost: 680, budget: 690 }, 680, 'Review a C$680 cabinet quote.'],
    ['Two alterations exceed the floor budget', [{ depth: 480 }, { width: 385 }], { budget: 1200 },
      { modifyCost: 600, budget: 1200 }, 1200, 'Compare a joint quote at C$600 per room.'],
    ['Cabinet work competes with a required move', [{ width: 410 }, { service: 570 }], { stock: 1, budget: 670 },
      { stock: 1, budget: 700 }, 695, 'Review C$700 and retain the spare for service access.'],
    ['Freight costs more than cabinet work', [{ swing: 425 }], { moveCost: 780, budget: 600 },
      { moveCost: 780, modifyCost: 560, budget: 600 }, 560, 'Compare the C$560 alteration against freight.'],
    ['Two transfers priced as one', [{ vent: 42 }, { width: 413 }], { budget: 45 },
      { budget: 90 }, 90, 'Allow for both transfers in the revised plan.'],
  ]) {
    add(fault, remedy, room => {
      const batch = rooms.map((dims, i) => survey(i ? nextRoom(room) : room, dims));
      const before = planRooms(batch, failed);
      const after = planRooms(batch, revised);
      const ids = after.rows.map(row => row.stockId).filter(Boolean);
      return [before.rows.find(row => row.problem)?.problem || before.hold,
        !after.hold && after.cost === cost && new Set(ids).size === ids.length &&
        ids.length <= after.options.stock];
    });
  }
  for (const [fault, remedy, invalid, expected] of [
    ['Inventory shows a negative balance', 'Recount available units before allocating.', { stock: -2 }, /stock/],
    ['Half a unit listed as usable', 'Count only complete units in stock.', { stock: 1.5 }, /stock/],
    ['Warehouse total exceeds the project limit', 'Use the stock assigned to this project.', { stock: 980 }, /stock/],
    ['Credit entered as a move price', 'Separate the credit from the transfer charge.', { moveCost: -45 }, /moveCost/],
    ['Cabinet quote entered as text', 'Enter the whole-dollar change cost.', { modifyCost: '650 CAD' }, /modifyCost/],
    ['Budget supplied in cents', 'Convert the project cap to whole dollars.', { budget: 18500000 }, /budget/],
  ]) {
    add(fault, remedy, room => {
      const batch = [survey(room, { width: 420 })];
      const finding = rejected(() => planRooms(batch, invalid), expected);
      const after = planRooms(batch, { stock: 1, moveCost: 45, modifyCost: 650, budget: 185000 });
      return [finding, after.rows[0].stockId === 'M30-1' && !after.hold];
    });
  }
  add('Same room entered twice', 'Reconcile the surveys into one allocation.', room => {
    const row = survey(room, { depth: 501 });
    return [rejected(() => planRooms([row, row]), /unique/), planRooms([row]).counts.stock === 1];
  });
  for (const [fault, remedy, model, patch, expected] of [
    ['Compact listed wider than standard', 'Check the two model widths against the schedule.', 'M30', { width: 488 }, /exceed/],
    ['Standard vent allowance omitted', 'Restore the air gap from the project sheet.', 'M40', { vent: undefined }, /Vent gap/],
    ['Compact delivery path listed as zero', 'Enter the packaged transport clearance.', 'M30', { route: 0 }, /Delivery path/],
  ]) {
    add(fault, remedy, room => {
      const specs = { ...requirements, [model]: { ...requirements[model], ...patch } };
      const batch = [survey(room, { vent: 49 })];
      return [rejected(() => planRooms(batch, {}, specs), expected),
        planRooms(batch, {}, requirements).rows[0].model === 'M30'];
    });
  }
}

const acknowledge = (state, patch = {}) => acknowledgeField(state, {
  planId: state.plan.planId, dimensions: true, specs: true, operator: 'Drill lead', ...patch,
});
const approve = (state, patch = {}) => approveField(state, {
  planId: state.plan.planId, approver: 'Drill manager', ...patch,
});
const review = plan => approve(acknowledge(openField(plan)));

function approvalDrills(add) {
  for (const [fault, remedy, expected, attempt] of [
    ['Site dimensions unchecked', 'Confirm all seven dimensions independently.', /dimensions/,
      start => acknowledge(start, { dimensions: false })],
    ['Equipment specifications unchecked', 'Confirm both sets of minimum clearances.', /specifications/,
      start => acknowledge(start, { specs: false })],
    ['Site reviewer unnamed', 'Identify the person who checked the site.', /operator name/,
      start => acknowledge(start, { operator: ' ' })],
    ['Manager skipped the site review', 'Record the site review before manager approval.', /site and specifications/,
      start => approve(start)],
    ['Approval lacks a manager name', 'Record a named manager decision.', /approver name/,
      start => approve(acknowledge(start), { approver: '' })],
    ['Duplicate site acknowledgment', 'Keep one review for this revision.', /already been checked/,
      start => acknowledge(acknowledge(start))],
    ['Manager submitted the same approval twice', 'Retain one decision in the register.', /already recorded/,
      start => approve(approve(acknowledge(start)))],
    ['Prior revision attached to the site check', 'Check the current revision with the operator.', /plan changed/,
      start => acknowledge(start, { planId: 'earlier' })],
    ['Old approval applied to a new plan', 'Request approval against the current plan ID.', /plan changed/,
      start => approve(acknowledge(start), { planId: 'earlier' })],
    ['Saved approval lacks a readable date', 'Repeat the approval with a recorded date.', /date/,
      start => {
        const saved = approve(acknowledge(start));
        saved.approval.recordedAt = '';
        openField(start.plan, saved);
      }],
  ]) {
    add(fault, remedy, room => {
      const plan = planRooms([survey(room)]);
      return [rejected(() => attempt(openField(plan)), expected), review(plan).approval.planId === plan.planId];
    });
  }
  for (const [fault, remedy, revised] of [
    ['Survey revised after approval', 'Check the replacement survey reference.', r => planRooms([{ ...r, sourceId: 'new-survey' }])],
    ['Opening changed after finishing', 'Review the revised compact assignment.', r => planRooms([survey(r.room, { width: 423 })])],
    ['Room added after sign-off', 'Review the complete two-room scope.', r => planRooms([r, survey(r.room + 1)])],
    ['Spare count revised after review', 'Confirm inventory before accepting the new plan.', r => planRooms([r], { stock: 2 })],
    ['Transfer rate changed after approval', 'Review the updated C$60 move rate.', r => planRooms([r], { moveCost: 60 })],
    ['Approved budget reduced', 'Review the new C$500 project cap.', r => planRooms([r], { budget: 500 })],
    ['Manufacturer raises vent minimum', 'Check the revised 55 mm air gap requirement.', r =>
      planRooms([r], {}, { ...requirements, M40: { ...requirements.M40, vent: 55 } })],
  ]) {
    add(fault, remedy, room => {
      const row = survey(room);
      const old = review(planRooms([row]));
      const plan = revised(row);
      const finding = rejected(() => openField(plan, old), /another plan/);
      return [finding, plan.planId !== old.plan.planId && review(plan).approval.planId === plan.planId];
    });
  }
  for (const [fault, remedy, dimensions, options, expected] of [
    ['Change order above the approved cap', 'Review a funded change order.', { width: 380 }, { budget: 600 }, /budget/],
    ['Sign-off requested before delivery survey', 'Supply the missing delivery measurement.', { route: null }, {}, /Resolve/],
    ['Approval requested without a viable spare', 'Reserve a compact for the restricted approach.', { route: 525 }, { stock: 0 }, /Resolve/],
  ]) {
    add(fault, remedy, room => {
      const held = planRooms([survey(room, dimensions)], options);
      const finding = rejected(() => review(held), expected);
      const plan = planRooms([survey(room, dimensions.route === null ? {} : dimensions)]);
      return [finding, review(plan).approval.planId === plan.planId];
    });
  }
}

function evidence(plan, row) {
  return { planId: plan.planId, room: row.room, sourceId: row.sourceId, model: row.model,
    serial: 'DRILL-' + row.room, photoSha256: photoSha256(new TextEncoder().encode('drill-photo-' + row.room)),
    checks: Object.fromEntries(checks.map(key => [key, true])), signoff: 'Drill inspector' };
}

function installationDrills(add) {
  const cases = [
    ['Unit binds in the finished bay', 'Correct the fit and repeat the seated check.', /for fit/,
      p => { p.checks.fit = false; }],
    ['Installed door strikes the trim', 'Resolve the interference and repeat the swing test.', /for swing/,
      p => { p.checks.swing = false; }],
    ['Rear outlet blocked after placement', 'Restore the clear air path and inspect again.', /for vent/,
      p => { p.checks.vent = false; }],
    ['Installed unit cannot slide out', 'Restore service access and test removal.', /for service/,
      p => { p.checks.service = false; }],
    ['Delivery route left obstructed', 'Clear and recheck the route with the crew.', /for route/,
      p => { p.checks.route = false; }],
    ['Cabinet alteration left unfinished', 'Complete and inspect the proposed alteration.', /for modification/,
      p => { p.checks.modification = false; }, { width: 388 }],
    ['Serial already assigned next door', 'Check both labels and record the correct serial.', /serial is already/,
      (p, prior) => { p.serial = prior.serial.toLowerCase(); }],
    ['Completion photo reused from another room', 'Retake the installed unit in this room.', /own photo/,
      (p, prior) => { p.photoSha256 = prior.photoSha256.toUpperCase(); }],
    ['Evidence attached to the wrong survey', 'Link the room to its own source survey.', /Room and survey/,
      (p, prior) => { p.sourceId = prior.sourceId; }],
    ['Installer used an obsolete plan', 'Match the record to the approved revision.', /plan changed/,
      p => { p.planId = 'obsolete'; }],
    ['Serial plate not recorded', 'Read the installed unit label on site.', /serial number/,
      p => { p.serial = ' '; }],
    ['Truncated image fingerprint', 'Recompute the full SHA-256 from the retained file.', /SHA-256/,
      p => { p.photoSha256 = p.photoSha256.slice(0, 12); }],
    ['Inspector signature omitted', 'Obtain the inspector’s named sign-off.', /sign-off/,
      p => { p.signoff = ''; }],
    ['Room completion submitted twice', 'Keep one record per room and file the outstanding room.', /already has a record/,
      (p, prior) => { Object.assign(p, prior); }],
    ['Completion filed outside the room list', 'Match the door number to the room register.', /Room and survey/,
      p => { p.room = 9999; }],
    ['Installer submitted before manager approval', 'Record the manager decision before inspection.', /Record approval/,
      () => {}, {}, true],
    ['Standard unit delivered to a compact bay', 'Replace M40 with the assigned compact M30.', /Expected M30/,
      p => { p.model = 'M40'; }, { width: 411 }],
    ['M30 delivered instead of M40', 'Replace the wrong unit with M40 and reinspect.', /Expected M40/,
      p => { p.model = 'M30'; }],
    ['Completion photo file is empty', 'Capture a nonempty file and retain its fingerprint.', /nonempty/,
      p => { p.photoSha256 = photoSha256(new Uint8Array()); }],
    ['Inspector omitted the final service test', 'Perform the missing test before closeout.', /for service/,
      p => { delete p.checks.service; }],
  ];
  for (const [fault, remedy, expected, inject, dimensions, early] of cases) {
    add(fault, remedy, room => {
      const neighbor = room % 100 === 1 ? room + 1 : room - 1;
      const plan = planRooms([survey(room, dimensions), survey(neighbor)]);
      const prior = evidence(plan, plan.rows.find(r => r.room === neighbor));
      const fresh = () => evidence(plan, plan.rows.find(r => r.room === room));
      const checked = acknowledge(openField(plan));
      const ready = recordField(approve(checked), prior);
      const finding = rejected(() => {
        const proof = fresh();
        inject(proof, prior);
        recordField(early ? checked : ready, proof);
      }, expected);
      const after = recordField(ready, fresh());
      return [finding, after.complete && after.records.length === 2 && !after.physicalValidated];
    });
  }
}

/** Run 100 isolated, synthetic recovery drills, in lab order. */
export function runDrills() {
  const results = [];
  const groups = { capture: captureDrills, fit: fitDrills, allocation: allocationDrills,
    approval: approvalDrills, installation: installationDrills };
  for (const [phase, run] of Object.entries(groups)) {
    run((fault, remedy, exercise) => {
      const index = results.length;
      const room = (3 + Math.floor(index / 10)) * 100 + 1 + index % 10;
      const [finding, passed] = exercise(room);
      const detected = Boolean(finding);
      results.push({ id: index + 1, phase, room, fault, detected, finding: finding || 'Fault not detected.',
        remedy, resolved: detected && passed === true });
    });
  }
  return results;
}
