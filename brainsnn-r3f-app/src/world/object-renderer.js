/** Object Studio. The validated document is the single source for preview and GLB.
 * The work surface, lights, selection guides and trial poses never enter the export. */
import { FINISHES } from '../../public/world/object-finishes.mjs';
import { finishPixels, projectFinish } from './object-surface.js';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { BRAND_3D, styleRenderer, styleScene, addLightRig, addStudioEnvironment, whenVisible } from '../lib/brand3d.js';

function makeGeometry({ geometry, size }) {
  if (geometry.type === 'box') {
    // A small bevel picks up the studio rim while retaining the specified outer dimensions.
    return new RoundedBoxGeometry(...size, 2, Math.min(.012, Math.min(...size) * .08));
  }
  if (geometry.type === 'cylinder') return new THREE.CylinderGeometry(.5, .5, 1, 48).scale(...size);
  if (geometry.type === 'sphere') return new THREE.SphereGeometry(.5, 32, 20).scale(...size);
  const surface = new THREE.BufferGeometry();
  surface.setAttribute('position', new THREE.Float32BufferAttribute(geometry.vertices, 3));
  surface.setIndex(geometry.triangles);
  surface.computeVertexNormals();
  // Unreferenced vertices and opposing faces can have a zero accumulated normal.
  // glTF expects unit vectors even for those vertices.
  const normal = surface.getAttribute('normal');
  for (let i = 0; i < normal.count; i++) {
    if (!normal.getX(i) && !normal.getY(i) && !normal.getZ(i)) normal.setXYZ(i, 0, 1, 0);
  }
  if (geometry.colors) {
    const rgb = geometry.colors, linear = new Float32Array(rgb.length), color = new THREE.Color();
    for (let i = 0; i < rgb.length; i += 3) {
      color.setRGB(rgb[i] / 255, rgb[i + 1] / 255, rgb[i + 2] / 255, THREE.SRGBColorSpace).toArray(linear, i);
    }
    surface.setAttribute('color', new THREE.BufferAttribute(linear, 3));
  }
  return surface;
}

function pose(mesh, object) {
  mesh.position.fromArray(object.position);
  mesh.quaternion.fromArray(object.rotation).normalize();
}

// Texture pixels are bounded by the fixed set of patterns. GPU resources belong
// to each scene and are released when the user leaves it or edits a material.
const pixels = new Map();
function texture(pattern, cache) {
  if (!pixels.has(pattern)) pixels.set(pattern,finishPixels(pattern));
  if (!cache.has(pattern)) {
    const map = new THREE.DataTexture(pixels.get(pattern),256,256);
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.magFilter = THREE.LinearFilter;
    map.minFilter = THREE.LinearMipmapLinearFilter;
    map.generateMipmaps = true;
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 4;
    map.needsUpdate = true;
    cache.set(pattern,map);
  }
  return cache.get(pattern);
}

