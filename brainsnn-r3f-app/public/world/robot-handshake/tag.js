const version = 'branch-walk-1';
const presets = [
  ['Paint Peel Demo', [82, 88, 1.4, 12, 78, 4200]],
  ['Glycerin + Water Lab', [48, 52, 0.8, 45, 28, 3800]],
  ['UV Resin Tag', [38, 55, 0.5, 30, 14, 3600]],
  ['Too Dense', [95, 18, 0.2, 5, 65, 6500]],
  ['Too Sparse', [8, 92, 1.9, 88, 8, 1400]]
];
const controls = [
  ['viscosity', 'Viscosity ratio', 1, 100, 1, v => v + ':1'],
  ['injection', 'Injection index', 0, 100, 1, v => v + ' / 100'],
  ['gap', 'Nominal gap', 0.2, 2, 0.1, v => v.toFixed(1) + ' mm'],
  ['tension', 'Tension index', 0, 100, 1, v => v + ' / 100'],
  ['noise', 'Noise index', 0, 100, 1, v => v + ' / 100'],
  ['particles', 'Particle budget', 500, 8000, 100, v => v.toLocaleString('en-US')]
];
const originalSeed = 20260214;

function toParams(values) {
  return Object.fromEntries(controls.map(([key], index) => [key, values[index]]));
}

