// Local SLAMer v2 -> Object Studio. Keep the untouched camera-space artifacts
// alongside the upright cloud, its scale assumptions and the editable result.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {readSlamerCameras} from '../../brainsnn-r3f-app/public/world/slamer-frame-review.mjs';
import {parsePLY, STRIDE} from '../../brainsnn-r3f-app/public/world/visual-geometry.mjs';
import {validateScene, MAX_SCENE_BYTES} from '../../brainsnn-r3f-app/public/world/object-scene.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const save = (path, bytes) => writeFileSync(path, bytes, {flag:'wx', mode:0o600});
const check = (ok, message) => { if (!ok) throw Error(message); };
const usage = `node scripts/world-demo/photo-objects.mjs (--photos DIR | --video FILE) --out NEW_DIR
  (--baseline I,J,METRES | --metres-per-unit SCALE)
  [--frames 32] [--intrinsics FX,FY,CX,CY] [--up X,Y,Z] [--radius METRES] [--sparse]
  [--gap 0.08 | (--masks JSON | --weights PTH) [--pitch 0.03]]
Indices refer to prepared frames, starting at zero. Up is in the first registered
camera's OpenCV axes and defaults to 0,-1,0. See docs/world-photo-objects.md.`;

function numbers(value, count, label) {
  const parts = value.split(',');
  check(parts.length === count && parts.every(v => v.trim() && Number.isFinite(Number(v))), 'Check ' + label + '.');
  return parts.map(Number);
}

export function optionsFor(args) {
  const options = Object.fromEntries(['photos','video','out','frames','baseline','metres-per-unit','intrinsics','up','gap','radius','masks','weights','pitch']
    .map(key => [key,{type:'string'}]));
  const {values:v} = parseArgs({args, options:{...options, sparse:{type:'boolean'}}});
  check((v.photos != null) !== (v.video != null) && (v.photos || v.video) && v.out, usage);
  check((v.baseline != null) !== (v['metres-per-unit'] != null), 'Supply either --baseline or --metres-per-unit.');
  const semantic = v.masks != null || v.weights != null;
  check(!semantic || (v.masks != null) !== (v.weights != null) && (v.masks || v.weights),
    'Choose either --masks or --weights.');
  check(semantic ? v.gap == null : v.pitch == null, '--gap controls geometric proposals. --pitch controls masked meshes.');
  const pitch = Number(v.pitch ?? .03);
  check(pitch >= .005 && pitch <= 1, 'Use a cell pitch of 0.005–1 m.');
  const provider = semantic ? [v.masks ? '--masks' : '--weights', resolve(v.masks || v.weights)] : null;
  const frames = Number(v.frames ?? 32), gap = Number(v.gap ?? 0.08);
  check(Number.isInteger(frames) && frames >= 3 && frames <= 60, 'Use 3–60 frames.');
  check(gap >= 0.005 && gap <= 2, 'Use a gap of 0.005–2 m.');
  const radius = v.radius == null ? null : Number(v.radius);
  check(radius === null || radius > 0 && radius <= 500, 'Use a positive radius up to 500 metres.');
  const intrinsics = v.intrinsics == null ? null : numbers(v.intrinsics,4,'--intrinsics');
  check(!intrinsics || intrinsics[0] > 0 && intrinsics[1] > 0, 'Use positive focal lengths.');
  const up = numbers(v.up ?? '0,-1,0',3,'--up');
  check(Math.abs(Math.hypot(...up) - 1) < 0.001 && Math.hypot(up[1],up[2]) > 1e-6,
    'Use a unit vector for --up distinct from the camera right axis.');
  const baseline = v.baseline == null ? null : numbers(v.baseline,3,'--baseline');
  const scale = baseline ? null : Number(v['metres-per-unit']);
  if (baseline) {
    const [i,j,m] = baseline;
    check([i,j].every(k => Number.isInteger(k) && k >= 0 && k < frames) && i !== j && m > 0,
      'Provide two distinct frame indices and a positive camera separation in metres.');
  } else checkScale(scale);
  return {input:resolve(v.photos || v.video), type:v.photos ? 'photos' : 'video', out:resolve(v.out),
    frames, gap, radius, intrinsics, provider, pitch, up, assumedUp:v.up == null, baseline, scale, sparse:!!v.sparse};
}

