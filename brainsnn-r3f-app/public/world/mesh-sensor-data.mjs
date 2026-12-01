/** Synthetic sensor views are bound to the bytes of the open GLB. All distances are in model metres. */
export const MAX_MESH_SENSOR_BYTES = 16 * 1024 ** 2;

const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const finite = Number.isFinite;
const integer = (n, lo, hi) => Number.isSafeInteger(n) && n >= lo && n <= hi;
const label = s => typeof s === 'string' && s.length <= 256 && s.length > 0 && s.trim() === s && !/[\x00-\x1f\x7f]/u.test(s);
const check = (ok, message) => { if (!ok) throw Error(message); };
const near = (a,b) => finite(a) && finite(b) && Math.abs(a-b) <= 1e-5 * Math.max(1,Math.abs(a),Math.abs(b));

async function unpack(field, count, floats) {
  const bytes = count * (floats ? 4 : 1);
  check(field?.encoding === (floats ? 'float32-le-base64' : 'uint8-base64')
    && sha(field.sha256) && typeof field.data === 'string' && field.data.length === 4*Math.ceil(bytes/3), 'Invalid packed raster length or encoding.');
  let decoded;
  try { decoded = atob(field.data); } catch { throw Error('Invalid raster base64.'); }
  check(decoded.length === bytes, 'Raster byte count mismatch.');
  const raw = Uint8Array.from(decoded, char => char.charCodeAt(0));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',raw));
  check(Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('') === field.sha256, 'Raster SHA-256 mismatch.');
  if (!floats) return raw;
  const data = new DataView(raw.buffer);
  return Float32Array.from({length:count}, (_,i) => data.getFloat32(4*i,true));
}

function rigidPose(m) {
  if (!Array.isArray(m) || m.length !== 4 || !m.every(row=>Array.isArray(row) && row.length===4 && row.every(finite))) return false;
  if (!m[3].every((v,j)=>Math.abs(v - Number(j===3)) < 1e-7)) return false;
  const [a,b,c] = m;
  const dot = (p,q) => p[0]*q[0]+p[1]*q[1]+p[2]*q[2];
  const det = a[0]*(b[1]*c[2]-b[2]*c[1]) - a[1]*(b[0]*c[2]-b[2]*c[0]) + a[2]*(b[0]*c[1]-b[1]*c[0]);
  return Math.abs(det-1) < 1e-4 && [a,b,c].every(row=>Math.abs(dot(row,row)-1)<1e-4)
    && [dot(a,b),dot(a,c),dot(b,c)].every(v=>Math.abs(v)<1e-4);
}

function sparseReturns(frame, mask, depths) {
  const {lidar,width,height,fx,fy,cx,cy} = frame;
  check(lidar?.kind==='simulated-camera-grid' && JSON.stringify(lidar.columns) === '["u","v","x","y","z","rangeM"]'
    && integer(lidar.stridePixels,1,1024) && Array.isArray(lidar.points) && lidar.points.length<=4096, 'Invalid simulated LiDAR grid.');
  check(Math.ceil(width/lidar.stridePixels)*Math.ceil(height/lidar.stridePixels)<=4096, 'Simulated LiDAR exceeds the ray budget.');
  const returns = new Map();
  for (const row of lidar.points) {
    check(Array.isArray(row) && row.length===6 && row.every(finite), 'Invalid simulated return.');
    const [u,v,x,y,z,range] = row, i = v*width+u;
    check(integer(u,0,width-1) && integer(v,0,height-1) && u%lidar.stridePixels===0 && v%lidar.stridePixels===0
      && mask[i]===1 && !returns.has(i), 'Simulated return does not match a sampled hit pixel.');
    check(near(z,depths[i]) && near(x,(u-cx)*z/fx) && near(y,(v-cy)*z/fy) && near(range,Math.hypot(x,y,z)),
      'Simulated return disagrees with the declared camera or depth.');
    returns.set(i, range);
  }
  for (let v=0;v<height;v+=lidar.stridePixels) for (let u=0;u<width;u+=lidar.stridePixels) {
    const i=v*width+u;
    check(!mask[i] || returns.has(i), 'The bundle omits a sampled LiDAR return.');
  }
  return returns;
}

