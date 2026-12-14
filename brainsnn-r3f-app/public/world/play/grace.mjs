// Only send the fields the player is reviewing. No map, credentials, mission,
// account identity or draft text goes in a URL or in the initial handshake.
const grace='https://www.xioai.co'
const protocol='brainsnn.grace.v1'
const fallback='Check Grace for a draft. If none appeared, sign in and retry or use Add manual draft.'
let cancelPending

export function canOpenGrace(host=globalThis.window) {
  return ['https://www.brainsnn.com','https://brainsnn.com'].includes(host?.location?.origin)
    && typeof host.open==='function' && typeof host.crypto?.randomUUID==='function'
    && typeof host.MessageChannel==='function'
}

function visibleDraft(value) {
  const valid=(v,n)=>typeof v==='string' && v.trim() && v.length<=n
  const optional=v=>v==null || (typeof v==='string' && v.length<=250)
  if(!valid(value?.task,500)||!valid(value?.sourceQuote,4000)||!optional(value.owner)||!optional(value.due))return null
  return {task:value.task,sourceQuote:value.sourceQuote,owner:value.owner||null,due:value.due||null,location:null}
}

// Invoke directly from a click. The receiver offers a private channel only
// after its own authenticated workspace loads. Never retry the actual payload.
export function openGraceDraft(value,report,host=globalThis.window) {
  cancelPending?.()
  const draft=visibleDraft(value)
  if(!draft){report('Check the task, source, owner and due fields before review.');return}
  if(!canOpenGrace(host)){report('Open Grace and use Add manual draft.');return}
  const id=host.crypto.randomUUID()
  let popup,port,ping,expiry,finished=false
  function finish(message) {
    if(finished)return
    finished=true
    host.removeEventListener('message',receive)
    host.removeEventListener('pagehide',cancel)
    host.clearInterval(ping)
    host.clearTimeout(expiry)
    port?.close()
    cancelPending=undefined
    if(message)report(message)
  }
  function cancel(){finish()}
  function receive(event) {
    if(finished || port || event.origin!==grace || event.source!==popup ||
       event.data?.type!==protocol+'.ready' || event.data.id!==id || event.ports?.length!==1)return
    port=event.ports[0]
    host.clearInterval(ping)
    host.clearTimeout(expiry)
    expiry=host.setTimeout(()=>finish(fallback),10000)
    port.onmessage=({data})=>{
      if(data?.type===protocol+'.staged' && data.id===id)
        finish('Draft ready in Grace. Review and approve it there to save.')
    }
    try { port.postMessage({type:protocol+'.draft',id,draft}) }
    catch { finish(fallback) }
  }
  function hello(){
    if(port || finished)return
    try {
      if(popup.closed)return finish(fallback)
      popup.postMessage({type:protocol+'.hello',id},grace)
    } catch { finish(fallback) }
  }
  try { popup=host.open(grace+'/grace','_blank') }
  catch { popup=null }
  if(!popup){report('Allow pop-ups or open Grace and use Add manual draft.');return}
  cancelPending=cancel
  host.addEventListener('message',receive)
  host.addEventListener('pagehide',cancel)
  report('Waiting for signed-in Grace. Keep this tab open. Manual entry remains available.')
  expiry=host.setTimeout(()=>finish(fallback),120000)
  ping=host.setInterval(hello,900)
  // First probe follows navigation. Targeting an about:blank document
  // immediately would only produce an origin mismatch.
  return cancel
}
