import {FINISHES} from './object-finishes.mjs';
import {bindBakedRoom} from './room-baked.mjs';

export function mountBakedRoom({root, getViewer, onActive}) {
  const by = name => root.querySelector('[data-bake-'+name+']');
  const owners = by('owners'), receipt = by('receipt'), target = by('target'), finish = by('finish');
  const status = text => {by('status').textContent = text;};
  let base = null, context = null, generation = 0, modified = null, pending = false;
  let selections = new Map(), history = [];
  for (const [id, item] of Object.entries(FINISHES)) finish.add(new Option(item.label, id));
  function controls() {
    owners.disabled = receipt.disabled = pending || !!modified;
    by('editor').hidden = !context;
    target.disabled = finish.disabled = by('apply').disabled = pending || !context;
    by('undo').disabled = pending || !history.length;
    by('restore').disabled = by('save').disabled = pending || !modified;
    by('colour').style.backgroundColor = FINISHES[finish.value]?.color ?? 'transparent';
    const surface = context?.surfaces[target.selectedIndex];
    if (surface) {
      const chosen = FINISHES[selections.get(surface.key)]?.label ?? 'Original';
      by('summary').textContent = chosen + ' · ' + surface.triangles.toLocaleString() + ' triangles · ' +
        surface.unobserved.toLocaleString() + ' without photo coverage. ID ' + surface.componentId;
    }
  }
  let detach;
  function watchCanvas() {
    const canvas = getViewer().getCanvas();
    let start;
    const down = event => { start = event.isPrimary && event.button === 0 ? event : null; };
    const up = event => {
      const press = start;
      start = null;
      if (!context || pending || !root.open || !press || press.pointerId !== event.pointerId ||
          Math.hypot(press.clientX-event.clientX,press.clientY-event.clientY)>5 || event.timeStamp-press.timeStamp>600) return;
      const r = canvas.getBoundingClientRect();
      const key = context.pick(getViewer().getView(),base.sourceTranslation,
        (event.clientX-r.left)/r.width,(event.clientY-r.top)/r.height,r.width/r.height);
      if (!key) return status('No identified surface here. Select another area or choose a side from the list.');
      target.value = key;
      target.onchange();
      status('Selected ' + target.selectedOptions[0].textContent + '. Choose a finish.');
    };
    canvas.addEventListener('pointerdown',down);
    canvas.addEventListener('pointerup',up);
    detach = () => {
      canvas.removeEventListener('pointerdown',down);
      canvas.removeEventListener('pointerup',up);
    };
  }
  function setSource(source) {
    detach?.();
    if (source) watchCanvas();
    generation++;
    base = source;
    root.hidden = !source;
    root.open = false;
    context = modified = null;
    pending = false;
    target.replaceChildren();
    owners.value = receipt.value = '';
    selections = new Map();
    history = [];
    finish.selectedIndex = 0;
    status('Choose both files from this mesh’s original bake.');
    controls();
  }
  async function load() {
    if (!base || pending || modified) return;
    const token = ++generation, a = owners.files[0], b = receipt.files[0];
    context = null;
    target.replaceChildren();
    history = [];
    controls();
    if (!a || !b) return status('Choose both files from the same bake.');
    if (!a.size || a.size > 24*1024**2 || !b.size || b.size > 2*1024**2) return status('Use owners.json up to 24 MiB and appearance.json up to 2 MiB.');
    pending = true;
    controls();
    status('Checking the source, triangle coverage and file hashes…');
    try {
      const bytes = new Uint8Array(base.buffer);
      const [map, proof] = await Promise.all([a.arrayBuffer(), b.arrayBuffer()]);
      if (generation !== token) return;
      const result = await bindBakedRoom(bytes, new Uint8Array(map), new Uint8Array(proof));
      if (generation !== token) return;
      context = result;
      const options = document.createDocumentFragment();
      result.surfaces.forEach(({key,componentId,face}, i) => {
        const label = face === 'top' ? 'Top' : face === 'surface' ? 'Object' : 'Side ' + face;
        options.append(new Option((i+1) + '. ' + label + ' · ' + componentId.slice(0,12), key));
      });
      target.append(options);
      status('Matched ' + result.surfaces.length + ' surfaces. Tap the mesh or select a side to preview a finish.');
    } catch (e) {
      if (generation === token) status(e.message);
    } finally {
      if (generation === token) { pending = false; controls(); }
    }
  }
  // The renderer replaces its mesh only on a successful parse. Keep the last
  // committed proposal and block source-bound recording until restoration paints.
  async function update(next, action) {
    if (!base || !context || pending) return;
    const token = generation, viewer = getViewer();
    pending = true;
    controls();
    status('Preparing the mesh…');
    try {
      const data = next.size ? context.render(next, FINISHES) : null;
      onActive(true);
      const view = viewer.getView();
      await viewer.setFile(data ? new File([data], 'proposed-finishes.glb') : base.file);
      if (generation !== token) return;
      if (action === 'undo') history.pop();
      if (action === 'reset') history = [];
      if (action === 'change') {
        history.push(selections);
        if (history.length > 32) history.shift();
      }
      selections = next;
      modified = data;
      viewer.setView(view);
      if (!modified) await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (generation !== token) return;
      status(modified ? next.size + ' finish edits. Restore the original to inspect or record the source.' :
        'Original photo materials restored.');
    } catch (e) {
      if (generation === token) status(e.message);
    } finally {
      if (generation === token) {
        pending = false;
        onActive(!!modified);
        controls();
      }
    }
  }
  owners.onchange = receipt.onchange = load;
  target.onchange = () => {
    const id = selections.get(target.value);
    if (id) finish.value = id;
    controls();
  };
  finish.onchange = controls;
  by('apply').onclick = () => {
    if (selections.get(target.value) === finish.value) return status('This finish is already applied.');
    void update(new Map(selections).set(target.value, finish.value),'change');
  };
  by('undo').onclick = () => { if (history.length) void update(history.at(-1),'undo'); };
  by('restore').onclick = () => void update(new Map(),'reset');
  by('save').onclick = () => {
    if (!modified || pending) return;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([modified], {type:'model/gltf-binary'}));
    link.download='proposed-finishes.glb';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  setSource(null);
  return {setSource};
}
