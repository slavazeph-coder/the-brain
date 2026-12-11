import test from 'node:test';
import assert from 'node:assert/strict';
import {readSlamerCameras, projectSlamerPoints, readSlamerAppearance} from '../../brainsnn-r3f-app/public/world/slamer-frame-review.mjs';
import {hashBytes} from '../../brainsnn-r3f-app/public/world/layer-preview.mjs';
import {STRIDE} from '../../brainsnn-r3f-app/public/world/visual-geometry.mjs';

const sha = n => String(n).repeat(64);
const ledger = () => ({
  schema:'brainsnn.comparison-cameras.v1', coordinateFrame:'slamer-v2-opencv-arbitrary', metricVerified:false,
  pointCloudSha256:sha(1), densePointCloudSha256:sha(5), captureSha256:sha(2),
  frames:[{image:'frame_0000.jpg', imageSha256:sha(3), width:320, height:256, preparedWidth:320, preparedHeight:256,
    camera:{model:'PINHOLE', pixelConvention:'integer-centres', params:[100,100,159.5,127.5]},
    cam_from_world:[[1,0,0,-1],[0,1,0,2],[0,0,1,0]], preparedToCameraPixelCenter:[[1,0,0],[0,1,0],[0,0,1]]}]
});

test('accepts only the original sparse or dense cloud bound to the registered pinhole rasters', () => {
  const doc = ledger(), name = 'frame_0000.jpg';
  assert.equal(readSlamerCameras(doc,sha(1)).get(name), doc.frames[0]);
  assert.equal(readSlamerCameras(doc,sha(5)).get(name), doc.frames[0]);
  assert.throws(() => readSlamerCameras(doc,sha(4)), /matches the open PLY/);
  for (const change of [
    d => d.frames.push(d.frames[0]), d => d.frames[0].imageSha256 = 'broken',
    d => d.frames[0].width++, d => d.frames[0].preparedToCameraPixelCenter[0][2]++,
    d => d.frames[0].cam_from_world[1][1] = -1, d => d.frames[0].camera.pixelConvention = 'colmap-half-pixel',
    d => d.metricVerified = true, d => d.coordinateFrame = 'world-y-up',
  ]) {
    const bad = ledger(); change(bad);
    assert.throws(() => readSlamerCameras(bad,sha(1)));
  }
});

test('projects world coordinates with translation and keeps nearest front-facing colour per in-frame pixel', () => {
  const points = new Float32Array(5*STRIDE);
  [[1,-2,4],[1,-2,2],[2,-2,2],[1,-2,-2],[1000,-2,2]].forEach((xyz,i) => points.set(xyz,i*STRIDE));
  const frame = ledger().frames[0];
  const projected = projectSlamerPoints(points, frame);
  assert.equal(projected.size,2);
  assert.deepEqual(projected.get(128*320+160),{offset:STRIDE,depth:2});
  assert.deepEqual(projected.get(128*320+210),{offset:2*STRIDE,depth:2});
});

test('accepts hash-matched Gaussian fields and refuses replacement bytes or a plain cloud as a fitted appearance', async () => {
  const props = ['x','y','z','f_dc_0','f_dc_1','f_dc_2','opacity','scale_0','scale_1','scale_2','rot_0','rot_1','rot_2','rot_3'];
  const makePLY = (fields,row) => new TextEncoder().encode(['ply','format ascii 1.0','element vertex 1',
    ...fields.map(k => 'property float ' + k),'end_header',row,''].join('\n')).buffer;
  const file = makePLY(props,'0 0 2 0 0 0 1 -1 -2 -3 1 0 0 0');
  assert.equal((await readSlamerAppearance(file,await hashBytes(file))).kind,'gaussian-splat');
  await assert.rejects(readSlamerAppearance(file,sha(8)),/matches this camera file/);
  const plain = makePLY(props.slice(0,3),'0 0 2');
  await assert.rejects(readSlamerAppearance(plain,await hashBytes(plain)),/Gaussian appearance/);
});
