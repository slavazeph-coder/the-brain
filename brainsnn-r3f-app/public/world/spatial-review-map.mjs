/** Preserve the workspace's exact floor shape and represented obstacle heights.
 * This is a local-axis snapshot, not georeferencing or a surveyed site model. */
import {sha256} from './operational-twin.mjs';

const finite=(value,label)=>{if(typeof value!=='number'||!Number.isFinite(value)||Math.abs(value)>100000)throw Error(`Invalid map ${label}.`);return value;};
function closedRing(points){
  if(!Array.isArray(points)||points.length<3||points.length>10000)throw Error('Use a bounded map floor polygon.');
  const ring=points.map(p=>{if(!Array.isArray(p)||p.length!==2)throw Error('Map floor points need X and Z.');return [finite(p[0],'X'),finite(p[1],'Z')];});
  if(ring[0][0]!==ring.at(-1)[0]||ring[0][1]!==ring.at(-1)[1])ring.push([...ring[0]]);
  return ring;
}

export async function worldToSpatialSource(input){
  const world=structuredClone(input);
  if(world?.schema!=='brainsnn.world.v1'||!Array.isArray(world.objects))throw Error('Open a floor map in the workspace first. Street scenes need an explicit geometry export.');
  if(world.objects.length>255)throw Error('Use a map with at most 255 objects plus its boundary.');
  const width=finite(world.width,'width'),depth=finite(world.depth,'depth');
  if(width<=0||depth<=0)throw Error('Map dimensions must be positive.');
  const worldKey=JSON.stringify(world),worldSha256=await sha256(worldKey),ids=new Set();
  const floor=world.floor?closedRing(world.floor):closedRing([[0,0],[width,0],[width,depth],[0,depth]]);
  const features=[{type:'Feature',id:'map-boundary',properties:{name:'Map boundary',role:'mask',baseM:null,heightM:null,sourceMapSha256:worldSha256},geometry:{type:'Polygon',coordinates:[floor]}}];
  for(const object of world.objects){
    if(typeof object.id!=='string'||!object.id||object.id.length>89||!/^[A-Za-z0-9._:/-]+$/.test(object.id)||ids.has(object.id))throw Error('Map objects need unique bounded identifiers.');
    ids.add(object.id);
    const x=finite(object.x,'object X'),y=finite(object.z,'object Z'),w=finite(object.w,'object width'),d=finite(object.d,'object depth');
    if(w<=0||d<=0)throw Error('Map object dimensions must be positive.');
    if(object.yaw!==undefined&&finite(object.yaw,'object yaw')!==0)throw Error('Export rotated objects as explicit polygons before spatial review.');
    const unknown=['unknown','no-go','nogo'].includes(object.kind),height=unknown||object.h===undefined||object.h===null?null:finite(object.h,'object height');
    if(height!==null&&height<=0)throw Error('Map object height must be positive or absent.');
    features.push({type:'Feature',id:`object:${object.id}`,properties:{name:String(object.name||object.id).slice(0,160),role:'obstacle',baseM:height===null?null:0,heightM:height,sourceStatus:String(object.kind||world.provenance||'user-entered').slice(0,80),sourceMapSha256:worldSha256},geometry:{type:'Polygon',coordinates:[closedRing([[x,y],[x+w,y],[x+w,y+d],[x,y+d]])]}});
  }
  const collection={type:'FeatureCollection',features,brainsnnSource:{kind:'workspace-map',world,worldSha256}};
  return {bytes:new TextEncoder().encode(JSON.stringify(collection)).buffer,name:String(world.name||'Workspace map').slice(0,120),worldKey};
}
