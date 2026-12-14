// Reuse World Projects v1. A route snapshot is a source, never an as-is
// revision, approval, field trial or command. No key is part of the project.
import {portable,restoreProject,current,createProject} from './project.mjs'
import {importProject,PROJECT_IMPORT_BYTES} from './project-import.mjs'

const mime='application/vnd.brainsnn.route-project+json'
const limit=524288
const expect=(ok,message)=>{if(!ok)throw Error(message)}
const id=value=>{
  expect(typeof value==='string'&&/^[a-z][a-z0-9_-]{7,63}$/.test(value),'Invalid World record ID.')
  return value
}
const path=p=>'/projects/'+id(p.id)
const online=origin=>/^https:\/\/(?:www\.)?brainsnn\.com$|^https?:\/\/(?:localhost|127\.0\.0\.1)(?::[0-9]+)?$/.test(origin)
async function hash(bytes){
  const raw=await crypto.subtle.digest('SHA-256',bytes)
  return Array.from(new Uint8Array(raw),v=>v.toString(16).padStart(2,'0')).join('')
}
function encoded(bytes){
  let text=''
  for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192))
  return btoa(text)
}
export async function snapshot(p){
  const copy=await portable(p)
  copy.photo=null
  const bytes=new TextEncoder().encode(JSON.stringify(copy))
  expect(bytes.length<=limit,'This route exceeds 512 KiB. Export a project file instead.')
  return {name:'Route R'+current(copy).n+' · '+copy.title+'.json',media_type:mime,
    data_base64:encoded(bytes),sha256:await hash(bytes)}
}

// Only explicit Connect instantiates this client. All requests stay on this
// origin, including in the presence of redirects or stale server links.
export function worldClient(token,send=globalThis.fetch,origin=globalThis.location?.origin){
  expect(online(origin),'Open Saved projects on BrainSNN.com.')
  expect(/^bsk_[A-Za-z0-9_-]{43}$/.test(token),'Enter a World Projects API key.')
  const controller=new AbortController()
  async function request(endpoint,body,key){
    expect(token,'Reconnect to Saved projects.')
    const headers={Authorization:'Bearer '+token,Accept:'application/json'}
    if(body){
      headers['Content-Type']='application/json'
      headers['Idempotency-Key']=key
    }
    const response=await send('/api/world/v1'+endpoint,{
      method:body?'POST':'GET',headers,body:body&&JSON.stringify(body),
      credentials:'omit',mode:'same-origin',redirect:'error',cache:'no-store',
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(45000)])
    })
    if(response.status===409)throw Error('The project changed. Refresh it and review the latest version before saving.')
    if(response.status===401)throw Error('Key expired or unavailable. Disconnect and reconnect with a valid key.')
    if(response.status===403)throw Error('This key lacks permission for this action.')
    if(response.status===429)throw Error('The account has reached its request or storage limit.')
    expect(response.ok&&response.headers.get('Content-Type')?.includes('application/json'),'Saved projects unavailable. Check your connection and refresh the project list.')
    expect(Number(response.headers.get('Content-Length'))<=PROJECT_IMPORT_BYTES,'The project exceeds the import limit.')
    const raw=await response.arrayBuffer()
    expect(raw.byteLength<=PROJECT_IMPORT_BYTES,'The project exceeds the import limit.')
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw))
  }
  return {
    close(){token='';controller.abort()},
    me:()=>request('/me'),
    list:async()=>(await request('/projects')).projects,
    get:async p=>{
      const {project}=await request(path(p))
      expect(project?.id===p.id&&Number.isSafeInteger(project.version)&&project.version>0,'Check the selected project.')
      return project
    },
    create:async(title,key)=>(await request('/projects',{title},key)).project,
    save:async(p,source,key)=>{
      const result=await request(path(p)+'/sources',{...source,expected_version:p.version},key)
      expect(result.project?.id===p.id&&result.resource?.sha256===source.sha256,'Check the remote copy before saving again.')
      return result.project
    },
    reopen:async(p,row)=>{
      expect(row.media_type===mime&&row.storage_kind==='inline'&&row.bytes>0&&row.bytes<=limit,'Select a route snapshot.')
      const {source,data_base64:s}=await request(path(p)+'/sources/'+id(row.id))
      expect(source?.id===row.id&&typeof s==='string'&&s.length===4*Math.ceil(row.bytes/3),'Incomplete route snapshot.')
      const bytes=Uint8Array.from(atob(s),c=>c.charCodeAt(0))
      expect(bytes.length===row.bytes&&await hash(bytes)===row.sha256,'The saved route failed its SHA-256 check.')
      const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
      expect(data.motionAuthorized===false,'Only simulation snapshots can be opened here.')
      const restored=restoreProject(data)
      if(data.source?.needsGoal)restored.source.needsGoal=true
      return restored
    },
    map:async p=>{
      const data=await request(path(p)+'/export')
      expect(data.project?.id===p.id&&data.project.version===p.version,'Refresh the selected project before opening this map.')
      const {board,source}=await importProject(data)
      return createProject(board,{build:true,title:source.title,source,note:'Imported World revision '+source.revision})
    }
  }
}