function makeMesh(object, textures) {
  let geometry = makeGeometry(object);
  geometry.deleteAttribute('uv');
  const surface = object.material;
  if (surface.finish) geometry = projectFinish(THREE, geometry, object);
  const style = ({color,roughness,metalness}) => new THREE.MeshStandardMaterial({
    color, roughness, metalness, vertexColors: !!geometry.getAttribute('color'),
    flatShading: (object.source.kind !== 'authored' || !!object.assetId) && object.geometry.type === 'mesh',
    side: object.geometry.type === 'mesh' ? THREE.DoubleSide : THREE.FrontSide,
  });
  const material = style(surface);
  const pattern = FINISHES[surface.finish]?.pattern;
  if (pattern) material.map = texture(pattern,textures);
  const parts = surface.finish && geometry.groups.some(g => g.materialIndex === 1)
    ? [material,style(surface.substrate ?? {color:'#d4d0c6',roughness:.88,metalness:0})] : material;
  const mesh = new THREE.Mesh(geometry, parts);
  mesh.name = object.name;
  mesh.userData = {
    id: object.id, source: object.source, size: object.size, shape: object.geometry.type,
    physics: object.physics,
    ...(object.assetId ? {assetId:object.assetId} : {}),
    ...(surface.finish ? {surface} : {}),
  };
  pose(mesh, object);
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

const firstMaterial = mesh => Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
function release(mesh) {
  mesh.geometry.dispose();
  if (Array.isArray(mesh.material)) mesh.material.forEach(m=>m.dispose());
  else mesh.material.dispose();
}

/** One independently editable glTF node per object. Physics inputs are supplemental
 * metadata for review. They do not constitute a glTF physics extension. */
export async function exportObjectGLB(scene) {
  const output = new THREE.Scene(), textures = new Map();
  output.name = scene.title;
  output.userData = { schema: scene.schema, units: scene.units, frame: scene.frame,
    lighting: scene.lighting, simulationOnly: true };
  try {
    for (const object of scene.objects) {
      const mesh = makeMesh(object,textures);
      // glTF uses face normals when the NORMAL attribute is absent.
      if (firstMaterial(mesh).flatShading) mesh.geometry.deleteAttribute('normal');
      output.add(mesh);
    }
    return await new GLTFExporter().parseAsync(output, { binary: true, trs: true });
  } finally {
    output.children.forEach(release);
    textures.forEach(map=>map.dispose());
  }
}

// Short corner brackets stay legible over both dense captures and simple primitives.
function selectionGuide() {
  const points = [];
  for (const x of [-.5, .5]) for (const y of [-.5, .5]) for (const z of [-.5, .5]) {
    points.push(x, y, z, .64 * x, y, z, x, y, z, x, .64 * y, z, x, y, z, x, y, .64 * z);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  const guide = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({
    color: BRAND_3D.accent, toneMapped: false, transparent: true, opacity: .92,
    depthWrite: false, depthTest: false,
  }));
  guide.renderOrder = 10;
  guide.visible = false;
  return guide;
}

export function createObjectRenderer(container, { onSelect = () => {} } = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  styleRenderer(renderer, THREE);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const canvas = renderer.domElement;
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', '3D objects. Pick an object, drag to orbit, scroll to zoom. Arrow keys turn, F frames selection, 0 resets.');
  Object.assign(canvas.style, { display: 'block', width: '100%', height: '100%', cursor: 'grab' });
  const scene = styleScene(new THREE.Scene(), THREE);
  const removeEnvironment = addStudioEnvironment(renderer, scene, THREE, RoomEnvironment);
  const camera = new THREE.PerspectiveCamera(36, 1, .001, 1000);
  const controls = new OrbitControls(camera, canvas);
  controls.maxPolarAngle = Math.PI / 2 - .015;
  const { key, rim, hemisphere } = addLightRig(scene, THREE, { shadows: true });
  const lamps = Array.from({ length: 3 }, () => new THREE.PointLight());
  const shadowPixels = container.clientWidth >= 700 ? 2048 : 1024;
  key.shadow.mapSize.set(shadowPixels, shadowPixels);
  key.shadow.radius = 1.65;
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ roughness: .93 }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  const grid = new THREE.GridHelper(64, 64, BRAND_3D.dark.gridMajor, BRAND_3D.dark.edge);
  grid.material.transparent = true;
  grid.material.opacity = .09;
  grid.material.depthWrite = false;
  const guide = selectionGuide();
  const objects = new THREE.Group();
  scene.add(key.target, rim.target, ...lamps, ground, grid, guide, objects);
  container.append(canvas);

  const textures = new Map();
  const meshes = new Map(), center = new THREE.Vector3();
  let span = 1, selected = null, isolated = null, down = null, visible = true, frame = 0, disposed = false;
  let emitter = null;
  let lighting = { day: 1, key: true, fill: true };
  function draw() {
    if (frame || disposed || !visible) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (disposed || !visible) return;
      const distance = camera.position.distanceTo(controls.target);
      scene.fog.near = distance + span * .6;
      scene.fog.far = distance + span * 3;
      renderer.render(scene, camera);
    });
  }

  // An anchored practical light follows its object even during a trial. Spread
  // elongated fixtures over three samples rather than a single central hotspot.
  function positionLamps() {
    if (!emitter) {
      lamps[0].position.set(-.22, .22, .18).multiplyScalar(span).add(center);
      return;
    }
    const size = emitter.userData.size;
    const length = Math.max(...size), axis = size.indexOf(length);
    lamps.forEach((lamp, i) => {
      lamp.position.set(0, 0, 0).setComponent(axis, (i - 1) * length / 3);
      lamp.position.applyQuaternion(emitter.quaternion).add(emitter.position);
    });
  }

  function setLighting(options) {
    lighting = { ...lighting, ...options };
    const day = THREE.MathUtils.clamp(lighting.day, 0, 1);
    const mix = (a, b) => new THREE.Color(a).lerp(new THREE.Color(b), day);
    scene.background.copy(mix(BRAND_3D.dark.background, BRAND_3D.dark.grid));
    scene.fog.color.copy(scene.background);
    scene.environmentIntensity = .07 + day * .28;
    ground.material.color.copy(mix(BRAND_3D.dark.floor, BRAND_3D.dark.ground));
    hemisphere.intensity = .22 + .68 * day;
    hemisphere.color.copy(mix('#748cff', BRAND_3D.lights.sky));
    key.color.copy(mix('#97bcff', BRAND_3D.lights.key));
    key.intensity = lighting.key ? .65 + 1.68 * day : 0;
    key.position.set(.68, .52 + day * .72, .55).normalize().multiplyScalar(span * 2).add(center);
    rim.position.set(-1, .75, -1).multiplyScalar(span).add(center);
    rim.intensity = lighting.fill ? .7 - day * .32 : 0;
    if (emitter) firstMaterial(emitter).emissive.setScalar(0);
    emitter = meshes.get(lighting.fillObject);
    if (emitter && lighting.fill) {
      firstMaterial(emitter).emissive.copy(firstMaterial(emitter).color).multiplyScalar(1.7 - day);
    }
    const power = emitter ? .05 + .18 * (1 - day) : .09 + .62 * (1 - day);
    lamps.forEach((lamp, i) => {
      lamp.color.set('#ffae68');
      if (emitter) lamp.color.lerp(firstMaterial(emitter).color, .4);
      const weight = emitter ? 1 / lamps.length : Number(i === 0);
      lamp.intensity = lighting.fill ? power * span ** 2 * weight : 0;
    });
    positionLamps();
    draw();
  }

  function updateGuide() {
    const mesh = meshes.get(selected);
    guide.visible = !!mesh?.visible;
    if (mesh) {
      guide.position.copy(mesh.position);
      guide.quaternion.copy(mesh.quaternion);
      guide.scale.fromArray(mesh.userData.size).multiplyScalar(1.055);
    }
    draw();
  }

  function isolate(id) {
    isolated = meshes.has(id) ? id : null;
    meshes.forEach((mesh, key) => { mesh.visible = !isolated || key === isolated; });
    // Let the operator examine the underside without the studio floor in the way.
    ground.visible = grid.visible = !isolated;
    controls.maxPolarAngle = isolated ? Math.PI : Math.PI / 2 - .015;
    updateGuide();
  }

  // A translucent child lets the camera fit the hypothesis without ever
  // modifying the object geometry used by picking, GLB or the physics worker.
  const envelopes = [];
  function setEnvelopes(items) {
    for (const overlay of envelopes) {
      overlay.removeFromParent();
      release(overlay);
    }
    envelopes.length = 0;
    for (const {id, vertices, triangles} of items) {
      const parent = meshes.get(id);
      const shape = new THREE.BufferGeometry();
      shape.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
      shape.setIndex(triangles);
      parent.updateMatrixWorld();
      shape.applyMatrix4(parent.matrixWorld.clone().invert());
      shape.computeBoundingBox();
      const material = new THREE.MeshBasicMaterial({color: '#ffb344', transparent: true,
        opacity: .32, depthWrite: false, toneMapped: false, side: THREE.FrontSide});
      const overlay = new THREE.Mesh(shape, material);
      parent.add(overlay);
      envelopes.push(overlay);
    }
    draw();
  }

  function setScene(document) {
    setEnvelopes([]);
    objects.children.forEach(release);
    objects.clear();
    meshes.clear();
    for (const object of document.objects) {
      const mesh = makeMesh(object,textures);
      meshes.set(object.id, mesh);
      objects.add(mesh);
    }
    const bounds = new THREE.Box3().setFromObject(objects);
    bounds.getCenter(center);
    span = Math.max(.05, ...bounds.getSize(new THREE.Vector3()).toArray());
    ground.scale.setScalar(span * 20);
    ground.position.set(center.x, -span * .0001, center.z);
    const spacing = .5 * 10 ** Math.floor(Math.log10(span));
    grid.scale.setScalar(spacing);
    grid.position.set(Math.round(center.x / spacing) * spacing, -span * .00005, Math.round(center.z / spacing) * spacing);
    key.target.position.copy(center);
    rim.target.position.copy(center);
    const shadow = key.shadow.camera;
    Object.assign(shadow, { left: -span, right: span, bottom: -span, top: span, near: .1 * span, far: 5 * span });
    shadow.updateProjectionMatrix();
    key.shadow.normalBias = span * .002;
    key.shadow.bias = -.00032;
    controls.minDistance = Math.max(.001, span * .0005);
    controls.maxDistance = 30 * span;
    camera.near = Math.max(.00005, span * .0001);
    camera.far = 60 * span;
    camera.updateProjectionMatrix();
    setLighting({ day: 1, key: true, fill: true, fillObject: null, ...document.lighting });
    isolate(isolated);
  }

  // Fit every object corner in the viewport, including narrow portrait screens.
  function frameObject(group, direction) {
    const target = new THREE.Box3().setFromObject(group).getCenter(new THREE.Vector3());
    const right = new THREE.Vector3().crossVectors(camera.up, direction).normalize();
    const up = new THREE.Vector3().crossVectors(direction, right);
    // Account for perspective. Each corner's depth narrows its available width
    // and height. The midpoints of these intervals centre even an oblique view.
    const tanY = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / 1.14;
    const tanX = tanY * camera.aspect;
    const point = new THREE.Vector3();
    let left = Infinity, rightmost = -Infinity, bottom = Infinity, top = -Infinity;
    group.traverse(mesh => {
      if (!mesh.isMesh) return;
      const { min, max } = mesh.geometry.boundingBox;
      for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) {
        point.set(x, y, z).applyMatrix4(mesh.matrixWorld).sub(target);
        const u = point.dot(right), v = point.dot(up), depth = point.dot(direction);
        left = Math.min(left, u - depth * tanX);
        rightmost = Math.max(rightmost, u + depth * tanX);
        bottom = Math.min(bottom, v - depth * tanY);
        top = Math.max(top, v + depth * tanY);
      }
    });
    if (!Number.isFinite(left)) return;
    target.addScaledVector(right, (left + rightmost) / 2).addScaledVector(up, (bottom + top) / 2);
    const distance = Math.max(controls.minDistance, (rightmost - left) / (2 * tanX), (top - bottom) / (2 * tanY));
    controls.target.copy(target);
    camera.position.copy(target).addScaledVector(direction, distance);
    controls.update();
    draw();
  }

  function resetCamera() {
    frameObject(meshes.get(isolated) ?? objects, new THREE.Vector3().setFromSphericalCoords(1, 65 * Math.PI / 180, Math.PI / 6));
  }

  function focus(id = selected) {
    const mesh = meshes.get(id);
    if (mesh?.visible) frameObject(mesh, camera.position.clone().sub(controls.target).normalize());
  }

  function resize() {
    const { clientWidth: width, clientHeight: height } = container;
    if (!width || !height || disposed) return;
    renderer.setSize(width, height, false);
    const oldAspect = camera.aspect;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    if (meshes.size && Math.abs(Math.log(camera.aspect / oldAspect)) > .3) {
      if (isolated) focus(isolated);
      else resetCamera();
    }
    draw();
  }

  function pointerDown(event) {
    down = event.button === 0 && event.isPrimary ? event : null;
    canvas.style.cursor = 'grabbing';
  }

  function pointerUp(event) {
    const start = down;
    down = null;
    canvas.style.cursor = 'grab';
    if (!start || start.pointerId !== event.pointerId || event.type !== 'pointerup'
      || Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) > 5) return;
    const rect = canvas.getBoundingClientRect(), ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(
      2 * (event.clientX - rect.left) / rect.width - 1,
      1 - 2 * (event.clientY - rect.top) / rect.height,
    ), camera);
    objects.updateMatrixWorld();
    const [hit] = ray.intersectObjects(objects.children.filter(mesh => mesh.visible), false);
    if (hit) onSelect(hit.object.userData.id);
  }

  function keyDown(event) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === '0') return resetCamera();
    if (event.key.toLowerCase() === 'f') return focus();
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', '+', '=', '-'].includes(event.key)) return;
    event.preventDefault();
    const position = new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
    if (event.key === 'ArrowLeft') position.theta -= .12;
    if (event.key === 'ArrowRight') position.theta += .12;
    if (event.key === 'ArrowUp') position.phi = Math.max(.02, position.phi - .12);
    if (event.key === 'ArrowDown') position.phi += .12;
    if (event.key === '+' || event.key === '=') position.radius *= .85;
    if (event.key === '-') position.radius /= .85;
    camera.position.setFromSpherical(position).add(controls.target);
    controls.update();
  }

  const observer = new ResizeObserver(resize);
  observer.observe(container);
  const stop = whenVisible(container, value => { visible = value; draw(); });
  controls.addEventListener('change', draw);
  canvas.addEventListener('pointerdown', pointerDown);
  canvas.addEventListener('pointerup', pointerUp);
  canvas.addEventListener('pointercancel', pointerUp);
  canvas.addEventListener('keydown', keyDown);
  resize();

  return {
    setScene, setLighting, resetCamera, focus, isolate, setEnvelopes,
    select(id) { selected = id; updateGuide(); },
    setPoses(poses) {
      for (const object of poses) {
        const mesh = meshes.get(object.id);
        if (mesh) pose(mesh, object);
      }
      positionLamps();
      updateGuide();
    },
    dispose() {
      disposed = true;
      setEnvelopes([]);
      cancelAnimationFrame(frame);
      stop();
      observer.disconnect();
      canvas.removeEventListener('pointerdown', pointerDown);
      canvas.removeEventListener('pointerup', pointerUp);
      canvas.removeEventListener('pointercancel', pointerUp);
      canvas.removeEventListener('keydown', keyDown);
      controls.removeEventListener('change', draw);
      controls.dispose();
      objects.children.forEach(release);
      meshes.clear();
      textures.forEach(map=>map.dispose());
      [ground, grid, guide].forEach(release);
      key.shadow.dispose();
      removeEnvironment();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
