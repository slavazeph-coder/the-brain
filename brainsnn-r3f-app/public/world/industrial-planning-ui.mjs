import {example,normalize} from './industrial-planning-core.mjs';
import {mapTemplate,exportTables,exportDxf} from './industrial-planning-review.mjs';
import {readSpace,onSpace,USE_SPACE_EVENT} from './space.mjs';
import {sha256} from './projects-sha256.mjs';
const $=id=>document.getElementById(id),txt=(id,v)=>{$(id).textContent=v;},NS='http://www.w3.org/2000/svg',num=(x,d=1)=>x===null||x===undefined?'—':Number(x).toFixed(d);
let bundle=null,worker=null,generation=0,pending=null;
function stop(){generation++;worker?.terminate();worker=null;$('run').disabled=false;$('cancel').disabled=true;}
function clear(){bundle=null;$('results').hidden=true;}
function download(name,value,type='application/json'){const blob=new Blob([typeof value==='string'?value:JSON.stringify(value,null,2)+'\n'],{type}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function table(id,headers,rows){const t=document.createElement('table'),thead=document.createElement('thead'),body=document.createElement('tbody'),row=(values,tag)=>{const tr=document.createElement('tr');for(const value of values){const c=document.createElement(tag);c.textContent=String(value??'—');tr.append(c);}return tr;};thead.append(row(headers,'th'));for(const values of rows)body.append(row(values,'td'));t.append(thead,body);$(id).replaceChildren(t);}
function svg(tag,attrs,label){const e=document.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))e.setAttribute(k,String(v));if(label!==undefined)e.textContent=label;return e;}
function draw(id,p,c){const v=$(id);v.setAttribute('viewBox',`0 0 ${p.columns*20} ${p.rows*20}`);v.replaceChildren();const rect=(b,fill,stroke,opacity=1)=>v.append(svg('rect',{x:b.x*20,y:b.z*20,width:b.w*20,height:b.d*20,fill,stroke,'fill-opacity':opacity,'stroke-width':.7}));
 for(let x=0;x<p.columns;x++)v.append(svg('line',{x1:x*20,y1:0,x2:x*20,y2:p.rows*20,stroke:'#222c38','stroke-width':.4}));
 for(let z=0;z<p.rows;z++)v.append(svg('line',{x1:0,y1:z*20,x2:p.columns*20,y2:z*20,stroke:'#222c38','stroke-width':.4}));
 p.protectedAisles.forEach(b=>rect(b,'#137e83','#68eaff',.45));p.blocks.forEach(b=>rect(b,'#536172','#a9b4c2'));rect(p.reserve,'#b4782f','#ffc071',.3);
 for(const m of p.machines){const s=p.slots.find(s=>s.id===c.assignment[m.id]);rect({x:s.x,z:s.z,w:m.w,d:m.d},m.fixed?'#565e73':'#166c79','#c9f5ff',.95);v.append(svg('text',{x:(s.x+.25)*20,y:(s.z+.8)*20,fill:'#fff','font-size':11},m.id));v.append(svg('circle',{cx:(s.dock[0]+.5)*20,cy:(s.dock[1]+.5)*20,r:2.5,fill:'#fafafa'}));}}
