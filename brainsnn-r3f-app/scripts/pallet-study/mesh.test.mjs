import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {blenderScript,sceneMeshes} from '../../public/pallet-study/mesh.mjs';

const profile=[[0,0],[1,0],[1,.4],[.35,.4],[.35,1],[0,1]];
const truck={kind:'forklift',label:'Reach truck',id:'lift',x:-.8,z:0,width:2.6,height:2.1,depth:1.3,
  track:[{x:-.8,z:0,t:0},{x:7.2,z:0,t:.6},{x:-.8,z:0,t:1}]};
const scene={distanceM:8,aisleM:4.5,durationSec:10,objects:[
  truck,
  {id:'p',label:'Pallet',kind:'pallet',x:.52,z:0,width:1.1,height:.17,depth:1.2},
  {id:'l',label:'Load',kind:'load',x:.52,y:.17,z:0,width:1.08,height:1,depth:1.15},
  {id:'r',label:'Racking',kind:'rack',x:5,z:-2.8,width:3.2,height:3,depth:1},
  {id:'o',label:'Crate',kind:'obstacle',x:6,z:1.8,width:1.8,height:1.25,depth:1.1,
    profile,yaw:20,source:'video-region',color:'#d95838'},
]};

test('profile extrusion retains concavity, metric volume, closed edges and outward normals',()=>{
  for(const points of [profile,profile.slice().reverse()]) {
    const objects=sceneMeshes({...scene,objects:[{...scene.objects.at(-1),profile:points}]}).objects;
    assert.equal(objects[0].kind,'floor');
    assert.equal(objects.length,2);
    const {vertices,triangles,swatches,silhouette}=objects[1];
    assert.equal(silhouette,true);
    assert.equal(vertices.length,12);
    assert.equal(triangles.length,20);
    assert.deepEqual([...new Set(swatches)],['#d95838']);
    let volume=0;
    const edges=new Set();
    for (const [a,b,c] of triangles) {
      const [x,y,z]=vertices[a], [u,v,w]=vertices[b], [i,j,k]=vertices[c];
      volume+=(x*(v*k-w*j)+y*(w*i-u*k)+z*(u*j-v*i))/6;
      for (const [p,q] of [[a,b],[b,c],[c,a]]) {
        if(!edges.delete(q+'-'+p)) edges.add(p+'-'+q);
      }
    }
    assert.equal(edges.size,0);
    assert.ok(Math.abs(volume-1.8*1.25*1.1*(.4+.35*.6))<1e-8);
  }
});

test('invalid motion fails and untrusted metadata never enters Python code',()=>{
  assert.throws(()=>sceneMeshes({objects:[{...truck,track:truck.track.slice().reverse()}]}),/motion/);
  assert.throws(()=>sceneMeshes({objects:[{...truck,x:NaN}]}),/pose/);
  const script=blenderScript({preview:'private-pixels',objects:[{...truck,token:'private-key',
    label:'")\nraise Exception("injection")\n#',rect:'private-box'}]});
  assert.doesNotMatch(script,/private-|^raise |bpy\.ops\.wm|bpy\.ops\.object\.delete/m);
  assert.match(script,/^data = json.loads\(.*injection.*\)$/m);
});

test('headless Blender imports a fresh animated scene, preserves the previous scene and metadata',
  {skip:process.env.BLENDER_MESH!=='1'},t=>{
    const dir=mkdtempSync(join(tmpdir(),'mesh-'));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const file=join(dir,'view.py');
    writeFileSync(file,blenderScript({...scene,objects:scene.objects.map(o=>
      o.id==='o'?{...o,label:'🎥 Crate ")\nraise Exception("injection")\n#'}:o)},{light:'warm'})+`
assert len(bpy.data.scenes)==2
assert len([o for o in scene.objects if o.type=="CAMERA"])==3
assert scene.objects["Key"].type=="LIGHT"
assert scene.objects["Reach truck"].location.x<0
assert len([o for o in scene.objects if o.type=="MESH"])==6
scene.frame_set(73)
truck = scene.objects["Reach truck"].evaluated_get(bpy.context.evaluated_depsgraph_get())
assert abs(truck.location.x-3.2)<.001
crate=next(o for o in scene.objects if o.get("grace_id")=="o")
assert crate.name.startswith("🎥 Crate")
assert crate["grace_source"]=="video-region"
assert len(crate.data.polygons)==20
assert abs(crate.location.y+1.8)<.001
assert all(not obj.data.validate() for obj in scene.objects if obj.type=="MESH")
print("Verified editable objects")
`);
    const output=execFileSync('blender',['-b','--factory-startup','--python-exit-code','1','-t','2','-P',file],
      {encoding:'utf8',timeout:60000});
    assert.match(output,/Verified editable objects/);
  });

let chromium,webkit;
try {({chromium,webkit}=createRequire(import.meta.url)('playwright'));}catch{/* optional */}
test('mesh viewport supports picking, focus, motion, zoom, orbit, relighting and resize',
  {skip:!chromium||process.env.CAPTURE_BROWSER!=='1'},async t=>{
    const browser=process.env.MOTION_WEBKIT==='1' ? await webkit.launch({executablePath:webkit.executablePath()}) :
      await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--disable-gpu']});
    t.after(()=>browser.close());
    const page=await browser.newPage({viewport:{width:800,height:400}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.setContent('<body style="margin:0"><canvas tabindex="0" style="width:100vw;height:100vh"></canvas>');
    await page.addScriptTag({type:'module',content:readFileSync(
      new URL('../../public/pallet-study/mesh.mjs',import.meta.url),'utf8')+
      '\nwindow.view=createMeshView(document.querySelector("canvas"),id=>window.pick=id);'});
    await page.waitForFunction(()=>window.view);
    await page.evaluate(s=>{window.scene=s;view.update(s,{selected:'lift'});},scene);
    const snap=async name=>{
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      return page.screenshot(process.env.MESH_PREVIEW?{path:process.env.MESH_PREVIEW+'-'+name+'.png'}:{});
    };
    await page.waitForFunction(()=>document.querySelector('canvas').width>800);
    const one=await snap('iso');
    await page.evaluate(()=>view.view('focus'));
    const two=await snap('focus');
    await page.mouse.click(365,230);
    assert.equal(await page.evaluate(()=>window.pick),'lift');
    assert.notDeepEqual(one,two);
    await page.keyboard.press('+');
    assert.notDeepEqual(await snap('zoom'),two);
    await page.mouse.move(400,200);await page.mouse.down();await page.mouse.move(470,245);await page.mouse.up();
    const pivot=await snap('orbit');
    assert.notDeepEqual(pivot,two);
    await page.evaluate(()=>{view.view('top');view.update(scene,{light:'night'});});
    const dark=await snap('night');
    await page.evaluate(()=>view.update(scene,{light:'warm'}));
    const warm=await snap('warm');
    assert.notDeepEqual(dark,warm);
    await page.evaluate(()=>view.update(scene,{progress:.6,light:'warm'}));
    assert.notDeepEqual(warm,await snap('moved'));
    await page.setViewportSize({width:340,height:255});
    await page.evaluate(()=>view.view('iso'));
    await page.waitForFunction(()=>document.querySelector('canvas').width<700);
    await snap('phone');
    await page.evaluate(()=>view.destroy());
    assert.deepEqual(errors,[]);
  });
