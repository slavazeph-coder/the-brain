/** Original metre-scale studies. The material and contact values are authored starting points. */
const turn = angle => [0, Math.sin(angle / 2), 0, Math.cos(angle / 2)];
const face = () => [Math.SQRT1_2, 0, 0, Math.SQRT1_2];
const clay = {roughness: .32};
const steel = {metalness: .66, roughness: .33};

// Sweep an outline up the Y axis. A profile can turn back down the inside of a vessel.
// Ring heights are measured from the bottom and the two end caps close the surface.
function loft([width, height, depth], profile, exponent = 1) {
  const vertices = [], triangles = [], n = 40;
  const power = x => Math.abs(x) < 1e-10 ? 0 : Math.sign(x) * Math.abs(x) ** exponent;
  for (const [y, radius] of profile) {
    for (let i = 0; i < n; ++i) {
      const a = i * 2 * Math.PI / n;
      vertices.push(width / 2 * radius * power(Math.cos(a)), (y - .5) * height,
        depth / 2 * radius * power(Math.sin(a)));
    }
  }
  const last = (profile.length - 1) * n, base = last + n;
  vertices.push(0, vertices[1], 0, 0, vertices[last * 3 + 1], 0);
  for (let i = 0; i < n; ++i) {
    const next = (i + 1) % n;
    triangles.push(base, i, next, base + 1, last + next, last + i);
    for (let start = 0; start < last; start += n) {
      const a = start + i, b = start + next;
      triangles.push(a, a + n, b, a + n, b + n, b);
    }
  }
  return {type: 'mesh', vertices, triangles};
}

const soft = [[0, .7], [.04, .89], [.13, .97], [.32, 1], [.68, 1], [.87, .97], [.96, .89], [1, .7]];
const bevel = [[0, .96], [.05, .99], [.24, 1], [.76, 1], [.95, .99], [1, .96]];
function study(title) {
  const objects = [];
  function add(id, name, position, size, color, options = {}) {
    const {type = 'box', profile, power, rotation = turn(0), roughness = .76, metalness = 0,
      mass = 1, fixed = true, friction = .55, restitution = .08} = options;
    objects.push({id, name, position, size, rotation,
      geometry: profile ? loft(size, profile, power) : {type},
      material: {color, roughness, metalness}, physics: {fixed, mass, friction, restitution},
      source: {kind: 'authored', ref: title + ' / ' + id}});
  }
  function beam(id, name, from, to, width, depth, color, options) {
    const direction = to.map((v, i) => v - from[i]);
    const height = Math.hypot(...direction);
    const [x, y, z] = direction.map(v => v / height);
    const q = [z, 0, -x, 1 + y];
    add(id, name, from.map((v, i) => v + direction[i] / 2), [width, height, depth], color,
      {...options, rotation: q.map(v => v / Math.hypot(...q))});
  }
  return {scene: {schema: 'brainsnn.object-scene.v1', units: 'm', frame: 'right-handed-y-up', title, objects},
    add, beam};
}

