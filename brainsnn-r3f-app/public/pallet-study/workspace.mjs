import {verify} from './record.mjs';

// The browser holds a private view of one account/site at a time. A BrainSNN
// grant never goes in a URL, exported study, cookie, or persistent storage.
let active=null,epoch=0;
const xio=()=>document.documentElement.dataset.product==='xio';
const endpoint=()=>xio()?'/api/pallet-study':'https://www.xioai.co/api/pallet-study';
const notify=name=>window.dispatchEvent(new Event(name));
const el=id=>document.getElementById(id);
export const shared=()=>Boolean(active);
export const recognitionAccess=()=>({connected:shared(),managed:Boolean(active?.managed),epoch});
const changed=()=>{epoch++;notify('pallet-workspace');};
function drop(){
  active=null;
  changed();
}
async function request(body,session=active,apiKey='',signal){
  const headers={'Content-Type':'application/json'};
  if(session)headers['X-Pallet-Site']=session.id;
  if(session?.token)headers.Authorization='Bearer '+session.token;
  if(apiKey)headers['X-Pallet-Key']=apiKey;
  const controller=new AbortController();
  const stop=()=>controller.abort();
  const timer=setTimeout(stop,body.op==='recognize'?110000:15000);
  if(signal?.aborted)stop();
  signal?.addEventListener('abort',stop,{once:true});
  let data,response;
  try {
    response=await fetch(endpoint(),{
      method:'POST',headers,body:JSON.stringify(body),redirect:'error',cache:'no-store',
      credentials:xio()?'same-origin':'omit',referrerPolicy:'no-referrer',signal:controller.signal
    });
    data=await response.json();
  } catch {
    throw new Error(signal?.aborted?'Request cancelled.':'Could not reach XIO Connect. Check the connection and retry.');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',stop);
  }
  if(session && session!==active)throw new Error('Workspace changed. Please try again.');
  if(!response.ok){
    if(session && response.status===401)drop();
    throw new Error(typeof data?.error==='string'?data.error:'Workspace unavailable.');
  }
  return data;
}
function accept(data,session){
  if(!session || session!==active || data.id!==session.id || data.site!==session.site ||
      !Number.isSafeInteger(data.revision) || data.revision<0 ||
      typeof data.managed!=='boolean')throw new Error('Invalid workspace response.');
  if(data.revision<session.revision)return false;
  const updated=session.revision!==data.revision;
  if(updated){
    if(!Array.isArray(data.runs)||data.runs.length>500)throw new Error('Invalid timing history.');
    session.runs=data.runs.map(verify);
    session.revision=data.revision;
  }
  if(session.managed!==data.managed){
    session.managed=data.managed;
    changed();
  }
  return updated;
}
async function sync(session){
  const next=await request({op:'refresh',revision:session.revision},session);
  const updated=accept(next,session);
  return {runs:session.runs,updated};
}
export async function readShared(){
  if(!active)throw new Error('Connect a workspace.');
  const {updated,runs}=await sync(active);
  if(updated)notify('pallet-snapshot');
  return runs;
}
export async function writeShared(op,values){
  const session=active;
  if(!session)throw new Error('Workspace disconnected.');
  try {
    const next=await request({op,revision:session.revision,...values},session);
    accept(next,session);
  } catch(e){
    if(session===active)notify('pallet-snapshot');
    throw e;
  }
}
export async function recognizePallet(input,key,signal){
  if(!active || input?.consent!==true)throw new Error('Connect a workspace and confirm frame sharing.');
  return request({op:'recognize',input},active,key,signal);
}

