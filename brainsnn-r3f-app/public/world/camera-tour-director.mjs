// Move relative to the framed subject. Each shot keeps the same focus and vertical field of view.
export function createDirectedShot(view, style) {
  const {eye, target, fov} = view;
  if (style === 'overview') return {eye: eye.slice(), target: target.slice(), fov};
  const offsets = {approach: [0.12, 0.85], detail: [0.26, 0.66]};
  if (!Object.hasOwn(offsets, style)) throw Error('Unknown inspection shot.');
  const [angle, scale] = offsets[style];
  const [x, y, z] = eye.map((value, i) => value - target[i]);
  const c = Math.cos(angle), s = Math.sin(angle);
  return {
    eye: [
      target[0] + (x*c + z*s)*scale,
      target[1] + y*scale,
      target[2] + (z*c - x*s)*scale,
    ],
    target: target.slice(),
    fov,
  };
}

export function draftInspectionShots(view, interval = 3) {
  if (!Number.isFinite(interval) || interval < 0.5 || interval > 15) {
    throw Error('Choose 0.5 to 15 seconds between views.');
  }
  const styles = ['overview', 'approach', 'detail', 'detail'];
  const names = ['Overview', 'Approach', 'Inspection detail', 'End hold'];
  return styles.map((style, i) => ({
    time: i * interval, ...createDirectedShot(view, style), shot: {name: names[i]},
  }));
}
