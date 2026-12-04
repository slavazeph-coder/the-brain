// Imported report values are displayed only as text. Opening a report never runs a worker.
const fileInput = document.querySelector('#report-file');
const status = document.querySelector('#status');
const article = document.querySelector('#report');
const unavailable = 'Unavailable';
const maxBytes = 16 * 1024 ** 2;
let revision = 0;

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = String(text);
  return node;
}

function scalar(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : unavailable;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'string' && value.length) return value;
  return unavailable;
}

function pair(a, b) {
  return [a, b].every(Number.isFinite) ? a + ' / ' + b : unavailable;
}

function rows(value, label, limit = 256) {
  if (!Array.isArray(value) || value.length > limit ||
      value.some(v => !v || typeof v !== 'object' || Array.isArray(v))) {
    throw new Error('Invalid records for ' + label + '.');
  }
  return value;
}

function section(parent, heading, headers, records) {
  parent.append(element('h3', heading));
  if (!records.length) {
    parent.append(element('p', 'No records supplied.'));
    return;
  }
  const table = element('table');
  table.setAttribute('aria-label', heading);
  const header = table.createTHead().insertRow();
  for (const name of headers) {
    const th = element('th', name);
    th.scope = 'col';
    header.append(th);
  }
  const body = table.createTBody();
  for (const values of records) {
    const tr = body.insertRow();
    for (const value of values) tr.insertCell().textContent = scalar(value);
  }
  const viewport = element('div');
  viewport.className = 'scroll';
  viewport.append(table);
  parent.append(viewport);
}

function hashRows(object, label = '') {
  return Object.entries(object || {}).filter(([key]) => key.endsWith('Sha256')).flatMap(([key, value]) => {
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/i.test(value)) return [];
    return [[label + key, value]];
  });
}

function openings(result, measurements) {
  if (!measurements.length) return;
  section(result, 'Exported IFC opening readback',
    ['Run', 'Opening', 'Axis', 'IFC solid (m)', 'Worksheet reference (m)', 'Tolerance (m)', 'Outcome'],
    measurements.map(([name, r]) => [name, r.openingKey, r.axis, r.exportedMeters, r.referenceMeters, r.toleranceMeters, r.status]));
}

const doorwaySpans = ['check_1', 'check_2', 'check_3'];
const doorwayTarget = 0.03;
const controlledProtocol = 'native-ifc-and-controlled-route-v1';
const routeControlNames = ['observed-clear', 'blocked-control', 'unknown-control'];
const sha256 = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const positive = value => Number.isFinite(value) && value > 0;
const fieldPrecision = value => Number.isFinite(value) && value >= 0 && value <= doorwayTarget;
const matches = (a, b) => Number.isFinite(a) && Number.isFinite(b) &&
  Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

