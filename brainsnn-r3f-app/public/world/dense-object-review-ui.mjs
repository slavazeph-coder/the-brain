import {validateEvidence,filtered,size,authoredFrame} from './dense-object-review.mjs';
import {sha256} from './projects-sha256.mjs';
const $=id=>document.getElementById(id);let data=null,active=null,bitmap=null,authored=false,epoch=0;
function status(s){$('status').textContent=s}
function clear(){epoch++;bitmap?.close?.();bitmap=null;active=null;authored=false;$('counts').textContent='';$('rows').replaceChildren();const c=$('canvas');c.width=1;c.height=1;}
function choose(){clear();if(!data)return;active=data.frames[Number($('frame').value)];if(active)status('Load the exact source image for '+active.frameId+'. No geometry verified.');draw();}
function draw(){
 if(!active)return;
 const canvas=$('canvas'),ctx=canvas.getContext('2d'),w=active.width,h=active.height,s=Math.min(1,1600/Math.max(w,h));
 canvas.width=Math.max(1,Math.round(w*s));canvas.height=Math.max(1,Math.round(h*s));
 ctx.fillStyle='#101822';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.save();ctx.scale(s,s);
 if(bitmap)ctx.drawImage(bitmap,0,0,w,h);
 if(authored){ctx.fillStyle='#ec5e57';for(const o of active.instances)ctx.fillRect(o.box[0],o.box[1],8,8);}
 const threshold=Number($('score').value),band=$('size').value,items=filtered(active,band,threshold,$('uncertain').checked);
 $('score-value').textContent=threshold.toFixed(2);
 if(bitmap||authored){for(const o of items){const [x,y,X,Y]=o.box;ctx.strokeStyle=o.partial||o.ambiguousLabels.length?'#ffab45':'#5dedb0';ctx.lineWidth=2/s;ctx.strokeRect(x,y,X-x,Y-y);}}
 ctx.restore();$('counts').textContent=items.length+' / '+active.instances.length+' proposals shown · '+(authored?'authored demo':bitmap?'source bytes matched':'image not verified; overlay withheld');
 const rows=items.map(o=>{const tr=document.createElement('tr');for(const t of [o.label,o.score.toFixed(2),size(o.box,w,h),o.partial||o.ambiguousLabels.length?'Uncertain':'2-D proposal']){const td=document.createElement('td');td.textContent=t;tr.append(td)}return tr;});$('rows').replaceChildren(...rows);
}
$('demo').onclick=()=>{clear();data=null;active=authoredFrame();authored=true;$('frame').replaceChildren();$('frame').disabled=true;status('Authored 441-marker illustration, not detector inference.');draw()};
$('evidence').onchange=async()=>{clear();const token=epoch;data=null;$('frame').replaceChildren();$('frame').disabled=true;const f=$('evidence').files?.[0];if(!f)return;try{if(f.size>32*1024**2)throw Error('Evidence exceeds 32 MiB.');const value=validateEvidence(JSON.parse(await f.text()));if(token!==epoch)return;data=value;data.frames.forEach((r,i)=>{const o=document.createElement('option');o.value=String(i);o.textContent=r.frameId;$('frame').append(o)});$('frame').disabled=false;choose();}catch(e){if(token===epoch)status(e.message)}};
$('frame').onchange=choose;
$('image').onchange=async()=>{const selected=active,token=++epoch;bitmap?.close?.();bitmap=null;if(!selected||authored){status('Select a registered evidence frame first.');return;}try{const file=$('image').files?.[0];if(!file||file.size>64*1024**2)throw Error('Choose a bounded source image.');const bytes=new Uint8Array(await file.arrayBuffer()),hash=Array.from(sha256(bytes),b=>b.toString(16).padStart(2,'0')).join('');if(hash!==selected.imageSha256)throw Error('Image SHA-256 does not match the registered frame.');const image=await createImageBitmap(file);if(token!==epoch||selected!==active){image.close();return;}if(image.width!==selected.width||image.height!==selected.height){image.close();throw Error('Raster dimensions do not match.');}bitmap=image;status('Exact source image bytes matched. Review only.');draw();}catch(e){if(token===epoch){status(e.message);draw();}}};
for(const id of ['score','size','uncertain'])$(id).addEventListener('input',draw);
