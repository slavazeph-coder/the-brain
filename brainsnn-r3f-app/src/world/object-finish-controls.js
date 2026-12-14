import {FINISHES, FURNITURE, finishMaterial, replaceFurniture} from '../../public/world/object-finishes.mjs';

const $ = id => document.getElementById(id);
const sameLayout = (a,b) => a.objects.length === b.objects.length && a.objects.every((item,i) => {
  const other = b.objects[i];
  return item.id === other.id && item.assetId === other.assetId && item.source.ref === other.source.ref &&
    item.source.sha256 === other.source.sha256 && ['rotation','size','position'].every(k => item[k].every((n,j) => n === other[k][j])) &&
    item.geometry.type === other.geometry.type && ['triangles','vertices'].every(k => item.geometry[k]?.length === other.geometry[k]?.length &&
      (!item.geometry[k] || item.geometry[k].every((n,j)=>n === other.geometry[k][j])));
});

export function mountFinishes({getState,design,commit,showObject}) {
  const role = o => design.face(o) || (o.id === 'wall' ? '+z' : o.id === 'floor' ? 'top' : 'all');
  const component = o => design.component(o.id) || o.id;
  let last, baseline, changed = false;
  function update() {
    const {scene,original,active} = getState();
    if (last !== scene || baseline !== original) {
      last = scene;
      baseline = original;
      changed = !sameLayout(scene,original);
    }
    const o = scene.objects.find(item=>item.id===active), type = role(o), m = o.material;
    const wall = scene.objects.find(item=>['+z','-z'].includes(role(item)));
    const floor = scene.objects.find(item=>role(item)==='top');
    $('targets').hidden = !wall && !floor;
    for (const [id,item] of [['select-wall',wall],['select-floor',floor]]) {
      $(id).hidden = !item;
      $(id).setAttribute('aria-pressed',String(!!item && component(item)===component(o)));
      $(id).onclick = () => item && showObject(item.id);
    }
    $('finish-target').textContent = 'Editing '+o.name;
    $('face-wrap').hidden = !['+z','-z'].includes(type);
    $('finish-face').value = m.face || type;
    const info = FINISHES[m.finish];
    $('selected-finish').textContent = info?.label ?? 'Current material';
    $('strip-finish').disabled = !info;
    $('repeat-wrap').hidden = $('angle-wrap').hidden = !info?.pattern;
    for (const [id,value] of [['finish-repeat',m.scale ?? 1],['finish-angle',m.angle ?? 0]]) {
      $(id).querySelector('[data-extra]')?.remove();
      $(id).value = String(value);
      if (!$(id).value) {
        const extra = new Option(value+(id==='finish-repeat'?'×':'°'),String(value),false,true);
        extra.dataset.extra = 'true';
        $(id).append(extra);
      }
    }
    for (const b of $('swatches').children) b.setAttribute('aria-pressed',String(b.dataset.finish===m.finish));
    const door = design.door(o), structural = door || type !== 'all';
    for (const b of $('swatches').children) b.disabled = door;
    for (const field of ['name','color','roughness','metalness','mass','friction','restitution']) $(field).disabled = door;
    $('swap').hidden = structural;
    $('swap-note').hidden = !o.assetId;
    $('remove').disabled = structural || scene.objects.length===1;
    for (const field of ['x','y','z','movable','snap','cw','ccw']) $(field).disabled = structural;
    $('design-status').textContent = door ? 'Closed reference door. Verify swing and clearance on site.' : changed ?
      'Layout changed. Recheck routes and supports. Any unseen floor remains unknown.' :
      'Only appearance changes with a swatch. Flooring thickness and friction stay as entered.';
    $('design-status').classList.toggle('warning',changed);
  }
  function apply(id) {
    const {scene,active} = getState(), selected = scene.objects.find(o=>o.id===active);
    const target = component(selected);
    const face = $('face-wrap').hidden ? role(selected) : $('finish-face').value;
    const objects = scene.objects.map(o=>{
      if (component(o) !== target) return o;
      const {color,roughness,metalness} = o.material;
      const substrate = o.material.substrate ?? {color,roughness,metalness};
      if (!id) return {...o,material:substrate};
      const current = o.material.finish === id;
      const style = finishMaterial(id,face,+$('finish-repeat').value,+$('finish-angle').value);
      return {...o,material:{...style,substrate,...(current?{color,roughness,metalness}:{})}};
    });
    commit({...scene,objects},active,id ? FINISHES[id].label+' applied to '+selected.name+'.' : 'Previous material restored.');
  }
  for (const [id,item] of Object.entries(FINISHES)) {
    const btn = document.createElement('button'), chip = document.createElement('i');
    btn.dataset.finish = id;
    chip.className = item.pattern || 'paint';
    chip.style.setProperty('--paint',item.color);
    btn.append(chip,item.label);
    btn.onclick = () => apply(id);
    $('swatches').append(btn);
  }
  $('strip-finish').onclick = () => apply(null);
  for (const key of ['finish-face','finish-repeat','finish-angle']) $(key).onchange = () => {
    const {scene,active} = getState(), id = scene.objects.find(o=>o.id===active).material.finish;
    if (id) apply(id);
  };
  for (const [id,item] of Object.entries(FURNITURE)) {
    $('catalogue').append(new Option(item.label+' · '+item.size[0]+' m',id));
  }
  $('replace').onclick = () => {
    const {scene,active} = getState(), id = $('catalogue').value;
    const objects = scene.objects.map(o=>o.id===active ? replaceFurniture(o,id) : o);
    commit({...scene,objects},active,'Replaced the selected item. Check any objects it supported.');
  };
  return {update};
}