export function mountWorkspace(readLocal){
  const status=el('workspace-status');
  const note=message=>{status.textContent=message;};
  const pairing=el('pair-code');
  const connect=el('connect-site');
  let timer,expiry,checking=false;
  function clearCode(){
    clearTimeout(timer);
    pairing.value='';
    el('issued').hidden=true;
  }
  function render(){
    clearCode();
    clearTimeout(expiry);
    el('site-login').hidden=shared()||!xio();
    el('site-pair').hidden=shared()||xio();
    el('workspace-controls').hidden=!shared();
    el('owner-tools').hidden=!xio();
    el('workspace-name').textContent=active?'Shared · '+active.site:'This browser';
    el('workspace-summary').textContent=active?'Manage learning':'Connect learning';
    el('share-info').textContent=active?
      'New approvals update this site across connected browsers. Local history stays separate. Only share earlier runs from this site.':
      'Use one XIO Connect account and a separate site code for each warehouse. Local approvals stay here unless you share them.';
    if(active?.expiresAt){
      const remaining=Date.parse(active.expiresAt)-Date.now();
      expiry=setTimeout(()=>{drop();note('Link expired. Get a new code in XIO Connect.');},Math.max(0,remaining));
    }
    note(active?'Connected until this tab reloads'+(active.token?' or the eight-hour link expires.':'.'):'');
  }
  async function task(button,action){
    button.disabled=true;
    try{await action();}
    catch(e){note(e.message);}
    finally{button.disabled=false;}
  }
  async function join(){
    if(active)return;
    const site=el('site-code').value.trim().toLowerCase();
    const code=el('link-code').value.trim();
    el('link-code').value='';
    const data=await request(xio()?{op:'connect',site}:{op:'redeem',code},null);
    if(!data.id||!data.site||(!xio()&&!data.token))throw new Error('Could not verify the site.');
    active={id:data.id,site:data.site,token:data.token,expiresAt:data.expiresAt,revision:-1,managed:data.managed};
    try{accept(data,active);}catch(e){active=null;throw e;}
    changed();
  }
  connect.onclick=()=>task(connect,join);
  el('link-site').onclick=e=>task(e.currentTarget,join);
  el('issue-code').onclick=e=>task(e.currentTarget,async()=>{
    const result=await request({op:'issue'});
    clearCode();
    pairing.value=result.code;
    el('issued').hidden=false;
    timer=setTimeout(clearCode,Math.max(0,Date.parse(result.expiresAt)-Date.now()));
    pairing.select();
    note('Paste this code into BrainSNN within five minutes. It works once.');
  });
  el('copy-code').onclick=e=>task(e.currentTarget,async()=>{
    pairing.select();
    if(!navigator.clipboard)throw new Error('Select the code and copy it manually.');
    await navigator.clipboard.writeText(pairing.value);
    note('Code copied. Paste it in BrainSNN.');
  });
  el('unlink-site').onclick=e=>task(e.currentTarget,async()=>{
    if(!confirm('Disconnect every BrainSNN link and pending code for this site?'))return;
    await request({op:'unlink'});
    clearCode();
    note('BrainSNN links revoked. Approved history kept.');
  });
  el('leave-site').onclick=e=>task(e.currentTarget,async()=>{
    const session=active;
    try{if(session?.token)await request({op:'disconnect'},session);}
    finally{if(session===active)drop();}
  });
  el('share-local').onclick=e=>task(e.currentTarget,async()=>{
    const session=active;
    const runs=await readLocal();
    if(!session || active!==session)return;
    if(!runs.length)return note('No approved local runs here.');
    if(!confirm('Share all '+runs.length+' locally approved timings and clip fingerprints with '+session.site+
      '? Confirm every run is real, normal speed and belongs to this site. Local copies will remain on this device.'))return;
    await writeShared('approve',{confirmed:true,runs});
    notify('pallet-snapshot');
    note('Local approvals shared. Existing recordings were counted once.');
  });
  async function poll(force=false){
    if(!active||checking||document.hidden)return;
    checking=true;
    const session=active;
    try{
      const {updated}=await sync(session);
      if(updated||force||session.stale){
        session.stale=false;
        notify('pallet-snapshot');
        note('History refreshed · revision '+session.revision+'.');
      }
    }catch(e){
      if(session===active){
        session.stale=true;
        notify('pallet-offline');
      }
      note(e.message);
    }finally{checking=false;}
  }
  el('sync-site').onclick=()=>poll(true);
  window.addEventListener('pallet-workspace',render);
  window.addEventListener('pageshow',()=>poll());
  window.addEventListener('pagehide',()=>{
    if(active?.token){
      // Reclaim the linked slot when the page unloads. Expiry still applies if
      // the browser drops the request or the network is unavailable.
      fetch(endpoint(),{method:'POST',headers:{'Content-Type':'application/json','X-Pallet-Site':active.id,
        Authorization:'Bearer '+active.token},body:JSON.stringify({op:'disconnect'}),
        credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',keepalive:true}).catch(()=>{});
    }
    if(active)drop();
  });
  document.addEventListener('visibilitychange',()=>{if(document.hidden)clearCode();else poll();});
  setInterval(()=>poll(),15000);
  render();
}