export function livingRoom() {
  const {scene, add, beam} = study('The reading room');
  scene.lighting = {day: .84, key: true, fill: true, fillObject: 'lamp-shade'};
  const oak = '#ba8152', walnut = '#784533', ink = '#283934', linen = '#f4e6ce';
  const cylinder = {type: 'cylinder'}, book = {fixed: false, mass: .52};
  // The tray can slide to the right. The vase is hollow with a turned foot and a rolled rim.
  add('vase', 'Vermilion vase', [-.12, .745, .39], [.30, .47, .30], '#d95428',
    {...clay, fixed: false, mass: 1.35, profile: [[0, .56], [.022, .62], [.04, .62],
      [.10, .76], [.2, .91], [.32, .99], [.43, 1], [.55, .93], [.66, .78], [.74, .56],
      [.79, .42], [.84, .38], [.94, .38], [.975, .43], [1, .43], [1, .32],
      [.84, .30], [.71, .51], [.55, .85], [.39, .93], [.2, .82], [.08, .54]]});
  add('tray', 'Sliding walnut tray', [-.12, .495, .39], [.60, .03, .52], walnut,
    {fixed: false, mass: .85, profile: bevel, power: .27, friction: .32});
  add('atlas', 'Landscape atlas', [-.72, .507, .37], [.33, .054, .24], '#39594c', book);
  add('journal', 'Art journal', [-.71, .552, .37], [.28, .036, .21], '#ebb76c', {...book, rotation: turn(.13)});
  add('bowl', 'Celadon dish', [1.94, .80, -1.51], [.34, .14, .34], '#97b5a1',
    {...clay, fixed: false, mass: .64, profile: [[0, .44], [.12, .44], [.25, .6],
      [.6, .86], [.95, 1], [1, .94], [.64, .8], [.32, .55], [.23, .39]]});

  add('floor', 'Blond oak floor', [0, .025, 0], [4.8, .05, 3.8], '#dfb984');
  add('wall', 'Plaster wall', [0, 1.30, -1.85], [4.8, 2.5, .10], '#ebdfca');
  add('plinth', 'Oak skirting', [0, .11, -1.78], [4.8, .12, .04], oak);
  add('window', 'Frosted glass', [-2.36, 1.30, .05], [.08, 2.5, 3.7], '#afcdca', clay);
  for (let i = 0; i <= 12; ++i) {
    add('batten-' + i, 'Ash batten ' + (i + 1), [-2.25, 1.30, -1.745 + i * .298], [.14, 2.50, .056], oak);
  }
  add('sill', 'Window seat', [-2.105, .445, .05], [.43, .07, 3.7], oak);
  add('sill-base', 'Window seat base', [-2.12, .23, .05], [.40, .36, 3.7], walnut);
  add('rug', 'Sage wool rug', [-.11, .06, .34], [2.82, .02, 1.92], '#829687', {profile: bevel, power: .17});
  for (const side of [-1, 1]) {
    add('stripe-' + side, 'Rug border', [-.11, .073, .34 + side * .84], [2.65, .006, .018], linen);
  }

  // Sled sofa with scooped cushions, oak arms and contrast pillows.
  for (const side of [-1, 1]) {
    add('sled-' + side, 'Oak sled', [-.42 + side * .94, .138, -1.18], [.096, .176, .79], walnut);
    add('arm-' + side, 'Oak sofa arm', [-.42 + side * 1.21, .502, -1.18], [.096, .56, .92], oak);
    add('seat-' + side, 'Linen seat', [-.42 + side * .57, .396, -1.16], [1.13, .228, .94], linen,
      {profile: soft, power: .31});
    add('back-' + side, 'Linen backrest', [-.42 + side * .57, .777, -1.51], [1.13, .60, .31], linen,
      {profile: soft, power: .32});
    add('throw-' + side, 'Velvet pillow', [-.42 + side * .84, .727, -1.20], [.458, .45, .23],
      side > 0 ? '#c27441' : '#365e51', {profile: soft, power: .72, rotation: turn(-side * .34)});
  }
  add('sofa', 'White oak sofa base', [-.42, .255, -1.18], [2.53, .07, .92], oak);
  for (const side of [-1, 1]) {
    add('table-leg-' + side, 'Turned pedestal', [-.30 + side * .40, .25, .39], [.29, .36, .29], walnut,
      {profile: [[0, 1], [.05, 1], [.20, .78], [.65, .63], [.91, .76], [1, .94]]});
  }
  add('table', 'Oak coffee table', [-.30, .455, .39], [1.52, .05, .83], '#c68f5e', {profile: bevel, power: .40});

  // Layered geometric print on the rear wall.
  add('frame', 'Walnut picture frame', [-.40, 1.77, -1.756], [1.65, 1.05, .082], walnut);
  add('print', 'Cotton paper', [-.40, 1.77, -1.71], [1.584, .984, .016], '#fff5d8');
  add('sun', 'Ochre sun', [-.19, 1.88, -1.69], [.55, .018, .55], '#e08b3a', {...cylinder, rotation: face()});
  for (const side of [-1, 1]) {
    add('hill-' + side, 'Landscape relief', [-.40 + side * .325, 1.596, -1.665 + side * .012],
      [.74, .014, .28], side > 0 ? ink : '#b85b3e', {...cylinder,
        rotation: [Math.SQRT1_2 * Math.cos(.18), side * Math.SQRT1_2 * Math.sin(.18),
          side * Math.SQRT1_2 * Math.sin(.18), Math.SQRT1_2 * Math.cos(.18)]});
  }

  add('console', 'Low sideboard', [1.63, .45, -1.50], [1.23, .56, .49], oak);
  for (const side of [-1, 1]) {
    add('leg-' + side, 'Sideboard foot', [1.63 + side * .43, .11, -1.50], [.07, .12, .39], walnut);
    add('door-' + side, 'Sideboard door', [1.63 + side * .30, .45, -1.245], [.578, .504, .03], '#977049');
    add('knob-' + side, 'Brass knob', [1.63 + side * .076, .45, -1.204], [.042, .048, .042], '#e8b771',
      {...steel, ...cylinder, rotation: face()});
  }
  add('lamp-foot', 'Lamp foot', [1.32, .754, -1.49], [.27, .048, .27], ink, cylinder);
  add('lamp-post', 'Brass lamp stem', [1.32, .985, -1.49], [.045, .414, .045], '#bd894a', {...steel, ...cylinder});
  add('lamp-shade', 'Mushroom lamp', [1.32, 1.278, -1.49], [.53, .233, .53], '#ffe3a1',
    {...clay, profile: [[0, 1], [.13, 1], [.34, .95], [.57, .84], [.76, .67], [.91, .44], [1, .12]]});

  add('pot', 'Stoneware planter', [-1.61, .285, 1.04], [.49, .47, .49], '#f1d1a3',
    {profile: [[0, .73], [.08, .78], [.90, .94], [.92, 1], [1, 1], [1, .88], [.9, .88]]});
  add('soil', 'Potting soil', [-1.61, .488, 1.04], [.42, .027, .42], '#493227', cylinder);
  for (let i = 0; i < 8; ++i) {
    const a = 2.4 * i, radius = .41 - i * .036;
    const point = t => [-1.61 + t * radius * Math.cos(a), .492 + (.43 + i * .119) * t,
      1.04 + t * radius * Math.sin(a)];
    beam('stem-' + i, 'Leaf stem', point(0), point(.64), .015, .015, '#415c32', cylinder);
    beam('leaf-' + i, 'Bird of paradise leaf', point(.6), point(1.10), .184, .068,
      ['#386849', '#214b3d', '#719147'][i % 3], {type: 'sphere'});
  }
  return scene;
}

