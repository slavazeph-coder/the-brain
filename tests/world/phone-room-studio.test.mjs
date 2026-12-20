import test from 'node:test';
import assert from 'node:assert/strict';
import { solvePhoneRoom, samplePhoneRoom } from '../../brainsnn-r3f-app/public/world/phone-room.mjs';
import { spatialEngineHash } from '../../brainsnn-r3f-app/public/world/spatial-engine.mjs';
import { exportPhoneRoomScene } from '../../brainsnn-r3f-app/public/world/phone-room-studio.mjs';
import { validateScene } from '../../brainsnn-r3f-app/public/world/object-scene.mjs';

const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-7,`${x} differs from ${y}`);
const source=solvePhoneRoom(samplePhoneRoom());
// A solver digest detects edits. These synthetic variants also exercise the
// geometry bounds when the supplied digest is internally consistent.
function variant(changes){
  const {reportSha256,...body}=source;
  const result={...body,room:{...body.room,objects:[],openings:[],...changes}};
  return {...result,reportSha256:spatialEngineHash(result)};
}
function checkSolid({geometry,position}) {
  const {vertices,triangles}=geometry,edges=new Map();
  const vertex=index=>vertices.slice(3*index,3*index+3);
  const cross=([x,y,z],[a,b,c])=>[y*c-z*b,z*a-x*c,x*b-y*a];
  let total=0;
  for(let i=0;i<triangles.length;i+=3){
    const [a,b,c]=triangles.slice(i,i+3);
    for(const [u,v] of [[a,b],[b,c],[c,a]]) {
      const key=u+'-'+v;
      assert.ok(!edges.has(key),'No duplicate directed edge');
      edges.set(key,v+'-'+u);
    }
    const [A,B,C]=[a,b,c].map(vertex);
    const normal=cross(B.map((b,j)=>b-A[j]),C.map((c,j)=>c-A[j]));
    assert.ok(Math.hypot(...normal)>1e-9);
    if(Math.abs(normal[1])>1e-9)assert.ok(normal[1]*A[1]>0,'Top and bottom face outward');
    total+=A.reduce((s,x,j)=>s+x*normal[j],0)/6;
  }
  assert.ok(total>0,'Positive signed volume');
  for(const reverse of edges.values())assert.ok(edges.has(reverse),'All triangle edges are paired');
  return total;
}

test('Y-up scene preserves the original floor datum, room colours and source-bound editable items',()=>{
  const scene=exportPhoneRoomScene(source);
  assert.deepEqual(validateScene(scene),scene);
  assert.deepEqual(exportPhoneRoomScene(source),scene);
  assert.equal(scene.simulationOnly,true);
  assert.equal(scene.objects.length,11);
  assert.ok(scene.objects.every(o=>o.source.sha256===source.sourceSha256&&o.physics.fixed));
  const floor=scene.objects.find(o=>o.id==='floor');
  assert.deepEqual(floor.position,[.5,-.025,-.4]);
  assert.deepEqual(floor.size,[6,.05,4.2]);
  assert.equal(floor.material.color,source.room.colors.floor);
  near(checkSolid(floor),6*4.2*.05);
  const cart=scene.objects.find(o=>o.id==='item-cart');
  assert.deepEqual(cart.geometry,{type:'box'});
  assert.deepEqual(cart.size,[1.15,1.05,.8]);
  near(cart.position[0],1.675);near(cart.position[1],.525);near(cart.position[2],-.95);
  assert.equal(cart.material.color,source.room.objects[0].color);
});

test('mitered walls preserve inner lines and subtract the complete door and window volumes',()=>{
  const parts=exportPhoneRoomScene(source).objects.filter(o=>o.id.startsWith('wall-'));
  const front=parts.filter(p=>p.id.startsWith('wall-0-'));
  assert.equal(front.length,6);
  const covered=(x,y)=>front.some(o=>Math.abs(o.position[0]-x)<o.size[0]/2&&Math.abs(o.position[1]-y)<o.size[1]/2);
  assert.equal(covered(-1.45,1.05),false);
  assert.equal(covered(-1.45,2.45),true);
  assert.equal(covered(1.65,.35),true);
  assert.equal(covered(1.65,1.3),false);
  assert.equal(covered(1.65,2.4),true);
  assert.equal(covered(-.15,1.3),true);
  for(const p of front){
    near(p.position[2]+p.size[2]/2,-2.5);
    near(p.size[2],.12);
    assert.equal(p.material.color,source.room.colors.wall);
  }
  const volume=parts.reduce((s,o)=>s+checkSolid(o),0);
  near(volume,((6+.24)*(4.2+.24)-6*4.2)*2.75-(1*2.1+1.9*1.25)*.12);
});

test('triangulation respects a concave floor with an extra collinear wall and an oblique rotation',()=>{
  const rotate=(x,z)=>({x:.8*x-.6*z,z:.6*x+.8*z});
  const outline=[[-2,-1],[1,-1],[2,-1],[2,0],[0,0],[0,2],[-2,2]].map(p=>rotate(...p));
  const scene=exportPhoneRoomScene(variant({outline}));
  const [floor,...walls]=scene.objects;
  assert.equal(walls.length,outline.length);
  near(checkSolid(floor),8*.05);
  for(const panel of walls)checkSolid(panel);
  const {vertices,triangles}=floor.geometry;
  for(let k=0;k<triangles.length;k+=3){
    const indices=triangles.slice(k,k+3);
    if(indices.some(i=>vertices[i*3+1]<0))continue;
    const x=floor.position[0]+indices.reduce((s,i)=>s+vertices[i*3]/3,0);
    const z=floor.position[2]+indices.reduce((s,i)=>s+vertices[i*3+2]/3,0);
    assert.ok(.8*x+.6*z<=0 || -.6*x+.8*z<=0,'No triangle centroid in the missing quadrant');
  }
});

test('maximum component count preserves each opening and every item',()=>{
  const outline=Array.from({length:32},(_,i)=>({x:6*Math.cos(i*Math.PI/16),z:6*Math.sin(i*Math.PI/16)}));
  const openings=Array.from({length:24},(_,wall)=>({id:'window'+wall,kind:'window',wall,offsetM:.35,
    widthM:.4,sillM:.9,heightM:1.2,basis:'estimated'}));
  const objects=Array.from({length:32},(_,i)=>({...source.room.objects[0],id:'box'+i,name:'Box '+i,
    x:i%8-4,z:Math.floor(i/8)-2,w:.15,d:.35}));
  const scene=exportPhoneRoomScene(variant({outline,openings,objects}));
  assert.equal(scene.objects.length,137);
  assert.equal(scene.objects.filter(o=>o.id.startsWith('item-')).length,32);
  assert.equal(scene.objects.filter(o=>o.name.includes('Sill')).length,24);
  for(const o of scene.objects)if(o.geometry.type==='mesh')checkSolid(o);
});

test('reject altered reports, self intersections, invalid walls and overlapping cuts',()=>{
  const copy=structuredClone(source);
  copy.room.heightM=7;
  assert.throws(()=>exportPhoneRoomScene(copy),/intact/);
  const [a,b,c,d]=source.room.outline;
  assert.throws(()=>exportPhoneRoomScene(variant({outline:[a,c,b,d]})),/cross|touch/);
  const [door]=source.room.openings;
  for(const openings of [[{...door,wall:6}],[{...door,heightM:6}],[door,door],
    [{...door,widthM:-1}],[{...door,offsetM:5.9}]]) {
    assert.throws(()=>exportPhoneRoomScene(variant({openings})),/opening|geometry/);
  }
});
