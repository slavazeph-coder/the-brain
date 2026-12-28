// Optional Node 22+ CLI. Read the prepared PalletYard study only.
// Never invoke this client from the web app or forward viewer output to a model.
import { pathToFileURL } from 'node:url';

const endpoint = 'http://127.0.0.1:5100/mcp';
const documentId = 'doc_palletyard_hzmdb6';
const protocolVersions = ['2025-06-18', '2025-11-25', '2025-03-26'];

function check(condition, note = 'Unexpected response from CONNECT.') {
  if (!condition) throw new Error(note);
}

// Streamable HTTP supports a single JSON response or server-sent events.
// Ignore progress events and never dispatch requests from the endpoint.
async function message(response, id) {
  const type = response.headers.get('content-type')?.split(';')[0].trim();
  check(response.body && (type === 'application/json' || type === 'text/event-stream'));
  let bytes = 0, text = '';
  const decoder = new TextDecoder();
  for await (const chunk of response.body) {
    bytes += chunk.length;
    check(bytes <= 1024 * 1024, 'CONNECT reply too large.');
    text += decoder.decode(chunk, {stream:true});
    if (type !== 'text/event-stream') continue;
    const blocks = text.split(/\r?\n\r?\n/);
    text = blocks.pop();
    for (const block of blocks) {
      const data = block.split(/\r?\n/).filter(s => s.startsWith('data:')).map(s => s.slice(5)).join('\n');
      if (!data.trim()) continue;
      const event = JSON.parse(data);
      if (event.id === id && !event.method) return event;
    }
  }
  check(type === 'application/json');
  return JSON.parse(text + decoder.decode());
}

async function localTools(send) {
  let id = 0;
  const headers = {'Content-Type':'application/json', Accept:'application/json, text/event-stream'};
  async function rpc(method, params) {
    const notify = method === 'notifications/initialized';
    const request = {jsonrpc:'2.0', id:notify ? undefined : ++id, method, params};
    const response = await send(endpoint, {
      method:'POST', redirect:'error', credentials:'omit', headers:{...headers},
      signal:AbortSignal.timeout(10000), body:JSON.stringify(request)
    });
    check(response.ok && !response.redirected, 'Local CONNECT refused the request.');
    if (notify) {
      await response.body?.cancel();
      return;
    }
    const result = await message(response, id);
    check(result?.jsonrpc === '2.0' && result.id === id && !result.error && !result.method && result.result);
    if (method === 'initialize') {
      const session = response.headers.get('mcp-session-id');
      if (session) headers['Mcp-Session-Id'] = session;
      const version = result.result.protocolVersion;
      check(protocolVersions.includes(version), 'Unsupported MCP version.');
      headers['MCP-Protocol-Version'] = version;
    }
    return result.result;
  }
  await rpc('initialize', {protocolVersion:protocolVersions[0], capabilities:{},
    clientInfo:{name:'grace-palletyard-reader',version:'1.0.0'}});
  await rpc('notifications/initialized', {});
  return async command => {
    check(['status','variant.list','variant.diff','experiment.results'].includes(command));
    const status = command === 'status';
    const reply = await rpc('tools/call', status
      ? {name:'web_status',arguments:{}}
      : {name:'web_query',arguments:{command,args:'{}'}});
    check(!reply.isError, 'Enable viewer AI control in the demo tab and check experiment availability.');
    const value = reply.structuredContent ?? JSON.parse(reply.content?.[0]?.text);
    if (status) return value;
    check(value?.command === command && value.ok === true && value.status === 'ok',
      'A read was refused or the viewer returned an unsupported format.');
    return value.value;
  };
}

function demo(status) {
  check(status?.connected === true && status.aiEnabled !== false && status.mode === 'des' &&
    status.project?.documentId === documentId && !status.consentOpen && !status.placements?.pending,
    'Open the prepared PalletYard demo in DES mode and wait until it is ready.');
}

function fleetIds(catalog, diff) {
  const error = 'Expected the unmodified PalletYard fleet variants.';
  const variants = catalog?.variants;
  check(!catalog?.dirty && Array.isArray(variants) && variants.length === 3, error);
  const ids = ['2 AGVs','4 AGVs','No downtime'].map(name => {
    const v = variants.find(v => v?.name === name);
    check(typeof v?.id === 'string' && v.id.length && v.overrideCount === 1, error);
    return v.id;
  });
  check(new Set(ids).size === 3 && Array.isArray(diff?.rows), error);
  const counts = diff.rows.filter(r => r?.component === 'PalletYard' && r.field === 'VehicleCount');
  const [fleet] = counts;
  check(counts.length === 1 && fleet.base === 3 && fleet.values?.[ids[0]] === 2 &&
    fleet.values?.[ids[1]] === 4 && !fleet.missingIn?.length, error);
  return ids;
}

function current(value) {
  return value && !value.stale && !value.outdated && !value.isStale && !value.running && !value.error;
}

function summarize(result, [two, four]) {
  const columns = Array.isArray(result) ? result : result?.columns ?? result?.results;
  const error = 'Run all prepared experiments again and check throughput and 95% intervals.';
  check(current(result) && Array.isArray(columns), error);
  const rows = [[two,'2 AGVs'], [null,'Base'], [four,'4 AGVs']].map(([id, name], i) => {
    const aliases = id === null ? ['Base','base'] : [name,id,'v:' + id];
    const matches = columns.filter(c => aliases.includes(c?.column));
    const [column] = matches;
    check(matches.length === 1 && current(column) && Array.isArray(column.kpis), error);
    const metrics = column.kpis.filter(k => k?.id === 'throughput');
    check(metrics.length === 1 && current(metrics[0]), error);
    const {mean, ci, n} = metrics[0];
    check(Number.isFinite(mean) && mean >= 0 && mean < 1e6 && Number.isFinite(ci) && ci >= 0 && ci < 1e6 &&
      Number.isFinite(mean + ci) && Number.isInteger(n) && n >= 2 && n <= 999, error);
    return {size:i+2, mean, ci95:ci, n};
  });
  return {schema:'grace.realvirtual.palletyard.v1', source:'realvirtual', documentId, mode:'des', rows};
}

export async function readPalletYard(args, send = fetch) {
  check(args.length === 1 && args[0] === '--read-pallet-yard',
    'Usage: node realvirtual.mjs --read-pallet-yard > yard.json');
  if (send === fetch) check(process.env.NODE_USE_ENV_PROXY !== '1' && ![...process.execArgv,process.env.NODE_OPTIONS ?? '']
    .some(flag => flag.includes('--use-env-proxy')), 'Disable environment proxy mode for this loopback reader.');
  const query = await localTools(send);
  demo(await query('status'));
  const ids = fleetIds(await query('variant.list'), await query('variant.diff'));
  const snapshot = summarize(await query('experiment.results'), ids);
  demo(await query('status'));
  return snapshot;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    console.log(JSON.stringify(await readPalletYard(process.argv.slice(2)), null, 2));
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Invalid CONNECT reply.' : error.message);
    process.exitCode = 1;
  }
}
