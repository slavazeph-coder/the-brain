import {MAX_BYTES,validate,plan,review,suggest} from './warehouse-core.mjs';
import {packet,openFile,fingerprint,pickerKey,linkedOrder,recordRejection,reviewIncidents,MAX_INCIDENTS} from './warehouse-session.mjs';
import {sample} from './warehouse-sample.mjs';
import {sceneData,routePose,floorView,statusColour,binColour} from './warehouse-view.mjs';
import {detectShelfBarcodes} from './shelf-barcode.mjs';

const markup=`
<div class="wh-head">
  <div><div class="wh-kicker">BRAINSNN &nbsp; / &nbsp; WAREHOUSE</div><h2 id="wh-site">Warehouse picking</h2></div>
  <div class="wh-row"><span id="wh-origin"></span><button id="wh-data">Data &amp; export</button><button id="wh-mobile">Picker view</button></div>
</div>
<div id="wh-error" role="alert" hidden></div>
<div id="wh-body" hidden>
  <div class="wh-stats">
    <button id="wh-occupancy"><span>Occupancy</span><b id="wh-fill"></b><small id="wh-total"></small></button>
    <button id="wh-alerts"><span>Over capacity</span><b id="wh-over"></b><small id="wh-problem"></small></button>
    <button id="wh-fleet"><span>Forklifts</span><b id="wh-units"></b><small id="wh-vehicles"></small></button>
    <button id="wh-saved"><span>Travel saved</span><b id="wh-gain"></b><small id="wh-before"></small></button>
  </div>
  <div class="wh-layout">
    <div class="wh-main">
      <div class="wh-stage-panel">
        <div class="wh-tools">
          <div class="wh-row"><button id="wh-orbit" aria-pressed="true">3D</button><button id="wh-plan">Plan</button><button id="wh-walk">Follow picker</button></div>
          <select aria-label="Map layer" id="wh-layer"><option value="fill">Fill level</option><option value="moves">Pick frequency</option><option value="reserved">Reservations</option></select>
        </div>
        <div id="wh-stage" aria-label="Warehouse map. Inspect bins on the map or in the Bins list."></div>
        <div class="wh-legend" id="wh-legend"></div>
        <div class="wh-playback"><button id="wh-play">▶ Replay</button><input id="wh-time" type="range" min="0" max="1" step="0.05" value="0" aria-label="Distance along the planned route"><output id="wh-at"></output><button id="wh-reset">Reset</button></div>
      </div>
      <div class="wh-under">
        <span id="wh-hint"></span><button id="wh-block">Test a closure</button>
      </div>
      <div id="wh-links" hidden>
        <label>Close an aisle link<select id="wh-cross"></select></label>
        <button id="wh-close-link">Close link</button><button id="wh-clear">Reopen test links</button>
        <div id="wh-closed"></div>
      </div>
    </div>
    <aside class="wh-side">
      <nav class="wh-row" aria-label="Warehouse details">
        <button id="wh-picks" aria-pressed="true">Pick route</button>
        <button id="wh-bins">Bins</button><button id="wh-slot">Slotting</button>
      </nav>
      <div id="wh-picks-page">
        <div class="wh-row wh-order"><select id="wh-order" aria-label="Pick order"></select><strong id="wh-dist"></strong></div>
        <div class="wh-muted" id="wh-order-info"></div>
        <div id="wh-share" hidden><button id="wh-copy">Copy picker link</button><div role="status" id="wh-copy-note"></div></div>
        <div id="wh-guide">
          <div id="wh-step" class="wh-kicker"></div>
          <h3 id="wh-next"></h3><div id="wh-sku"></div>
          <div id="wh-turns"></div>
          <form id="wh-scan-form"><label id="wh-prompt" for="wh-scan"></label><div class="wh-row">
            <input id="wh-scan" maxlength="96" autocomplete="off" autocapitalize="none" placeholder="Scan or type code">
            <button class="wh-accent" type="submit">Check</button></div>
            <div class="wh-row wh-scan-actions"><button type="button" id="wh-demo">Try sample scan</button><button type="button" id="wh-photo">Read photo</button>
              <input type="file" accept="image/*" capture="environment" id="wh-photo-file" hidden></div></form>
          <div id="wh-message" role="status"></div>
        </div>
        <div id="wh-stops"></div>
        <button id="wh-restart">Reset scan review</button>
        <section class="wh-incidents" aria-labelledby="wh-incidents-title">
          <h3 id="wh-incidents-title">Rejected scans</h3>
          <p id="wh-incident-count" role="status"></p>
          <ol id="wh-incidents"></ol>
          <p class="wh-muted">Pick-step context is replay checked. Rejected codes are not retained. These records do not authenticate a scan or confirm a physical pick.</p>
        </section>
      </div>
      <div id="wh-bins-page" hidden>
        <div id="wh-bin-detail"></div>
        <input type="search" id="wh-search" placeholder="Find bin, SKU or product" aria-label="Filter bins">
        <div class="wh-list" id="wh-stock"></div>
        <h3>Forklifts</h3><div id="wh-trucks"></div>
      </div>
      <div id="wh-slot-page" hidden>
        <h3>Shorter stock trips</h3>
        <p>Compare one move at a time. Each estimate uses 30 days of outbound visits and the distance from dispatch through the bin to packing.</p>
        <div id="wh-proposals" class="wh-list"></div>
        <p>Only empty, compatible bins with enough capacity qualify. Reserved and ordered stock stays in place.</p>
      </div>
    </aside>
  </div>
  <p class="wh-note">Route review only. Scans stay on this device. No inventory changes, equipment commands or clearance checks.</p>
</div>
<dialog id="wh-dialog">
  <form method="dialog"><button aria-label="Close data panel">Done</button></form>
  <h3>Warehouse data</h3>
  <p id="wh-source"></p>
  <div id="wh-local">
    <label>Open a warehouse snapshot or route review<input type="file" id="wh-file" accept=".json,application/json"></label>
    <button id="wh-sample">Use sample warehouse</button>
  </div>
  <p>Files include the full inventory and orders. Share only with authorized staff. Open a route file on a phone to continue this review.</p>
  <div class="wh-row"><button id="wh-export">Save snapshot</button><button id="wh-route-file" class="wh-accent">Save picker route</button></div>
  <p id="wh-data-error" role="alert"></p>
</dialog>`;

