import assert from 'node:assert/strict';
import test from 'node:test';
import {alignCameras, optionsFor, rotateCloud} from '../../scripts/world-demo/photo-objects.mjs';
import {parsePLY} from '../../brainsnn-r3f-app/public/world/visual-geometry.mjs';

const base = ['--photos','example','--out','review'];
const capture = {
  captureSha256:'a'.repeat(64),
  frames:[0,1,2].map(i => ({image:i+'.jpg',sha256:String(i).repeat(64)}))
};
const cloudSha = 'b'.repeat(64);
const cameras = {
  schema:'brainsnn.comparison-cameras.v1', coordinateFrame:'slamer-v2-opencv-arbitrary',
  captureSha256:capture.captureSha256, pointCloudSha256:cloudSha, metricVerified:false,
  frames:capture.frames.slice(1).map((f,i) => ({
    image:f.image, imageSha256:f.sha256, width:640, height:480, preparedWidth:640, preparedHeight:480,
    preparedToCameraPixelCenter:[[1,0,0],[0,1,0],[0,0,1]],
    camera:{model:'PINHOLE',pixelConvention:'integer-centres',params:[500,500,320,240]},
    cam_from_world:[[0,0,1,-1-2*i],[0,1,0,-2],[-1,0,0,3]]
  }))
};

test('require a single source and an explicit scale before creating output', () => {
  const scale = ['--metres-per-unit','0.25'];
  assert.equal(optionsFor([...base,...scale]).scale,.25);
  assert.equal(optionsFor(['--video','walk.mov','--out','folder',...scale]).type,'video');
  for (const args of [[],['--baseline','0,0,1'],['--baseline','1,4,-0.25'],
    ['--baseline','0,1,1',...scale],['--metres-per-unit','Infinity'],[...scale,'--up','0,1,1'],
    [...scale,'--video','clip.mp4'],[...scale,'--gap','0'],[...scale,'--radius','-2'],
    [...scale,'--intrinsics','400,,300,200'],[...scale,'--frames','61'],
    [...scale,'--weights','checkpoint','--masks','masks.json'],[...scale,'--masks','masks.json','--gap','.1'],
    [...scale,'--pitch','.01'],[...scale,'--weights','model','--pitch','2']]) {
    assert.throws(() => optionsFor([...base,...args]));
  }
});

test('use registered frame identities, validate camera and cloud binding and reject invented scale', () => {
  const opts = optionsFor([...base,'--baseline','1,2,0.5']);
  const align = (doc, overrides) => alignCameras(capture,doc,cloudSha,{...opts,...overrides});
  const result = align(cameras);
  assert.equal(result.anchor,1);
  assert.equal(result.metresPerUnit,.25);
  assert.throws(() => align(cameras,{baseline:[0,2,.5]}), /did not register/);
  assert.throws(() => align(cameras,{up:[1,0,0]}), /right axis/);
  assert.throws(() => align({...cameras, pointCloudSha256:'c'.repeat(64)}), /matches/);
  assert.throws(() => align({...cameras, captureSha256:'f'.repeat(64)}), /capture/);
  const changed = structuredClone(cameras);
  changed.frames[1].imageSha256 = 'f'.repeat(64);
  assert.throws(() => align(changed), /photo/);
  changed.frames[1] = {...cameras.frames[1], cam_from_world:cameras.frames[0].cam_from_world};
  assert.throws(() => align(changed), /displacement/);
});

test('transform from non-identity OpenCV camera to right-handed Y-up and preserve RGB', () => {
  const opts = optionsFor([...base, '--metres-per-unit','0.25']);
  const alignment = alignCameras(capture,cameras,cloudSha,opts);
  const bytes = new TextEncoder().encode([
    'ply','format ascii 1.0','element vertex 2','property float x','property float y','property float z',
    'property uchar red','property uchar green','property uchar blue','end_header','0 4 2 255 0 64','0 4 20 0 255 0',''
  ].join('\n')).buffer;
  const {upright,outsideRadius} = rotateCloud(bytes,alignment,1);
  assert.equal(outsideRadius,1);
  const {points,total} = parsePLY(Uint8Array.from(upright).buffer);
  assert.equal(total,1);
  assert.deepEqual(Array.from(points.slice(0,3)),[1,-2,-3]);
  assert.deepEqual(Array.from(points.slice(6,9),v => Math.round(v*255)),[255,0,64]);
  assert.throws(() => rotateCloud(bytes,alignment,.1), /No points/);
});