export function cloudProjects({panel,btn,esc,getProject,mount,review}){
  let api,me
  function disconnect(){api?.close();api=me=null}
  const button=(key,title,cl='secondary')=>'<button type="button" class="'+cl+'" data-remote="'+key+'">'+esc(title)+'</button>'
  function page(title,html,actions={}){
    panel(title,'<div id="worldRemote">'+html+'<p role="status"></p></div><div class="actions">'+
      btn('projects','Projects')+(api?button('disconnect','Disconnect','link'):'')+'</div>',
      me?esc(me.tenant.name)+' · '+esc(me.actor.name):'BrainSNN World')
    const root=document.getElementById('worldRemote'),dialog=root.closest('dialog'),status=root.querySelector('[role=status]')
    const active=()=>root.isConnected&&dialog.open
    let busy=false
    async function run(fn){
      if(busy||!fn||!active())return
      busy=true
      status.textContent='Connecting…'
      root.setAttribute('aria-busy','true')
      try{await fn(active,root)}
      catch(e){if(active())status.textContent=e.message+' Check Saved projects if a save was interrupted.'}
      finally{busy=false;root.removeAttribute('aria-busy')}
    }
    for(const b of root.querySelectorAll('[data-remote]'))b.onclick=()=>run(actions[b.dataset.remote])
    const out=dialog.querySelector('[data-remote="disconnect"]')
    if(out)out.onclick=()=>{disconnect();open()}
    const form=root.querySelector('form')
    if(form)form.onsubmit=e=>{e.preventDefault();e.stopPropagation();run(actions.submit)}
    return run
  }
  function open(){
    if(!online(location.origin))return page('Saved projects','<p>Connect to your team on <a href="https://www.brainsnn.com/world/play/index.html" rel="noopener">BrainSNN.com</a>. Use Export project to take this route with you.</p>')
    if(api&&me)return list()
    page('Saved projects','<p>Use your World Projects key to open a team map or save a simulation. The key stays in memory until you disconnect or leave this page.</p>'+
      '<form autocomplete="off"><label>Project API key<input type="password" maxlength="47" required autocomplete="off" placeholder="bsk_…"></label><button class="primary">Connect</button></form>',{
      submit:async(active,root)=>{
        const field=root.querySelector('input'),client=worldClient(field.value.trim())
        field.value=''
        try{
          const account=await client.me()
          expect(account.scopes.includes('project:read'),'Use a key with project read access.')
          if(!active()){client.close();return}
          api=client;me=account;list()
        }catch(e){client.close();throw e}
      }
    })
  }
  const editor=()=>me.scopes.includes('project:write')
  function list(){
    page('Saved projects',button('refresh','Refresh'),{refresh:list})(async active=>{
      const rows=await api.list()
      if(!active())return
      const actions={refresh:list,newProject:()=>create()}
      const entries=rows.map((p,i)=>{
        actions[i]=()=>load(p)
        return button(i,p.title+' · v'+p.version,'entry')
      }).join('')
      page('Saved projects','<p>Open a team project to choose a map or route snapshot.</p><div class="actions">'+
        (editor()?button('newProject','New team project','primary'):'Read-only access')+button('refresh','Refresh','link')+'</div>'+
        '<div class="entries">'+(entries||'<p>No team projects yet.</p>')+'</div>',actions)
    })
  }
  function create(){
    const title=getProject().title,key=crypto.randomUUID()
    page('Create team project','<p>Create an empty project named <b>'+esc(title)+'</b> in '+esc(me.tenant.name)+'. Choose what to save next.</p>'+
      '<div class="actions">'+button('create','Create','primary')+button('back','Back')+'</div>',
      {back:list,create:async active=>{const p=await api.create(title,key);if(active())detail(p)}})
  }
  function load(p){
    page('Open team project',button('back','Back'),{back:list})(async active=>{
      const project=await api.get(p)
      if(active())detail(project)
    })
  }
  function detail(p,saved=false){
    const actions={back:list,refresh:()=>load(p),save:()=>confirm(p)}
    function reopen(get){return async active=>{const copy=await get();if(active()){mount(copy);review()}}}
    actions.map=reopen(()=>api.map(p))
    const snapshots=p.sources.filter(s=>s.media_type===mime&&s.storage_kind==='inline').reverse().map((s,i)=>{
      actions[i]=reopen(()=>api.reopen(p,s))
      return button(i,s.name+' · '+new Date(s.created_at).toLocaleString(),'entry')
    }).join('')
    page(p.title,'<p>'+(saved?'Snapshot saved. ':'')+'Version '+p.version+' · '+esc(p.id)+'</p>'+
      '<div class="actions">'+(editor()?button('save','Save this route','primary'):'')+button('refresh','Refresh')+button('back','All projects','link')+'</div>'+
      (p.current_as_is_revision_id?'<p>Open the current as-is map from a full project export. This download is logged.</p>'+button('map','Open team map'):'')+
      '<h3>Route snapshots</h3><p>Open a local copy for simulation. Previous checks become history. Confirm the goal and retest before use.</p><div class="entries">'+
      (snapshots||'<p>No route snapshots yet.</p>')+'</div>',actions)
  }
  function confirm(p){
    const route=structuredClone(getProject()),key=crypto.randomUUID()
    page('Save route snapshot','<p>Append <b>'+esc(route.title)+' · R'+current(route).n+'</b> to <b>'+esc(p.title)+' · v'+p.version+
      '</b> in '+esc(me.tenant.name)+'.</p><p>Team members with project access can read the layout, revision history, test results, source references and draft tasks. Floor photos stay on this device. The as-is map stays unchanged.</p>'+
      '<div class="actions">'+button('save','Save to team','primary')+button('cancel','Cancel')+button('refresh','Refresh project','link')+'</div>',{
      cancel:()=>detail(p),refresh:()=>load(p),
      save:async active=>{
        const source=await snapshot(route)
        if(!active())return
        const result=await api.save(p,source,key)
        if(active())detail(result,true)
      }
    })
  }
  window.addEventListener('pagehide',()=>{
    disconnect()
    const root=document.getElementById('worldRemote')
    if(root){
      const dialog=root.closest('dialog')
      dialog.close()
      dialog.replaceChildren()
    }
  })
  return {open,disconnect}
}
