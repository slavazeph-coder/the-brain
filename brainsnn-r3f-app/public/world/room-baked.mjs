/** Bind the exact worker output. Each triangle keeps its original vertex and
 * texture coordinates. A proposal only partitions the index streams by finish. */
const LIMIT = 50 * 1024 ** 2;
const MAX_FACES = 200000;
const sides = new Set(['+x','-x','+y','-y','+z','-z','top','bottom','surface']);
const decoder = new TextDecoder('utf-8', {fatal:true});
const identity = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
function check(condition, reason) {
  if (!condition) throw Error(reason);
}
const validID = v => typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(v);
const digest = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
async function hash(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2,'0')).join('');
}
function parseGLB(bytes) {
  const file = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = i => file.getUint32(i, true);
  check(bytes.length >= 28 && u32(0) === 0x46546c67 && u32(4) === 2 && u32(8) === bytes.length &&
    u32(16) === 0x4e4f534a, 'Open the worker’s original GLB 2.0 file.');
  const offset = 20 + u32(12);
  check(offset % 4 === 0 && offset < 8 * 1024 ** 2 + 20 && offset + 8 <= bytes.length &&
    u32(offset + 4) === 0x004e4942 && u32(offset) % 4 === 0 && offset + 8 + u32(offset) === bytes.length,
    'The GLB needs its original embedded buffer.');
  const doc = JSON.parse(decoder.decode(bytes.subarray(20, offset)));
  const bin = bytes.subarray(offset + 8);
  check(doc.asset?.version === '2.0' && doc.buffers?.length === 1 && doc.buffers[0].uri === undefined &&
    Number.isInteger(doc.buffers[0].byteLength) && bin.length - doc.buffers[0].byteLength >= 0 &&
    bin.length - doc.buffers[0].byteLength < 4 && Array.isArray(doc.accessors) && Array.isArray(doc.bufferViews) &&
    Array.isArray(doc.materials) && Array.isArray(doc.meshes) && doc.meshes.length > 0 && doc.meshes.length <= 33 &&
    !(doc.extensionsRequired?.length || doc.animations?.length || doc.skins?.length) &&
    !(doc.images || []).some(image => image.uri !== undefined || !Number.isInteger(image.bufferView)),
    'Choose a static photo bake with embedded images.');
  const seen = new Set();
  check(Array.isArray(doc.nodes) && doc.nodes.length <= 100, 'Unexpected GLB hierarchy.');
  for (const node of doc.nodes) {
    check(!('translation' in node || 'rotation' in node || 'scale' in node || 'skin' in node || 'extensions' in node) &&
      (!node.matrix || JSON.stringify(node.matrix) === JSON.stringify(identity)), 'Transformed bake nodes require a new registration.');
    if ('mesh' in node) {
      check(Number.isInteger(node.mesh) && doc.meshes[node.mesh] && !seen.has(node.mesh), 'Instanced photo groups cannot be repainted.');
      seen.add(node.mesh);
    }
  }
  check(seen.size === doc.meshes.length, 'Missing baked mesh node.');
  return {doc, bin};
}

function readVertices(doc, bin, primitive) {
  const a = doc.accessors[primitive.attributes.POSITION], view = doc.bufferViews[a.bufferView];
  const start = view?.byteOffset ?? 0, delta = a.byteOffset ?? 0;
  check(view?.buffer === 0 && (view.byteStride ?? 12) === 12 && !view.extensions &&
    [start, delta, view.byteLength].every(n => Number.isSafeInteger(n) && n >= 0) &&
    start + view.byteLength <= doc.buffers[0].byteLength && delta + a.count * 12 <= view.byteLength,
    'Invalid baked vertex layout.');
  const input = new DataView(bin.buffer, bin.byteOffset + start + delta, a.count * 12);
  const result = new Float32Array(a.count*3);
  for (let i=0; i<result.length; i++) {
    result[i] = input.getFloat32(4*i,true);
    check(Number.isFinite(result[i]), 'Non-finite baked vertex.');
  }
  return result;
}