function selected(){return $('alternative').value==='baseline'?bundle.report.baseline:bundle.report.candidates.find(c=>c.id===$('alternative').value);}
function render(){if(!bundle)return;const p=JSON.parse(bundle.sourceText),r=bundle.report,b=r.baseline,c=selected();
 draw('before',p,b);draw('after',p,c);txt('summary',p.origin.toUpperCase()+' · '+r.candidates.filter(x=>x.feasible).length+' feasible alternatives · '+r.frontier.length+' nondominated alternatives · '+c.id+' · '+(c.feasible?'feasible under declared study rules':'review failed'));
 const load=x=>x.normal.annualLoadedM===null?null:x.normal.annualLoadedM/1000;
 const pct=load(b)>0&&load(c)!==null?100*(1-load(c)/load(b)):null;
 table('metrics',['Metric','As-is','Selected'],[['Annual loaded travel (km)',num(load(b)),num(load(c))],['Reduction (%)','—',num(pct)],['Free reserve (m²)',num(b.freeReserveM2),num(c.freeReserveM2)],['Relocation cost ('+p.currency+')',0,num(c.relocation.cost,0)],['Mean lead time (min)',num(b.simulation?.meanLeadMinutes),num(c.simulation?.meanLeadMinutes)],['Mean study empty travel (m)',num(b.simulation?.emptyM),num(c.simulation?.emptyM)],['Connected disruptions',b.resilience.filter(x=>x.connected).length,c.resilience.filter(x=>x.connected).length]]);
 table('alternatives',['ID','Strategy','Feasible','Pareto','Travel km/yr','Relocation '+p.currency,'Blocked scenarios'],[b,...r.candidates].map(x=>[x.id,x.strategy,x.feasible?'Yes':'No',r.frontier.includes(x.id)?'Yes':'—',num(load(x)),num(x.relocation.cost,0),x.resilience.filter(y=>!y.connected).length]));
 table('capacity',['Machine','Demand min','Available min','Utilization','Review'],r.capacity.map(x=>[x.machine,num(x.demandMinutes,0),num(x.availableMinutes,0),num(x.utilization*100)+'%',x.overloaded?'Overloaded':'Within entered capacity']));
 table('products',['Product','Baseline km/year','Selected km/year','Delta km/year'],c.productDistances.map(x=>[x.label,num(x.baselineAnnualLoadedM===null?null:x.baselineAnnualLoadedM/1000),num(x.annualLoadedM===null?null:x.annualLoadedM/1000),num(x.deltaAnnualLoadedM===null?null:x.deltaAnnualLoadedM/1000)]));
 txt('replay',c.relocationReplay.valid?'Move sequence independently replayed against declared grid, fit, continuity and budget.':c.relocationReplay.reason);
 table('moves',['Step','Machine','From','To','Cost','Machine-hours','Running in dept.'],c.relocation.steps.map((x,i)=>[i+1,x.machine,x.from,x.to+(x.temporary?' (staging)':''),num(x.cost,0),num(x.downtimeHours),x.departmentRunning]));
 const ul=$('risks');ul.replaceChildren(...c.warnings.map(w=>{const li=document.createElement('li');li.textContent=w;return li;}));
 table('disruptions',['Scenario','Connectivity','Annual loaded km'],c.resilience.map(x=>[x.label,x.connected?'Connected':'Disconnected',num(x.annualLoadedM===null?null:x.annualLoadedM/1000)]));
 table('sim',['Seed','Batches','Loaded m','Empty m','Mean lead min','Machine wait min','Forklift wait min'],c.seedResults.map((x,i)=>[r.options.seeds[i],x.batches,num(x.loadedM),num(x.emptyM),num(x.meanLeadMinutes),num(x.machineWaitMinutes),num(x.forkliftWaitMinutes)]));
 $('dxf').disabled=c.id!=='baseline'&&!c.feasible;$('results').hidden=false;
}
function show(b){bundle=b;const sel=$('alternative');sel.replaceChildren();for(const c of [b.report.baseline,...b.report.candidates]){const o=document.createElement('option');o.value=c.id;o.textContent=c.id+' · '+c.strategy+(b.report.frontier.includes(c.id)?' · Pareto':'')+(c.feasible?'':' · failed');sel.append(o);}const best=b.report.candidates.filter(c=>c.feasible&&b.report.frontier.includes(c.id)).sort((a,b)=>a.normal.annualLoadedM-b.normal.annualLoadedM||a.relocation.cost-b.relocation.cost)[0];sel.value=best?.id??'baseline';render();}
function execute(input){stop();clear();const ticket=generation;worker=new Worker(new URL('./industrial-planning-worker.mjs',import.meta.url),{type:'module'});$('run').disabled=true;$('cancel').disabled=false;txt('status','Generating alternatives and evaluating frozen order streams…');worker.onmessage=e=>{if(ticket!==generation)return;const x=e.data;stop();if(x.ok){$('plant').value=JSON.stringify(JSON.parse(x.bundle.sourceText),null,2);show(x.bundle);txt('status','Independent study complete. Original source unchanged.');}else txt('status',x.error);};worker.onerror=()=>{if(ticket===generation){stop();txt('status','Study worker failed.');}};worker.postMessage(input);}
$('example').onclick=()=>{stop();clear();pending=null;$('plant').value=JSON.stringify(example(),null,2);txt('status','Authored metal-products hall loaded.');};
$('plant').oninput=()=>{stop();clear();pending=null;txt('status','Plant changed; run a new study.');};
$('file').onchange=async()=>{stop();clear();pending=null;const ticket=generation,f=$('file').files?.[0];$('file').value='';if(!f)return;try{if(f.size>16*1024*1024)throw Error('File exceeds 16 MiB.');const raw=JSON.parse(await f.text());if(ticket!==generation)return;if(raw.schema==='brainsnn.industrial-review-bundle/v1'){execute({bundle:raw});return;}$('plant').value=JSON.stringify(normalize(raw),null,2);txt('status','Plant accepted. Run comparison.');}catch(e){if(ticket===generation)txt('status',e.message);}};
$('run').onclick=()=>{try{const plant=normalize(JSON.parse($('plant').value)),trials=$('trials').valueAsNumber;execute({plant,options:{trials}});}catch(e){stop();clear();txt('status',e.message);}};
$('cancel').onclick=()=>{stop();clear();txt('status','Cancelled; no candidate retained.');};
$('source-export').onclick=()=>{try{download('industrial-plant.json',normalize(JSON.parse($('plant').value)));}catch(e){txt('status',e.message);}};
$('map').onclick=()=>{try{const s=readSpace();if(!s)throw Error('Open a reviewed map in World Builder first.');const t=mapTemplate(s.world,$('cell').valueAsNumber);download('industrial-map-reference.json',t);txt('status','Map reference exported; manually confirm movable equipment, slots, routing and capacity.');}catch(e){txt('status',e.message);}};
const sync=()=>{$('map').disabled=!readSpace();};sync();onSpace(sync);document.addEventListener(USE_SPACE_EVENT,()=>{if(!$('map').disabled)$('map').click();});
$('alternative').onchange=render;$('receipt').onclick=()=>bundle&&download('industrial-review-bundle.json',bundle);
$('dxf').onclick=()=>{try{if(bundle)download('industrial-'+selected().id+'.dxf',exportDxf(bundle,selected().id),'application/dxf');}catch(e){txt('status',e.message);}};
$('csv').onclick=()=>{if(bundle){const key=$('table').value;download('industrial-'+key+'.csv',exportTables(bundle,selected().id)[key],'text/csv');}};
$('example').click();
