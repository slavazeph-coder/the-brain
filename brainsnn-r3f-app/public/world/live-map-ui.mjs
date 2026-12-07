import {LiveMap,fixture,rgbdFrame,depthFixture,registeredPly,ply,texturedGLB,videoMetrics} from './live-map-core.mjs';
const $=id=>document.getElementById(id);
const canvas=$('view'),ctx=canvas.getContext('2d');
let map=null,sequence=null,cursor=0,interval=null,imported=null,source='',mesh=null,videoURL=null,videoVersion=0,videoBusy=false;
const say=s=>$('status').textContent=s;
const fileText=async(file,max=12*1024*1024)=>{if(!file||file.size>max)throw Error('Select a file within the size limit.');return file.text();};
function stop(){clearInterval(interval);interval=null;buttons();}
function reset(){stop();map=null;sequence=null;cursor=0;imported=null;source='';$('sequence').value='';$('single').value='';$('registered').value='';say('Session cleared.');paint();}
function buttons(){const can=!!sequence&&cursor<sequence.frames.length;$('step').disabled=!can||interval!==null;$('play').disabled=!can||interval!==null;$('pause').disabled=interval===null;const points=!!imported?.length||!!map?.cells.size;for(const id of ['save-cloud','save-splat'])$(id).disabled=!points;$('save-receipt').disabled=!map&&!imported;}
function project(p){const [x,y,z]=p;switch($('projection').value){case 'top':return [x,z,y];case 'front':return [x,-y,z];default:return [(x-z)*.82,(x+z)*.42-y,(x+z)*.6+y*.2];}}
function paint(){
  const rows=imported||map?.points()||[],history=map?.history.filter(h=>h.accepted)||[],last=map?.history.at(-1);
  $('basis').textContent=source||'No session';$('points').textContent=String(rows.length);$('count').textContent=history.length+' / '+(map?.history.length||0);$('residual').textContent=last?.rmse!=null?(last.rmse*1000).toFixed(1)+' mm':'—';$('deskew').textContent=String(last?.deskewed||0);buttons();
  const w=canvas.width,h=canvas.height;ctx.fillStyle='#0a1119';ctx.fillRect(0,0,w,h);ctx.strokeStyle='#172836';for(let x=0;x<w;x+=40){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,h);ctx.stroke();}for(let y=0;y<h;y+=40){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(w,y);ctx.stroke();}
  if(!rows.length){ctx.fillStyle='#b4c8d7';ctx.font='22px system-ui';ctx.fillText('Load a scanner walk or registered scan',30,55);return;}
  const projected=rows.map(p=>({p:project(p.xyz),c:p.rgb}));let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
  for(const {p} of projected){minX=Math.min(minX,p[0]);maxX=Math.max(maxX,p[0]);minY=Math.min(minY,p[1]);maxY=Math.max(maxY,p[1]);}
  const scale=Math.min((w-100)/Math.max(.1,maxX-minX),(h-90)/Math.max(.1,maxY-minY)),xy=p=>[(p[0]-(minX+maxX)/2)*scale+w/2,(p[1]-(minY+maxY)/2)*scale+h/2];
  projected.sort((a,b)=>a.p[2]-b.p[2]);for(const {p,c} of projected){const [x,y]=xy(p);ctx.fillStyle='rgb('+c.join(',')+')';ctx.fillRect(x,y,2.6,2.6);}
  if(history.length){ctx.strokeStyle='#52e6f1';ctx.lineWidth=2;ctx.beginPath();history.forEach((r,i)=>{const [x,y]=xy(project(r.position));if(i)ctx.lineTo(x,y);else ctx.moveTo(x,y);});ctx.stroke();for(const r of history){const [x,y]=xy(project(r.position));ctx.fillStyle=r.revisitedMap?'#ffdc70':'#52e6f1';ctx.fillRect(x-2,y-2,4,4);}const [x,y]=xy(project(history.at(-1).position));ctx.strokeStyle='#fff';ctx.beginPath();ctx.arc(x,y,8,0,2*Math.PI);ctx.stroke();}
}
function load(data,label){
  if(data?.schema!=='brainsnn.live-scans.v1'||!['lidar','lidar-gyro','rgbd'].includes(data.mode)||!Array.isArray(data.frames)||data.frames.length<1||data.frames.length>600)throw Error('Invalid scan sequence header or frame count.');
  stop();const next=new LiveMap({mode:data.mode});map=next;sequence=data;cursor=0;imported=null;source=label;$('mode').value=data.mode;say('Loaded '+data.frames.length+' frames. Select Play or Next frame.');paint();
}
function advance(){if(!sequence||cursor>=sequence.frames.length){stop();return;}try{const started=performance.now(),r=map.ingest(sequence.frames[cursor++]),elapsed=performance.now()-started;say('Frame '+cursor+' / '+sequence.frames.length+' · '+(r.accepted?'registered':'rejected — map unchanged')+' · '+elapsed.toFixed(0)+' ms CPU ingest'+(r.revisitedMap?' · revisit candidate (no global pose optimization)':'')+(map.cells.size>=30000?' · map capacity reached':''));paint();if(cursor>=sequence.frames.length)stop();}catch(e){stop();sequence=null;say('Stopped: '+e.message);paint();}}
function run(){if(interval!==null||!sequence||cursor>=sequence.frames.length)return;interval=setInterval(advance,Number($('rate').value));buttons();}
function guard(fn){return async()=>{try{await fn();}catch(e){say(e.message||String(e));}};}
function save(name,data,type='application/octet-stream'){const url=URL.createObjectURL(new Blob([data],{type})),a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
$('example').onclick=()=>load(fixture(),'Authored synthetic LiDAR + gyro');
$('fixture-download').onclick=()=>save('authored-scans.json',JSON.stringify(fixture()),'application/json');
$('sequence').onchange=guard(async()=>{stop();const f=$('sequence').files[0],raw=await fileText(f);let data;if(/\.(ndjson|jsonl)$/i.test(f.name)){const [head,...frames]=raw.trim().split(/\r?\n/).map(s=>JSON.parse(s));data={...head,frames};}else data=JSON.parse(raw);load(data,'Operator-provided local sequence');});
$('single').onchange=guard(async()=>{stop();const file=$('single').files[0],frame=JSON.parse(await fileText(file,1024*1024));$('single').value='';if(sequence&&cursor<sequence.frames.length)throw Error('Finish or reset the current replay before appending.');if(imported)throw Error('Reset the registered scan before starting a sensor stream.');if(!map){map=new LiveMap({mode:$('mode').value});source='Operator-provided scan stream';}if(map.mode!==$('mode').value)throw Error('Reset before changing sensor mode.');const r=map.ingest(frame);say(r.accepted?'Appended registered scan.':'Rejected scan; existing map unchanged.');paint();});
$('step').onclick=advance;$('play').onclick=run;$('pause').onclick=stop;$('reset').onclick=reset;$('projection').onchange=paint;
$('mode').onchange=()=>{if(map&&map.mode!==$('mode').value){$('mode').value=map.mode;say('Reset before switching sensor mode.');}};
$('import').onclick=guard(async()=>{stop();const data=registeredPly(await fileText($('registered').files[0],8*1024*1024),{metresPerUnit:Number($('units').value),up:$('up').value});const stride=Math.max(1,Math.ceil(data.length/30000));imported=data.filter((_,i)=>i%stride===0);map=null;sequence=null;cursor=0;source='Operator-declared registered PLY';say('Opened '+imported.length+' of '+data.length+' original points (display/export sampling stride '+stride+').');paint();});
const pts=()=>imported||map?.points()||[];
$('save-cloud').onclick=()=>save('live-cloud.ply',ply(pts()),'text/plain');
$('save-splat').onclick=()=>save('gaussian-seed.ply',ply(pts(),true,map?.voxel||.08),'text/plain');
$('save-receipt').onclick=()=>save('mapping-receipt.json',JSON.stringify(map?{...map.receipt(),source}:{
schema:'brainsnn.registered-preview.v1',source,points:imported.length,metricVerified:false,physicalValidated:false},null,2),'application/json');
function buildMesh(data,label){const next=rgbdFrame(data),bytes=texturedGLB(next);mesh=bytes;const c=$('texture');c.width=next.width;c.height=next.height;const cctx=c.getContext('2d'),image=cctx.createImageData(next.width,next.height);for(let i=0;i<next.width*next.height;i++){image.data.set(next.rgb.slice(i*3,i*3+3),i*4);image.data[i*4+3]=255;}cctx.putImageData(image,0,0);c.hidden=false;$('mesh-export').disabled=false;$('mesh-status').textContent=label+' · '+next.indices.length/3+' triangles · '+bytes.length+' GLB bytes; unverified visual surface.';}
$('depth-example').onclick=()=>{try{buildMesh(depthFixture(),'Authored RGB-D raster');}catch(e){$('mesh-status').textContent=e.message;}};
$('depth-file').onchange=async()=>{try{buildMesh(JSON.parse(await fileText($('depth-file').files[0],2*1024*1024)),'Operator RGB-D raster');}catch(e){$('mesh-status').textContent=e.message;}};
$('mesh-export').onclick=()=>{if(mesh)save('rgbd-textured-preview.glb',mesh,'model/gltf-binary');};
const video=$('video');
$('video-file').onchange=()=>{videoVersion++;if(videoURL)URL.revokeObjectURL(videoURL);const f=$('video-file').files[0];video.pause();video.removeAttribute('src');$('video-check').disabled=true;$('video-report').textContent='No video sampled.';if(!f)return;videoURL=URL.createObjectURL(f);video.src=videoURL;video.hidden=false;};
video.onloadedmetadata=()=>{$('video-check').disabled=videoBusy||!Number.isFinite(video.duration)||video.duration<=0;};
function seek(time){return new Promise((resolve,reject)=>{let id;const clean=()=>{clearTimeout(id);video.removeEventListener('seeked',ok);video.removeEventListener('error',bad);};const ok=()=>{clean();resolve();};const bad=()=>{clean();reject(Error('Cannot decode video frame.'));};video.addEventListener('seeked',ok,{once:true});video.addEventListener('error',bad,{once:true});id=setTimeout(bad,4000);try{video.currentTime=time;}catch{bad();}});}
$('video-check').onclick=async()=>{const version=videoVersion;videoBusy=true;$('video-check').disabled=true;video.pause();const c=document.createElement('canvas');c.width=96;c.height=54;const g=c.getContext('2d',{willReadFrequently:true});let prev=null;const results=[];try{for(let i=0;i<12;i++){if(version!==videoVersion)throw Error('Video changed.');const t=video.duration*(i+.5)/12;await seek(t);if(version!==videoVersion)throw Error('Video changed.');g.drawImage(video,0,0,c.width,c.height);const rgba=g.getImageData(0,0,c.width,c.height).data,gray=[];for(let j=0;j<rgba.length;j+=4)gray.push(Math.round(.299*rgba[j]+.587*rgba[j+1]+.114*rgba[j+2]));const m=videoMetrics(gray,c.width,c.height,prev);prev=gray;results.push({time:t,...m});}
$('video-report').textContent=results.map(r=>r.time.toFixed(1)+' s | light '+r.brightness.toFixed(0)+' | detail '+r.detail.toFixed(1)+' | change '+(r.change===null?'—':r.change.toFixed(1))+(r.brightness<30?' | dark':'')+(r.detail<5?' | low detail':'')).join('\n')+'\nHeuristic scores only. Preserve overlap, move sideways slowly, avoid blur and record a scale reference.';
}catch(e){if(version===videoVersion)$('video-report').textContent=e.message;}finally{videoBusy=false;$('video-check').disabled=!Number.isFinite(video.duration)||video.duration<=0;}};
window.addEventListener('pagehide',()=>{stop();if(videoURL)URL.revokeObjectURL(videoURL);});
paint();
