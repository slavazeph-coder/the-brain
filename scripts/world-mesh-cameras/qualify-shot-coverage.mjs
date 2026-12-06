// Qualify the pose comparison directly on TUM Freiburg1 XYZ optical motion-capture data.
// Each query is a stationary shot. Raster registration, visibility and robot hardware are outside this test.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createCameraPath } from '../../brainsnn-r3f-app/public/world/camera-path.mjs';
import { evaluateCaptureSupport } from '../../brainsnn-r3f-app/public/world/camera-capture-support.mjs';

const url = 'https://webshare.cvg.cit.tum.de/g/rgbd/dataset/freiburg1/rgbd_dataset_freiburg1_xyz-groundtruth.txt';
const expectedDigest = 'aac0319a6ef4e1cdf61e779d2152b95aa7e9f7b1749d6d18717b43ddabffede2';
const stride = 12;
const tolerances = { maxDistance: 0.05, maxAngleDegrees: 5 };

// A proper rotation from the motion-capture Z-up frame to the viewer's Y-up frame.
const toDisplay = ([x,y,z]) => [x,z,-y];

function measuredPose(line, index) {
  const [time, tx, ty, tz, ...quat] = line.split(/\s+/).map(Number);
  const length = Math.hypot(...quat);
  const [x,y,z,w] = quat.map(n => n / length);
  // Column 3 of the camera-to-world rotation points along the optical axis (+Z).
  const forward = [2*(x*z+w*y), 2*(y*z-w*x), 1-2*(x*x+y*y)];
  return { id: 'sample-'+index, time, eye: toDisplay([tx,ty,tz]), forward: toDisplay(forward) };
}

function assess(heldOut, ledger, shiftX, directionSign) {
  let supported = 0;
  let minDistance = Infinity, maxDistance = 0, minAngle = Infinity, maxAngle = 0;
  for (const pose of heldOut) {
    const eye = pose.eye.slice();
    eye[0] += shiftX;
    const target = eye.map((n,i) => n + directionSign*pose.forward[i]);
    const path = createCameraPath({
      source: ledger.source,
      provenance: 'authored',
      keyframes: [{ time: 0, eye, target, fov: 55 }],
    });
    const result = evaluateCaptureSupport(path, ledger, tolerances);
    supported += result.supportedSamples;
    const { distance, angleDegrees } = result.shots[0].worst;
    minDistance = Math.min(minDistance, distance);
    maxDistance = Math.max(maxDistance, distance);
    minAngle = Math.min(minAngle, angleDegrees);
    maxAngle = Math.max(maxAngle, angleDegrees);
  }
  return { tested: heldOut.length, supported, selectedReferenceDistanceMetres: [minDistance,maxDistance],
    selectedReferenceAngleDegrees: [minAngle,maxAngle] };
}

function qualify(file) {
  const bytes = readFileSync(file);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== expectedDigest) throw Error('Trajectory SHA-256 mismatch. Use the pinned original file from '+url);
  const source = { name: 'rgbd_dataset_freiburg1_xyz-groundtruth.txt', bytes: bytes.length, sha256 };
  const poses = bytes.toString('utf8').split(/\r?\n/).map(line => line.trim())
    .filter(line => line && !line.startsWith('#')).map(measuredPose);
  const ledger = { source, frames: poses.filter((_,i) => i % stride === 0) };
  const heldOut = poses.filter((_,i) => i % stride !== 0);
  const measured = assess(heldOut, ledger, 0, 1);
  const offset = assess(heldOut, ledger, 2, 1);
  const reversed = assess(heldOut, ledger, 0, -1);
  const passed = measured.supported === heldOut.length && offset.supported === 0 && reversed.supported === 0;
  return {
    scope: 'Direct pose comparison on motion-capture data, with authored negative controls',
    sourceUrl: url, sha256, poses: poses.length, elapsedSeconds: poses.at(-1).time-poses[0].time,
    referenceStride: stride, references: ledger.frames.length, heldOut: heldOut.length,
    tolerances: { distanceMetres: tolerances.maxDistance, angleDegrees: tolerances.maxAngleDegrees },
    measuredHeldOut: measured, authoredOffsetPlus2mX: offset, authoredReversedGaze: reversed, passed,
  };
}

try {
  if (process.argv.length !== 3) throw Error('Usage: node scripts/world-mesh-cameras/qualify-shot-coverage.mjs groundtruth.txt\nDownload '+url);
  const report = qualify(process.argv[2]);
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exitCode = 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