async function decodeFrame(frame) {
  const {width,height,fx,fy,cx,cy,worldFromCamera,hitCount} = frame, n = width*height;
  check([fx,fy,cx,cy].every(finite) && fx>=.01/8192 && fy>=.01/8192 && fx<=1e6 && fy<=1e6 && Math.abs(cx)<=width*2+1 && Math.abs(cy)<=height*2+1 && rigidPose(worldFromCamera) && integer(hitCount,0,n),
    'Invalid camera calibration, pose or hit count.');
  const [depth,mask,normals] = await Promise.all([unpack(frame.depthM,n,true),unpack(frame.hitMask,n,false),unpack(frame.normalCamera,3*n,true)]);
  let nearDepth=Infinity,farDepth=0,hits=0;
  for (let i=0;i<n;i++) {
    const z=depth[i], xN=normals[3*i], yN=normals[3*i+1], zN=normals[3*i+2];
    if (mask[i]===0) { check(z===0 && xN===0 && yN===0 && zN===0, 'A missing ray has nonzero depth or normal.'); continue; }
    check(mask[i]===1 && finite(z) && z>0 && Math.abs(Math.hypot(xN,yN,zN)-1)<1e-4, 'Invalid mesh hit depth or face normal.');
    const dx=(i%width-cx)/fx, dy=(Math.floor(i/width)-cy)/fy;
    check(xN*dx+yN*dy+zN <= 1e-5*Math.hypot(dx,dy,1), 'A hit normal faces away from the camera.');
    hits++; nearDepth=Math.min(nearDepth,z); farDepth=Math.max(farDepth,z);
  }
  check(hits===hitCount, 'Ray-hit count disagrees with the mask.');
  return {id:frame.id,width,height,fx,fy,cx,cy,worldFromCamera,hitCount,depth,mask,normals,
    range:{near:hits?nearDepth:0,far:farDepth}, lidar:sparseReturns(frame,mask,depth), stride:frame.lidar.stridePixels};
}

export async function parseMeshSensors(bytes, source) {
  const input=bytes instanceof ArrayBuffer?new Uint8Array(bytes):bytes;
  check(input instanceof Uint8Array && input.byteLength>0 && input.byteLength<=MAX_MESH_SENSOR_BYTES,'Choose a sensor JSON file up to 16 MiB.');
  let doc;
  try { doc=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(input)); }
  catch { throw Error('Invalid UTF-8 sensor JSON.'); }
  check(doc?.schema==='brainsnn.mesh-sensors.v1','Choose a BrainSNN mesh-sensors.v1 file.');
  check(source && sha(source.sha256) && source.sha256===doc.source?.sha256 && Number.isSafeInteger(source.bytes) && source.bytes>0
    && source.bytes===doc.source.bytes,'Sensor bundle does not match the open GLB bytes.');
  check(!Object.hasOwn(doc,'syntheticFixture') || typeof doc.syntheticFixture==='boolean','Invalid source fixture declaration.');
  check(doc.synthetic===true && doc.metricAccuracyVerified===false && doc.physicalRobotValidated===false && doc.units==='m'
    && doc.poseConvention==='camera-to-world' && doc.coordinateFrame==='right-handed-y-up'
    && doc.cameraAxes==='camera-x-right-y-down-z-forward','Unsupported sensor origin, units or camera axes.');
  check(label(doc.scaleBasis) && label(doc.poseSource) && sha(doc.viewsSha256),'Missing camera or scale provenance.');
  check(Array.isArray(doc.frames) && doc.frames.length>=1 && doc.frames.length<=16, 'Choose a bundle with 1 to 16 views.');
  const ids = new Set(); let pixels=0;
  for (const frame of doc.frames) {
    check(typeof frame?.id==='string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(frame.id) && !ids.has(frame.id), 'Missing or duplicate frame ID.');
    check(integer(frame.width,1,1024) && integer(frame.height,1,1024), 'Invalid frame dimensions.');
    ids.add(frame.id); pixels+=frame.width*frame.height;
  }
  check(pixels<=524288,'Sensor bundle exceeds the total pixel budget.');
  const frames=[];
  for (const frame of doc.frames) frames.push(await decodeFrame(frame));
  return {frames,syntheticFixture:doc.syntheticFixture,poseSource:doc.poseSource,scaleBasis:doc.scaleBasis,viewsSha256:doc.viewsSha256};
}