// Same Y-up perspective as the existing visual-only viewer. Testing the original
// triangles also works after material batching reorders the displayed index lists.
function pickSurface(meshes, view, translation, u, v, aspect) {
  const sub = (a,b) => a.map((n,i) => n-b[i]);
  const unit = a => a.map(n => n / Math.hypot(...a));
  const cross = ([x,y,z],[a,b,c]) => [y*c-z*b,z*a-x*c,x*b-y*a];
  const f = unit(sub(view.target,view.eye));
  const right = unit(cross(f,Math.abs(f[1]) > .999999 ? [0,0,1] : [0,1,0]));
  const up = cross(right,f), scale = Math.tan(view.fov*Math.PI/360);
  const [dx,dy,dz] = unit(f.map((n,i) => n + scale*((2*u-1)*aspect*right[i] + (1-2*v)*up[i])));
  const [ox,oy,oz] = sub(view.eye,translation);
  let closest = Infinity, key = null;
  for (const {vertices:p,indices,keys} of meshes) {
    for (let i=0; i<indices.length; i+=3) {
      const a=indices[i]*3, b=indices[i+1]*3, c=indices[i+2]*3;
      const ax=p[a], ay=p[a+1], az=p[a+2];
      const ex=p[b]-ax, ey=p[b+1]-ay, ez=p[b+2]-az;
      const gx=p[c]-ax, gy=p[c+1]-ay, gz=p[c+2]-az;
      const hx=dy*gz-dz*gy, hy=dz*gx-dx*gz, hz=dx*gy-dy*gx;
      const det=ex*hx+ey*hy+ez*hz;
      if (Math.abs(det)<1e-12) continue;
      const x=ox-ax, y=oy-ay, z=oz-az;
      const s=(x*hx+y*hy+z*hz)/det;
      if (s<0 || s>1) continue;
      const qx=y*ez-z*ey, qy=z*ex-x*ez, qz=x*ey-y*ex;
      const t=(dx*qx+dy*qy+dz*qz)/det;
      if (t<0 || s+t>1) continue;
      const distance=(gx*qx+gy*qy+gz*qz)/det;
      if (distance>0 && distance<closest) {
        closest=distance;
        // An unassigned foreground triangle must also occlude the surface behind it.
        key=keys[i/3];
      }
    }
  }
  return key;
}

function faceIndices(doc, bin, primitive, count) {
  const position = doc.accessors[primitive.attributes?.POSITION];
  check(position?.type === 'VEC3' && position.componentType === 5126 && !position.sparse &&
    Number.isInteger(position.count) && position.count > 0 && position.count === count * 3, 'Invalid baked positions.');
  if (primitive.indices === undefined) {
    check(position.count === count*3, 'The face count changed.');
    return Uint32Array.from({length:count*3}, (_,i) => i);
  }
  const accessor = doc.accessors[primitive.indices];
  const bytes = new Map([[5121,1],[5123,2],[5125,4]]).get(accessor?.componentType);
  const view = doc.bufferViews[accessor?.bufferView];
  check(bytes && accessor.type === 'SCALAR' && !accessor.normalized && !accessor.sparse &&
    accessor.count === count*3 && view?.buffer === 0 && !view.extensions &&
    (view.byteStride ?? bytes) === bytes, 'Invalid baked triangle indices.');
  const base = view.byteOffset ?? 0, start = accessor.byteOffset ?? 0;
  check([base, start, view.byteLength].every(n => Number.isSafeInteger(n) && n >= 0) &&
    start + count*3*bytes <= view.byteLength && base + view.byteLength <= doc.buffers[0].byteLength,
    'Triangle indices fall outside the baked buffer.');
  const data = new DataView(bin.buffer, bin.byteOffset + base + start, count*3*bytes);
  const result = new Uint32Array(count*3);
  for (let i=0; i<result.length; i++) {
    const index = bytes === 4 ? data.getUint32(i*4,true) : bytes === 2 ? data.getUint16(i*2,true) : data.getUint8(i);
    check(index < position.count, 'Triangle refers to a missing vertex.');
    result[i] = index;
  }
  return result;
}

