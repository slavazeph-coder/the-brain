// Camera-relative review of a user-declared, full 360 × 180 equirectangular frame.
const DEG = Math.PI / 180;
const TAU = 2 * Math.PI;
const MAX_SOURCE_SIDE = 32768;
const MAX_SAMPLED_WIDTH = 2048;
const MAX_SAMPLED_HEIGHT = 1024;
const MAX_VIEW_WIDTH = 640;
const MAX_VIEW_HEIGHT = 480;

function fraction(value) {
  if (!Number.isFinite(value) || value < 0 || value > 1) throw Error('Choose a point inside the panorama.');
  return value;
}

function dimensions(width, height, maxWidth, maxHeight) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < 1 || height < 1 || width > maxWidth || height > maxHeight) {
    throw Error(`Expected positive image dimensions up to ${maxWidth} × ${maxHeight} pixels.`);
  }
}

function fit(width, height, maxWidth, maxHeight) {
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export function panoramaAngles(u, v) {
  return { yawDeg: (fraction(u) - 0.5) * 360, pitchDeg: (0.5 - fraction(v)) * 180 };
}

function camera(view, width, height) {
  const { yawDeg, pitchDeg } = panoramaAngles(view?.u, view?.v);
  const fovDeg = view.fovDeg ?? 65;
  if (!Number.isFinite(fovDeg) || fovDeg < 20 || fovDeg > 120) throw Error('Choose a horizontal view angle from 20° to 120°.');
  const halfWidth = Math.tan(fovDeg * DEG / 2);
  return {
    centerU: view.u, sinPitch: Math.sin(pitchDeg * DEG), cosPitch: Math.cos(pitchDeg * DEG),
    halfWidth, halfHeight: halfWidth * height / width, yawDeg, pitchDeg, fovDeg,
  };
}

function project(lens, x, y) {
  // Rotate the camera ray (x, y, 1) by pitch, then add yaw in longitude.
  const forward = lens.cosPitch - y * lens.sinPitch;
  const up = lens.sinPitch + y * lens.cosPitch;
  const longitude = lens.centerU + Math.atan2(x, forward) / TAU;
  return { u: longitude - Math.floor(longitude), v: 0.5 - Math.atan2(up, Math.hypot(x, forward)) / Math.PI };
}

export function panoramaPointAt(view, viewU, viewV, width, height) {
  dimensions(width, height, MAX_SOURCE_SIDE, MAX_SOURCE_SIDE);
  const lens = camera(view, width, height);
  return project(lens, (fraction(viewU) * 2 - 1) * lens.halfWidth, (1 - fraction(viewV) * 2) * lens.halfHeight);
}

function paint(source, dest, lens) {
  const { width, height, data } = source;
  for (let j = 0; j < dest.height; j++) {
    const rayY = (1 - 2 * (j + 0.5) / dest.height) * lens.halfHeight;
    for (let i = 0; i < dest.width; i++) {
      const rayX = (2 * (i + 0.5) / dest.width - 1) * lens.halfWidth;
      const { u, v } = project(lens, rayX, rayY);
      const sampleX = u * width - 0.5;
      const left = Math.floor(sampleX);
      const a = (left + width) % width;
      const b = (a + 1) % width;
      const sampleY = Math.max(0, Math.min(height - 1, v * height - 0.5));
      const top = Math.floor(sampleY);
      const bottom = Math.min(top + 1, height - 1);
      const dx = sampleX - left, dy = sampleY - top;
      const out = 4 * (j * dest.width + i);
      for (let c = 0; c < 4; c++) {
        const north = (1 - dx) * data[4 * (top * width + a) + c] + dx * data[4 * (top * width + b) + c];
        const south = (1 - dx) * data[4 * (bottom * width + a) + c] + dx * data[4 * (bottom * width + b) + c];
        dest.data[out + c] = (1 - dy) * north + dy * south;
      }
    }
  }
}

/** Sample the currently decoded source once per render. No scene pose or depth is inferred. */
export function renderShelfPanorama(media, canvas, view) {
  const sourceW = media?.videoWidth || media?.naturalWidth;
  const sourceH = media?.videoHeight || media?.naturalHeight;
  dimensions(sourceW, sourceH, MAX_SOURCE_SIDE, MAX_SOURCE_SIDE);
  dimensions(canvas?.width, canvas?.height, MAX_SOURCE_SIDE, MAX_SOURCE_SIDE);
  const { width, height } = fit(canvas.width, canvas.height, MAX_VIEW_WIDTH, MAX_VIEW_HEIGHT);
  const lens = camera(view, width, height);
  const sampled = document.createElement('canvas');
  const size = fit(sourceW, sourceH, MAX_SAMPLED_WIDTH, MAX_SAMPLED_HEIGHT);
  sampled.width = size.width;
  sampled.height = size.height;
  const reader = sampled.getContext('2d', { willReadFrequently: true });
  const writer = canvas.getContext('2d');
  if (!reader || !writer) throw Error('This browser could not draw the panorama.');
  reader.drawImage(media, 0, 0, size.width, size.height);
  const source = reader.getImageData(0, 0, size.width, size.height);
  const dest = writer.createImageData(width, height);
  paint(source, dest, lens);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  writer.putImageData(dest, 0, 0);
  return { yawDeg: lens.yawDeg, pitchDeg: lens.pitchDeg, fovDeg: lens.fovDeg, width, height };
}
