/** Real WebGL browser regression checks. Authored test assets exercise rendering, not reconstruction. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
const require = createRequire(new URL('../../brainsnn-r3f-app/package.json', import.meta.url));
const { chromium, webkit, devices } = require('playwright');
const base = (process.env.WORLD_URL || 'http://127.0.0.1:8765/world/index.html').replace(/[^/]*$/, '');
const output = new URL('../../output/playwright/world/', import.meta.url);
await mkdir(output, { recursive: true });

function cloudFixture() {
  const rows = [];
  for (let y = 0; y < 24; y++) for (let x = 0; x < 32; x++) rows.push(`${(x-16)/16} ${(y-12)/12} ${Math.sin(x*.2)*.2} ${60+x*5} ${70+y*6} 180`);
  return Buffer.from(`ply\nformat ascii 1.0\ncomment authored renderer test fixture\nelement vertex ${rows.length}\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n${rows.join('\n')}\n`);
}
function glbFixture(external = false, morph = false) {
  const binary = Buffer.alloc(44);
  [-1,-1,0,1,-1,0,0,1,0].forEach((v,i)=>binary.writeFloatLE(v,i*4));
  [0,1,2].forEach((v,i)=>binary.writeUInt16LE(v,36+i*2));
  const document = { asset: { version: '2.0', generator: 'authored renderer test fixture' }, scene: 0, scenes: [{nodes: [0]}], nodes: [{mesh: 0}],
    meshes: [{primitives: [{attributes: {POSITION: 0}, indices: 1, material: 0}]}],
    materials: [{doubleSided: true, pbrMetallicRoughness: {baseColorFactor: [.1,.9,.95,1], metallicFactor: 0, roughnessFactor: 1}}],
    buffers: [{byteLength: binary.length, ...(external ? {uri: 'https://invalid.example/private-scan.bin'} : {})}],
    bufferViews: [{buffer: 0, byteOffset: 0, byteLength: 36}, {buffer: 0, byteOffset: 36, byteLength: 6}],
    accessors: [{bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-1,-1,0], max: [1,1,0]}, {bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR'}] };
  if(morph){document.meshes[0].primitives[0].targets=[{POSITION:0}];document.meshes[0].weights=[1];}
  let json = JSON.stringify(document); json += ' '.repeat((4-Buffer.byteLength(json)%4)%4);
  const meta = Buffer.from(json), header = Buffer.alloc(20), chunk = Buffer.alloc(8);
  [0x46546c67,2,28+meta.length+binary.length,meta.length,0x4e4f534a].forEach((v,i)=>header.writeUInt32LE(v,i*4));
  chunk.writeUInt32LE(binary.length); chunk.writeUInt32LE(0x004e4942,4);
  return Buffer.concat([header, meta, chunk, binary]);
}
async function countPixels(canvas) {
  return canvas.evaluate(el=>{
    const gl=el.getContext('webgl2'), pixels=new Uint8Array(el.width*el.height*4);
    gl.readPixels(0,0,el.width,el.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
    let count=0;for(let i=0;i<pixels.length;i+=4)if(pixels[i]>35||pixels[i+1]>35||pixels[i+2]>35)count++;
    return {count,error:gl.getError()};
  });
}
async function drawSettled(page) { await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))); }
async function checkTourRecording(page,label,cameraPath) {
  const capability=await page.evaluate(async()=>{
    const {pickMime}=await import('./share-video.mjs');
    const {CAMERA_TOUR_VIDEO}=await import('./camera-tour-video.mjs');
    const {tourEncoderConfig}=await import('./camera-tour-encoder.mjs');
    const {width,height,bitrate}=CAMERA_TOUR_VIDEO;
    const frameEncoder=await tourEncoderConfig(width,height,bitrate);
    const recorder=globalThis.MediaRecorder;
    const formats=['video/mp4;codecs=avc1.42E01E','video/mp4','video/webm;codecs=vp9','video/webm;codecs=vp8','video/webm'];
    const support=formats.map(type=>({type,supported:!!recorder?.isTypeSupported?.(type)}));
    return {frameCodec:frameEncoder?.codec??null,mediaRecorder:typeof recorder==='function',captureStream:typeof document.createElement('canvas').captureStream==='function',
      mime:pickMime(type=>support.find(row=>row.type===type)?.supported||false),support};
  });
  const advertised=!!capability.frameCodec||(capability.mediaRecorder&&capability.captureStream&&!!capability.mime);
  const downloads=[],onDownload=download=>downloads.push(download.suggestedFilename());
  page.on('download',onDownload);
  try {
    await page.locator('[data-tour-video]').click();
    await page.waitForFunction(()=>/Recording ready|Recording stopped/.test(document.querySelector('[data-tour-status]').textContent));
    const recordingStatus=await page.locator('[data-tour-status]').textContent();
    console.log(`${label}: camera tour recorder ${JSON.stringify({capability,status:recordingStatus})}`);
    await writeFile(new URL(label+'-camera-recorder.json',output),JSON.stringify({capability,status:recordingStatus},null,2));
    assert.deepEqual(downloads,[],'Recording must wait for an explicit download click.');
    if(!advertised) {
      assert.match(recordingStatus,/Recording stopped:.*(?:recording is unavailable|No supported MP4 or WebM recorder|Canvas video capture is unavailable)/i,JSON.stringify(capability));
      assert.ok(await page.locator('[data-tour-save-video]').isDisabled());
      assert.ok(await page.locator('[data-tour-save-receipt]').isDisabled());
      assert.equal(downloads.length,0,'Unsupported recording must not export a video or receipt.');
      return;
    }
    assert.match(recordingStatus,/Recording ready/,`An advertised encoder must finish a real recording: ${JSON.stringify({capability,status:recordingStatus})}`);
    assert.ok(await page.locator('[data-tour-save-video]').isEnabled());
    assert.ok(await page.locator('[data-tour-save-receipt]').isEnabled());
    const [videoDownload]=await Promise.all([page.waitForEvent('download'),page.locator('[data-tour-save-video]').click()]);
    assert.match(videoDownload.suggestedFilename(),/^appearance-tour\.(mp4|webm)$/);
    const [receiptDownload]=await Promise.all([page.waitForEvent('download'),page.locator('[data-tour-save-receipt]').click()]);
    assert.equal(receiptDownload.suggestedFilename(),'appearance-tour-receipt.json');
    const videoPath=await videoDownload.path(),videoBytes=await readFile(videoPath),receipt=JSON.parse(await readFile(await receiptDownload.path()));
    assert.equal(receipt.video.sha256,createHash('sha256').update(videoBytes).digest('hex'));
    assert.equal(receipt.source.sha256,cameraPath.source.sha256);
    assert.equal(receipt.recording.decodedShotCoverageVerified,true);
    if(capability.frameCodec) {
      assert.equal(receipt.recording.encoding,'timestamped-vp8');
      assert.equal(receipt.video.type,'video/webm');
    }
    assert.equal(receipt.physicalRobotValidated,false);
    const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',videoPath],{encoding:'utf8'}));
    assert.equal(probe.streams[0].width,1280);assert.equal(probe.streams[0].height,720);assert.ok(videoBytes.length>2000);
    assert.equal(downloads.length,2,'Each explicit save exports exactly one file.');
  } catch(error) {
    const recordingStatus=await page.locator('[data-tour-status]').textContent();
    const diagnostic={capability,status:recordingStatus,downloads,error:String(error)};
    await writeFile(new URL(label+'-camera-recorder-failure.json',output),JSON.stringify(diagnostic,null,2));
    await page.screenshot({path:new URL(label+'-camera-recorder-failure.png',output).pathname,fullPage:true});
    throw Error(`Camera tour recording failed: ${JSON.stringify(diagnostic)}`,{cause:error});
  } finally { page.off('download',onDownload); }
}
// A virtual camera two units behind the authored triangle hits its centre and misses to its right.
async function checkMeshSensorViews(page, glb) {
  const sha = bytes=>createHash('sha256').update(bytes).digest('hex');
  function pack(values,floats=false) {
    const bytes=Buffer.alloc(values.length*(floats?4:1));
    values.forEach((v,i)=>floats?bytes.writeFloatLE(v,i*4):bytes.writeUInt8(v,i));
    return {encoding:floats?'float32-le-base64':'uint8-base64',sha256:sha(bytes),data:bytes.toString('base64')};
  }
  const doc={schema:'brainsnn.mesh-sensors.v1',source:{name:'original.glb',sha256:sha(glb),bytes:glb.length},viewsSha256:sha('authored camera'),
    poseSource:'Authored camera',scaleBasis:'Authored model units',coordinateFrame:'right-handed-y-up',cameraAxes:'camera-x-right-y-down-z-forward',
    poseConvention:'camera-to-world',units:'m',synthetic:true,syntheticFixture:true,metricAccuracyVerified:false,physicalRobotValidated:false,frames:[{
      id:'front',width:2,height:1,fx:1,fy:1,cx:0,cy:0,worldFromCamera:[[1,0,0,0],[0,1,0,0],[0,0,1,-2],[0,0,0,1]],
      hitCount:1,depthM:pack([2,0],true),hitMask:pack([1,0]),normalCamera:pack([0,0,-1,0,0,0],true),
      lidar:{kind:'simulated-camera-grid',stridePixels:2,columns:['u','v','x','y','z','rangeM'],points:[[0,0,0,0,2,2]]},
    }]};
  const root=page.locator('#surface-panel .mesh-sensor-views');
  const field=key=>root.locator('[data-mesh-sensors-'+key+']');
  const open=payload=>field('file').setInputFiles({name:'mesh-sensors.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(payload))});
  await root.locator(':scope > summary').click(); await open(doc);
  await field('body').waitFor({state:'visible'});
  assert.match(await field('status').textContent(),/1 simulated view in a bundle matching the open GLB/);
  assert.match(await field('status').textContent(),/source is declared an authored or simulated fixture/);
  const canvas=field('canvas');
  await canvas.focus(); await canvas.press('ArrowLeft');
  assert.match(await field('probe').textContent(),/camera Z 2 m/);
  await field('layer').selectOption('normals');
  assert.match(await field('probe').textContent(),/camera normal \(0, 0, -1\)/);
  assert.deepEqual(await canvas.evaluate(el=>Array.from(el.getContext('2d').getImageData(0,0,1,1).data)),[128,128,0,255]);
  await field('layer').selectOption('lidar');
  assert.match(await field('probe').textContent(),/simulated range 2 m/);
  await canvas.press('ArrowRight');
  assert.match(await field('probe').textContent(),/outside the sampled grid/);
  await field('layer').selectOption('depth');
  assert.match(await field('probe').textContent(),/ray missed the mesh/);
  await page.evaluate(()=>{
    const read=File.prototype.arrayBuffer;
    File.prototype.arrayBuffer=function() {
      if(this.name!=='slow-sensors.json')return read.call(this);
      return new Promise(resolve=>{window.finishSensorRead=()=>{File.prototype.arrayBuffer=read;resolve(read.call(this));};});
    };
  });
  await field('file').setInputFiles({name:'slow-sensors.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
  await page.waitForFunction(()=>typeof window.finishSensorRead==='function');
  doc.source.sha256=sha('wrong mesh');
  await open(doc);
  await page.waitForFunction(()=>/does not match the open GLB/.test(document.querySelector('[data-mesh-sensors-status]').textContent));
  await page.evaluate(()=>window.finishSensorRead());
  await drawSettled(page);
  assert.ok(await field('body').isHidden(),'a delayed sensor import must not restore a replaced file');
  await root.locator(':scope > summary').click();
}
async function check(browser, mobile) {
  const context=await browser.newContext(mobile ? {...devices['iPhone 15'],deviceScaleFactor:1} : {viewport:{width:1280,height:1000},deviceScaleFactor:1});
  const page=await context.newPage(), errors=[], requests=[];
  const label=browser.browserType().name()+(mobile?'-mobile':'-desktop');
  page.on('pageerror',error=>errors.push(error.message));page.on('request',request=>requests.push({url:request.url(),method:request.method()}));
  await page.goto(base+'splat.html');
  const input=page.locator('#asset'), status=page.locator('#viewer-status'), cloud=page.locator('#asset-canvas');
  await input.setInputFiles({name:'authored-test-cloud.ply',mimeType:'application/octet-stream',buffer:cloudFixture()});
  await page.waitForFunction(()=>document.querySelector('#viewer-status').textContent.includes('768 visible points'));
  assert.match(await status.textContent(),/Point cloud · not a trained Gaussian/);
  assert.match(await status.textContent(),/Scale unverified; no collision geometry/);
  await cloud.scrollIntoViewIfNeeded();await drawSettled(page);
  const drawn=await countPixels(cloud);assert.ok(drawn.count>500,JSON.stringify(drawn));assert.equal(drawn.error,0);
  await page.locator('[data-tour-provenance]').selectOption('generated');
  await page.locator('[data-tour-interval]').fill('0.5');
  await page.locator('[data-tour-add]').click();
  await cloud.scrollIntoViewIfNeeded();await drawSettled(page);
  const before=await cloud.evaluate(el=>el.toDataURL());
  await cloud.focus();await cloud.press('w');await drawSettled(page);
  assert.notEqual(await cloud.evaluate(el=>el.toDataURL()),before,'keyboard must move actual rendered geometry');
  await page.locator('[data-tour-add]').click();
  const pathDownload=page.waitForEvent('download');await page.locator('[data-tour-export]').click();
  const pathBytes=await readFile(await (await pathDownload).path()),cameraPath=JSON.parse(pathBytes);
  assert.equal(cameraPath.source.sha256,createHash('sha256').update(cloudFixture()).digest('hex'));
  assert.equal(cameraPath.provenance,'generated');assert.equal(cameraPath.keyframes.length,2);
  await page.locator('[data-tour-play]').click();
  await page.waitForFunction(()=>document.querySelector('[data-tour-status]').textContent.includes('Preview complete'));
  await checkTourRecording(page,label,cameraPath);
  await page.locator('#flip').click();assert.ok(await page.locator('[data-tour-play]').isDisabled());
  assert.ok(await page.locator('[data-tour-save-video]').isDisabled());assert.ok(await page.locator('[data-tour-save-receipt]').isDisabled());
  await page.locator('[data-tour-import]').setInputFiles({name:'wrong-axis.json',mimeType:'application/json',buffer:pathBytes});
  await page.waitForFunction(()=>document.querySelector('[data-tour-status]').textContent.includes('Path rejected'));
  await page.locator('#flip').click();
  await page.locator('[data-tour-import]').setInputFiles({name:'matching-path.json',mimeType:'application/json',buffer:pathBytes});
  await page.waitForFunction(()=>document.querySelector('[data-tour-status]').textContent.includes('Matching source'));
  await page.evaluate(()=>{
    const original=File.prototype.text;
    File.prototype.text=function(){return this.name==='slow-path.json'?new Promise(resolve=>{window.finishPathRead=()=>{File.prototype.text=original;resolve(original.call(this));};}):original.call(this);};
  });
  await page.locator('[data-tour-import]').setInputFiles({name:'slow-path.json',mimeType:'application/json',buffer:pathBytes});
  await page.waitForFunction(()=>typeof window.finishPathRead==='function');
  await page.locator('[data-tour-clear]').click();await page.evaluate(()=>window.finishPathRead());await drawSettled(page);
  assert.ok(await page.locator('[data-tour-play]').isDisabled(),'late path read must not replace a newer clear');
  await page.locator('[data-tour-import]').setInputFiles({name:'matching-path.json',mimeType:'application/json',buffer:pathBytes});
  await page.waitForFunction(()=>document.querySelector('[data-tour-status]').textContent.includes('Matching source'));
  await page.locator('[data-tour-play]').click();
  await page.locator('#remove').click();assert.ok(await page.locator('[data-tour-export]').isDisabled());
  await input.setInputFiles({name:'different-name.ply',mimeType:'application/octet-stream',buffer:cloudFixture()});
  await page.waitForFunction(()=>document.querySelector('#viewer-status').textContent.includes('768 visible points'));
  await page.locator('[data-tour-import]').setInputFiles({name:'wrong-source.json',mimeType:'application/json',buffer:pathBytes});
  await page.waitForFunction(()=>document.querySelector('[data-tour-status]').textContent.includes('Path rejected'));
  const image=await cloud.evaluate(el=>el.toDataURL('image/png'));
  await writeFile(new URL(label+'-point-viewer.png',output),Buffer.from(image.split(',')[1],'base64'));
  await page.locator('#remove').click();await cloud.scrollIntoViewIfNeeded();await drawSettled(page);assert.equal((await countPixels(cloud)).count,0);
  await input.setInputFiles({name:'invalid.ply',mimeType:'application/octet-stream',buffer:Buffer.from('ply\nformat ascii 1.0\nelement vertex 10000001\nproperty float x\nend_header\n')});
  await page.waitForFunction(()=>document.querySelector('#viewer-status').textContent.includes('Asset could not be opened'));
  assert.ok(await page.locator('#frame').isDisabled());
  await input.setInputFiles({name:'authored-test-triangle.glb',mimeType:'model/gltf-binary',buffer:glbFixture()});
  await page.waitForFunction(()=>document.querySelector('#viewer-status').textContent.includes('GLB visual mesh · 3 vertices'));
  const mesh=page.locator('#mesh-stage canvas');await mesh.scrollIntoViewIfNeeded();await drawSettled(page);
  const meshPixels=await countPixels(mesh);assert.ok(meshPixels.count>500,JSON.stringify(meshPixels));assert.equal(meshPixels.error,0);
  assert.ok(await page.locator('#point-size').isDisabled());
  const meshImage=await mesh.evaluate(el=>el.toDataURL('image/png'));
  // Keep this manual-stop playback long enough for a real click on a busy renderer.
  await page.locator('[data-tour-interval]').fill('10');
  await page.locator('[data-tour-add]').click();
  await page.locator('[data-tour-add]').click();
  const meshPathDownload=page.waitForEvent('download');await page.locator('[data-tour-export]').click();
  const meshPath=JSON.parse(await readFile(await (await meshPathDownload).path()));
  assert.equal(meshPath.sourcePlacement,'bbox-min-origin');assert.deepEqual(meshPath.sourceTranslation,[1,1,0]);
  await page.locator('[data-tour-play]').click();await page.locator('[data-tour-stop]').click();
  assert.ok(await page.locator('[data-tour-play]').isEnabled());
  await writeFile(new URL(label+'-mesh-viewer.png',output),Buffer.from(meshImage.split(',')[1],'base64'));
  await page.locator('#surface-mode').selectOption('zebra');await mesh.scrollIntoViewIfNeeded();await drawSettled(page);
  assert.notEqual(await mesh.evaluate(el=>el.toDataURL()),meshImage,'zebra must change actual rendered pixels');
  assert.equal((await countPixels(mesh)).error,0);
  await page.locator('#surface-mode').selectOption('normals');await mesh.scrollIntoViewIfNeeded();await drawSettled(page);
  assert.notEqual(await mesh.evaluate(el=>el.toDataURL()),meshImage);
  await page.locator('#surface-mode').selectOption('original');await mesh.scrollIntoViewIfNeeded();await drawSettled(page);
  assert.equal(await mesh.evaluate(el=>el.toDataURL()),meshImage,'original materials and geometry must restore exactly');
  await checkMeshSensorViews(page,glbFixture());
  await page.locator('#surface-check').click();
  assert.match(await page.locator('#surface-status').textContent(),/1 triangles · 3 boundary edges/);
  const downloadPromise=page.waitForEvent('download');await page.locator('#surface-download').click();
  const report=JSON.parse(await readFile(await (await downloadPromise).path(),'utf8'));
  assert.equal(report.source.sha256,createHash('sha256').update(glbFixture()).digest('hex'));
  assert.equal(report.sourceGeometryChanged,false);assert.equal(report.metricVerified,false);
  await page.locator('#remove').click();await mesh.scrollIntoViewIfNeeded();await drawSettled(page);
  assert.equal((await countPixels(mesh)).count,0,'clearing GLB must leave no authored robot or floor');
  assert.ok(await page.locator('#surface-panel').isHidden());assert.ok(await page.locator('#surface-download').isDisabled());
  await input.setInputFiles({name:'authored-morph.glb',mimeType:'model/gltf-binary',buffer:glbFixture(false,true)});
  await page.waitForFunction(()=>document.querySelector('#viewer-status').textContent.includes('GLB visual mesh · 3 vertices'));
  await page.locator('#surface-mode').selectOption('zebra');
  assert.match(await page.locator('#surface-status').textContent(),/static, uninstanced copy/);
  assert.equal(await page.locator('#surface-mode').inputValue(),'original');
  await page.locator('#surface-check').click();
  assert.ok(await page.locator('#surface-download').isDisabled());
  await page.locator('#remove').click();
  await input.setInputFiles({name:'external-resources.glb',mimeType:'model/gltf-binary',buffer:glbFixture(true)});
  await page.waitForFunction(()=>document.querySelector('#viewer-status').textContent.includes('External files are blocked'));
  assert.ok(await page.locator('#frame').isDisabled());
  assert.deepEqual(errors,[]);
  assert.ok(requests.every(r=>r.method==='GET'&&new URL(r.url).origin===new URL(base).origin),JSON.stringify(requests));
  console.log(`${label}: PLY pixels ${drawn.count}, GLB pixels ${meshPixels.count}, zebra/normals pixels, exact material restoration, source-hashed topology download, keyboard, clear, malformed assets and external-resource rejection passed`);
  await context.close();
}
for (const name of (process.env.WORLD_BROWSERS || 'chromium,webkit').split(',')) {
  const type={chromium,webkit}[name];assert.ok(type,`Unknown browser ${name}`);
  const executablePath=process.env[name==='webkit'?'PLAYWRIGHT_WEBKIT_PATH':'PLAYWRIGHT_CHROMIUM_PATH'];
  const browser=await type.launch({headless:true,...(executablePath?{executablePath}:{})});
  try {await check(browser,false);await check(browser,true);} finally {await browser.close();}
}
