/** Self-contained display mesh. Original template indexing is retained in every accessor. */
export function templateSurfaceGLB(value, {base = false} = {}) {
  const positions = base ? value.basePositions : value.positions;
  const {faces, colors} = value;
  const count = positions.length / 3;
  if (!Number.isInteger(count) || count < 3 || count > 200000 || faces.length > 1200000 ||
      colors.length !== positions.length || faces.length % 3) throw Error('Invalid display mesh.');
  const normals = new Float32Array(positions.length);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    if (!Number.isFinite(positions[i]) || !Number.isFinite(colors[i])) throw Error('Nonfinite display vertex.');
    min[i % 3] = Math.min(min[i % 3], positions[i]);
    max[i % 3] = Math.max(max[i % 3], positions[i]);
  }
  for (let i = 0; i < faces.length; i += 3) {
    const ids = [faces[i], faces[i + 1], faces[i + 2]];
    if (ids.some(id => !Number.isInteger(id) || id < 0 || id >= count)) throw Error('Invalid display triangle.');
    const [a,b,c] = ids.map(id => id * 3);
    const ux=positions[b]-positions[a], uy=positions[b+1]-positions[a+1], uz=positions[b+2]-positions[a+2];
    const vx=positions[c]-positions[a], vy=positions[c+1]-positions[a+1], vz=positions[c+2]-positions[a+2];
    const n = [uy*vz-uz*vy, uz*vx-ux*vz, ux*vy-uy*vx];
    for (const id of ids) for (let d = 0; d < 3; d++) normals[id*3+d] += n[d];
  }
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(normals[i], normals[i+1], normals[i+2]);
    if (length > 0) for (let d = 0; d < 3; d++) normals[i+d] /= length;
    else normals[i+1] = 1;
  }
  const arrays = [new Float32Array(positions), normals, new Float32Array(colors), new Uint32Array(faces)];
  const bufferViews = [];
  let offset = 0;
  for (let i = 0; i < arrays.length; i++) {
    bufferViews.push({buffer:0,byteOffset:offset,byteLength:arrays[i].byteLength,target:i===3?34963:34962});
    offset += arrays[i].byteLength;
  }
  const json = {
    asset:{version:'2.0',generator:'BrainSNN template surface review'},
    scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],
    meshes:[{name:base?'Provided rest template with reviewed pose':'Displaced template with reviewed pose',
      primitives:[{attributes:{POSITION:0,NORMAL:1,COLOR_0:2},indices:3,material:0}]}],
    materials:[{doubleSided:true,pbrMetallicRoughness:{baseColorFactor:[1,1,1,1],metallicFactor:0,roughnessFactor:.8}}],
    buffers:[{byteLength:offset}],bufferViews,
    accessors:[
      {bufferView:0,componentType:5126,count,type:'VEC3',min,max},
      {bufferView:1,componentType:5126,count,type:'VEC3'},
      {bufferView:2,componentType:5126,count,type:'VEC3'},
      {bufferView:3,componentType:5125,count:faces.length,type:'SCALAR'}],
    extras:{use:'visual review',sourceIndexOrderPreserved:true,physicalValidation:false,clothSimulation:false}
  };
  const raw = new TextEncoder().encode(JSON.stringify(json)), jsonLength = (raw.length + 3) & ~3;
  const result = new ArrayBuffer(12 + 8 + jsonLength + 8 + offset), view = new DataView(result), bytes = new Uint8Array(result);
  view.setUint32(0,0x46546c67,true);view.setUint32(4,2,true);view.setUint32(8,result.byteLength,true);
  view.setUint32(12,jsonLength,true);view.setUint32(16,0x4e4f534a,true);
  bytes.fill(32,20,20+jsonLength);bytes.set(raw,20);
  const binAt=20+jsonLength;view.setUint32(binAt,offset,true);view.setUint32(binAt+4,0x004e4942,true);
  // DataView makes the serialized byte order explicit, including on big-endian hosts.
  for(let a=0;a<arrays.length;a++)for(let i=0;i<arrays[a].length;i++) {
    const at=binAt+8+bufferViews[a].byteOffset+i*4;
    if(a===3)view.setUint32(at,arrays[a][i],true);else view.setFloat32(at,arrays[a][i],true);
  }
  return result;
}