function verifyPassingCamera(report, run, spans) {
  const camera = run.camera;
  const coverage = camera.coverage;
  const turn = camera.captureConsistency;
  if (camera.execution !== 'completed' || coverage?.selected !== 32 ||
      !Number.isInteger(coverage.withPose) || coverage.withPose < 30 || coverage.withPose > coverage.selected ||
      turn?.status !== 'consistent' || turn.pairsChecked !== coverage.withPose - 1 || turn.pairsSkipped !== 0) {
    throw new Error('A passing camera check requires a registered track and a complete orientation check.');
  }
  const source = report.sources?.[run.take];
  if (!sha256(report.planSha256) || !sha256(source?.sourceVideoSha256) ||
      !sha256(source?.parentCaptureSha256) || !sha256(source?.orientationSha256) ||
      !['forward', 'reverse'].every(t => sha256(report.sources[t]?.sourceVideoSha256)) ||
      camera.referenceBasis !== 'physical-readings' ||
      report.sources.forward?.sourceVideoSha256 === report.sources.reverse?.sourceVideoSha256 ||
      report.physicalReadingsSelfReported !== true || report.captureDirectionsSelfReported !== true ||
      report.referenceIndependenceVerified !== false || report.syntheticFixture === true) {
    throw new Error('A passing field result needs distinct source captures, a plan and operator-reported readings.');
  }
  const cal = camera.calibration;
  if (cal?.basis !== 'single-self-reported-measured-span' || !fieldPrecision(cal.uncertaintyMeters) ||
      !['tape', 'laser'].includes(cal.method) || !positive(cal.calibrationDistanceMeters) ||
      !positive(cal.calibrationDistanceReconstructionUnits) || !positive(cal.metresPerReconstructionUnit) ||
      !matches(cal.metresPerReconstructionUnit * cal.calibrationDistanceReconstructionUnits, cal.calibrationDistanceMeters) ||
      cal.independentlyMeasuredScale !== false) {
    throw new Error('A passing camera run needs the scale derived from its calibration reading.');
  }
  if (spans.map(s => s.id).sort().join(',') !== doorwaySpans.join(',')) {
    throw new Error('A passing camera run needs three distinct held-out doorway spans.');
  }
  for (const span of spans) {
    if (span.role !== 'held-out' || span.status !== 'available' || span.doorwayStatus !== 'passed' ||
        span.toleranceMeters !== doorwayTarget || !fieldPrecision(span.uncertaintyMeters) ||
        span.numericalStatus !== 'passed' || span.referencePrecisionWithinTarget !== true ||
        !['tape', 'laser'].includes(span.method) || !positive(span.distanceMeters) ||
        !positive(span.triangulatedDistanceReconstructionUnits) || !positive(span.triangulatedDistanceMeters) ||
        !Number.isFinite(span.absoluteErrorMeters) || span.absoluteErrorMeters < 0 ||
        !matches(span.triangulatedDistanceMeters, span.triangulatedDistanceReconstructionUnits * cal.metresPerReconstructionUnit) ||
        !matches(span.absoluteErrorMeters, Math.abs(span.triangulatedDistanceMeters - span.distanceMeters)) ||
        Math.abs(span.triangulatedDistanceMeters - span.distanceMeters) > doorwayTarget + 1e-12) {
      throw new Error('The held-out distances, scale and claimed 3 cm outcome disagree.');
    }
  }
}

function routeControlRows(run, label, sources) {
  const proof = run.routeControlEvidence;
  if (!proof) {
    if (run.mapStatus !== 'inconclusive') throw new Error('Missing doorway route control evidence.');
    return [];
  }
  if (proof.schema !== 'brainsnn.doorway-route-controls.v1' || proof.status !== run.mapStatus ||
      proof.nav2Executed !== false || proof.physicsExecuted !== false || proof.physicalRobotValidated !== false ||
      !sha256(proof.map?.pgmSha256)) throw new Error('Invalid static doorway control evidence.');
  const cases = rows(proof.cases, 'doorway route controls', 3);
  if (cases.map(c => c.name).join(',') !== routeControlNames.join(',')) throw new Error('Expected the three doorway route controls.');
  const states = ['free', 'occupied', 'unknown'];
  const data = cases.map((test, index) => {
    const swept = test.sweptCells;
    const validCounts = states.every(state => Number.isSafeInteger(swept?.[state]) && swept[state] >= 0);
    if (swept != null && !validCounts) throw new Error('Invalid swept footprint counts.');
    if (!['passed', 'failed', 'not-evaluated'].includes(test.status)) throw new Error('Invalid route control outcome.');
    if (test.status === 'passed' && (!validCounts || !sha256(test.mapPgmSha256) || (index === 0 ?
      test.planStatus !== 'planned' || swept.free < 1 || swept.occupied !== 0 || swept.unknown !== 0 ||
        test.mapPgmSha256 !== proof.map.pgmSha256 || run.route?.trace?.success !== true :
      test.planStatus !== 'unavailable' || swept[states[index]] < 1 || test.mapPgmSha256 === proof.map.pgmSha256))) {
      throw new Error('The route control outcome disagrees with the footprint or plan.');
    }
    sources.push(...hashRows(test, label + ' · ' + test.name + ' · '));
    return [label, test.name, test.planStatus, swept?.free, swept?.occupied, swept?.unknown, test.status, test.reason];
  });
  if ((run.mapStatus === 'passed') !== cases.every(test => test.status === 'passed')) {
    throw new Error('The doorway map outcome disagrees with its controls.');
  }
  return data;
}

