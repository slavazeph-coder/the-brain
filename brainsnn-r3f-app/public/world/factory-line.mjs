import { LIMITS } from './core.mjs';
import { createPackagingExample, exportFactoryLayout } from './factory-oip.mjs';
import { readSpace, onSpace, USE_SPACE_EVENT } from './space.mjs';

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

// "Use my space": the map open in the Workspace (live inside its tool frame, else this tab's space, else the map saved
// in this browser; space.mjs), on this page alone as well as in the Workspace.
const syncSpace = () => { $('use-map').hidden = !readSpace(); };
syncSpace(); onSpace(syncSpace);
$('use-map').onclick = () => prepare(() => {
  const space = readSpace();
  if (!space) throw Error('No space is open yet. Open a map in the Workspace, then try again.');
  return new TextEncoder().encode(JSON.stringify(space.world));
});
document.addEventListener(USE_SPACE_EVENT, () => { $('use-map').click(); $('use-map').scrollIntoView({ block: 'center' }); });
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
