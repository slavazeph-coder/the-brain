const $=id=>document.getElementById(id),MAX=32*1024*1024;
const tools=[
 ['gaussian','Native 4D Gaussian views','CUDA gsplat 1.5.3','gaussian request.json --frames /operator/export --out /operator/job','Requires exact exported frames, camera calibration and authorized CUDA runtime. Training remains the existing Open4DGS operator pipeline.'],
 ['loop-gaussian','Neural views at simulated poses','Mesh loop + CUDA renderer','loop-gaussian request.json --frames /operator/export --loop-report /operator/loop/result.json --out /operator/job','Registration and exact loop report required. Neural output is not the policy input.'],
 ['semantic','Native semantic annotation','SmolVLM2 pinned safetensors','semantic request.json --image /operator/frame.png --model /operator/smolvlm --device cpu --out /operator/job','Authorized non-personal offline annotation only. Explicit CPU/CUDA choice; no model download during inference.'],
 ['city-import','CityGML and 3D Tiles','Pinned pykci + dedicated Neo4j','city-import request.json --source /operator/city.gml --checkout /operator/pykci --out /operator/job','Dedicated empty local database; operator write approval. Separate local Cesium viewer.'],
 ['weather-train','Environmental residual model','NumPy fitted model','weather-train request.json --out /operator/job','Authorized paired coarse forecasts and station observations; disjoint stations and valid times.'],
 ['weather-predict','Environmental grid inference','Learned residual ensemble','weather-predict request.json --model /operator/weather-model.json --out /operator/job','Explicit valid time, registered grid and retained uncertainty. No Vernier weights.'],
 ['closed-loop','Closed-loop sensor study','Native CPU mesh raster','closed-loop request.json --mesh /operator/scene.glb --out /operator/job','Renders fresh depth at each simulated pose; optional prescribed actor tracks. No physical controls.'],
 ['engineering','Engineering study','Existing typed engineering kernel','engineering request.json --out /operator/job','Use existing named library adapters in an operator environment.'],
 ['serve-grace','Grace review gateway','Authenticated loopback API','serve-grace --root /operator/jobs --registry /operator/registry.json','Set BRAIN_GRACE_LOCAL_TOKEN in the backend process. No browser connection or automatic execution.'],
 ['serve-city','Native Cesium viewer','Local verified 3D Tiles','serve-city --tiles /operator/job/tileset --cesium /operator/cesium/Build/Cesium','Local browser rendering; no external maps, keys or downloads during viewing.']
];
for(const [id,title,backend] of tools){
 const d=document.createElement('div'),a=document.createElement('strong'),b=document.createElement('span');d.className='runtime';a.textContent=title;b.textContent=backend;d.append(a,b);$('runtime-grid').append(d);
 const option=document.createElement('option');option.value=id;option.textContent=title;$('operation').append(option);
}
function select(){const row=tools.find(t=>t[0]===$('operation').value);$('command').textContent='python -m robotics.physical_intelligence '+row[3];$('requirements').textContent=row[4];$('copy-status').textContent='';}
$('operation').onchange=select;select();
$('copy').onclick=async()=>{try{await navigator.clipboard.writeText($('command').textContent);$('copy-status').textContent='Command copied.';}catch{$('copy-status').textContent='Clipboard unavailable; select the command text.';}};
async function sha(bytes){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');}
async function read(id){const f=$(id).files[0];if(!f||!f.size||f.size>MAX)throw Error('Select each nonempty JSON file up to 32 MiB.');return new Uint8Array(await f.arrayBuffer());}
const parse=bytes=>JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
let generation=0;
function reset(){generation++;$('preview').hidden=true;$('preview').textContent='';$('verify-status').textContent='No files checked.';}
for(const id of ['receipt','request','result'])$(id).onchange=reset;
$('verify').onclick=async()=>{
 const ticket=++generation;$('preview').hidden=true;$('verify-status').textContent='Checking exact bytes…';
 try{
   const [raw,request,result]=await Promise.all(['receipt','request','result'].map(read)),r=parse(raw),q=parse(request),value=parse(result);
   if(r.schema!=='brainsnn.native-intelligence-receipt.v1'||r.reviewRequired!==true||r.hardwareCommandsAllowed!==false||r.physicalValidated!==false||r.automaticApproval!==false)throw Error('Receipt safety contract mismatch.');
   const files=r.result?.artifactInventory;if(!files||r.result.resultFile!=='result.json')throw Error('Missing artifact inventory.');
   const req=await sha(request),res=await sha(result);
   if(r.requestSha256!==req||files['request.json']?.sha256!==req||files['request.json']?.bytes!==request.length||files['result.json']?.sha256!==res||files['result.json']?.bytes!==result.length)throw Error('Selected file integrity mismatch.');
   const pin=await sha(raw);if(ticket!==generation)return;
   $('verify-status').textContent='Selected request and result match this receipt. Other artifacts, authorship and execution are not verified. Receipt SHA-256 '+pin;
   const shown=JSON.stringify(value,null,2);$('preview').textContent=shown.length>120000?shown.slice(0,120000)+'\n… display truncated; original retained.':shown;$('preview').hidden=false;
 }catch(e){if(ticket===generation)$('verify-status').textContent='Receipt rejected: '+e.message;}
};