function doorway(result, report, sources) {
  const runs = rows(report.runs, 'doorway runs', 16);
  if (!['passed', 'failed', 'inconclusive'].includes(report.status)) throw new Error('Invalid doorway trial outcome.');
  if (report.mode !== undefined && !['camera-only', 'camera-bim-route'].includes(report.mode)) {
    throw new Error('Unknown doorway trial mode.');
  }
  const cameraOnly = report.mode === 'camera-only';
  const controlled = report.acceptanceProtocol === controlledProtocol;
  if (report.acceptanceProtocol !== undefined && (!controlled || report.mode !== 'camera-bim-route')) {
    throw new Error('Unknown doorway acceptance protocol.');
  }
  if (cameraOnly) {
    const takes = runs.map(r => r.take).sort();
    if (report.targetMeters !== 0.03 || takes.join(',') !== 'forward,reverse' ||
        runs.some(r => r.engine !== 'colmap' || r.variant !== 'control' || r.camera.status !== r.status)) {
      throw new Error('The camera check needs two distinct control walks and a fixed 3 cm target.');
    }
  }
  if (!cameraOnly && report.status === 'passed') {
    const arms = runs.map(r => [r.take, r.variant, r.engine].join('/')).sort();
    const required = ['forward', 'reverse'].flatMap(take =>
      ['control/colmap', 'control/vggt', 'tagged/vggt'].map(arm => take + '/' + arm));
    if (arms.join(',') !== required.join(',') || runs.some(r =>
      r.camera?.status !== 'passed' || r.bimStatus !== 'passed' || r.mapStatus !== 'passed' ||
      (controlled && (r.bimApproachStatus !== 'passed' || r.routeControlEvidence?.status !== 'passed')))) {
      throw new Error('A passing full trial needs successful camera, IFC and map checks for all six distinct runs.');
    }
  }
  const statuses = runs.map(r => r.status);
  const expected = statuses.includes('failed') ? 'failed' :
    statuses.length === (cameraOnly ? 2 : 6) && statuses.every(s => s === 'passed') ? 'passed' : 'inconclusive';
  if (expected !== report.status) throw new Error('The doorway outcome disagrees with its runs.');
  if (cameraOnly) {
    result.append(element('p', 'Two-walk camera check: ' + report.status +
      '. One operator-measured span sets scale. The fixed target is 3 cm for each of the three other spans on each walk.'));
    section(result, 'Doorway camera runs', ['Walk', 'Engine', 'Execution', 'Registered / selected', 'Turn check', 'Calibration (m)', 'Uncertainty (m)', 'Outcome'],
      runs.map(r => [r.take, r.engine, r.camera.execution, pair(r.camera.coverage?.withPose, r.camera.coverage?.selected),
        r.camera.captureConsistency?.status, r.camera.calibration?.calibrationDistanceMeters, r.camera.calibration?.uncertaintyMeters, r.status]));
  } else {
    result.append(element('p', 'Reported trial outcome: ' + report.status + '. Unassisted outcome: ' +
      scalar(report.unassistedStatus) + '. Directions and physical readings are operator-reported. The scale calibration uses a declared span. Independence of opening authoring from the readings remains unverified.'));
    section(result, 'Doorway runs', ['Take / variant', 'Engine', 'Execution', 'Registered / selected', 'Turn check', 'Camera', 'IFC', 'Operator-reviewed opening supplied', 'Unassisted IFC', 'Static map', 'Overall'],
      runs.map(r => [r.take + ' / ' + r.variant, r.engine, r.camera.execution, pair(r.camera.coverage?.withPose, r.camera.coverage?.selected),
        r.camera.captureConsistency?.status, r.camera.status, r.bimStatus, r.operatorReviewedOpeningSupplied, r.unassistedBimStatus, r.mapStatus, r.status]));
  }
  const spans = [];
  const checks = [];
  const approaches = [];
  const routeControls = [];
  for (const r of runs) {
    const id = [r.take, r.variant, r.engine].map(scalar).join(' / ');
    sources.push(...hashRows(r, id + ' · '), ...hashRows(r.bim, id + ' · '));
    const heldOut = rows(r.camera.heldOut ?? [], 'held-out spans', 16);
    if (r.camera.status === 'passed' && (cameraOnly || report.mode === 'camera-bim-route')) {
      verifyPassingCamera(report, r, heldOut);
    }
    for (const s of heldOut) {
      spans.push([id, s.id, r.camera.nativeScale?.basis, s.nativeEstimatedMeters, r.camera.calibration?.basis, s.method, s.distanceMeters, s.uncertaintyMeters, s.triangulatedDistanceMeters, s.absoluteErrorMeters, s.toleranceMeters, s.doorwayStatus ?? s.status]);
    }
    for (const c of rows(r.bim?.checks ?? [], 'IFC checks', 16)) checks.push([id, c]);
    if (controlled) {
      const gates = [r.camera.status, r.bimStatus, r.bimApproachStatus, r.mapStatus];
      const outcome = gates.includes('failed') ? 'failed' : gates.every(g => g === 'passed') ? 'passed' : 'inconclusive';
      if (outcome !== r.status) throw new Error('The doorway run disagrees with its acceptance checks.');
      const approach = r.bim?.approach;
      const expectedStatus = approach?.status === 'within-tolerance' ? 'passed' :
        approach?.status === 'outside-tolerance' ? 'failed' : 'inconclusive';
      if (r.bimApproachStatus !== expectedStatus || (approach && (approach.spanId !== 'check_3' ||
        approach.basis !== 'exported-ifc-opposing-solids' || approach.toleranceMeters !== doorwayTarget ||
        (expectedStatus !== 'inconclusive' && (!positive(approach.exportedMeters) || !positive(approach.referenceMeters) ||
          !matches(Math.abs(approach.exportedMeters - approach.referenceMeters), approach.absoluteErrorMeters) ||
          (approach.absoluteErrorMeters <= doorwayTarget + 1e-10) !== (expectedStatus === 'passed')))))) {
        throw new Error('The IFC approach distance disagrees with its outcome.');
      }
      if (approach) approaches.push([id, approach.exportedMeters, approach.referenceMeters, approach.absoluteErrorMeters,
        approach.toleranceMeters, r.bimApproachStatus, approach.reason]);
      routeControls.push(...routeControlRows(r, id, sources));
    }
  }
  for (const [take, data] of Object.entries(report.sources || {})) sources.push(...hashRows(data, take + ' · '));
  if (spans.length) section(result, 'Held-out camera distances', ['Run', 'Span', 'Native scale', 'Native estimate (m)', 'Calibrated scale', 'Instrument method', 'Worksheet (m)', 'Uncertainty (m)', 'Triangulated (m)', 'Absolute error (m)', 'Tolerance (m)', 'Measurement status'], spans);
  if (cameraOnly) {
    const calibrations = runs.map(r => r.camera.calibration).filter(Boolean);
    if (calibrations.length === 2 && !matches(calibrations[0].calibrationDistanceMeters, calibrations[1].calibrationDistanceMeters)) {
      throw new Error('The two walks must share the same scale reading.');
    }
    const [first, second] = runs.map(r => r.camera.heldOut || []);
    const comparison = doorwaySpans.map(id => {
      const a = first.find(s => s.id === id);
      const b = second.find(s => s.id === id);
      if (a && b && !matches(a.distanceMeters, b.distanceMeters)) {
        throw new Error('The two walks must share the same held-out reference readings.');
      }
      const observed = [a?.triangulatedDistanceMeters, b?.triangulatedDistanceMeters];
      const difference = observed.every(Number.isFinite) ? Math.abs(observed[0] - observed[1]) : null;
      const reported = report.betweenTakes?.[id];
      if (difference === null ? reported != null : !matches(reported, difference)) {
        throw new Error('Reported between-walk differences disagree with the distances.');
      }
      return [id, difference];
    });
    section(result, 'Agreement between walks', ['Held-out span', 'Absolute difference (m)'], comparison);
  }
  openings(result, checks);
  if (controlled) {
    section(result, 'Exported IFC approach readback', ['Run', 'Gap between solids (m)', 'Worksheet (m)', 'Error (m)', 'Tolerance (m)', 'Outcome', 'Reason'], approaches);
    section(result, 'Simulated doorway route controls', ['Run', 'Map case', 'Plan', 'Free cells', 'Occupied cells', 'Unknown cells', 'Outcome', 'Reason'], routeControls);
    result.append(element('p', 'These are offline static-grid checks. The blocked and unknown controls are generated from the same map.'));
  }
}

