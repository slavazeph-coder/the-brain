import {chapters,readings,crossing,compareClip,rehearse,floor,recording} from './signal.mjs'
import {plan} from './model.mjs'

const key='brainsnn.lostSignal.v1'
const mint='#69f3d6',gold='#ffd073',red='#ff9285'
const button=(id,label,active=false)=>'<button type="button" data-choice="'+id+'" aria-pressed="'+active+'" class="secondary sm">'+label+'</button>'
function dot(g,x,y,r,c){
 g.fillStyle=c;g.beginPath();g.arc(x,y,r,0,Math.PI*2);g.fill()
}
function line(g,pts,c,w=2){
 g.strokeStyle=c;g.lineWidth=w;g.beginPath()
 for(const [x,y] of pts)g.lineTo(x,y)
 g.stroke()
}
function background(g){
 g.fillStyle='#081725';g.fillRect(0,0,640,310)
 for(let j=0;j<640;j+=26){
   line(g,[[j,0],[j,310]],'#102a3c',1);line(g,[[0,j],[640,j]],'#102a3c',1)
 }
 g.font='bold 14px system-ui'
}
function stage(g,i,run,t){
 background(g)
 const {obs,levels}=readings(i)
 for(const {deck:k} of levels){
   const y=236-k*60
   line(g,[[18,y],[101,y+24],[185,y],[103,y-24],[18,y]],'#3f7185')
   g.fillStyle='#b1cfe4';g.fillText('L'+k,16,y-10)
 }
 line(g,obs.map((s,j)=>[104+42*Math.cos(s.turn),236-j/16*60*chapters[i][2]+14*Math.sin(s.turn)]),mint,3)
 g.fillStyle='#8dabbc';g.fillText('RAMP PROFILE',32,285)
 const b=run?.board||floor(i),pt=({x,z})=>[206+x*32,24+z*32]
 g.fillText('ROVER',211,302);g.fillStyle=gold;g.fillText('CARRIER + LOAD',309,302)
 for(const o of b.world.objects){
   g.fillStyle=o.id==='new'?red:'#34566f';g.fillRect(...pt(o),32*o.w,32*o.d)
 }
 line(g,(run?run.samples:plan(b).route).map(pt),'#4794ca',3)
 for(const p of b.stars)dot(g,...pt(p),5,gold)
 const track=crossing(i,t)
 line(g,track.map(pt),gold,4)
 for(const a of track)dot(g,...pt(a),a.r*32,gold)
 dot(g,...pt(b.goal),15,'#208967')
 const robot=run?.samples.find(s=>s.t>=t)||run?.samples.at(-1)||b.world.start
 dot(g,...pt(robot),18,run&&!run.passed&&Math.abs(t-run.closest)<.35?red:mint)
 dot(g,...pt(robot),10,'#0a3348')
 g.fillStyle=mint;g.fillText(t.toFixed(1)+' s',544,302)
}
function replay(g,frames,n){
 background(g)
 const points=frames.map(({p:[x,y,z]})=>[x-.45*y,.35*y-z])
 const [x,y]=[0,1].map(k=>Math.min(...points.map(p=>p[k])))
 const w=Math.max(...points.map(p=>p[0]))-x,h=Math.max(...points.map(p=>p[1]))-y
 const s=Math.min(510/Math.max(w,.5),210/Math.max(h,.5))
 const map=([a,b])=>[320+(a-x-w/2)*s,155+(b-y-h/2)*s]
 const project=([a,b,c])=>map([a-.45*b,.35*b-c])
 for(let j=1;j<frames.length;j++)line(g,[map(points[j-1]),map(points[j])],frames[j].flagged||frames[j-1].flagged?red:j>n?'#33516e':mint)
 const f=frames[n],origin=map(points[n])
 const [a,b,c,d]=f.q
 const axes=[[1-2*(b*b+c*c),2*(a*b+c*d),2*(a*c-b*d)],[2*(a*b-c*d),1-2*(a*a+c*c),2*(b*c+a*d)],[2*(a*c+b*d),2*(b*c-a*d),1-2*(a*a+b*b)]]
 axes.forEach(([u,v,w],k)=>line(g,[origin,[origin[0]+30*(u-.45*v),origin[1]+30*(.35*v-w)]],[red,mint,'#6199ff'][k],3))
 for(const hand of f.hands||[])dot(g,...project(hand),7,gold)
 dot(g,...origin,6,f.flagged?red:'#fff')
 g.fillStyle='#d8e8ff';g.fillText('XYZ metres    '+f.p.map(v=>v.toFixed(2)).join('   '),18,26)
 g.fillText(f.t.toFixed(2)+' s    '+(f.flagged?'Flagged · exclude from review':'Frame '+(n+1)+' / '+frames.length),18,294)
}
export function openSignal({panel,start,download},i=0){
 let deck=0,wait=0,run=null,record=null,timer,done=[]
 try{const d=JSON.parse(localStorage.getItem(key));if(Array.isArray(d))done=chapters.map((_,n)=>d[n]===true)}catch{}
 const [name,hint,,,,load]=chapters[i],r=readings(i),rise=r.obs.at(-1).height
 panel('Lost Signal','<div class="signal"><div class="sgTabs">'+chapters.map(([title],j)=>button('level'+j,(done[j]?'✓ ':'')+title,i===j)).join('')+'</div>'+
 '<h3>'+name+' · '+load+' crossing</h3><canvas width="640" height="310" aria-label="Level profile, robot route in blue and crossing in gold"></canvas>'+
 '<div class="sgTabs"><button class="secondary sm" data-choice="playback">Replay</button><input aria-label="Replay time" type="range" min="0" max="240" value="94"></div>'+
 '<div id="sgCompare" hidden><p>Compare load only (46 cm radius) against Rover. Clip XY must already match this 13 × 8 m floor in metres, Z up. The clock starts at departure.</p><button class="secondary sm" data-choice="compare">Compare load path</button></div>'+
 '<div role="status" id="sgStatus"></div><section><p>'+hint+' Rise <b>'+(rise==null?'lost':rise.toFixed(2)+' m')+'</b> · beacon pair <b>'+r.found.join(' / ')+'</b></p>'+
 '<div class="sgTabs">'+r.levels.map(l=>button('deck'+l.deck,'L'+l.deck+' · '+l.height.toFixed(1)+' m · '+l.code.join('/'))).join('')+'</div>'+
 '<p>Scrub the crossing. Pick a level and a departure delay to keep a 10 cm margin.</p><div class="sgTabs">'+[0,2,6].map(n=>button('wait'+n,n===0?'Now':'+'+n+' s',!n)).join('')+'<button class="primary sm" data-choice="try">Test crossing</button></div>'+
 '<div class="actions" id="sgWin" hidden><button class="primary sm" data-choice="route">Play clear floor</button><button class="secondary sm" data-choice="next">Next challenge</button><button class="secondary sm" data-choice="save">Save trial</button></div>'+
 '<p class="small">Authored simulation · Level graphic is schematic. Playback checks a sampled path against a scripted carrier. Play clear floor starts a separate mission after the crossing.</p></section>'+
 '<details><summary>Field check · ParkingGarage1</summary><p>Seven real LiDAR scans · six independent matches. Shorter bars indicate a closer fit. These errors measure agreement between scans, not position accuracy.</p>'+
 [91,108,91,112,100,92].map((x,j)=>'<div class="sgFit"><span>'+(j+1)+' → '+(j+2)+'</span><meter min="0" max="150" value="'+x+'"></meter><span>'+x+' mm</span></div>').join('')+
 '<p class="small">First seven scans · <a href="https://odyssey.uni-goettingen.de/download/ParkingGarage1/" target="_blank" rel="noopener noreferrer">Odyssey</a>, Kurda et al., <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>. Median point residuals after filtering and fitting. Reproduce with SDK pairs mode. No gyro or ground truth here.</p></details>'+
 '<details><summary>Review a sensor or object recording</summary><p>Choose a local signal.json from signal_lab.py in the <a href="./BrainSNN-Robot-SDK.zip" download>Robot SDK</a>. Coral marks flagged samples. Gold points show supplied hand tracks. Review only.</p><input type="file" accept=".json" aria-label="Open Signal recording"><button class="secondary sm" data-choice="reset">Back to challenge</button></details></div>',
 'Simulation · '+done.filter(Boolean).length+' / 5 solved')
 const root=document.querySelector('.signal'),find=s=>root.querySelector(s),g=find('canvas').getContext('2d')
 const status=find('#sgStatus'),slider=find('input[type=range]'),win=find('#sgWin'),play=find('[data-choice=playback]')
 const draw=()=>record?replay(g,record.frames,+slider.value):stage(g,i,run,+slider.value/10)
 function stop(){clearInterval(timer);timer=null;play.textContent='Replay'}
 function reset(){stop();run=null;win.hidden=true;status.textContent='';slider.max=240;draw()}
 draw()
 slider.oninput=()=>{stop();draw()}
 find('input[type=file]').onchange=async e=>{
   try{
     const file=e.target.files[0];if(!file)return
     if(file.size>4000000)throw Error('Choose a file below 4 MB.')
     const next=recording(JSON.parse(await file.text()))
     stop();record=next;find('section').hidden=true;find('#sgCompare').hidden=record.kind!=='object'
     slider.max=record.frames.length-1;slider.value=0
     status.textContent='Imported '+record.kind+' · '+record.frames.filter(f=>f.flagged).length+' flagged · projected 3D · review only'
     draw()
   }catch{status.textContent='Could not open recording. Check the Signal schema and 4 MB limit.'}
 }
 root.onclick=e=>{
   const k=e.target.closest('[data-choice]')?.dataset.choice
   if(!k)return
   if(k==='playback'){
     if(timer)return stop()
     if(!record||+slider.value>=+slider.max)slider.value=0
     play.textContent='Pause'
     timer=setInterval(()=>{
       if(!root.isConnected||!root.closest('dialog').open||+slider.value>=+slider.max)return stop()
       slider.value=+slider.value+1;draw()
     },record?80:50)
     return
   }
   stop()
   if(k.startsWith('level')||k==='reset'||k==='next')return openSignal({panel,start,download},k==='reset'?i:k==='next'?(i+1)%chapters.length:+k.at(-1))
   if(record&&k==='compare'){
     try{
       const v=compareClip(i,record,0)
       status.textContent=(v.full?'Whole run':'Partial overlap')+' · '+(v.minGap<0?'Overlap ':'Sampled gap ')+Math.abs(v.minGap).toFixed(2)+' m at '+v.time.toFixed(1)+' s · object only'
     }catch(err){status.textContent=err.message}
   }
   if(record)return
   if(k.startsWith('deck')||k.startsWith('wait')){
     const part=k.slice(0,4)
     if(part==='deck')deck=+k.at(-1);else wait=+k.at(-1)
     root.querySelectorAll('[data-choice^='+part+']').forEach(b=>b.setAttribute('aria-pressed',b.dataset.choice===k))
     return reset()
   }
   if(k==='try'){
     if(deck!==r.match){status.textContent=deck?'Wrong level. Compare both beacons with the readings.':'Choose a level first.';return}
     run=rehearse(i,wait)
     slider.max=Math.ceil(run.samples.at(-1).t*10);slider.value=Math.round(run.closest*10);draw()
     win.hidden=!run.passed
     status.textContent=(run.passed?'Clear crossing':'Try a new delay')+' · '+(run.gap<0?'Overlap ': 'Gap ')+Math.abs(run.gap).toFixed(2)+' m at '+run.closest.toFixed(1)+' s · '+run.result.result
     if(run.passed){
       done[i]=true
       root.parentElement.querySelector('.eyebrow').textContent='Simulation · '+done.filter(Boolean).length+' / 5 solved'
       find('[data-choice=level'+i+']').textContent='✓ '+name
       try{localStorage.setItem(key,JSON.stringify(done))}catch{}}
   }
   if(!run?.passed)return
   if(k==='route')start(run.board,{settings:{},source:{kind:'lost-signal',id:name,revision:'L'+deck},note:'After crossing · delay '+wait+' s · gap '+run.gap.toFixed(2)+' m'})
   if(k==='save')download({schema:'brainsnn.crossing.v1',chapter:i,deck,readings:r,...run},'crossing-'+i)
 }
}
