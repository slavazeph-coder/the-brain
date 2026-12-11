import {checkedRotation} from './camera-capture-support.mjs';
import {hashBytes, SHA} from './layer-preview.mjs';
import {inspectStereoPhoto, stereoImageData} from './stereo-photo.mjs';
import {parsePLY, STRIDE} from './visual-geometry.mjs';
import {createVisualViewer} from './visual-viewer.mjs';

// SLAMer solves directly on prepared JPEGs. A new camera convention needs
// its own projection support before we can display that run on a source photo.
export function readSlamerCameras(doc, cloudSha) {
  if (doc?.schema !== 'brainsnn.comparison-cameras.v1' ||
      doc.coordinateFrame !== 'slamer-v2-opencv-arbitrary' || doc.metricVerified !== false ||
      !SHA.test(doc.captureSha256) || !SHA.test(cloudSha) ||
      ![doc.pointCloudSha256, doc.densePointCloudSha256].includes(cloudSha)) {
    throw Error('Choose the SLAMer cameras.json that matches the open PLY.');
  }
  if (!Array.isArray(doc.frames) || doc.frames.length < 1 || doc.frames.length > 60) {
    throw Error('This camera file has no supported frame list.');
  }
  const frames = new Map();
  for (const row of doc.frames) {
    const validSize = n => Number.isInteger(n) && n > 0 && n <= 1280;
    if (!row || typeof row.image !== 'string' || !/^[a-zA-Z0-9._-]{1,128}$/.test(row.image) ||
        frames.has(row.image) || !SHA.test(row.imageSha256) ||
        ![row.width, row.height].every(validSize) ||
        row.preparedWidth !== row.width || row.preparedHeight !== row.height) {
      throw Error('Invalid prepared-frame identity or dimensions.');
    }
    const transform = row.preparedToCameraPixelCenter;
    if (!Array.isArray(transform) || transform.length !== 3 || !transform.every((r,i) =>
      Array.isArray(r) && r.length === 3 && r.every((v,j) => v === Number(i === j)))) {
      throw Error('This review needs cameras on the exact prepared-image pixels.');
    }
    const k = row.camera?.params;
    if (row.camera?.model !== 'PINHOLE' || row.camera.pixelConvention !== 'integer-centres' ||
        !Array.isArray(k) || k.length !== 4 || k.some(v => !Number.isFinite(v) || Math.abs(v)>1e7) ||
        k[0] <= 0 || k[1] <= 0) throw Error('Unsupported pinhole calibration.');
    checkedRotation(row.cam_from_world, 3);
    frames.set(row.image, row);
  }
  return frames;
}

// Bin at the nearest pixel centre. A depth test only resolves points that
// project to the same pixel. The cloud does not describe every occluder.
export function projectSlamerPoints(points, frame) {
  const pixels = new Map();
  const [rx,ry,rz] = frame.cam_from_world;
  const [fx,fy,cx,cy] = frame.camera.params;
  for (let i = 0; i < points.length; i += STRIDE) {
    const x = points[i], y = points[i+1], z = points[i+2];
    const depth = rz[0]*x + rz[1]*y + rz[2]*z + rz[3];
    if (!(depth > 0)) continue;
    const u = Math.round(fx*(rx[0]*x + rx[1]*y + rx[2]*z + rx[3])/depth + cx);
    const v = Math.round(fy*(ry[0]*x + ry[1]*y + ry[2]*z + ry[3])/depth + cy);
    if (u < 0 || u >= frame.width || v < 0 || v >= frame.height) continue;
    const key = v*frame.width + u;
    if (!pixels.has(key) || depth < pixels.get(key).depth) pixels.set(key, {offset:i, depth});
  }
  return pixels;
}

export async function readSlamerAppearance(bytes, expectedSha) {
  if (!(bytes instanceof ArrayBuffer) || !bytes.byteLength || bytes.byteLength > 4*1024**2 ||
      !SHA.test(expectedSha) || await hashBytes(bytes) !== expectedSha) {
    throw Error('Choose the appearance.ply that matches this camera file.');
  }
  const parsed = parsePLY(bytes);
  if (parsed.kind !== 'gaussian-splat' || parsed.skipped || parsed.total > 50000) {
    throw Error('Expected a finite SLAMer Gaussian appearance file.');
  }
  return parsed;
}