function checkScale(n) {
  check(n >= 0.001 && n <= 1000, 'Check scale. Use 0.001–1000 metres per model unit.');
}

// Use the first registered camera, even if SLAMer's seed starts later in the clip.
// R,t project a world point into the camera. The optical centre is -Rᵀt.
// Rotating the two other axes around the supplied up direction preserves handedness.
export function alignCameras(capture, cameras, cloudSha, {up, assumedUp, baseline, scale}) {
  const poses = readSlamerCameras(cameras, cloudSha);
  check(capture.captureSha256 === cameras.captureSha256 && poses.size >= 2, 'Check the capture and registered views.');
  const registered = capture.frames.map(frame => {
    const row = poses.get(frame.image);
    check(!row || row.imageSha256 === frame.sha256, 'Prepared photo differs from the registered image.');
    return row?.cam_from_world;
  });
  check(registered.filter(Boolean).length === poses.size, 'Camera references a different capture.');
  function centre(index) {
    const m = registered[index];
    check(m, 'Scale frame ' + index + ' did not register. Choose another measured baseline.');
    return [0,1,2].map(i => -m.reduce((sum, row) => sum + row[i]*row[3], 0));
  }
  const anchor = registered.findIndex(Boolean), m = registered[anchor];
  const unit = v => {
    const n = Math.hypot(...v);
    check(n > 1e-6, 'Choose an up direction distinct from the camera right axis.');
    return v.map(x => x/n);
  };
  const cross = ([a,b,c],[x,y,z]) => [b*z-c*y, c*x-a*z, a*y-b*x];
  const y = unit(up), z = unit(cross([1,0,0],y)), x = cross(y,z);
  const worldToUpright = [x,y,z].map(axis => [0,1,2,3].map(j =>
    axis.reduce((sum, v, i) => sum + v*m[i][j], 0)));
  if (baseline) {
    const a = centre(baseline[0]), b = centre(baseline[1]);
    const distance = Math.hypot(...a.map((v,i) => v-b[i]));
    check(distance > 1e-6, 'The scale frames have insufficient camera displacement.');
    scale = baseline[2] / distance;
  }
  checkScale(scale);
  return {anchor, up:y, assumedUp, worldToUpright, baseline, metresPerUnit:scale};
}

export function rotateCloud(bytes, {worldToUpright, metresPerUnit}, radius = null) {
  const {points, total, kind, sampled, skipped} = parsePLY(bytes);
  check(kind === 'point-cloud' && !sampled && !skipped && total <= 50000, 'Expected the complete SLAMer point cloud.');
  const header = ['ply','format ascii 1.0','comment BrainSNN Y-up preview in unscaled SLAMer units',
    'property float x','property float y','property float z',
    'property uchar red','property uchar green','property uchar blue','end_header'];
  const lines = [];
  for (let i=0; i<points.length; i+=STRIDE) {
    const xyz = worldToUpright.map(([x,y,z,t]) => x*points[i] + y*points[i+1] + z*points[i+2] + t);
    if (radius !== null && Math.hypot(...xyz)*metresPerUnit > radius) continue;
    const rgb = [6,7,8].map(j => Math.round(255*points[i+j]));
    lines.push([...xyz.map(Math.fround),...rgb].join(' '));
  }
  check(lines.length, 'No points within the requested radius of the first registered camera.');
  header.splice(3,0,'element vertex '+lines.length);
  return {upright:Buffer.from([...header,...lines].join('\n')+'\n'), outsideRadius:total-lines.length};
}