function generator(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let x = Math.imul(state ^ (state >>> 15), 1 | state);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

// Walkers diffuse toward an aggregate with a tunable inward drift. This is
// a qualitative growth model. Its inputs are not fluid-solver coefficients.
function grow(seed, params) {
  const random = generator(seed);
  const side = 601;
  const center = (side - 1) / 2;
  const cells = new Uint8Array(side * side);
  const frontier = new Uint8Array(side * side);
  const sites = [];
  let radius = 0;
  let checksum = 2166136261;
  function deposit(x, y) {
    const pos = (y + center) * side + x + center;
    cells[pos] = 1;
    frontier[pos - 1] = frontier[pos + 1] = 1;
    frontier[pos - side] = frontier[pos + side] = 1;
    sites.push([x, y]);
    radius = Math.max(radius, Math.hypot(x, y));
    checksum = Math.imul(checksum ^ pos, 16777619);
  }
  deposit(0, 0);
  const normalizedGap = (params.gap - 0.2) / 1.8;
  const sticking = Math.min(0.94, Math.max(0.05,
    0.30 + 0.50 * normalizedGap + 0.003 * params.injection - 0.0031 * params.viscosity + 0.001 * params.tension));
  const drift = 0.012 + 0.10 * (1 - params.injection / 100) + 0.07 * (1 - normalizedGap) + 0.0009 * params.viscosity;
  const variability = params.noise / 100;
  while (sites.length < params.particles && radius < center - 42) {
    const angle = random() * 2 * Math.PI;
    const launch = radius + 5;
    const limit2 = (launch + 27) ** 2;
    let x = Math.round(launch * Math.cos(angle));
    let y = Math.round(launch * Math.sin(angle));
    for (let step = 0; step < 10000 && x * x + y * y < limit2; step++) {
      const pos = (y + center) * side + x + center;
      if (frontier[pos] && random() < sticking * (1 + variability * (random() - 0.5))) {
        deposit(x, y);
        break;
      }
      let nx = x, ny = y;
      if (random() < drift && (x || y)) {
        if (random() < Math.abs(x) / (Math.abs(x) + Math.abs(y))) nx -= Math.sign(x);
        else ny -= Math.sign(y);
      } else {
        const direction = Math.floor(random() * 4);
        if (direction < 2) nx += direction ? 1 : -1;
        else ny += direction === 3 ? 1 : -1;
      }
      if (!cells[(ny + center) * side + nx + center]) {
        x = nx;
        y = ny;
      }
    }
  }
  const r = Math.ceil(radius);
  let diskCells = 0;
  const hits = new Uint16Array(256);
  const counts = new Uint16Array(256);
  const diameter = 2 * r + 1;
  for (let y = -r; y <= r; y++) {
    for (let x = -r; x <= r; x++) {
      if (x * x + y * y <= r * r) diskCells++;
      const bin = Math.floor((y + r) * 16 / diameter) * 16 + Math.floor((x + r) * 16 / diameter);
      counts[bin]++;
      hits[bin] += cells[(center + y) * side + x + center];
    }
  }
  return {
    sites, radius: r, diameter,
    descriptor: Array.from(hits, (hit, bin) => counts[bin] ? hit / counts[bin] : 0),
    coveragePercent: 100 * sites.length / diskCells,
    fingerprint: (checksum >>> 0).toString(16).padStart(8, '0')
  };
}

function mount(root, onChange) {
  let seed = originalSeed;
  let selected = 2;
  let params = toParams(presets[selected][1]);
  let cluster, layer, drawn = 0, frame = 0;
  let visibleSites = 0;
  let playing = false;
  let previousTime = null;
  root.classList.add('tag-panel');
  root.innerHTML = `
    <header class="tag-header"><p class="tag-kicker">Specimen</p><h2>Fingering tag</h2></header>
    <div class="tag-view">
      <canvas aria-label="Seeded branching tag viewed from above"></canvas>
      <span class="tag-canvas-label">Plan view</span>
      <span class="tag-canvas-seed"></span>
    </div>
    <div class="tag-readouts">
      <div><span>Occupied cells</span><strong data-count></strong></div>
      <div><span>Disk coverage</span><strong data-coverage></strong></div>
    </div>
    <div class="tag-body">
      <label class="tag-preset"><span>Growth preset</span><select aria-label="Growth preset"></select></label>
      <div class="tag-actions"><button type="button" data-seed>New seed</button><button type="button" data-replay>Replay growth</button></div>
      <details class="tag-controls">
        <summary>Tune and export<span aria-hidden="true">+</span></summary>
        <p class="tag-note">These sliders shape a simulated aggregate. The nominal gap records your intended spacer size. Bench tests establish the relationship to a real fluid.</p>
        <div class="tag-sliders"></div>
        <div class="tag-actions"><button type="button" data-reset>Reset preset</button><button type="button" data-png>Export PNG</button><button type="button" data-json>Copy params as JSON</button></div>
        <div class="tag-copy" hidden><label>Parameters JSON<textarea readonly rows="6"></textarea></label></div>
        <p class="tag-feedback" role="status" aria-live="polite"></p>
      </details>
    </div>`;
  const find = selector => root.querySelector(selector);
  const canvas = find('canvas');
  const context = canvas.getContext('2d');
  const select = find('select');
  const replay = find('[data-replay]');
  const sliders = find('.tag-sliders');
  presets.forEach(([name], index) => select.add(new Option(name, String(index))));
  const custom = new Option('Custom', 'custom');
  custom.disabled = true;
  select.add(custom);
  const feedback = message => { find('.tag-feedback').textContent = message; };
  function presetName() {
    const match = presets.find(([, values]) => controls.every(([key], i) => params[key] === values[i]));
    return match ? match[0] : 'Custom';
  }
  function current() {
    return {
      version, seed, preset: presetName(), params: {...params},
      occupiedCells: cluster.sites.length, coveragePercent: cluster.coveragePercent,
      fingerprint: cluster.fingerprint, descriptor: cluster.descriptor.slice()
    };
  }
  function paint() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.round(w * ratio), ph = Math.round(h * ratio);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    context.setTransform(pw / w, 0, 0, ph / h, 0, 0);
    context.fillStyle = '#102d32';
    context.fillRect(0, 0, w, h);
    const cx = w / 2, cy = h / 2;
    const radius = Math.min(w / 2 - 18, h / 2 - 17);
    context.lineWidth = 0.65;
    context.strokeStyle = '#264246';
    context.beginPath();
    for (let x = cx % 20; x < w; x += 20) { context.moveTo(x, 0); context.lineTo(x, h); }
    for (let y = cy % 20; y < h; y += 20) { context.moveTo(0, y); context.lineTo(w, y); }
    context.stroke();
    context.beginPath();
    context.arc(cx, cy, radius, 0, 2 * Math.PI);
    context.fillStyle = '#14363b';
    context.fill();
    context.strokeStyle = '#527778';
    context.stroke();
    context.setLineDash([2, 5]);
    context.beginPath();
    context.arc(cx, cy, radius * 0.72, 0, 2 * Math.PI);
    context.strokeStyle = '#44686b';
    context.stroke();
    context.setLineDash([]);
    context.beginPath();
    for (let i = 0; i < 48; i++) {
      const theta = i * Math.PI / 24;
      const inner = radius - (i % 6 ? 2.4 : 5);
      context.moveTo(cx + inner * Math.cos(theta), cy + inner * Math.sin(theta));
      context.lineTo(cx + radius * Math.cos(theta), cy + radius * Math.sin(theta));
    }
    context.strokeStyle = '#60807e';
    context.stroke();
    const size = radius * 1.85;
    context.imageSmoothingEnabled = true;
    context.drawImage(layer, cx - size / 2, cy - size / 2, size, size);
  }
  function paintSites(count) {
    if (count < drawn) {
      layer.width = cluster.diameter;
      drawn = 0;
    }
    const ctx = layer.getContext('2d');
    for (; drawn < count; drawn++) {
      const [x, y] = cluster.sites[drawn];
      const dist = Math.min(1, Math.hypot(x, y) / cluster.radius);
      ctx.fillStyle = 'rgb(' + Math.round(90 + 96 * dist) + ',' +
        Math.round(206 + 36 * dist) + ',' + Math.round(186 + 32 * dist) + ')';
      ctx.fillRect(x + cluster.radius, y + cluster.radius, 1, 1);
    }
    paint();
  }
  function stopReplay() {
    cancelAnimationFrame(frame);
    playing = false;
    previousTime = null;
    replay.textContent = visibleSites < cluster.sites.length ? 'Resume growth' : 'Replay growth';
  }
  function animate(now) {
    const delta = previousTime === null ? 0 : Math.min(now - previousTime, 100);
    previousTime = now;
    visibleSites = Math.min(cluster.sites.length, visibleSites + cluster.sites.length * delta / 1800);
    paintSites(Math.floor(visibleSites));
    if (visibleSites === cluster.sites.length) stopReplay();
    else frame = requestAnimationFrame(animate);
  }
  function update(notify) {
    cancelAnimationFrame(frame);
    playing = false;
    previousTime = null;
    cluster = grow(seed, params);
    layer = document.createElement('canvas');
    layer.width = layer.height = cluster.diameter;
    drawn = 0;
    visibleSites = cluster.sites.length;
    paintSites(visibleSites);
    showParams();
    replay.textContent = 'Replay growth';
    find('.tag-canvas-seed').textContent = 'Seed ' + seed;
    find('[data-count]').textContent = cluster.sites.length.toLocaleString('en-US');
    find('[data-coverage]').textContent = cluster.coveragePercent.toFixed(1) + '%';
    find('[data-coverage]').parentElement.title = 'Occupied lattice sites divided by all lattice sites inside the aggregate’s outer radius.';
    find('.tag-copy').hidden = true;
    feedback('');
    if (notify && onChange) onChange(current());
  }
  function showParams() {
    const matchedIndex = presets.findIndex(([name]) => name === presetName());
    select.value = matchedIndex < 0 ? 'custom' : String(matchedIndex);
    controls.forEach(([key, , , , , format]) => {
      find('[data-field="' + key + '"]').value = String(params[key]);
      find('[data-value="' + key + '"]').textContent = format(params[key]);
    });
  }
  controls.forEach(([key, label, min, max, step, format]) => {
    const line = document.createElement('label');
    line.innerHTML = '<span>' + label + '<output data-value="' + key + '"></output></span>' +
      '<input data-field="' + key + '" type="range" aria-label="' + label +
      '" min="' + min + '" max="' + max + '" step="' + step + '">';
    sliders.append(line);
    const input = line.querySelector('input');
    input.addEventListener('input', () => { line.querySelector('output').textContent = format(+input.value); });
    input.addEventListener('change', () => {
      params = {...params, [key]: Number(input.value)};
      update(true);
    });
  });
  select.addEventListener('change', () => {
    selected = Number(select.value);
    params = toParams(presets[selected][1]);
    update(true);
  });
  find('[data-reset]').addEventListener('click', () => {
    params = toParams(presets[selected][1]);
    seed = originalSeed;
    update(true);
  });
  find('[data-seed]').addEventListener('click', () => {
    const next = window.crypto?.getRandomValues ? window.crypto.getRandomValues(new Uint32Array(1))[0] :
      Math.floor(Math.random() * 4294967296);
    seed = next === seed ? (next + 1) >>> 0 : next;
    update(true);
  });
  replay.addEventListener('click', () => {
    if (playing) { stopReplay(); return; }
    if (visibleSites >= cluster.sites.length) visibleSites = 0;
    previousTime = null;
    playing = true;
    replay.textContent = 'Pause growth';
    frame = requestAnimationFrame(animate);
  });
  find('[data-png]').addEventListener('click', () => {
    const link = document.createElement('a');
    link.download = 'fingering-tag-' + seed + '.png';
    link.href = canvas.toDataURL('image/png');
    link.click();
  });
  find('[data-json]').addEventListener('click', async () => {
    const record = current();
    delete record.descriptor;
    const json = JSON.stringify(record, null, 2);
    try {
      await navigator.clipboard.writeText(json);
      feedback('Parameters copied.');
    } catch {
      const fallback = find('.tag-copy');
      const textarea = fallback.querySelector('textarea');
      fallback.hidden = false;
      textarea.value = json;
      textarea.focus();
      textarea.select();
      feedback('Select and copy the JSON below.');
    }
  });
  update(false);
  if (typeof ResizeObserver === 'function') new ResizeObserver(paint).observe(canvas);
  else window.addEventListener('resize', paint);
  return {current};
}
let previousKey = '', previousDescriptor;
function descriptorFor(seed, params) {
  const key = JSON.stringify([seed >>> 0, ...controls.map(([name]) => params[name])]);
  if (key !== previousKey) {
    previousDescriptor = grow(seed >>> 0, params).descriptor;
    previousKey = key;
  }
  return previousDescriptor.slice();
}
export { mount as mountTagPanel, descriptorFor };