function mountGaussianComparison(root) {
  const input = root.querySelector('[data-gaussian-file]'), mode = root.querySelector('[data-gaussian-mode]');
  const stage = root.querySelector('[data-gaussian-stage]'), status = root.querySelector('[data-gaussian-status]');
  let generation = 0, expected = null, original = null, fitted = null, viewer = null;
  function clearPreview() {
    viewer?.destroy(); viewer = fitted = null; stage.hidden = mode.disabled = true; status.textContent = '';
  }
  function setSource(source, sha) {
    generation++; clearPreview();
    original = source; expected = sha; input.value = ''; root.hidden = !source || !SHA.test(sha);
  }
  function show(keepView) {
    const layer = mode.value === 'points' ? original : fitted;
    viewer.setPoints(layer.points,{kind:layer.kind,preserveView:keepView});
  }
  input.onchange = async () => {
    const token = ++generation, file = input.files[0]; clearPreview();
    if (!file || !original) return;
    try {
      if (file.size > 4*1024**2) throw Error('Choose a SLAMer appearance PLY up to 4 MiB.');
      const checked = await readSlamerAppearance(await file.arrayBuffer(),expected);
      if (token !== generation) return;
      fitted = checked; stage.hidden = false;
      viewer = createVisualViewer(stage.querySelector('canvas'), msg => {status.textContent = msg;});
      mode.disabled = false; mode.value = 'gaussian'; show(false);
      status.textContent = fitted.total.toLocaleString() + ' fitted Gaussians. Appearance bytes match the camera file.';
    } catch (error) { if (token === generation) {clearPreview(); status.textContent = error.message;} }
  };
  mode.onchange = () => {if (viewer) show(true);};
  return {setSource};
}

export function mountSlamerFrameReview(root) {
  const ledger = root.querySelector('[data-ledger]'), photo = root.querySelector('[data-photo]');
  const mode = root.querySelector('[data-mode]'), status = root.querySelector('[data-status]');
  const canvas = root.querySelector('canvas');
  const gaussian = mountGaussianComparison(root.querySelector('[data-gaussian-controls]'));
  let generation = 0, asset = null, frames = null, original = null, pixels = null;

  function clearPhoto() {
    original = pixels = null;
    mode.disabled = true; canvas.hidden = true; canvas.width = canvas.height = 1;
  }
  function clearLedger() {
    frames = null; photo.value = ''; photo.disabled = true; clearPhoto(); gaussian.setSource(null,null);
  }
  function setSource(value) {
    generation++; asset = value; clearLedger(); ledger.value = ''; status.textContent = '';
    root.open = false; root.hidden = !asset;
  }
  function render() {
    if (!original) return;
    const ctx = canvas.getContext('2d');
    if (mode.value === 'photo') { ctx.putImageData(original, 0, 0); return; }
    const out = ctx.createImageData(original.width, original.height);
    if (mode.value === 'overlay') out.data.set(original.data);
    else for (let i = 3; i < out.data.length; i+=4) out.data[i] = 255;
    const points = asset.parsed.points;
    for (const [key, sample] of pixels) {
      const i = key*4;
      if (mode.value === 'overlay') {
        out.data[i] = 0; out.data[i+1] = 245; out.data[i+2] = 250;
      } else for (let c = 0; c < 3; c++) out.data[i+c] = 255*points[sample.offset+6+c];
    }
    ctx.putImageData(out, 0, 0);
  }
  ledger.onchange = async () => {
    const token = ++generation, file = ledger.files[0]; clearLedger(); status.textContent = '';
    if (!file || !asset) return;
    try {
      if (file.size > 2*1024**2) throw Error('Choose a camera file of at most 2 MiB.');
      const doc = JSON.parse(await file.text());
      if (token !== generation) return;
      frames = readSlamerCameras(doc, asset.source.sha256);
      gaussian.setSource(asset.parsed,doc.appearanceSha256);
      photo.disabled = false;
      status.textContent = frames.size + ' registered frames. Choose a matching prepared JPEG.';
    } catch (error) { if (token === generation) status.textContent = error.message; }
  };
  photo.onchange = async () => {
    const token = ++generation, file = photo.files[0]; clearPhoto(); status.textContent = '';
    if (!file || !frames) return;
    try {
      const row = frames.get(file.name);
      if (!row) throw Error('Choose a registered JPEG with its original prepared filename.');
      const info = await inspectStereoPhoto(file);
      if (info.width !== row.width || info.height !== row.height ||
          await hashBytes(await file.arrayBuffer()) !== row.imageSha256) {
        throw Error('The image dimensions or bytes differ from the registered frame.');
      }
      if (token !== generation) return;
      const image = await stereoImageData(file, info, row.width, row.height);
      if (token !== generation) return;
      pixels = projectSlamerPoints(asset.parsed.points, row); original = image;
      canvas.width = row.width; canvas.height = row.height; mode.disabled = false; render(); canvas.hidden = false;
      status.textContent = row.image + ' · ' + pixels.size.toLocaleString() + ' pixels contain projected points. Frame and cloud hashes match the camera file.';
    } catch (error) { if (token === generation) { clearPhoto(); status.textContent = error.message; } }
  };
  mode.onchange = render;
  return {setSource};
}
