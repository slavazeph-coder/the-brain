// The resource is static. It never includes the building, credentials or a
// network endpoint. Only the host's current tool result populates the view.
const type = 'text/html;profile=mcp-app';
export const cardUri = 'ui://xio-connect/building-v1.html';
export const cardTools = new Set(['get_place_context', 'get_claim_packet', 'request_approval', 'get_approval_status']);
const metadata = { ui: { csp: { connectDomains: [], resourceDomains: [], frameDomains: [] }, prefersBorder: true } };

export function registerPlaceCard(server) {
  server.registerResource('Grace by XIO', cardUri, {
    title: 'Building evidence and review', mimeType: type, _meta: metadata,
  }, async () => ({ contents: [{ uri: cardUri, mimeType: type, text: html, _meta: metadata }] }));
}

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Grace by XIO</title><style>
:root{color-scheme:light dark;font:15px/1.45 system-ui;--ink:#112f36;--paper:#f6faf9;--line:#c2d9d5;--accent:#00675c}
@media(prefers-color-scheme:dark){:root{--ink:#ebfaf9;--paper:#102326;--line:#385256;--accent:#77dfc6}}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);overflow-wrap:anywhere}
main{padding:18px;max-height:420px;overflow:auto}header,small{color:var(--accent);font-weight:650}
header{font-size:12px;letter-spacing:.1em}h2{font-size:22px;line-height:1.18;margin:.55em 0}p{margin:.55em 0}
details{border-top:1px solid var(--line);padding:.7em 0}summary{cursor:pointer;font-weight:650}small{display:block;margin:.4em 0}
</style></head><body>
<main aria-live="polite"><header>GRACE BY XIO</header><div id="body">Waiting for the building record…</div></main>
<script>
const root = document.getElementById('body');
function add(parent, tag, text) {
  const el = document.createElement(tag); el.textContent = text; parent.appendChild(el); return el;
}
function row(title, detail) {
  const d = add(root,'details',''); add(d,'summary',title); add(d,'p',detail);
}
function render(data) {
  root.replaceChildren();
  if (!data || !data.source) { add(root,'p','No record returned. Check the tool response.'); return; }
  add(root,'small',data.source.name + (data.source.demo ? ' · Fictional example' : ' · Private record'));
  if (data.packet) {
    add(root,'h2',data.packet.title);
    add(root,'p',data.open.length + ' items to review. Evidence only. No coverage decision.');
    for (const item of data.open) row(item.text,item.next);
  } else if (data.coverage) {
    const c = data.coverage;
    add(root,'h2','Equipment and missing proof');
    add(root,'p',c.observed + ' observed · ' + c.estimated + ' estimated · ' + c.unknown + ' unknown');
    for (const item of data.gaps) row(item.path + ' · ' + item.status,item.next || item.basis || 'Check on site.');
    for (const a of data.assets) row(a.name,(a.unit ? 'Unit ' + a.unit : 'Shared equipment') + ' · ' + a.id);
    if (data.nextOffset !== null) add(root,'small','More records available from offset ' + data.nextOffset + '.');
  } else {
    add(root,'h2',data.stale ? 'Outdated request' : 'Owner review · ' + data.status);
    add(root,'p','Building version ' + data.version + ' · ' + data.id);
    add(root,'p','Only the site owner can decide in the owner console. Nothing was paid, sent or dispatched.');
  }
}
const send = (method,params,id) => parent.postMessage({jsonrpc:'2.0',method,params,id},'*');
let ready = false;
window.addEventListener('message',e=>{
  if(e.source !== parent || e.data?.jsonrpc !== '2.0') return;
  const m = e.data;
  if (m.id===1 && m.result && !ready) {
    ready = true; send('ui/notifications/initialized',{});
    new ResizeObserver(()=>send('ui/notifications/size-changed',{height:document.querySelector('main').offsetHeight})).observe(document.querySelector('main'));
  }
  if (m.method==='ui/notifications/tool-result') render(m.params?.structuredContent);
  if (m.method==='ui/resource-teardown' && m.id != null) {
    root.replaceChildren(); parent.postMessage({jsonrpc:'2.0',id:m.id,result:{}},'*');
  }
});
send('ui/initialize',{protocolVersion:'2026-01-26',appInfo:{name:'Grace by XIO',version:'1.0.0'},appCapabilities:{}},1);
if (window.openai?.toolOutput) render(window.openai.toolOutput);
</script></body></html>`;
