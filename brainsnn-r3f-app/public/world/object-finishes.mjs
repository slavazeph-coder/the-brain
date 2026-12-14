/** Authored swatches for layout studies. Colours are sRGB, tile periods in metres.
 * Keep all IDs local. No file, URL, renderer settings or path comes from a scene. */
const swatch = (label, color, roughness, pattern, period = 1) =>
  Object.freeze({label, color, roughness, metalness:0, pattern, period});
export const FINISHES = Object.freeze({
  'paint-sage': swatch('Sage', '#91a894', .87),
  'paint-clay': swatch('Clay', '#c78265', .84),
  'paint-chalk': swatch('Chalk', '#e9e1cf', .91),
  'paint-ink': swatch('Ink', '#455964', .65),
  'oak-natural': swatch('Oak', '#dcb788', .54, 'wood', 1.44),
  'walnut-smoked': swatch('Walnut', '#95654c', .47, 'wood', 1.44),
  'stone-linen': swatch('Limestone', '#d1ccc0', .72, 'stone', 1.2),
  'tile-porcelain': swatch('Porcelain', '#eeeae2', .23, 'tile', 1.2),
  'carpet-grey': swatch('Carpet', '#979895', .99, 'carpet', .48),
  'concrete': swatch('Concrete', '#a2a19c', .89, 'concrete', 1.2),
  'epoxy': swatch('Epoxy', '#728790', .2, 'epoxy', .6),
});
export function finishMaterial(id, face = 'all', scale = 1, angle = 0) {
  if (typeof id !== 'string' || !Object.hasOwn(FINISHES, id) || !['+z','-z','top','all'].includes(face) ||
      !Number.isFinite(scale) || scale < .25 || scale > 4 ||
      !Number.isFinite(angle) || angle < 0 || angle > 180) throw Error('Check the surface finish, scale and angle.');
  const {color, roughness, metalness} = FINISHES[id];
  return {color, roughness, metalness, finish:id, face, scale, angle};
}

export const FURNITURE = Object.freeze({
  'compact-table': {label:'Compact table', size:[1.04,.42,.48], color:'#b58455', mass:18},
  'lounge-chair': {label:'Lounge chair', size:[.8,.78,.78], color:'#ad795b', mass:21},
  'small-sofa': {label:'Two-seat sofa', size:[1.8,.85,.9], color:'#8ca4a1', mass:46},
});

// A compound mesh keeps a single selectable item with a conservative box collider.
export function replaceFurniture(object, assetId) {
  if (typeof assetId !== 'string' || !Object.hasOwn(FURNITURE, assetId)) throw Error('Select a replacement from the catalogue.');
  const {label, size, color, mass} = FURNITURE[assetId];
  const [w,h,d] = size, vertices = [], triangles = [], colors = [];
  function part(x, y, z, width, height, depth, value) {
    const first = vertices.length / 3;
    for (const k of [-1,1]) for (const j of [-1,1]) for (const i of [-1,1]) {
      vertices.push(x+i*width/2, y+j*height/2-h/2, z+k*depth/2);
      colors.push(value,value,value);
    }
    for (const [a,b,c,e] of [[4,5,7,6],[1,0,2,3],[5,1,3,7],[0,4,6,2],[6,7,3,2],[0,1,5,4]])
      triangles.push(first+a,first+b,first+c,first+a,first+c,first+e);
  }
  const table = assetId === 'compact-table', leg = table ? h-.045 : .11;
  for (const a of [-1,1]) for (const b of [-1,1])
    part(a*(w/2-.07),leg/2,b*(d/2-.07),.052,leg,.052,146);
  if (table) part(0,h-.0225,0,w,.045,d,255);
  else {
    part(0,.185,0,w,.15,d,214);
    const seats = assetId === 'lounge-chair' ? 1 : 2;
    const pitch = (w-.22)/seats;
    for (let i=0; i<seats; i++) {
      const x = (i-(seats-1)/2)*pitch;
      part(x,.34,.08,pitch-.008,.16,d-.16,255);
      part(x,(h+.26)/2,.08-d/2,pitch-.008,h-.26,.16,247);
    }
    for (const side of [-1,1]) part(side*(w/2-.055),.435,0,.11,.35,d,233);
  }
  const [x,y,z] = object.position;
  return {...object, assetId, name:label, size:[...size], position:[x,y+(h-object.size[1])/2,z],
    geometry:{type:'mesh',vertices,triangles,colors}, material:{color, roughness:table ? .55 : .93, metalness:0},
    physics:{...object.physics, mass}, source:{kind:'authored', ref:'BrainSNN catalogue / '+assetId}};
}
