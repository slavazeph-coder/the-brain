import { LIMITS } from './core.mjs';
import { createPackagingExample, exportFactoryLayout } from './factory-oip.mjs';

const $ = id => document.getElementById(id);
let latest = null;
let request = 0;

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.download = name;
  link.href = url;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function prepare(read) {
  const ticket = ++request;
  latest = null;
  $('map-summary').hidden = $('map-downloads').hidden = true;
  $('map-status').textContent = 'Preparing layout…';
  try {
    const result = await exportFactoryLayout(await read());
    if (ticket !== request) return;
    latest = result;
    const { receipt } = result;
    const { width, depth } = receipt.extent;
    const colliders = receipt.objectMapping.filter(item => item.simulatedCollider).length;
    $('map-name').textContent = `${receipt.name} · ${receipt.basis === 'authored' ? 'authored map' : 'reviewed map'}`;
    $('map-dimensions').textContent = `${width} × ${depth} m`;
    $('map-objects').textContent = `${colliders} obstacle envelopes · ${receipt.objectMapping.length - colliders} visual markers`;
    $('map-status').textContent = 'Layout and source receipt ready.';
    $('map-summary').hidden = $('map-downloads').hidden = false;
  } catch (error) {
    if (ticket === request) $('map-status').textContent = error.message || 'Could not prepare the layout.';
  }
}

function isWorkspaceFrame() {
  try {
    return window.parent !== window &&
      window.parent.document.getElementById('studio-workbench-frame')?.contentWindow === window;
  } catch {
    return false;
  }
}

$('use-map').hidden = !isWorkspaceFrame();
$('use-map').onclick = () => prepare(() => {
  // Direct-linked workbenches can load before the parent's Workspace API is registered.
  const readCurrentMap = window.parent.brainsnnWorkspace?.exportFactoryMap;
  if (typeof readCurrentMap !== 'function') throw Error('Wait for the Workspace map to finish loading, then try again.');
  return new TextEncoder().encode(JSON.stringify(readCurrentMap()));
});
$('world-file').onchange = event => {
  const file = event.currentTarget.files?.[0];
  event.currentTarget.value = '';
  if (!file) return;
  void prepare(async () => {
    if (file.size > LIMITS.json) throw Error('Choose a BrainSNN World map JSON file up to 2 MiB.');
    return new Uint8Array(await file.arrayBuffer());
  });
};
$('layout-download').onclick = () => {
  if (latest) download('brainsnn-factory-layout.oip', latest.projectText);
};
$('receipt-download').onclick = () => {
  if (latest) download('brainsnn-factory-layout-receipt.json', JSON.stringify(latest.receipt, null, 2) + '\n');
};
$('example-download').onclick = () => {
  download('brainsnn-conveyor-packaging.oip', JSON.stringify(createPackagingExample(), null, 2) + '\n');
};
