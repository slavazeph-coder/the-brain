import {FRAME,CAPTURE,MAX_FRAMES,normalizeProfile,calibrate,normalizeCapture,normalizeContext,appendFrame,normalizeFrame,demo,reviewAt,summarizeWindow,compareReference} from './touch-core.mjs';
import {sha256} from './projects-sha256.mjs';
const $=id=>document.getElementById(id),text=(id,v)=>{$(id).textContent=v;},NS='http://www.w3.org/2000/svg';
let capture=demo(),selected=0,playing=false,playTimer=null,port=null,reader=null,connecting=false,tarePending=false,reference=null,loadToken=0,sourceLocked=false;
const error=e=>text('status',e?.message||String(e));
const svg=(tag,attrs)=>{const el=document.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))el.setAttribute(k,String(v));return el;};
function list(id,values){$(id).replaceChildren(...(values.length?values:['None in this frame']).map(value=>{const li=document.createElement('li');li.textContent=value;return li;}));}
function download(name,value){const url=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function stopReplay(){playing=false;clearTimeout(playTimer);$('play').textContent='Play replay';}
function controls(){const active=!!port||connecting;$('demo').disabled=active;$('capture').disabled=active;$('profile').disabled=active;$('context').disabled=active;$('clock').disabled=active;$('serial').disabled=active||capture.origin!=='recorded'||!navigator.serial;$('stop').disabled=!port;$('tare').disabled=!port||capture.frames.length>0||!!capture.unloaded||tarePending;$('export').disabled=!capture.frames.length;$('grace').disabled=!capture.frames.length;$('play').disabled=active||!capture.frames.length;$('timeline').disabled=active||!capture.frames.length;}
function draw(){
  controls();const p=capture.profile,angle=Number($('rotation').value)*Math.PI/180,ca=Math.cos(angle),sa=Math.sin(angle);
  const project=v=>[v[0]*ca+v[2]*sa,v[1],-v[0]*sa+v[2]*ca],points=p.taxels.map(t=>project(t.xyzM));
  const minX=Math.min(...points.map(v=>v[0])),maxX=Math.max(...points.map(v=>v[0])),minY=Math.min(...points.map(v=>v[1])),maxY=Math.max(...points.map(v=>v[1]));
  const scale=Math.min(380/Math.max(.02,maxX-minX),245/Math.max(.02,maxY-minY)),screen=v=>[240+(v[0]-(minX+maxX)/2)*scale,165-(v[1]-(minY+maxY)/2)*scale];
  const r=capture.frames.length?reviewAt(capture,selected):null,rows=r?.observation.readings??[];
  $('timeline').max=Math.max(0,capture.frames.length-1);$('timeline').value=selected;
  text('origin',capture.origin.toUpperCase()+' · '+capture.sourceKind+' · '+p.id+' · '+p.frameId+(port?' · LIVE CAPTURE':''));
  text('time',r?'Frame '+(selected+1)+' / '+capture.frames.length+' · '+r.observation.tMs+' ms':'No samples');text('summary',r?r.observation.contacts.length+' contact cluster(s) · '+r.observation.forceN.toFixed(2)+' N observed estimate · '+r.observation.unknown+' invalid taxels · '+r.observation.state:'Load a capture or connect a calibrated sensor.');
  text('quality',r?r.qualification+' Unloaded check: '+r.unloadedCheck+'.':'No observations.');
  const map=$('map');map.replaceChildren(svg('rect',{x:24,y:24,width:432,height:282,rx:18,fill:'none',stroke:'#91a49a','stroke-dasharray':'5 5'}));
  points.map((v,i)=>({v,i})).sort((a,b)=>a.v[2]-b.v[2]).forEach(({v,i})=>{const [x,y]=screen(v),row=rows[i],color=!row?'#8e9b96':row.forceN===null?'#be493e':row.active?(row.forceN>5?'#d68428':'#078a76'):'#a3ada8';const c=svg('circle',{cx:x,cy:y,r:row?.active?10+Math.min(8,row.forceN):7,fill:color,stroke:'#213430','stroke-width':1});const title=svg('title',{});title.textContent=p.taxels[i].id+' '+(row?.forceN==null?'unknown':row.forceN.toFixed(2)+' N');c.append(title);map.append(c);});
  for(const contact of r?.observation.contacts??[]){const [x,y]=screen(project(contact.centroidM));map.append(svg('circle',{cx:x,cy:y,r:22,fill:'none',stroke:'#07584b','stroke-width':2,'stroke-dasharray':'4 4'}));}
  $('rows').replaceChildren(...rows.map(row=>{const tr=document.createElement('tr');for(const v of [row.id,row.forceN===null?'—':row.forceN.toFixed(3),row.pressurePa===null?'—':row.pressurePa.toFixed(1),row.quality]){const td=document.createElement('td');td.textContent=v;tr.append(td);}return tr;}));
  list('events',(r?.correlatedEvents??[]).map(e=>e.sense+' · '+e.label+' · '+e.offsetMs+' ms · '+e.referenceId));
  list('spikes',(r?.spikes??[]).map(e=>e.taxelId+' '+e.polarity+' '+e.deltaN.toFixed(3)+' N'));
}
function replace(value){stopReplay();capture=normalizeCapture(value);selected=0;reference=null;sourceLocked=false;text('comparison','');draw();}
async function readFile(input){const file=input.files?.[0];if(!file)throw Error('Choose a file.');if(file.size>8*1024*1024)throw Error('File exceeds 8 MiB.');return JSON.parse(await file.text());}
function importFile(id,apply){$(id).addEventListener('change',async()=>{const token=++loadToken;try{const value=await readFile($(id));if(token!==loadToken||port||connecting)return;apply(value);text('status','File accepted.');}catch(e){if(token===loadToken)error(e);}finally{$(id).value='';}});}
$('demo').onclick=()=>{++loadToken;replace(demo());text('status','Authored simulation loaded.');};
importFile('capture',v=>replace(v));
importFile('profile',v=>{const p=v.schema==='brainsnn-tactile-calibration/v1'?calibrate(v):normalizeProfile(v);replace({schema:CAPTURE,origin:p.origin,sourceKind:'file',clockId:'profile-clock',profile:p,frames:[],unloaded:null,context:null});});
importFile('context',v=>{const ctx=normalizeContext(v,capture.profile,capture.clockId);capture={...capture,context:ctx};draw();});
importFile('reference',v=>{reference=v;text('comparison','Reference loaded; validated against protocol when compared.');});
$('compare').onclick=()=>{try{const feature=summarizeWindow(capture,$('window-start').valueAsNumber,$('window-end').valueAsNumber);const result=compareReference(feature,reference,$('protocol').value);text('comparison',JSON.stringify({feature,result},null,2));}catch(e){text('comparison',e.message);}};
$('rotation').oninput=draw;$('timeline').oninput=()=>{stopReplay();selected=Number($('timeline').value);draw();};
$('play').onclick=()=>{if(playing){stopReplay();return;}if(!capture.frames.length)return;if(selected===capture.frames.length-1)selected=0;playing=true;$('play').textContent='Pause replay';const tick=()=>{draw();if(!playing||selected>=capture.frames.length-1){stopReplay();return;}const delay=Math.max(10,Math.min(1000,capture.frames[selected+1].tMs-capture.frames[selected].tMs));playTimer=setTimeout(()=>{selected++;tick();},delay);};tick();};
$('export').onclick=()=>{try{download('brainsnn-touch-capture.json',normalizeCapture(capture));}catch(e){error(e);}};
$('grace').onclick=()=>{try{const c=normalizeCapture(capture),raw=JSON.stringify(c),digest=Array.from(sha256(new TextEncoder().encode(raw)),b=>b.toString(16).padStart(2,'0')).join('');download('brainsnn-touch-review.json',{...reviewAt(c,selected),captureSha256:digest,canonicalization:'normalized-capture-json-v1',motionLab:{origin:c.origin,robotId:c.profile.robotId,bodyFrame:c.profile.frameId,contactCentroidsM:reviewAt(c,selected).observation.contacts.map(x=>x.centroidM),dispatchAllowed:false}});}catch(e){error(e);}};
$('tare').onclick=()=>{if(!port||capture.frames.length||capture.unloaded)return;if(!confirm('Confirm all tactile sensors are physically unloaded. The next frame is retained as a declared baseline check.'))return;tarePending=true;controls();};
async function closePort(){const current=port;port=null;tarePending=false;try{await reader?.cancel();}catch{}controls();return current;}
$('stop').onclick=()=>{void closePort();};
$('serial').onclick=async()=>{if(!navigator.serial||connecting||port||capture.origin!=='recorded')return;const p=capture.profile,clockId=$('clock').value;let chosen,localReader;
  try{normalizeCapture({schema:CAPTURE,origin:'recorded',sourceKind:'serial',clockId,profile:p,frames:[]});if(capture.frames.length&&!confirm('Start a new capture? Export the current capture first if it must be retained.'))return;connecting=true;++loadToken;stopReplay();controls();chosen=await navigator.serial.requestPort();await chosen.open({baudRate:115200});port=chosen;capture=normalizeCapture({schema:CAPTURE,origin:'recorded',sourceKind:'serial',clockId,profile:p,frames:[],unloaded:null,context:null});selected=0;reference=null;text('status','Connected; waiting for frames.');connecting=false;draw();
    localReader=chosen.readable.getReader();reader=localReader;const decoder=new TextDecoder();let buffer='',discard=false,bad=0,lastDraw=0;
    while(port===chosen){const {value,done}=await localReader.read();if(done||port!==chosen)break;const chunk=decoder.decode(value,{stream:true});for(const ch of chunk){if(ch==='\n'){if(discard){discard=false;buffer='';continue;}const line=buffer.trim();buffer='';if(!line)continue;try{const f=normalizeFrame(JSON.parse(line),p);if(tarePending){capture.unloaded=f;tarePending=false;}else{if(capture.unloaded&&(f.seq<=capture.unloaded.seq||f.tMs<=capture.unloaded.tMs))throw Error('Frame precedes unloaded check.');appendFrame(capture.frames,f,p);selected=capture.frames.length-1;}if(performance.now()-lastDraw>=33){draw();lastDraw=performance.now();}if(capture.frames.length===MAX_FRAMES){text('status','Capture limit reached. Export raw capture.');port=null;break;}}catch(e){bad++;text('status','Rejected frame '+bad+': '+e.message);}}else if(!discard){buffer+=ch;if(buffer.length>16384){discard=true;buffer='';bad++;text('status','Rejected oversized serial line '+bad);}}}if(port!==chosen)break;}
  }catch(e){error(e);}finally{connecting=false;if(port===chosen)port=null;try{localReader?.releaseLock();}catch{}reader=null;try{await chosen?.close();}catch{}tarePending=false;draw();}
};
if(!navigator.serial)$('serial').title='Web Serial unavailable; use an exported capture instead.';
draw();