import { appearanceSha256 } from './appearance-repair.mjs';

const encoder = new TextEncoder();
const pose = x => [[1, 0, 0, x], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
const color = (x, y) => [Math.round(110 + 60 * Math.sin(x * 1.3) + 20 * Math.cos(y * 1.7)),
  Math.round(130 + 45 * Math.cos(x * 1.2) + 25 * Math.sin(y * 1.9)), Math.round(155 + 45 * Math.sin(x * 0.8 - y))];

/** Authored plane, two displaced cameras, missing depth and an explicit color conflict. */
export async function makeAppearanceRepairExample() {
  const width = 32, height = 24, fx = 24, fy = 24, cx = 15.5, cy = 11.5, z = 3;
  const groundTruthRgb = [], degraded = [], vertices = [];
  for (let v = 0; v < height; v++) for (let u = 0; u < width; u++) {
    const x = (u - cx) * z / fx, y = (v - cy) * z / fy, rgb = color(x, y);
    groundTruthRgb.push(...rgb);
    degraded.push(...(u >= 13 && u < 18 && v >= 9 && v < 15 ? [195, 48, 120] : rgb.map(c => Math.round(c * 0.65))));
    vertices.push(`${x} ${y} ${z} ${rgb.join(' ')}`);
  }
  const sourceName = 'authored-appearance-room.ply';
  const sourceBytes = encoder.encode(`ply\nformat ascii 1.0\ncomment Authored planar appearance example; not a captured or measured room\nelement vertex ${vertices.length}\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n${vertices.join('\n')}\n`);
  const camera = (id, offset, conflict) => {
    const rgb = [], depth = [];
    for (let v = 0; v < height; v++) for (let u = 0; u < width; u++) {
      const x = (u - cx) * z / fx + offset, y = (v - cy) * z / fy;
      const missing = x > -1.1 && x < -0.45 && y > -0.9 && y < -0.25;
      const changed = conflict && x > 0.5 && x < 1.05 && y > 0.1 && y < 0.65;
      rgb.push(...(changed ? [240, 35, 30] : color(x, y))); depth.push(missing ? null : z);
    }
    return { id, width, height, fx, fy, cx, cy, worldFromCamera: pose(offset), rgb, depth };
  };
  const input = { schema: 'brainsnn.appearance-repair.v1', source: { name: sourceName, sha256: await appearanceSha256(sourceBytes), bytes: sourceBytes.length },
    provenance: { kind: 'authored', description: 'Analytic planar surface with degraded target rendering, missing depth and disagreeing source colors.',
      poseSource: 'Authored pinhole cameras displaced by 0.25 source units.', scaleBasis: 'Authored source units; no independent physical measurement.' },
    conventions: { cameraAxes: 'camera-x-right-y-down-z-forward', poseConvention: 'camera-to-world', depthConvention: 'camera-z', depthUnits: 'source-units', colorSpace: 'srgb8' },
    target: { id: 'target', width, height, fx, fy, cx, cy, worldFromCamera: pose(0), rgb: degraded },
    views: [camera('left-source', -0.25, false), camera('right-source', 0.25, true)],
    settings: { relativeDepthTolerance: 0.08, colorDisagreementThreshold: 0.12, minViews: 2 } };
  return { sourceBytes, sourceName, inputBytes: encoder.encode(JSON.stringify(input)), groundTruthRgb };
}