export async function bindBakedRoom(glbBytes, ownersBytes, receiptBytes) {
  const input = [glbBytes, ownersBytes, receiptBytes];
  check(input.every((v,i) => v instanceof Uint8Array && v.length > 0 &&
    v.length <= [LIMIT, 24*1024**2, 2*1024**2][i]), 'Choose the GLB and its two unmodified worker files.');
  // The active asset can change while Web Crypto is awaiting a digest. Retain
  // the bytes that were checked rather than an externally mutable backing view.
  glbBytes = new Uint8Array(glbBytes);
  ownersBytes = new Uint8Array(ownersBytes);
  const receipt = JSON.parse(decoder.decode(receiptBytes));
  check(receipt?.schema === 'brainsnn.mesh-photo-bake.v1' && digest(receipt.inputGlb?.sha256) &&
    digest(receipt.ownersSha256) && digest(receipt.texturedGlbSha256),
    'Choose appearance.json from a bake with component ownership.');
  const [meshHash, ownerHash] = await Promise.all([hash(glbBytes), hash(ownersBytes)]);
  check(receipt.ownersSha256 === ownerHash && receipt.texturedGlbSha256 === meshHash,
    'The ownership or mesh hash differs from appearance.json. Use the same bake.');
  const owners = JSON.parse(decoder.decode(ownersBytes));
  check(owners?.schema === 'brainsnn.room-baked-owners.v1' && owners.sourceGlbSha256 === receipt.inputGlb.sha256 &&
    owners.texturedGlbSha256 === meshHash, 'The component IDs belong to another mesh.');
  check([receipt,owners].every(value => value.metricAccuracyValidated === false && value.physicalRobotValidated === false),
    'A photo bake cannot establish physical or metric qualification.');
  const {doc, bin} = parseGLB(glbBytes);
  const {componentByFace:components, sideByFace:faces, parts} = owners;
  check(Array.isArray(components) && components.length > 0 && components.length <= MAX_FACES &&
    receipt.triangles === components.length && Array.isArray(faces) && faces.length === components.length &&
    Array.isArray(parts) && parts.length === doc.meshes.length, 'Incomplete triangle ownership.');
  const targets = new Map(), seen = new Uint8Array(components.length), groups = new Set();
  let textured = 0;
  const meshes = parts.map((part,i) => {
    const mesh = doc.meshes[i], primitive = mesh.primitives?.[0];
    const name = mesh.name;
    check(typeof name === 'string' && /^(photo-[0-9]+|no-photo-coverage)$/.test(name) &&
      !groups.has(name) && part?.mesh === i && part.geometry === name && part.primitive === 0 &&
      mesh.primitives.length === 1 && (primitive.mode ?? 4) === 4 && !primitive.extensions && !primitive.targets &&
      Array.isArray(part.sourceFaces) && part.sourceFaces.length > 0 && part.sourceFaces.length <= components.length,
      'The mesh groups have changed since the bake.');
    groups.add(name);
    const colour = doc.materials[primitive.material]?.pbrMetallicRoughness;
    check(colour && part.textured === name.startsWith('photo-') &&
      part.textured === Boolean(colour.baseColorTexture), 'Photo and fallback groups disagree.');
    if (part.textured) textured += part.sourceFaces.length;
    const keys = part.sourceFaces.map(row => {
      check(Number.isInteger(row) && row >= 0 && row < seen.length && !seen[row], 'Repeated or unknown source triangle.');
      seen[row] = 1;
      const componentId = components[row], face = faces[row];
      if (componentId === null && face === null) return null;
      check(validID(componentId) && sides.has(face), 'Invalid component or side.');
      const key = componentId + ':' + face;
      if (!targets.has(key)) targets.set(key, {key, componentId, face, triangles:0, unobserved:0});
      check(targets.size <= 8192, 'Too many surface selections.');
      const target = targets.get(key);
      target.triangles++;
      if (!part.textured) target.unobserved++;
      return key;
    });
    return {keys, indices:faceIndices(doc, bin, primitive, keys.length), vertices:readVertices(doc, bin, primitive)};
  });
  check(seen.every(Boolean) && textured === receipt.texturedTriangles &&
    seen.length - textured === receipt.untexturedTriangles, 'Source face coverage differs from the bake.');
  check(targets.size, 'No identified surfaces. Rebuild the mesh from a component scene.');
  // Keep mutable GLB internals out of the public editing contract.
  return {
    surfaces:Array.from(targets.values(), t => ({...t})),
    pick(view, translation, u, v, aspect) {
      return pickSurface(meshes, view, translation, u, v, aspect);
    },
    render(edits, finishes) {
      check(edits instanceof Map && edits.size > 0 && edits.size <= 32, 'Choose 1–32 surfaces.');
      for (const [key,id] of edits) {
        check(targets.has(key) && validID(id) && Object.hasOwn(finishes,id), 'Unknown finish or surface.');
      }
      return render(doc, bin, meshes, targets, edits, finishes, meshHash, ownerHash);
    },
  };
}