function externalCamera(result, report, sources) {
  const candidate = report.candidate;
  const measurement = report.measurementReport;
  if (candidate?.provenance !== 'operator-declared' || !sha256(report.captureSha256) ||
      !['arbitrary-units', 'model-estimated'].includes(candidate.nativeScaleBasis) ||
      measurement?.nativeScale?.basis !== candidate.nativeScaleBasis ||
      ['inferenceExecutedByBrainSNN', 'inputUseAttested', 'annotationsPredeclared', 'promotionEligible', 'metricVerified']
        .some(flag => report[flag] !== false)) throw new Error('Invalid external camera evidence declarations.');
  result.append(element('p', 'Operator-supplied camera poses scored against the selected frames and landmarks. BrainSNN did not run the model.'));
  section(result, 'Camera candidate', ['Method', 'Source revision', 'Registered / selected', 'Capture consistency', 'Native scale'],
    [[candidate.method, candidate.sourceRevision, pair(report.poseCoverage?.withPose, report.poseCoverage?.selected),
      report.captureConsistency?.status, candidate.nativeScaleBasis]]);
  const spans = rows(measurement.spans, 'camera measurement spans', 64);
  section(result, 'Native and calibrated distances', ['Span', 'Role', 'Worksheet (m)', 'Native estimate (m)', 'Native error (m)', 'One-anchor estimate (m)', 'One-anchor error (m)'],
    spans.map(span => [span.label, span.role, span.distanceMeters, span.nativeEstimatedMeters, span.nativeAbsoluteErrorMeters,
      span.triangulatedDistanceMeters, span.absoluteErrorMeters]));
  sources.push(...hashRows(measurement.sources));
  if (!Array.isArray(candidate.checkpointSha256) || candidate.checkpointSha256.length > 16 ||
      candidate.checkpointSha256.some(h => !sha256(h)) ||
      (candidate.nativeScaleBasis === 'model-estimated' && !candidate.checkpointSha256.length)) {
    throw new Error('Invalid checkpoint identities.');
  }
  sources.push(...candidate.checkpointSha256.map((digest, index) => ['Checkpoint ' + (index + 1), digest]));
}

