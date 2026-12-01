// Bundle the World Builder depth validator and lighting renderer into one offline review.
import {createRequire} from 'node:module';
import {readFile, stat, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {MAX_DEPTH_SEQUENCE_BYTES, parseDepthSequence} from '../../brainsnn-r3f-app/public/world/depth-sequence.mjs';

const {values} = parseArgs({options: {
  sequence: {type: 'string'}, out: {type: 'string'}, credit: {type: 'string'},
  'credit-url': {type: 'string'}, title: {type: 'string'},
}});
if (!values.sequence || !values.out) {
  throw Error('Usage: node scripts/world-demo/export-depth-lighting.mjs --sequence depth-sequence.json --out review.html [--title "Capture name" --credit "Source and licence" --credit-url https://…]');
}
if (values['credit-url'] && new URL(values['credit-url']).protocol !== 'https:') throw Error('Credit URL must use HTTPS.');
if ((await stat(values.sequence)).size > MAX_DEPTH_SEQUENCE_BYTES) throw Error('Depth sequence exceeds 16 MiB.');
const bytes = await readFile(values.sequence);
parseDepthSequence(bytes);
const sample = {
  sequence: bytes.toString('base64'), title: values.title || '', credit: values.credit || '',
  creditUrl: values['credit-url'] || '',
};

function startViewer({parseDepthSequence, maxBytes, depthRange, depthColour, inspectStereoPhoto, relightDepthFrame, presets}) {
  const el = id => document.getElementById(id);
  let sequence, range, pixels, frame;
  let loadGeneration = 0, frameGeneration = 0;
  const preset = el('preset');
  const original = el('original'), edited = el('edited'), depth = el('depth');

  function decodeBase64(value) {
    return Uint8Array.from(atob(value), c => c.charCodeAt(0));
  }

  function status(message) {
    el('status').textContent = message;
  }

  function setSplit() {
    const split = el('split').value + '%';
    edited.style.clipPath = 'inset(0 0 0 ' + split + ')';
    el('divider').style.left = split;
  }

  function paint() {
    if (!pixels) return;
    const result = relightDepthFrame(frame, pixels, preset.value);
    edited.getContext('2d').putImageData(new ImageData(result.rgba, frame.width, frame.height), 0, 0);
    el('support').textContent = result.normalPixels.toLocaleString() + ' / ' + frame.depth.length.toLocaleString();
    el('changed').textContent = result.changedPixels.toLocaleString();
    el('edited-label').textContent = presets[preset.value].label;
    el('export').disabled = false;
    el('split').disabled = false;
  }

  async function display(index) {
    const token = ++frameGeneration;
    const current = sequence.frames[index];
    frame = current;
    pixels = null;
    el('export').disabled = true;
    el('split').disabled = true;
    el('support').textContent = '—';
    el('changed').textContent = '—';
    for (const canvas of [original, edited, depth]) {
      canvas.width = current.width;
      canvas.height = current.height;
    }
    el('frame').value = index;
    el('position').textContent = (index + 1) + ' / ' + sequence.frames.length;
    el('time').textContent = current.timeSeconds === null ? 'Time unavailable' : current.timeSeconds.toFixed(3) + ' s';
    el('raster').textContent = current.width + ' × ' + current.height;
    const depthCtx = depth.getContext('2d'), image = depthCtx.createImageData(current.width, current.height);
    current.depth.forEach((z, i) => image.data.set(depthColour(z, range), i * 4));
    depthCtx.putImageData(image, 0, 0);
    if (!current.imageDataUrl) {
      status('This frame has no embedded RGB preview. The depth map is available for inspection.');
      return;
    }
    try {
      status('Opening source frame…');
      const [header, encoded] = current.imageDataUrl.split(',');
      const blob = new Blob([decodeBase64(encoded)], {type:header.slice(5, header.indexOf(';'))});
      const dims = await inspectStereoPhoto(blob);
      if (dims.width !== current.width || dims.height !== current.height) throw Error('RGB dimensions differ from the depth grid.');
      const url = URL.createObjectURL(blob);
      try {
        const im = new Image();
        im.src = url;
        await im.decode();
        if (token !== frameGeneration) return;
        if (im.naturalWidth !== current.width || im.naturalHeight !== current.height) throw Error('Decoded image and depth dimensions differ.');
        const context = original.getContext('2d', {willReadFrequently: true});
        context.drawImage(im, 0, 0);
        pixels = context.getImageData(0, 0, current.width, current.height).data;
        paint();
        status('');
      } finally { URL.revokeObjectURL(url); }
    } catch (error) {
      if (token === frameGeneration) status(error.message);
    }
  }

  async function adopt(bytes, meta) {
    const next = parseDepthSequence(bytes);
    sequence = next;
    range = depthRange(next);
    el('title').textContent = meta?.title || next.source.name;
    el('file-name').textContent = next.source.name;
    el('source-id').textContent = next.source.sha256 || 'Authored fixture';
    el('engine').textContent = next.engine === 'authored-depth-example' ? 'Authored fixture' : next.model.repo;
    el('inference').textContent = next.provenance.inferenceExecuted ? 'Declared by the source artifact' : 'No inference declared';
    el('basis').textContent = next.engine === 'authored-depth-example' ? 'Authored geometry' : 'Model-estimated camera depth';
    el('registration').textContent = next.registration.available ? 'Available' : 'Unregistered frames';
    el('near').textContent = range.valid ? range.near.toFixed(2) + ' m' : 'Unavailable';
    el('far').textContent = range.valid ? range.far.toFixed(2) + ' m' : 'Unavailable';
    el('frame').max = next.frames.length - 1;
    el('frame').disabled = next.frames.length < 2;
    el('credit').textContent = meta?.credit || '';
    el('credit-link').hidden = !meta?.creditUrl;
    el('credit-link').href = meta?.creditUrl || '#';
    el('reset').hidden = !!meta;
    el('review').hidden = false;
    await display(0);
  }

  for (const [key, item] of Object.entries(presets)) {
    const option = document.createElement('option');
    option.value = key;
    option.textContent = item.label;
    preset.appendChild(option);
  }
  preset.value = 'warm-left';
  preset.onchange = paint;
  el('split').oninput = setSplit;
  const picture = original.parentElement;
  function moveDivider(event) {
    const bounds = picture.getBoundingClientRect();
    el('split').value = Math.round(100 * Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)));
    setSplit();
  }
  picture.onpointerdown = event => {
    if (el('split').disabled || event.button !== 0) return;
    picture.setPointerCapture(event.pointerId);
    moveDivider(event);
  };
  picture.onpointermove = event => {
    if (picture.hasPointerCapture(event.pointerId)) moveDivider(event);
  };
  el('frame').oninput = e => display(Number(e.target.value));
  el('export').onclick = () => {
    if (!pixels) return;
    const link = document.createElement('a');
    link.href = edited.toDataURL('image/png');
    link.download = 'appearance-preview-frame-' + frame.index + '-' + preset.value + '.png';
    link.click();
  };
  const embedded = JSON.parse(el('sample').textContent);
  el('reset').onclick = () => {
    loadGeneration++;
    adopt(decodeBase64(embedded.sequence), embedded).catch(e => status(e.message));
  };
  el('file').onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    const ticket = ++loadGeneration;
    try {
      if (!file.size || file.size > maxBytes) throw Error('Choose a depth review JSON up to 16 MiB.');
      const data = await file.arrayBuffer();
      if (ticket === loadGeneration) await adopt(new Uint8Array(data), null);
    } catch (error) {
      if (ticket === loadGeneration) status('Could not open ' + file.name + '. ' + error.message);
    } finally { e.target.value = ''; }
  };
  setSplit();
  adopt(decodeBase64(embedded.sequence), embedded).catch(e => status(e.message));
}

