import {fuse,cut,pack,fixture} from './site-fusion-core.mjs';
import {ply} from './live-map-core.mjs';
const $=id=>document.getElementById(id),canvas=$('scene'),ctx=canvas.getContext('2d');
const colors=['#89d3fb','#fde28a','#f5a6a6','#91e4b5','#c0b3f5','#f9bc77','#a4b8c8','#f0a1d7','#88ddd9','#dfd2ac','#ffa970','#c3e17f'];
let result=null,sourceHash=null,sourceLabel='',mask=65535,loadVersion=0;
const status=s=>$('status').textContent=s;
function save(name,data,type){const u=URL.createObjectURL(new Blob([data],{type})),a=document.createElement('a');a.href=u;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),1000);}
function p3(p){const [x,y,z]=p;switch($('projection').value){case 'top':return[x,z,y];case 'front':return[x,-y,z];default:return[(x-z)*.82,(x+z)*.38-y,(x+z)*.6+y*.2];}}
function paint(){
 const all=result?.points||[],points=cut(all,{enabled:$('cut').checked,height:Number($('height').value),mask});
 $('height-value').textContent=Number($('height').value).toFixed(1)+' m';$('visible-count').textContent=String(points.length);
 const w=canvas.width,h=canvas.height;ctx.fillStyle='#0a1119';ctx.fillRect(0,0,w,h);ctx.strokeStyle='#172836';for(let x=0;x<w;x+=40){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,h);ctx.stroke();}for(let y=0;y<h;y+=40){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(w,y);ctx.stroke();}
 if(!all.length){ctx.fillStyle='#b4c8d7';ctx.font='22px system-ui';ctx.fillText('Load a multi-source building',30,55);return;}
 let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
 for(const row of all){const p=p3(row.xyz);minX=Math.min(minX,p[0]);maxX=Math.max(maxX,p[0]);minY=Math.min(minY,p[1]);maxY=Math.max(maxY,p[1]);}
 const scale=Math.min((w-100)/Math.max(.1,maxX-minX),(h-90)/Math.max(.1,maxY-minY)),xy=p=>[(p[0]-(minX+maxX)/2)*scale+w/2,(p[1]-(minY+maxY)/2)*scale+h/2];
 const projected=points.map(p=>({p:p3(p.xyz),rgb:p.rgb,mask:p.mask&mask})).sort((a,b)=>a.p[2]-b.p[2]);for(const p of projected){const [x,y]=xy(p.p);ctx.fillStyle=$('color-mode').value==='rgb'?'rgb('+p.rgb.join(',')+')':(p.mask&(p.mask-1))?'#ffffff':colors[Math.log2(p.mask)];ctx.fillRect(x,y,3,3);}
}
function table(receipt){const root=$('audit');root.replaceChildren();const table=document.createElement('table'),header=table.createTHead().insertRow();for(const label of ['Source','Input points','New voxels','Shared voxels','Scale','Fit max','Check max']){const th=document.createElement('th');th.scope='col';th.textContent=label;header.append(th);}
 const body=table.createTBody();for(const s of receipt.sources){const row=body.insertRow();for(const v of [s.id,s.inputPoints,s.newVoxels,s.sharedVoxels,s.scale.toFixed(5),(s.fitMaxMeters*1000).toFixed(2)+' mm',(s.checkMaxMeters*1000).toFixed(2)+' mm'])row.insertCell().textContent=String(v);}root.append(table);}
async function load(bytes,label){
 const version=++loadVersion;status('Checking source controls and fusing geometry…');
 try{if(bytes.byteLength>32*1024*1024)throw Error('Capture package exceeds 32 MiB. Crop or downsample before browser preview.');
 const digest=await crypto.subtle.digest('SHA-256',bytes),sha=[...new Uint8Array(digest)].map(v=>v.toString(16).padStart(2,'0')).join('');
 const next=fuse(JSON.parse(new TextDecoder().decode(bytes)));if(version!==loadVersion)return;result=next;sourceHash=sha;sourceLabel=label;mask=(1<<next.receipt.sources.length)-1;
 $('basis').textContent=label;$('input-count').textContent=String(next.receipt.inputPoints);$('point-count').textContent=String(next.points.length);$('check-error').textContent=(1000*Math.max(...next.receipt.sources.map(s=>s.checkMaxMeters))).toFixed(2)+' mm';
 let lo=Infinity,hi=-Infinity;for(const p of next.points){lo=Math.min(lo,p.xyz[1]);hi=Math.max(hi,p.xyz[1]);}
 $('height').min=String(Math.floor(lo*10)/10);$('height').max=String(Math.max(lo+.1,Math.ceil(hi*10)/10));$('height').value=String(lo+.55*(hi-lo));$('cut').checked=false;
 const root=$('sources');root.replaceChildren();next.receipt.sources.forEach((s,i)=>{const label=document.createElement('label'),cb=document.createElement('input'),sw=document.createElement('span');label.className='source-toggle';cb.type='checkbox';cb.checked=true;sw.className='swatch';sw.style.background=colors[i];cb.onchange=()=>{mask=cb.checked?mask|(1<<i):mask&~(1<<i);paint();};label.append(cb,sw,document.createTextNode(s.id+' · '+s.kind));root.append(label);});
 table(next.receipt);for(const id of ['export-cloud','export-pack','export-receipt'])$(id).disabled=false;
 status('All declared held-out checks passed. '+next.receipt.retainedVoxels+' retained voxels. Visual alignment only; no independent site certification.');paint();
 }catch(e){if(version===loadVersion)status('Rejected: '+e.message+(result?' Previous accepted scene retained.':''));}
}
$('example').onclick=()=>load(new TextEncoder().encode(JSON.stringify(fixture())),'Authored synthetic building');
$('fixture-download').onclick=()=>save('site-capture-example.json',JSON.stringify(fixture()),'application/json');
$('file').onchange=async()=>{const f=$('file').files[0];if(!f)return;if(f.size>32*1024*1024){status('File exceeds 32 MiB.');return;}const version=++loadVersion;try{const b=await f.arrayBuffer();if(version===loadVersion)await load(new Uint8Array(b),'Operator capture package');}catch(e){if(version===loadVersion)status(e.message);}};
for(const id of ['projection','color-mode','cut','height'])$(id).oninput=paint;
$('export-cloud').onclick=()=>save('site-fused.ply',ply(result.points),'text/plain');
$('export-pack').onclick=()=>save('site-fused.bsp',pack(result.points),'application/octet-stream');
$('export-receipt').onclick=()=>save('site-fusion-receipt.json',JSON.stringify({...result.receipt,sourcePackageSha256:sourceHash,sourceLabel,compactPreviewBytes:pack(result.points).length},null,2),'application/json');
paint();