function buildMaterial(id, finish) {
  const channel = x => x <= .04045 ? x/12.92 : ((x+.055)/1.055)**2.4;
  const rgb = finish.color.slice(1).match(/../g).map(v => channel(parseInt(v,16)/255));
  return {name:id, doubleSided:true, pbrMetallicRoughness:{baseColorFactor:[...rgb,1],
    metallicFactor:finish.metalness, roughnessFactor:finish.roughness}};
}

function render(original, bin, meshes, targets, edits, finishes, sourceHash, ownerHash) {
  const doc = structuredClone(original);
  let binaryLength = bin.length, vertices = 0;
  const appended = [], materialIds = new Map();
  doc.extras = {...doc.extras, brainsnnRoomDesign:{schema:'brainsnn.baked-finish-preview.v1',
    texturedGlbSha256:sourceHash, ownersSha256:ownerHash, visualOnly:true, metricVerified:false,
    sourceGeometryChanged:false, physicalRobotValidated:false}};
  meshes.forEach(({keys, indices},i) => {
    const mesh = doc.meshes[i], primitive = mesh.primitives[0], groups = new Map();
    for (let f=0; f<keys.length; f++) {
      const key = edits.has(keys[f]) ? keys[f] : null;
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(f);
    }
    vertices += doc.accessors[primitive.attributes.POSITION].count * groups.size;
    check(vertices <= 3000000, 'This split exceeds the viewer budget. Select fewer surfaces.');
    if (groups.size === 1 && groups.has(null)) return;
    mesh.primitives = Array.from(groups, ([key,rows]) => {
      const part = {...primitive};
      if (groups.size > 1) {
        const view = new DataView(new ArrayBuffer(rows.length*12));
        for (let j=0; j<rows.length; j++) for (let k=0; k<3; k++) {
          view.setUint32(j*12+k*4, indices[rows[j]*3+k], true);
        }
        const bufferView = doc.bufferViews.push({buffer:0,byteOffset:binaryLength,byteLength:view.byteLength,target:34963})-1;
        part.indices = doc.accessors.push({bufferView,componentType:5125,count:rows.length*3,type:'SCALAR'})-1;
        appended.push(new Uint8Array(view.buffer));
        binaryLength += view.byteLength;
      }
      // The source mapping is retained even for faces with no proposed finish.
      part.extras = {...part.extras, originalLocalFaces:rows};
      if (key !== null) {
        const {componentId,face,unobserved} = targets.get(key), id = edits.get(key);
        if (!materialIds.has(id)) materialIds.set(id, doc.materials.push(buildMaterial(id,finishes[id]))-1);
        part.material = materialIds.get(id);
        Object.assign(part.extras, {componentId,face,finish:id,unobservedTrianglesOnSide:unobserved});
      }
      return part;
    });
  });
  doc.buffers[0].byteLength = binaryLength;
  const json = new TextEncoder().encode(JSON.stringify(doc)), header = (json.length + 3) & ~3;
  const size = 28 + header + binaryLength;
  check(header <= 8 * 1024**2 && size <= LIMIT, 'This variant exceeds 50 MiB. Bake with a smaller texture edge.');
  const bytes = new Uint8Array(size), out = new DataView(bytes.buffer);
  [0x46546c67,2,size,header,0x4e4f534a].forEach((v,i) => out.setUint32(4*i,v,true));
  bytes.set(json,20);
  bytes.fill(32,20+json.length,20+header);
  out.setUint32(20+header,binaryLength,true);
  out.setUint32(24+header,0x004e4942,true);
  let offset = 28 + header;
  for (const chunk of [bin,...appended]) {bytes.set(chunk,offset);offset+=chunk.length;}
  return bytes;
}
