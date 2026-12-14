import {halfExtents} from '../../public/world/object-scene.mjs';

// A plan of projected bounding boxes keeps selection and replay usable
// on devices without WebGL. Scaling stays fixed while a trial is playing.
export function createObjectPlan(container, {onSelect}) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  canvas.setAttribute('aria-label', 'Plan view of object bounds. Select by name below or tap a box.');
  canvas.style.cssText = 'width:100%;height:100%;display:block';
  container.replaceChildren(canvas);
  let objects = [], active, solo, rects = [], daylight = 1, framing;
  function draw() {
    if (!framing) return;
    const w = canvas.width = 2*container.clientWidth, h = canvas.height = 2*container.clientHeight;
    const {x, z, width, depth} = framing;
    const scale = Math.min(w / width, h / depth) * .75;
    ctx.fillStyle = '#101923';
    ctx.fillRect(0, 0, w, h);
    rects = objects.filter(o => !solo || solo === o.id).map(o => {
      const [dx, dy, dz] = halfExtents(o);
      return {o, height: o.position[1] + dy, dims: [w/2+(o.position[0]-x-dx)*scale, h/2+(o.position[2]-z-dz)*scale, 2*dx*scale, 2*dz*scale]};
    }).sort((a,b) => a.height-b.height);
    for (const {o, dims} of rects) {
      ctx.globalAlpha = .35 + daylight * .65;
      ctx.fillStyle = o.material.color;
      ctx.fillRect(...dims);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = o.id === active ? '#68eaff' : '#182025';
      ctx.lineWidth = o.id === active ? 5 : 1;
      ctx.strokeRect(...dims);
    }
  }
  function frame(group) {
    const boxes = group.map(o => ({p: o.position, e: halfExtents(o)}));
    const axis = i => [Math.min(...boxes.map(b => b.p[i] - b.e[i])), Math.max(...boxes.map(b => b.p[i] + b.e[i]))];
    const [left, right] = axis(0), [top, bottom] = axis(2);
    framing = {x:(left+right)/2, z:(top+bottom)/2, width:right-left, depth:bottom-top};
    draw();
  }
  canvas.onclick = ({offsetX, offsetY}) => {
    const r = rects.findLast(({dims:[x,y,w,h]}) => x <= offsetX*2 && offsetX*2 <= x+w && y <= offsetY*2 && offsetY*2 <= y+h);
    if (r) onSelect(r.o.id);
  };
  const resize = new ResizeObserver(draw);
  resize.observe(container);
  return {
    select(id) { active = id; draw(); },
    isolate(id) { solo = id; draw(); },
    focus(id) { frame(objects.filter(o => o.id === id)); },
    resetCamera() { frame(objects); },
    setScene(scene) { objects = scene.objects; daylight = scene.lighting.day; draw(); },
    setLighting(light) { daylight = light.day; draw(); },
    setPoses(poses) { objects = objects.map((o,i) => ({...o, ...poses[i]})); draw(); },
    dispose() { resize.disconnect(); canvas.remove(); },
  };
}