async function main(opts) {
  const {decomposeScan} = await import('../../brainsnn-r3f-app/public/world/object-decompose.mjs');
  const {input, type, out, frames, gap, sparse, intrinsics, radius, provider, pitch} = opts;
  const prepared = join(out,'capture'), run = join(out,'run'), target = join(run,'slamer-v2');
  mkdirSync(out, {mode:0o700});
  function mapper(...args) {
    execFileSync('python',['-m','robotics.world_worker.reconstruction_comparison',...args],
      {cwd:root, stdio:'inherit'});
  }
  function segment(...args) {
    execFileSync('python',['-m','scripts.world-demo.photo_object_masks','--job',out,...args],
      {cwd:root, stdio:'inherit'});
  }
  const stagePhotos = provider && type === 'photos';
  if (stagePhotos) segment('--photos',input,'--frames',String(frames));
  mapper('prepare','--'+type,stagePhotos ? join(out,'inputs') : input,'--frames',String(frames),'--out',prepared);
  mapper('run','--case',prepared,'--out',run,'--engines','slamer-v2',
    ...(intrinsics ? ['--slamer-intrinsics',...intrinsics.map(String)] : []));

  const capture = read(join(prepared,'capture.json'));
  const row = read(join(run,'run.json')).runs[0];
  const camerasBytes = readFileSync(join(target,'cameras.json'));
  check(row.engine === 'slamer-v2' && row.status === 'completed' && row.result.captureSha256 === capture.captureSha256 &&
    row.result.cameras.sha256 === sha(camerasBytes), 'The registered cameras differ from the SLAMer run.');
  const cameras = JSON.parse(camerasBytes);
  const dense = !sparse && !!cameras.densePointCloudSha256;
  const cloud = dense ? 'dense.ply' : 'points.ply';
  const bytes = readFileSync(join(target,cloud)), cloudSha = sha(bytes);
  check(cloudSha === (dense ? cameras.densePointCloudSha256 : cameras.pointCloudSha256), 'The SLAMer cloud changed.');
  const alignment = alignCameras(capture,cameras,cloudSha,opts);
  const {upright, outsideRadius} = rotateCloud(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length), alignment, radius);
  save(join(out,'upright.ply'),upright);
  const uprightSha256 = sha(upright);
  const inputRecord = {camerasSha256:sha(camerasBytes), cloud, cloudSha256:cloudSha, alignment, radius};
  let decomposition, scene;
  if (provider) {
    save(join(out,'alignment.json'),JSON.stringify(inputRecord)+'\n');
    segment(...provider, '--pitch',String(pitch));
    const result = read(join(out,'semantic-scene.json'));
    scene = validateScene(result);
    decomposition = result.capture;
    check(sha(readFileSync(join(out,'cloud.json'))) === decomposition.source.sourceSha256 &&
      decomposition.source.sourceArtifactSha256 === cloudSha &&
      scene.objects.every(o => o.source.sha256 === decomposition.source.sourceSha256),
      'Object sources differ from the metric handoff.');
  } else {
    const result = await decomposeScan(new File([upright],'upright.ply'),
      {metresPerUnit:alignment.metresPerUnit, gap, onReport:report => { decomposition = report; }});
    scene = validateScene({...result, title:'Photo reconstruction · estimated objects'});
    check(decomposition?.sha256 === uprightSha256 && scene.objects.every(o => o.source.sha256 === uprightSha256),
      'Proposed objects differ from the upright cloud.');
  }
  const json = JSON.stringify(scene)+'\n';
  check(Buffer.byteLength(json) <= MAX_SCENE_BYTES, 'Scene exceeds Object Studio import size.');
  const warnings = [];
  if (alignment.assumedUp) warnings.push('Using the first registered camera as level. Check vertical alignment.');
  if (provider) warnings.push('Check labels, partial surfaces and ground height. Imported parts start fixed.');
  else if (!decomposition.floorDetected) warnings.push('No floor detected. The lowest retained region defines the ground.');
  if (!provider && decomposition.largestRegionPoints > 0.8 * decomposition.surfacePoints)
    warnings.push('Over 80% of mapped surface samples are in one region. Inspect for merged objects or reduce --gap.');
  const report = {schema:'brainsnn.photo-objects.v1', captureSha256:capture.captureSha256,
    preparedFrames:capture.frames.length, registeredFrames:cameras.frames.length, ...inputRecord,
    intrinsics:row.result.detail.intrinsics, outsideRadius, uprightSha256,
    decomposition, warnings, sceneSha256:sha(json), metricVerified:false, gravityVerified:false,
    segmentationVerified:false, physicalRobotValidated:false};
  save(join(out,'report.json'),JSON.stringify(report,null,2)+'\n');
  save(join(out,'objects.json'),json);
  for (const warning of warnings) console.warn(warning);
  console.log('Open', join(out,'objects.json'), 'in Object Studio.');
  console.log(cameras.frames.length + '/' + capture.frames.length + ' cameras registered. Proposed objects ' +
    scene.objects.length + '. Scale, object boundaries and physics require review.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.slice(2).includes('--help')) console.log(usage);
  else {
    try { await main(optionsFor(process.argv.slice(2))); }
    catch (error) { console.error('Photo objects:',error.message); process.exitCode = 1; }
  }
}
