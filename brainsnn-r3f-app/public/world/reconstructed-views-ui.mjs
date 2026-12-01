import {MAX_MESH_SENSOR_BYTES, parseMeshSensors} from './mesh-sensor-data.mjs';
import {depthColour} from './depth-sequence.mjs';

const palette = Array.from({length:256}, (_,level)=>depthColour(level,{near:0,far:255}));
const background=[12,19,30], returnColour=[104,234,255];
const fmt = value => Number(value.toPrecision(4)).toString();

export function mountReconstructedViews(host) {
  const panel = document.createElement('details');
  panel.className = 'mesh-sensor-views';
  panel.innerHTML = `<summary>Inspect simulated camera views</summary>
    <label>Open mesh-sensors.json for this GLB<input data-mesh-sensors-file type="file" accept=".json,application/json"></label>
    <p data-mesh-sensors-status aria-live="polite"></p>
    <div data-mesh-sensors-body hidden>
      <div class="viewer-controls">
        <label>Camera view<select data-mesh-sensors-frame></select></label>
        <label>Layer<select data-mesh-sensors-layer><option value="depth">Optical-axis depth</option><option value="normals">Camera-space face normals</option><option value="lidar">Simulated LiDAR returns</option></select></label>
      </div>
      <p class="micro" data-mesh-sensors-camera></p>
      <figure><canvas data-mesh-sensors-canvas tabindex="0" aria-label="Sensor image. Tap a pixel or move with the arrow keys."></canvas><i hidden aria-hidden="true"></i></figure>
      <p class="micro" data-mesh-sensors-legend></p>
      <p data-mesh-sensors-probe aria-live="polite"></p>
      <details><summary>Camera calibration and provenance</summary>
        <p class="micro" data-mesh-sensors-provenance></p><p class="micro" data-mesh-sensors-intrinsics></p>
        <table><caption>Camera-to-model transform · row-major</caption><tbody data-mesh-sensors-pose></tbody></table>
      </details>
    </div>`;
  host.append(panel);
  const find = name => panel.querySelector('[data-mesh-sensors-'+name+']');
  const file=find('file'), frameMenu=find('frame'), layer=find('layer'), canvas=find('canvas'), figure=canvas.parentElement, marker=figure.querySelector('i');
  const status=find('status'), probe=find('probe');
  let version=0, source=null, bundle=null, pixel=null;

  function resetView() {
    bundle=null; pixel=null; frameMenu.replaceChildren(); layer.value='depth'; marker.hidden=true; find('body').hidden=true;
    canvas.width=canvas.height=1; probe.textContent='';
    find('camera').textContent=find('legend').textContent=find('provenance').textContent='';
  }

  function setSource(identity) {
    ++version; source=identity; file.value=''; panel.open=false; resetView();
    status.textContent='Choose a local sensor bundle generated from this mesh. Views use its declared scale.';
  }

  function currentFrame() { return bundle?.frames[frameMenu.selectedIndex]; }

  function showPixel(x,y) {
    const f=currentFrame();
    if (!f) return;
    pixel=[x,y];
    marker.hidden=false; marker.style.left=((x+.5)/f.width*100)+'%'; marker.style.top=((y+.5)/f.height*100)+'%';
    const i=y*f.width+x;
    const prefix=`Pixel (${x}, ${y}) · `;
    if (layer.value==='lidar') {
      if (x%f.stride || y%f.stride) probe.textContent=prefix+'outside the sampled grid.';
      else if (!f.lidar.has(i)) probe.textContent=prefix+'sampled ray missed the mesh.';
      else probe.textContent=prefix+`simulated range ${fmt(f.lidar.get(i))} m along the ray.`;
    } else if (!f.mask[i]) probe.textContent=prefix+'ray missed the mesh.';
    else if (layer.value==='normals') probe.textContent=prefix+`camera normal (${Array.from(f.normals.subarray(3*i,3*i+3),fmt).join(', ')}).`;
    else probe.textContent=prefix+`camera Z ${fmt(f.depth[i])} m.`;
  }

  function render() {
    const f=currentFrame();
    if (!f) return;
    canvas.width=f.width; canvas.height=f.height;
    figure.style.width=`min(100%, ${Math.min(560,420*f.width/f.height)}px)`;
    const ctx=canvas.getContext('2d'), image=ctx.createImageData(f.width,f.height);
    const {near,far}=f.range;
    for (let i=0;i<f.depth.length;i++) {
      const j=4*i;
      image.data[j+3]=255;
      if (f.mask[i] && layer.value==='normals') {
        for (let c=0;c<3;c++) image.data[j+c]=127.5*(1+f.normals[3*i+c]);
        continue;
      }
      let colour=background;
      if (layer.value==='lidar' && f.lidar.has(i)) colour=returnColour;
      if (layer.value==='depth' && f.mask[i]) colour=palette[far>near?Math.round(255*(f.depth[i]-near)/(far-near)):128];
      image.data[j]=colour[0]; image.data[j+1]=colour[1]; image.data[j+2]=colour[2];
    }
    ctx.putImageData(image,0,0);
    find('intrinsics').textContent=`Focal length (${fmt(f.fx)}, ${fmt(f.fy)}) px · principal point (${fmt(f.cx)}, ${fmt(f.cy)}) px · camera axes right, down, forward.`;
    const pose=find('pose'); pose.replaceChildren();
    for (const row of f.worldFromCamera) {
      const tr=pose.insertRow();
      for (const value of row) tr.insertCell().textContent=fmt(value);
    }
    const position=f.worldFromCamera.slice(0,3).map(row=>fmt(row[3])).join(', ');
    find('camera').textContent=`${f.width} × ${f.height} pixels · ${f.hitCount.toLocaleString()} mesh hits of ${f.depth.length.toLocaleString()} rays · Camera position (${position}) m in model space.`;
    const legends={
      depth:f.hitCount?`Near ${fmt(near)} m to far ${fmt(far)} m. Dark pixels missed the mesh.`:'All rays missed the mesh.',
      normals:'Red, green and blue encode the right, down and forward components of the geometric face normal, oriented toward the camera. Dark pixels missed the mesh.',
      lidar:`${f.lidar.size.toLocaleString()} returns · one simulated ray every ${f.stride} pixels in each direction. Cyan pixels hit the mesh.`,
    };
    find('legend').textContent=legends[layer.value]+' Tap a pixel or use the arrow keys.';
    if (pixel) showPixel(...pixel);
    else { marker.hidden=true; probe.textContent=''; }
  }

  async function loadPayload(input) {
    const token=++version;
    resetView();
    if (!input || !source) { status.textContent='Choose a sensor bundle for the open GLB.'; return; }
    status.textContent='Checking mesh identity and sensor rasters…';
    try {
      const size=input instanceof ArrayBuffer?input.byteLength:input.size;
      if (!size || size>MAX_MESH_SENSOR_BYTES) throw Error('Choose a sensor JSON file up to 16 MiB.');
      const payload=input instanceof ArrayBuffer?input:await input.arrayBuffer();
      if (token!==version) return;
      const checked=await parseMeshSensors(payload,source);
      if (token!==version) return;
      bundle=checked;
      checked.frames.forEach(f=>frameMenu.add(new Option(f.id,f.id)));
      find('provenance').textContent=`Pose source · ${bundle.poseSource}. Scale basis · ${bundle.scaleBasis}. Camera input SHA-256 · ${bundle.viewsSha256}.`;
      find('body').hidden=false;
      const origin=checked.syntheticFixture===true?' The source is declared an authored or simulated fixture.':'';
      status.textContent=`${checked.frames.length} simulated ${checked.frames.length===1?'view':'views'} in a bundle matching the open GLB’s SHA-256 and byte count.${origin} Rays treat triangle surfaces as opaque. Physical scale and robot operation are unverified.`;
      render();
      panel.open=true;
    } catch (error) {
      if (token===version) { resetView(); file.value=''; status.textContent='Sensor bundle could not be opened. '+error.message; }
    }
  }
  file.onchange=()=>loadPayload(file.files?.[0]);
  frameMenu.onchange=()=>{ pixel=null; render(); };
  layer.onchange=render;
  canvas.onclick=event=>{
    const f=currentFrame(), r=canvas.getBoundingClientRect();
    if (f && r.width && r.height) {
      const x=Math.max(0,Math.min(f.width-1,Math.floor((event.clientX-r.left)/r.width*f.width)));
      const y=Math.max(0,Math.min(f.height-1,Math.floor((event.clientY-r.top)/r.height*f.height)));
      showPixel(x,y);
    }
  };
  canvas.onkeydown=event=>{
    const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key], f=currentFrame();
    if (!f || !delta) return;
    event.preventDefault();
    const [x,y]=pixel||[Math.floor(f.width/2),Math.floor(f.height/2)];
    showPixel(Math.max(0,Math.min(f.width-1,x+delta[0])),Math.max(0,Math.min(f.height-1,y+delta[1])));
  };
  setSource(null);
  return {setSource,loadPayload};
}