export function robotWorkshop() {
  const {scene, add, beam} = study('Assembly bench');
  scene.lighting = {day: .84, key: true, fill: true, fillObject: 'strip'};
  const ash = '#96aeb9', graphite = '#26354a', white = '#e5edf0', marine = '#236899', orange = '#fa7e12';
  const moving = {fixed: false}, cylinder = {type: 'cylinder'};
  const hub = {...steel, ...cylinder, rotation: face()};
  add('part', 'Anodized coupling', [-.09, 1.038, .24], [.24, .316, .24], '#0bc4c0',
    {...steel, ...moving, mass: .9, profile: [[0, 1], [.10, 1], [.14, .81], [.3, .81],
      [.34, .68], [.66, .68], [.7, .81], [.86, .81], [.90, 1], [1, 1], [1, .48], [.12, .48]]});
  add('tray', 'Parts shuttle', [-.09, .86, .24], [.54, .04, .49], graphite,
    {...steel, ...moving, friction: .28, mass: 1.6});
  for (let i = 0; i < 3; ++i) {
    add('block-' + i, 'Gauge block ' + (i + 1), [1.56 + .21 * i, .95, -1.283], [.16, .22, .20],
      [white, orange, marine][i], {...moving, mass: .7});
  }
  add('floor', 'Epoxy floor', [0, .02, 0], [4.8, .04, 3.8], '#647b8b');
  add('wall', 'Insulated cladding', [0, 1.295, -1.85], [4.8, 2.51, .10], '#bed1d5');
  add('screen', 'Workshop partition', [-2.36, 1.295, .05], [.08, 2.51, 3.7], '#7396ac');
  add('base', 'Kick plate', [-2.30, .415, .05], [.05, .75, 3.7], graphite);
  for (let i = 0; i < 5; ++i) {
    add('post-' + i, 'Partition post', [-2.29, 1.295, -1.76 + i * .905], [.095, 2.51, .08], graphite, steel);
  }
  for (let i = 0; i < 3; ++i) {
    add('rail-' + i, 'Partition rail', [-2.275, .805 + i * .845, .05], [.06, .052, 3.7], graphite, steel);
  }
  add('line', 'Floor marking', [0, .043, 1.11], [4.76, .006, .053], '#ffba32');
  add('rail', 'Overhead light rail', [0, 2.384, -1.668], [4.78, .16, .254], graphite, steel);
  add('strip', 'Diffuser', [0, 2.366, -1.53], [4.57, .06, .024], '#e9ffff');
  add('track', 'Wall track', [0, 1.175, -1.78], [4.78, .05, .06], graphite);

  // Picking bins and a bank of tool drawers.
  add('storage', 'Tool chest', [1.33, .425, -1.465], [1.80, .73, .59], marine);
  add('counter', 'Tool chest surface', [1.33, .815, -1.465], [1.84, .05, .625], ash, steel);
  add('kick', 'Tool chest base', [1.33, .05, -1.465], [1.75, .02, .54], graphite);
  for (let i = 0; i < 3; ++i) {
    add('drawer-' + i, 'Tool drawer ' + (i + 1), [1.33, .195 + .23 * i, -1.15], [1.73, .213, .04], '#327da9');
    add('handle-' + i, 'Drawer pull', [1.33, .254 + .23 * i, -1.103], [1.58, .035, .063], graphite, steel);
  }
  for (let i = 0; i < 5; ++i) {
    const x = .70 + i * .33;
    add('bin-' + i, 'Parts bin ' + (i + 1), [x, 1.075, -1.596], [.29, .215, .35], i === 3 ? orange : marine,
      {profile: [[0, .83], [.91, .965], [.92, 1], [1, 1], [1, .91], [.13, .75]], power: .21});
    add('label-' + i, 'Bin label ' + (i + 1), [x, 1.08, -1.427], [.142, .048, .013], white);
  }

  // A static instrument panel with a stacked trace, without any live telemetry.
  add('display', 'Reference chart', [1.30, 1.77, -1.735], [1.46, .793, .128], graphite);
  add('glass', 'Display glass', [1.30, 1.77, -1.661], [1.365, .701, .025], '#102635', clay);
  const trace = [.18, .10, .23, .32, .26, .15, .30, .39];
  for (let i = 0; i < trace.length; ++i) {
    add('bar-' + i, 'Chart column ' + (i + 1), [.80 + i * .14, 1.53 + trace[i] / 2, -1.64],
      [.098, trace[i], .025], i === 3 ? orange : '#48d5ce');
  }
  add('title', 'Chart key', [1.053, 2, -1.64], [.607, .034, .025], ash);
  add('status', 'Indicator', [1.78, 2, -1.64], [.068, .025, .068], '#53dda8', {...cylinder, rotation: face()});

  add('bench', 'Laminated worktop', [-.45, .795, .24], [2.23, .09, 1.11], '#d49d68');
  for (const side of [-1, 1]) {
    const x = -.45 + side * .974;
    add('foot-' + side, 'Bench foot', [x, .085, .24], [.159, .09, 1.03], graphite, steel);
    for (const end of [-1, 1]) {
      add('upright-' + side + '-' + end, 'Bench upright', [x, .44, .24 + end * .411],
        [.107, .62, .107], graphite, steel);
    }
    add('brace-' + side, 'Bench cross rail', [-.45, .695, .24 + side * .411], [1.84, .093, .096], marine, steel);
  }

  // A fixed arm study. Its open fingers sit above the movable part.
  add('pedestal', 'Arm foot', [-1.04, .90, .24], [.46, .12, .46], graphite, {...steel, ...cylinder});
  add('turret', 'Rotary base', [-1.04, 1.06, .24], [.355, .20, .355], orange,
    {profile: [[0, 1], [.16, 1], [.89, .74], [1, .74]], ...clay});
  const shoulder = [-1.04, 1.23, .24], elbow = [-1.39, 2.04, .24], wrist = [-.09, 1.92, .24];
  beam('upper-arm', 'Upper arm', shoulder, elbow, .227, .20, orange, {profile: bevel, power: .32, ...clay});
  beam('forearm', 'Forearm', elbow, wrist, .18, .177, orange, {profile: bevel, power: .36, ...clay});
  for (const [name, [x, y, z], diameter] of [['shoulder', shoulder, .341], ['elbow', elbow, .313], ['wrist', wrist, .237]]) {
    add(name, 'Arm ' + name, [x, y, z], [diameter, .28, diameter], orange, {...cylinder, rotation: face(), ...clay});
    add(name + '-ring', 'Drive housing', [x, y, z + .15], [diameter * .82, .044, diameter * .82], graphite, hub);
    add(name + '-cap', 'Bearing plate', [x, y, z + .18], [diameter * .54, .024, diameter * .54], ash, hub);
  }
  add('shaft', 'Tool flange', [-.09, 1.718, .24], [.139, .18, .139], graphite, {...steel, ...cylinder});
  add('head', 'Parallel gripper', [-.09, 1.597, .24], [.425, .092, .147], white, steel);
  for (const side of [-1, 1]) {
    add('finger-' + side, 'Gripper finger', [-.09 + side * .182, 1.46, .24], [.049, .182, .107], graphite, steel);
    add('pad-' + side, 'Contact pad', [-.09 + side * .145, 1.411, .24], [.025, .084, .096], '#546b71');
  }
  return scene;
}
