/**
 * Authored site survey for a training scenario. All dimensions in mm.
 * The planner sees measurements and evidence only, never a desired answer.
 * Four obscured features have a second, independently illustrated field check.
 */
const constraints = ['width', 'swing', 'route', 'service', 'vent', 'depth', 'height'];
const missingViews = ['vent', 'swing', 'depth', 'route'];

export function sampleRooms(rechecked = false) {
  return Array.from({ length: 100 }, (_, i) => {
    const floor = Math.floor(i / 10), unit = i % 10 + 1;
    const room = (floor + 3) * 100 + unit;
    const dimensions = {
      width: 440 + i * 17 % 61, height: 580 + i * 13 % 65,
      depth: 532 + i * 23 % 55, swing: 465 + i * 31 % 110,
      vent: 55 + i * 7 % 22, service: 640 + i * 41 % 160, route: 620 + i * 29 % 190,
    };
    if (unit === 2 || (unit === 7 && floor < 6)) {
      const key = constraints[(floor + (unit === 7 ? 3 : 0)) % constraints.length];
      dimensions[key] = { width: 411, height: 548, depth: 506, swing: 424, vent: 40, service: 563, route: 526 }[key] + floor;
    }
    if (unit === 3 && floor < 6) {
      const key = ['depth', 'height', 'width', 'swing', 'vent', 'depth'][floor];
      dimensions[key] = { width: 393, height: 516, depth: 470, swing: 390, vent: 29 }[key] + floor;
    }
    const feature = unit === 4 && floor % 3 === 0 ? missingViews[floor / 3] : null;
    if (feature && !rechecked) dimensions[feature] = null;
    return { room, dimensions, sourceId: 'demo-' + room + (feature && rechecked ? '-recheck' : '-survey') };
  });
}