const world = fileURLToPath(new URL('../../brainsnn-r3f-app/public/world/', import.meta.url));
const requireApp = createRequire(new URL('../../brainsnn-r3f-app/package.json', import.meta.url));
const {build} = requireApp('esbuild');
const js = await build({
  stdin: {contents: `
    import {parseDepthSequence, MAX_DEPTH_SEQUENCE_BYTES, depthRange, depthColour} from './depth-sequence.mjs';
    import {inspectStereoPhoto} from './stereo-photo.mjs';
    import {relightDepthFrame, LIGHT_PRESETS} from './depth-appearance.mjs';
    (${startViewer.toString()})({parseDepthSequence, maxBytes:MAX_DEPTH_SEQUENCE_BYTES, depthRange,
      depthColour, inspectStereoPhoto, relightDepthFrame, presets:LIGHT_PRESETS});
  `, resolveDir: world},
  bundle: true, format: 'iife', write: false, minify: false, logLevel: 'silent',
});
const template = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Depth lighting review · BrainSNN</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<style>
* {box-sizing:border-box}
:root {color-scheme:dark; --ink:#eef6f5; --muted:#a3b4b7; --line:#344748; --accent:#8fe3ce}
body {margin:0;background:#0b1315;color:var(--ink);font-family:Inter,system-ui,sans-serif}
main {width:min(1200px,100%);margin:auto;padding:24px clamp(16px,3vw,38px) 40px}
header, .controls, .row, .dateline {display:flex;align-items:center;gap:14px;justify-content:space-between}
header {border-bottom:1px solid var(--line);padding-bottom:16px;flex-wrap:wrap}
.brand {font-size:.85rem;font-weight:750;letter-spacing:.055em}
button, select, .file {font:inherit;font-size:.86rem;border:1px solid var(--line);border-radius:5px;background:#162325;color:var(--ink);padding:9px 12px;cursor:pointer}
button:hover, select:hover, .file:hover {border-color:var(--accent)}
button:disabled, input:disabled {opacity:.45;cursor:default}
:focus-visible, .file:focus-within {outline:2px solid var(--accent);outline-offset:3px}
.file {position:relative}.file input {position:absolute;inset:0;opacity:0;width:100%;cursor:pointer}
h1 {font-size:clamp(1.65rem,4vw,2.8rem);line-height:1.07;margin:28px 0 10px;letter-spacing:-.045em;overflow-wrap:anywhere}
.lead {color:var(--muted);margin:0 0 24px;max-width:70ch}
.grid {display:grid;grid-template-columns:minmax(0,2.2fr) minmax(220px,1fr);align-items:start;gap:clamp(14px,3vw,30px)}
figure {margin:0}
figcaption, .metric {font-size:.79rem;color:var(--muted)}
.controls {flex-wrap:wrap;margin-bottom:12px}
.controls label, .row label {font-size:.82rem;font-weight:650}
.controls select {margin-left:8px}
canvas {display:block;max-width:100%;width:100%;height:auto}
.picture {cursor:ew-resize;touch-action:pan-y;position:relative;overflow:hidden;border:1px solid var(--line);border-radius:5px;background:#131b1c}
#edited {position:absolute;top:0;left:0}
#divider {position:absolute;inset:0 auto 0 50%;width:2px;background:#f2fff9;box-shadow:0 0 0 1px #14202066;pointer-events:none}
.picture .tag {position:absolute;top:8px;border-radius:3px;background:#102023db;padding:4px 7px;font-size:.7rem;max-width:45%}
.a {left:8px}.b {right:8px}
.range {display:grid;grid-template-columns:5.5rem 1fr auto;align-items:center;gap:10px;margin:13px 0;font-size:.82rem}
input[type=range] {min-width:0;width:100%;accent-color:var(--accent)}
output,.numeric {font-variant-numeric:tabular-nums}
.panel {border-top:2px solid var(--accent);padding-top:10px}
h2 {font-size:1.04rem;margin:0 0 10px}
.depth-box {border-radius:4px;overflow:hidden}
.dateline {font-size:.75rem;color:var(--muted);margin:6px 0 14px}
dl {margin:8px 0}dt,dd {margin:0;font-size:.83rem}dt {color:var(--muted)}dd {font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.row {padding:8px 0;border-top:1px solid var(--line);gap:8px;align-items:baseline}.row dd{text-align:right}
details {margin:18px 0;border-top:1px solid var(--line);padding-top:13px;color:var(--muted)}
summary {color:var(--ink);cursor:pointer;font-size:.9rem}details p, footer {font-size:.81rem;line-height:1.6}
details dl {display:grid;grid-template-columns:minmax(100px,20%) 1fr;gap:8px 15px}code {font-size:.75rem;overflow-wrap:anywhere}a {color:var(--accent)}
#status:not(:empty) {border-left:3px solid var(--accent);padding:8px 12px}
[hidden] {display:none!important}
@media(max-width:700px){.grid{grid-template-columns:1fr}.panel{display:grid;grid-template-columns:minmax(120px,.9fr) 1fr;gap:12px}.panel h2{grid-column:1/-1;margin:0}.panel dl{margin:0}.row{align-items:start}.row dt,.row dd{font-size:.76rem}.controls select{max-width:190px;margin-left:0}.controls{align-items:end;gap:8px}.controls label{display:grid;gap:4px}.range{grid-template-columns:4rem 1fr auto}}
@media(prefers-contrast:more){:root{--muted:#d4dddd;--line:#819293}}
</style></head><body><main>
<header><div class="brand">BrainSNN / World Builder</div><div><button id="reset" hidden>Restore example</button> <label class="file">Open depth JSON<input id="file" type="file" accept="application/json,.json"></label></div></header>
<h1 id="title">Depth lighting review</h1>
<p class="lead">Compare the recorded image with a lighting preview computed from local surface normals. Drag the divider to inspect the same pixels in both views.</p>
<p role="status" id="status"></p>
<div id="review" hidden>
<section class="grid">
<div><div class="controls"><label>Lighting <select id="preset"></select></label><button id="export" disabled>Save preview PNG</button></div>
<figure><div class="picture"><canvas id="original" aria-label="Original RGB review image"></canvas><canvas id="edited" aria-label="Depth-guided lighting preview"></canvas><i id="divider"></i><span class="tag a">Original</span><span class="tag b" id="edited-label">Preview</span></div>
<figcaption><label class="range">Divider<input type="range" id="split" min="0" max="100" value="50"><span>Preview</span></label>
<label class="range">Frame<input id="frame" type="range" min="0" value="0"><output id="position"></output></label></figcaption></figure>
</div>
<aside class="panel"><h2>Frame evidence</h2><figure><div class="depth-box"><canvas id="depth" aria-label="Estimated camera depth, warm near and violet far"></canvas></div><figcaption class="dateline"><span>Near <span id="near"></span></span><span>Far <span id="far"></span></span></figcaption></figure>
<dl><div class="row"><dt>Source time</dt><dd id="time"></dd></div><div class="row"><dt>Review grid</dt><dd id="raster"></dd></div><div class="row"><dt>Normal support</dt><dd id="support"></dd></div><div class="row"><dt>RGB pixels changed</dt><dd id="changed"></dd></div></dl></aside>
</section>
<details><summary>Source and interpretation</summary>
<p>Each frame retains its original depth grid and camera intrinsics. The filter leaves unsupported pixels at their original colour. Depth colours span the sequence’s 2nd to 98th percentiles. The preview estimates the effect of a camera-relative light. Physical lighting, distances and cross-frame correspondence require separate validation.</p>
<dl><dt>Source</dt><dd id="file-name"></dd><dt>Declared source SHA-256</dt><dd><code id="source-id"></code></dd><dt>Depth engine</dt><dd id="engine"></dd><dt>Inference</dt><dd id="inference"></dd><dt>Scale</dt><dd id="basis"></dd><dt>Registration</dt><dd id="registration"></dd></dl></details>
<footer><span id="credit"></span> <a id="credit-link" hidden rel="noopener noreferrer" target="_blank">Dataset source</a></footer></div>
</main><script type="application/json" id="sample">${JSON.stringify(sample).replace(/</g,'\\u003c')}</script>
<script>${js.outputFiles[0].text.replace(/<\/script/gi,'<\\/script')}</script></body></html>`;
await writeFile(values.out, template, {flag:'wx'});
