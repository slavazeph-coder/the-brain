import { FINISHES } from '../../public/world/object-finishes.mjs';

// Build neutral, repeating sRGB textures. The chosen material tint supplies the
// colour. Each deterministic board has its own phase, cut and grain.
export function finishPixels(pattern, width = 256) {
  const data = new Uint8Array(width*width*4), tau = 2*Math.PI;
  let state = 19773;
  const rand = () => (state = Math.imul(state,1664525)+1013904223>>>0) / 4294967296;
  const wave = a => Math.sin(a*tau);
  for (let y=0;y<width;y++) for (let x=0;x<width;x++) {
    const i = 4*(y*width+x), u = x/width, v = y/width;
    const noise = rand()-.5;
    let c;
    if (pattern === 'wood') {
      const row = Math.floor(v*8), py = v*8-row, px = (u+row*.375)%1;
      const knots = wave(px*2+row*.6)*.024 + wave(px+row*.4)*.047;
      const stripe = (py+knots)*9 + wave(py*2+px)*.22;
      const grain = 8*wave(stripe)+4*wave(2*stripe+.12)+noise*20;
      c = (px===0 || py===0) ? 142 :
        225+11*wave(row*.36)+grain+5*wave(px+py);
    } else if (pattern === 'tile' || pattern === 'stone') {
      const seam = x%(width/2)===0 || y%(width/2)===0;
      const line = wave(u*2+v+wave(v*2)*.08+wave(3*u-2*v)*.04+noise*.025);
      c = seam ? 153 : pattern === 'tile' ? 249+noise*4 :
        234 + 6*line + 6*wave(3*v-u) - 25*Math.max(0,line)**14 + noise*20;
    } else if (pattern === 'carpet') {
      c = 222+noise*45+11*wave(64*u+32*v)+6*wave(32*u-64*v);
    } else if (pattern === 'concrete') {
      c = 228+noise*26+9*wave(u+2*v)+5*wave(4*v-u)+3*wave(11*v-8*u)-(rand()<.012?45:0);
    } else c = rand()<.028 ? 145 + noise*80 : 240 + noise*6;
    data[i] = data[i+1] = data[i+2] = Math.round(Math.min(255, Math.max(0,c)));
    data[i+3] = 255;
  }
  return data;
}

// Work in local metre coordinates. Build a separate index range for the finish
// so a wall's other side, soffits, reveals and original RGB stay unchanged.
export function projectFinish(THREE, shape, object) {
  const material = object.material;
  const {face, scale, angle, finish} = material;
  const {pattern,period} = FINISHES[finish];
  const projected = shape.index ? shape.toNonIndexed() : shape;
  if (projected !== shape) shape.dispose();
  const pos = projected.getAttribute('position'), colors = projected.getAttribute('color');
  // Split wall sections have different centres but share the same material frame.
  const offset = new THREE.Vector3();
  if (face !== 'all') offset.fromArray(object.position).applyQuaternion(
    new THREE.Quaternion().fromArray(object.rotation).normalize().invert());
  const uv = pattern ? new Float32Array(2*pos.count) : null;
  const indices = pos.count > 65535 ? new Uint32Array(pos.count) : new Uint16Array(pos.count);
  const a = new THREE.Vector3(), b = a.clone(), c = a.clone(), normal = a.clone();
  const sin = Math.sin(angle*Math.PI/180)/(period*scale), cos = Math.cos(angle*Math.PI/180)/(period*scale);
  let front = 0, back = pos.count;
  for (let i=0; i<pos.count; i+=3) {
    a.fromBufferAttribute(pos,i);
    b.fromBufferAttribute(pos,i+1);
    c.fromBufferAttribute(pos,i+2);
    normal.crossVectors(b.sub(a),c.sub(a)).normalize();
    const use = face === 'all' || (face === '+z' && normal.z > .9999) ||
      (face === '-z' && normal.z < -.9999) || (face === 'top' && normal.y > .9999);
    const start = use ? front : (back-=3);
    if (use) front += 3;
    const x = Math.abs(normal.x), y = Math.abs(normal.y), z = Math.abs(normal.z);
    for (let p=i; p<i+3; p++) {
      indices[start+p-i] = p;
      if (!use) continue;
      if (colors) colors.setXYZ(p,1,1,1);
      if (!uv) continue;
      const u = x>y && x>z ? pos.getZ(p)+offset.z : pos.getX(p)+offset.x;
      const v = y>=x && y>=z ? pos.getZ(p)+offset.z : pos.getY(p)+offset.y;
      uv[p*2] = u*cos-v*sin;
      uv[p*2+1] = u*sin+v*cos;
    }
  }
  if (uv) projected.setAttribute('uv', new THREE.BufferAttribute(uv,2));
  if (colors && front === indices.length) projected.deleteAttribute('color');
  projected.clearGroups();
  projected.setIndex(new THREE.BufferAttribute(indices,1));
  if (front) projected.addGroup(0,front,0);
  if (back < indices.length) projected.addGroup(back,indices.length-back,1);
  return projected;
}