function repeatRoute(result, report, sources) {
  const episodes = rows(report.episodes, 'route episodes', 100);
  const goals = rows(report.goals, 'saved goals', 100);
  const s = report.summary;
  if (s.scheduled !== episodes.length || !Number.isInteger(s.submittedTraces) || s.submittedTraces < 0 || s.submittedTraces > episodes.length)
    throw new Error('Invalid episode counts.');
  result.append(element('p', 'Static map planning and discrete trajectory replay. Map scale basis: ' + scalar(report.map.scaleBasis) + '.'));
  section(result, 'Reported route summary', ['Scheduled', 'Planned', 'Submitted traces', 'Success rate (0 to 1)', 'Mean SPL (0 to 1)'],
    [[s.scheduled, s.planned, s.submittedTraces, s.successRate, s.meanSPL]]);
  section(result, 'Episodes', ['Episode', 'Ordered goals', 'Plan', 'Plan length (m)', 'Trace', 'Reached in replay', 'SPL', 'Reason'],
    episodes.map(e => [e.id, e.goals?.join(' → '), e.plan.status, e.plan.lengthMeters, e.trace.status,
      e.trace.status === 'scored' ? e.trace.success : null, e.trace.spl, e.plan.reason ?? e.trace.reason]));
  section(result, 'Saved goals', ['ID', 'Source component', 'Object label', 'Source opening', 'Unavailable reason'],
    goals.map(g => [g.id, g.componentId, g.sourceLabel, g.openingKey, g.unavailable ?? 'None reported']));
  sources.push(...hashRows(report.map), ...hashRows(report.map.comparisonEvidence));
}