function element(tag,text,cls='') {
  const e=document.createElement(tag);e.className=cls;e.textContent=text;return e;
}
function choice(text,action) {
  const b=element('button',text);b.type='button';b.onclick=action;return b;
}
function save(name,object) {
  const url=URL.createObjectURL(new Blob([JSON.stringify(object)],{type:'application/json'}));
  const link=document.createElement('a');
  link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),5000);
}
const metres=d=>Number(d.toFixed(2)).toLocaleString('en-CA')+' m';
const percent=(n,d)=>Math.round(100*n/d)+'%';
const sum=(list,f)=>list.reduce((a,b)=>a+f(b),0);

export function mountWarehouse(root,{feed=null}={}) {
  root.innerHTML=markup;
  const $=id=>root.querySelector('#wh-'+id);
  const put=(id,value)=>{$(id).textContent=value;};
  const stage=$('stage'), surface=element('div',''), map=element('div','');
  stage.append(surface,map);
  let data,scene,route,current,orderId,selected,origin,renderer,gpu,flat,lookup;
  let scans=[],incidents=[],closures=[],layer='fill',mode='orbit',demo=false,offline=false;
  let travel=0,frame=null,last=0,generation=0,photoTicket=0,failed=false,sourceId;
  const error=message=>{$('error').hidden=!message;put('error',message);};
  function pause(){
    cancelAnimationFrame(frame);frame=null;last=0;put('play','▶ Replay');
  }
  function pose(){
    $('time').value=travel;put('at',route?metres(travel)+' / '+metres(route.distance):'—');
    renderer?.move(routePose(route,scene.nodes,travel),mode==='walk');
  }
  function advance(now){
    if(!route || document.hidden || root.hidden){pause();return;}
    travel=Math.min(route.distance,travel+Math.min(.25,(now-(last||now))/1000)*4.5);
    last=now;pose();
    if(travel>=route.distance)pause();
    else frame=requestAnimationFrame(advance);
  }
  function draw(){
    if(!scene||!renderer)return;
    renderer.update({scene,route,layer,selected,closures,index:current?.index});
    pose();
  }
  function switchView(next){
    if(next==='walk'&&!route)next='orbit';
    mode=next;
    if(next==='plan'||!gpu) {
      if(!flat)flat=floorView(map,inspect);
      renderer=flat;
    } else renderer=gpu;
    surface.hidden=renderer!==gpu;map.hidden=renderer!==flat;
    stage.dataset.renderer=renderer===gpu?'webgl':'plan';
    for(const id of ['orbit','plan','walk'])$(id).setAttribute('aria-pressed',String(id===mode));
    $('walk').disabled=!gpu||!route;$('orbit').disabled=!gpu;
    put('hint',next==='walk'?'Preview along the route · 4.5 m/s':next==='plan'?'North is up · select a bin': 'Drag to orbit · scroll to zoom · select a bin');
    draw();
  }

  function fallback(){
    if(gpu){gpu.destroy();gpu=null;}
    flat?.destroy();flat=null;
    switchView('plan');
    put('hint','Plan view · 3D unavailable on this device');
  }
  async function startView() {
    switchView('plan');
    try {
      const {warehouse3D}=await import('./vendor/warehouse-3d.js');
      surface.hidden=false;
      gpu=warehouse3D(surface,inspect,fallback);

      switchView('orbit');
    } catch {fallback();}
  }
  function show(id){

    for(const tab of ['picks','bins','slot']){
      $(tab+'-page').hidden=tab!==id;$(tab).setAttribute('aria-pressed',String(tab===id));
    }
  }
  function inspect(id){selected=id;show('bins');binDetail();draw();}
  function binDetail(){
    const b=lookup.bins.get(selected)??data.bins[0];
    const title=element('h3',b.id+'  ·  '+percent(b.qty,b.capacity));
    title.style.color=b.qty>b.capacity?'#ff7781':'#abf6ec';
    $('bin-detail').replaceChildren(title,element('strong',b.qty?b.sku+' · '+b.label:'Empty bin'),
      element('div',b.qty+' / '+b.capacity+' units  ·  '+b.reserved+' reserved'),element('div',b.moves+' visits in 30 days  ·  Zone '+b.zone));
  }
  function listBins(onlyOver=false){
    const q=$('search').value.trim().toLowerCase();
    const items=data.bins.filter(b=>(onlyOver!==true||b.qty>b.capacity)&&[b.id,b.sku,b.label,b.locationCode].join(' ').toLowerCase().includes(q));
    $('stock').replaceChildren(...items.map(b=>{
      const button=choice(b.id+'  ·  '+(b.sku||'Empty'),()=>inspect(b.id));
      button.append(element('b',percent(b.qty,b.capacity)));button.style.borderLeft='4px solid '+binColour(b,layer);return button;
    }));
    if(!items.length)put('stock','No matching bins.');
  }
  function colours(){
    const labels=layer==='fill'?['Available','High fill','Full']:layer==='moves'?['<20 visits','20–54 visits','55+ visits']:['No hold','Reserved'];
    const colors=layer==='fill'?['#5898dc','#35b894','#ffb74d']:layer==='moves'?['#93adc8','#5782dc','#ec9941']:['#8096a8','#b78bff'];
    labels.push('Over capacity','Route');colors.push('#fc484f','#00e0cd');
    $('legend').replaceChildren(...labels.map((label,i)=>{
      const span=element('span',label);span.style.setProperty('--key',colors[i]);return span;
    }));
    listBins();
  }
  function showIncidents(){
    const rows=route?reviewIncidents(route,scans,incidents):[];
    put('incident-count',rows.length+' of '+MAX_INCIDENTS+' retained rejected attempts.');
    $('incidents').replaceChildren(...rows.map(row=>element('li',
      (row.kind==='location-mismatch'?'Location mismatch':'Product mismatch')+' · '+row.bin+' · after '+row.afterScan+' accepted codes')));
    $('restart').hidden=!scans.length&&!incidents.length;
  }
  function visits(){
    const {visit:v,index,units,located}=current;
    put('step',v.pack?'FINAL LEG  /  PACKING':'STOP '+(index+1)+' OF '+(route.visits.length-1)+'  /  ZONE '+v.zone);
    put('next',v.pack?'Return to packing':v.bin+'  ·  '+v.label);
    put('sku',v.pack?'All pick codes checked. Confirm the transfer in your inventory system.':v.sku+'  ·  '+units+' of '+v.qty+(v.qty===1?' unit checked':' units checked'));
    put('turns',v.directions.join('  ›  ')||'At the same access point');
    $('scan-form').hidden=!!v.pack;
    put('prompt',located?'Scan one unit of '+v.sku:'Scan location '+v.bin);
    $('demo').hidden=!demo;
    $('scan').value='';
    $('scan').disabled=$('photo').disabled=$('demo').disabled=offline;
    $('stops').replaceChildren(...route.visits.map((row,i)=>{
      const b=choice('',()=>{pause();travel=sum(route.visits.slice(0,i+1),x=>x.distance);selected=row.bin;draw();});
      b.append(element('span',i<index?'✓':i===index?'●':String(i+1)),element('strong',row.pack?'Packing':row.bin),
        element('span',row.pack?'Final leg':row.sku),element('span',metres(row.distance)));
      if(i===index)b.className='next';
      return b;
    }));
    showIncidents();
  }
  function selectOrder(id,ledger=[],history=[]){
    pause();photoTicket++;travel=0;orderId=id;scans=ledger;incidents=history;route=null;current=null;
    let reason='No assigned orders. Browse bins and stock movement.';
    if(id)try{
      const result=plan(data,id,closures);
      reviewIncidents(result,ledger,history);
      current=review(result,ledger);route=result;
      selected=current.visit.bin;travel=sum(route.visits.slice(0,current.index),x=>x.distance);
    }catch(e){reason=e.message;}
    if(id)$('order').value=id;
    $('share').hidden=!feed||!route||closures.length>0;
    put('copy-note','');
    put('dist',route?metres(route.distance):'—');
    const count=route?.visits.filter(x=>!x.pack)??[];
    put('order-info',route?sum(count,v=>v.qty)+' units  ·  '+count.length+' stops  ·  '+new Set(count.map(v=>v.zone)).size+' zones  ·  includes packing':reason);
    put('gain',route?.listed!=null?metres(route.listed-route.distance):'—');
    put('before',route?.listed!=null?'vs '+metres(route.listed)+' in listed order':'No comparison');
    $('guide').hidden=$('restart').hidden=!route;
    $('stops').replaceChildren();put('message','');
    showIncidents();
    $('time').max=route?.distance??1;
    $('play').disabled=$('time').disabled=$('route-file').disabled=!route||offline;
    $('walk').disabled=!route||!gpu;
    if(route)visits();
    else if(mode==='walk')switchView('orbit');
    const used=new Set(route?.edges);
    $('cross').replaceChildren(...data.edges.filter(e=>!e.closed&&!closures.includes(e.id)).sort((a,b)=>
      Number(used.has(b.id))-Number(used.has(a.id))||Number(b.id.includes('·'))-Number(a.id.includes('·'))
    ).map(e=>new Option((used.has(e.id)?'On route · ':'')+e.id,e.id)));
    $('close-link').disabled=!$('cross').options.length;
    $('clear').disabled=!closures.length;
    put('closed','Test closures · '+(closures.join(', ')||'None'));
    const proposals=suggest(data,closures);
    $('proposals').replaceChildren(...proposals.map(p=>{
      const b=choice(p.from+' → '+p.to,()=>inspect(p.from));
      b.append(element('span',p.sku+' · '+p.moves+' visits'),element('b',metres(p.saving)+' less / 30 days'));return b;
    }));
    if(!proposals.length) put('proposals','No compatible move shortens the trip.');
    draw();
  }
  function install(bundle,description,isDemo=false){
    const info=validate(bundle.data);
    const first=!scene;
    data=bundle.data;lookup=info;scene=sceneData(data);closures=bundle.closures??[];
    sourceId=fingerprint(data);demo=isDemo;origin=description;offline=false;
    error('');generation++;photoTicket++;
    put('site',data.site);put('origin',origin);put('source',origin+' · '+data.revision+' · SHA-256 '+sourceId);
    $('order').replaceChildren(...data.orders.map(o=>new Option(o.id,o.id)));
    $('order').disabled=!data.orders.length;
    const over=data.bins.filter(b=>b.qty>b.capacity),used=sum(data.bins,b=>b.qty),capacity=sum(data.bins,b=>b.capacity);
    put('fill',percent(used,capacity));put('total',used+' of '+capacity+' units · '+data.bins.length+' bins');
    put('over',String(over.length));put('problem',over.length?over[0].id+' · '+(over[0].qty-over[0].capacity)+' units over':'Within limits');
    $('alerts').disabled=!over.length;
    $('alerts').onclick=()=>{
      inspect(over[0].id);$('search').value='';
      listBins(true);
    };
    const n=status=>data.equipment.filter(t=>t.status===status).length;
    put('units',data.equipment.length?n('busy')+' busy':'—');
    put('vehicles',data.equipment.length?n('idle')+' idle · '+n('down')+' down'+(n('unknown')?' · '+n('unknown')+' unknown':''):'No telemetry');
    $('trucks').replaceChildren(...data.equipment.map(t=>{
      const row=element('div',t.id+'  ·  '+t.node+'  ·  '+t.status);row.style.color=statusColour[t.status];return row;
    }));
    if(!data.equipment.length)put('trucks','No vehicle observations supplied.');
    $('search').value='';$('body').hidden=false;
    selectOrder(bundle.orderId??data.orders[0]?.id,bundle.scans??[],bundle.incidents??[]);
    binDetail();colours();show(route||data.orders.length?'picks':'bins');
    if(first)startView();
  }
  function submit(code){
    if(!route||offline)return;
    photoTicket++;$('scan').value='';
    let next;
    try{
      next=review(route,[...scans,code]);
    }catch(e){
      let message=e.message;
      try{incidents=recordRejection(route,scans,incidents,code);showIncidents();}
      catch(historyError){message+=' '+historyError.message;}
      put('message',message);$('message').className='bad';
      if(!current.visit.pack)$('scan').focus({preventScroll:true});
      return;
    }
    const advanced=next.index!==current.index;
    current=next;scans.push(code);
    if(advanced){pause();travel=sum(route.visits.slice(0,current.index),v=>v.distance);}
    selected=current.visit.bin;visits();draw();put('message',advanced?'Pick checked.':'Code accepted.');
    $('message').className='ok';
    if(!current.visit.pack)$('scan').focus({preventScroll:true});
  }
  function resetOK(){return !(scans.length||incidents.length)||confirm('This clears the local accepted scan and rejected-attempt history for this route. Export first if needed. Continue?');}
  $('order').onchange=e=>{if(resetOK())selectOrder(e.target.value);else e.target.value=orderId;};
  $('layer').onchange=e=>{layer=e.target.value;colours();draw();};
  $('search').oninput=listBins;
  $('restart').onclick=()=>{if(resetOK())selectOrder(orderId);};
  $('scan-form').onsubmit=e=>{e.preventDefault();submit($('scan').value.trim());};
  $('demo').onclick=()=>submit(current.expected);
  $('photo').onclick=()=>$('photo-file').click();
  $('photo-file').onchange=async e=>{
    const file=e.target.files[0];e.target.value='';if(!file)return;
    const ticket=++photoTicket,url=URL.createObjectURL(file);
    try{
      if(file.size>16000000)throw Error('Choose a photo under 16 MB.');
      const img=new Image();img.src=url;await img.decode();
      let codes=[];
      if(globalThis.BarcodeDetector)try{
        const result=await new BarcodeDetector().detect(img);
        codes=result.map(r=>r.rawValue);
      }catch{/* Retail decoder below. */}
      if(!codes.length)codes=(await detectShelfBarcodes(img)).map(r=>r.sku);
      if(ticket!==photoTicket)return;
      if(new Set(codes).size!==1)throw Error('Keep one readable barcode in view or use your scanner.');
      $('scan').value=codes[0];put('message','Check the code before accepting.');$('message').className='';
    } catch(e){if(ticket===photoTicket)put('message',e.message);}
    finally{URL.revokeObjectURL(url);}
  };
  for(const id of ['picks','bins','slot'])$(id).onclick=()=>{
    show(id);if(id==='picks'){selected=current?.visit.bin;draw();}
    if(id==='bins'){binDetail();$('search').value='';listBins();}
  };
  $('occupancy').onclick=()=>$('bins').click();
  $('fleet').onclick=()=>{$('bins').click();$('trucks').scrollIntoView({block:'nearest'});};
  $('saved').onclick=()=>$('picks').click();
  $('block').onclick=()=>{$('links').hidden=!$('links').hidden;};
  $('close-link').onclick=()=>{if($('cross').value&&resetOK()){closures.push($('cross').value);selectOrder(orderId);show('picks');}};
  $('clear').onclick=()=>{if(resetOK()){closures=[];selectOrder(orderId);show('picks');}};
  for(const id of ['orbit','walk','plan'])$(id).onclick=()=>switchView(id);
  $('time').oninput=e=>{pause();travel=Number(e.target.value);pose();};
  $('reset').onclick=()=>{pause();travel=0;renderer?.reset?.();pose();};
  $('play').onclick=()=>{
    if(frame!==null){pause();return;}
    if(travel>=route.distance)travel=0;
    frame=requestAnimationFrame(advance);put('play','Ⅱ Pause');
  };
  document.addEventListener('visibilitychange',()=>{if(document.hidden)pause();});
  $('mobile').onclick=()=>{
    const compact=root.classList.toggle('wh-compact');
    put('mobile',compact?'Show map':'Picker view');
    if(compact){pause();show('picks');}
  };
  $('copy').onclick=async()=>{
    if(!feed||!route||closures.length||offline)return;
    try{
      const url=new URL(location.href);
      url.search='';
      url.hash='pick='+fingerprint(orderId)+'.'+pickerKey(data,orderId);
      await navigator.clipboard.writeText(url.href);
      put('copy-note','Link copied. Sign in on the scanner to open this route from the start.');
    }catch{put('copy-note','Clipboard unavailable. Open the same transfer on the scanner.');}
  };
  $('data').onclick=()=>{put('data-error','');$('dialog').showModal();};
  $('route-file').onclick=()=>{try{save('BrainSNN-Route.json',packet(data,orderId,closures,scans,incidents));}catch(e){put('data-error',e.message);}};
  $('export').onclick=()=>save('BrainSNN-Warehouse.json',data);
  $('sample').onclick=()=>{if(resetOK()){install({data:sample()},'Example data',true);$('dialog').close();}};
  $('file').onchange=async e=>{
    const file=e.target.files[0];e.target.value='';if(!file||!resetOK())return;
    const ticket=++generation;
    try{
      if(file.size>MAX_BYTES)throw Error('Maximum file size is 2 MiB.');
      const bundle=openFile(await file.text());
      if(ticket!==generation)return;
      install(bundle,'Imported snapshot');$('dialog').close();
    }catch(e){if(ticket===generation)put('data-error','File rejected. '+e.message);}
  };
  if(!feed)install({data:sample()},'Example data',true);
  else {
    $('local').hidden=true;$('data').disabled=true;
    let loading=false;
    const linked=location.hash.startsWith('#pick=')?location.hash:null;
    if(linked){
      root.classList.add('wh-compact');
      put('mobile','Show map');
      $('order').disabled=true;
      $('block').hidden=true;
    }
    const refresh=async()=>{
      if(loading||document.hidden)return;
      loading=true;
      try{
        const fresh=await feed();
        if(document.hidden)return;
        validate(fresh);
        const requested=linked?linkedOrder(fresh,linked):null;
        const changed=sourceId!==fingerprint(fresh);
        if(changed||failed) {
          // A vehicle update should not discard valid scans. Invalidate on
          // changes to the current order, stock at its bins or aisle network.
          const inputs=d=>{
            const order=d.orders.find(o=>o.id===orderId);
            return fingerprint([d.site,d.revision,d.start,d.finish,d.nodes,d.edges,order,
              order?.lines.map(l=>d.bins.find(b=>b.id===l.bin))]);
          };
          const reset=!!data&&inputs(data)!==inputs(fresh);
          const discarded=reset&&(scans.length||incidents.length);
          install({data:fresh,orderId:requested??(fresh.orders.some(o=>o.id===orderId)?orderId:undefined),
            closures:reset?[]:closures,scans:reset?[]:scans,incidents:reset?[]:incidents},'Odoo · read only');
          if(discarded)error('Inventory changed. Previous codes and rejected-attempt history cleared. Review the new route before continuing.');
        }
        if(linked)$('order').disabled=true;
        failed=false;offline=false;$('body').hidden=false;$('data').disabled=false;
        put('origin','Odoo · read '+new Date().toLocaleTimeString());
      }catch{
        pause();offline=true;failed=true;photoTicket++;
        $('body').hidden=true;$('data').disabled=true;$('dialog').close();
        error(linked?'Linked route unavailable or changed. Check access and request a fresh link.':'Odoo could not be refreshed. Picking paused. Check access and the warehouse mapping.');
      }finally{loading=false;}
    };
    refresh();setInterval(refresh,20000);
    document.addEventListener('visibilitychange',()=>{
      if(document.hidden) {
        offline=true;photoTicket++;$('body').hidden=true;$('data').disabled=true;$('dialog').close();
      } else refresh();
    });
  }
  return {pause};
}