function spatialArena(result, report, sources) {
  const runs = rows(report.runs, 'RGB runs', 16);
  if (report.track !== 'rgb' || report.officialLeaderboardScore !== false) throw new Error('Expected an RGB subset report.');
  result.append(element('p', 'Held-out camera poses against the dataset reference. Similarity alignment fits a scale on the training frames. The unit-scale result retains the model’s estimated metres. This subset has no official leaderboard score.'));
  section(result, 'Held-out pose results',
    ['Engine', 'Execution', 'Trajectory', 'Registered / selected', 'Scored / requested holdouts', 'Native scale', 'Unit-scale translation RMSE (m)', 'Fitted scale factor', 'Similarity translation RMSE (m)', 'Median rotation error (°)'],
    runs.map(r => {
      const t = r.trajectory;
      return [r.engine, r.status, t?.status, pair(t?.registered, t?.selected), pair(t?.heldOutUsed, t?.heldOutRequested),
        r.scaleBasis, t?.unitScale?.translationRmseMeters, t?.shapeSimilarity?.scaleFactor, t?.shapeSimilarity?.translationRmseMeters, t?.shapeSimilarity?.rotationMedianDegrees];
    }));
  if (report.reference) {
    const ref = report.reference;
    section(result, 'Reference trajectory', ['Dataset', 'Scene', 'Pose source', 'Reference units'],
      [[ref.dataset, ref.scene, ref.poseSource, ref.units]]);
    sources.push(...hashRows(ref, 'Dataset reference · '));
  }
  for (const [file, hash] of Object.entries(report.referenceModelSha256 || {})) {
    if (/^[a-f0-9]{64}$/i.test(hash)) sources.push(['Dataset reference · ' + file, hash]);
  }
}

function roomPilot(result, report, sources) {
  const camera = report.cameras;
  const runs = rows(camera.runs, 'room pilot runs', 16);
  result.append(element('p', 'Camera reference basis: ' + scalar(camera.referenceBasis) + '. IFC readback: ' +
    scalar(report.bim.status) + '. Route evidence: ' + scalar(report.route.plan?.basis ?? report.route.status) + '.'));
  section(result, 'Camera reconstruction', ['Engine', 'Execution', 'Registered / selected', 'Turn check', 'Native scale', 'Calibrated held-out median error (m)', 'Diagnostic'],
    runs.map(r => [r.engine, r.status, pair(r.poseCoverage?.withPose, r.poseCoverage?.selected), r.captureConsistency?.status,
      r.measurementReport?.nativeScale?.basis, r.measurementReport?.summary?.heldOutMedianAbsoluteErrorMeters, r.failureDetail]));
  openings(result, rows(report.bim.checks ?? [], 'IFC checks').map(c => [report.bim.scaleBasis, c]));
  if (report.route.attempts) section(result, 'Reported route attempts', ['Attempt', 'Outcome', 'Trace status', 'Consistent reach'],
    rows(report.route.attempts, 'attempts').map(a => [a.attempt, a.outcome, a.trace?.status, a.consistentReach]));
  sources.push(...hashRows(report.comparisonEvidence), ...hashRows(report.bim), ...hashRows(report.route.plan?.map));
}

function doorwayAssembly(result, report, sources) {
  if (report.reviewed !== false || report.mapUpdated !== false || report.metricVerified !== false ||
      typeof report.syntheticFixture !== 'boolean' || !/^[a-f0-9]{64}$/.test(report.source?.sourceVideoSha256 ?? '')) {
    throw new Error('Invalid source or review declarations for this opening candidate.');
  }
  const fit = report.candidate;
  if (typeof report.status !== 'string' || !report.status ||
      (report.status === 'abstained' ? !report.reason : fit?.status !== report.status)) {
    throw new Error('Invalid doorway assembly outcome.');
  }
  const basis = report.syntheticFixture ? 'Authored synthetic capture' :
    report.scaleBasis === 'user-measured' ? 'Field capture with one operator-entered scale span' : 'Unverified capture';
  section(result, 'Capture and opening', ['Capture basis', 'Reported scale basis', 'Opening'],
    [[basis, report.scaleBasis, report.openingKey]]);
  if (report.status === 'review-candidate') {
    const solid = report.nativeReadback;
    if (!fit.coverage || solid?.units !== 'm' || [solid.openingWidthMeters, solid.openingHeightMeters].some(n => !Number.isFinite(n) || n <= 0) ||
        !/^[a-f0-9]{64}$/.test(report.ifcSha256 ?? '') || solid.voidRelationCount !== 1) {
      throw new Error('Missing native IFC opening readback or candidate digest.');
    }
    result.append(element('p', 'Candidate IFC opening awaits manual review. The route has not been evaluated.'));
    section(result, 'Exported candidate opening', ['Width (m)', 'Height (m)', 'IFC void relations', 'Wall thickness basis'],
      [[Number(solid.openingWidthMeters.toFixed(4)), Number(solid.openingHeightMeters.toFixed(4)),
        solid.voidRelationCount, report.thicknessBasis]]);
  } else {
    if (report.nativeReadback || report.ifcSha256) throw new Error('Unexpected candidate IFC on an abstention.');
    result.append(element('p', 'Assembly abstained. ' + scalar(report.reason ?? report.status) +
      '. No candidate IFC or route was produced.'));
  }
  if (fit?.coverage) {
    const zones = {continuousHeader: 'Above the opening', leftPier: 'Left jamb support',
      rightPier: 'Right jamb support', interiorFace: 'Opening face', interiorSlab: 'Opening through modeled thickness'};
    section(result, 'Supporting camera returns', ['Region', 'Point samples', 'Cells with two or more returns / cells'],
      Object.entries(zones).map(([key, label]) => {
        const part = fit.coverage[key];
        if (!part || [part.points, part.cells, part.cellsWithTwoReturns].some(n => !Number.isSafeInteger(n) || n < 0) ||
            part.cells < 1 || part.cellsWithTwoReturns > part.cells || part.cellsWithTwoReturns * 2 > part.points) throw new Error('Invalid camera return counts.');
        if (report.status === 'review-candidate' &&
            (key.startsWith('interior') ? part.points !== 0 : part.cellsWithTwoReturns !== part.cells)) {
          throw new Error('Candidate status conflicts with the reported wall or opening returns.');
        }
        return [label, part.points, pair(part.cellsWithTwoReturns, part.cells)];
      }));
    result.append(element('p', 'Depth outside the sampled wall thickness remains unknown. An empty set of returns does not establish clearance.'));
  }
  sources.push(...hashRows(report.source, 'Source · '));
}

const readers = new Map([
  ['brainsnn.doorway-assembly.v1', ['Doorway opening assembly', doorwayAssembly]],
  ['brainsnn.doorway-trial-result.v1', ['Doorway trial', doorway]],
  ['brainsnn.external-camera-candidate.v1', ['External camera candidate', externalCamera]],
  ['brainsnn.repeat-route-evaluation.v1', ['Repeat-route evaluation', repeatRoute]],
  ['brainsnn.spatialarena-subset.v1', ['SpatialArena RGB subset', spatialArena]],
  ['brainsnn.room-pilot.v1', ['Room pilot', roomPilot]],
]);

function render(report, raw) {
  const reader = readers.get(report?.schema);
  if (!reader) throw new Error('Unsupported worker report schema.');
  if (report.physicalRobotValidated !== false || report.surveyAccuracyValidated !== false)
    throw new Error('Unsupported or missing physical validation declarations.');
  const result = document.createDocumentFragment();
  result.append(element('h2', reader[0]));
  if (report.syntheticFixture === true && report.schema !== 'brainsnn.doorway-assembly.v1') result.append(element('p', 'Authored synthetic fixture.'));
  const sources = hashRows(report);
  reader[1](result, report, sources);
  result.append(element('p', 'Results are reported by the selected file. Source hashes identify artifacts. Independent survey accuracy and physical robot performance remain unverified.'));
  section(result, 'Source identifiers', ['Reported artifact', 'SHA-256'], sources);
  const evidence = element('details');
  const source = element('pre');
  evidence.append(element('summary', 'Full worker JSON'), source);
  evidence.addEventListener('toggle', () => { source.textContent = evidence.open ? raw : ''; });
  result.append(evidence);
  return result;
}

fileInput.addEventListener('change', async () => {
  const current = ++revision;
  article.replaceChildren();
  article.hidden = true;
  const file = fileInput.files[0];
  status.textContent = file ? 'Reading report…' : '';
  if (!file) return;
  try {
    if (file.size > maxBytes) throw new Error('The file exceeds 16 MiB.');
    const raw = new TextDecoder('utf-8', {fatal: true}).decode(await file.arrayBuffer());
    if (current !== revision) return;
    const contents = render(JSON.parse(raw), raw);
    article.replaceChildren(contents);
    article.hidden = false;
    status.textContent = 'Opened ' + file.name + '.';
  } catch (error) {
    if (current !== revision) return;
    const msg = error instanceof SyntaxError ? 'Invalid JSON.' :
      error instanceof TypeError ? 'Invalid file encoding or report fields.' : error.message;
    status.textContent = 'Could not open report. ' + msg;
  }
});
