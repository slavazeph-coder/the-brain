import test from 'node:test';
import assert from 'node:assert/strict';
import { readPalletYard } from './realvirtual.mjs';

const optIn = ['--read-pallet-yard'];
function fixture() {
  const status = {connected:true,mode:'des',project:{documentId:'doc_palletyard_hzmdb6'}};
  return {
    status, finalStatus:structuredClone(status),
    'variant.list':{variants:['2 AGVs','4 AGVs','No downtime'].map((name, i) =>
      ({name,id:'id' + i,overrideCount:1}))},
    'variant.diff':{rows:[{component:'PalletYard',field:'VehicleCount',base:3,values:{id0:2,id1:4}}]},
    'experiment.results':{columns:['base','v:id0','v:id1','v:id2'].map((column,i) =>
      ({column,kpis:[{id:'throughput',mean:31+i,ci:1.5,n:5}],private:'ignored'}))}
  };
}

function transport(data, calls = [], sse = false) {
  return async (url, {method, redirect, body, headers}) => {
    assert.equal(url,'http://127.0.0.1:5100/mcp');
    assert.equal(method,'POST');
    assert.equal(redirect,'error');
    const rpc = JSON.parse(body);
    const reply = result => {
      const msg = JSON.stringify({jsonrpc:'2.0',id:rpc.id,result});
      if (sse) return new Response(': timer\r\n\r\ndata: {"method":"note"}\n\ndata: ' + msg + '\r\n\r\n',
        {headers:{'content-type':'text/event-stream','mcp-session-id':'test'}});
      return Response.json(JSON.parse(msg),{headers:{'mcp-session-id':'test'}});
    };
    if (rpc.method === 'initialize') return reply({protocolVersion:'2025-06-18'});
    assert.equal(headers['Mcp-Session-Id'],'test');
    assert.equal(headers['MCP-Protocol-Version'],'2025-06-18');
    if (rpc.method === 'notifications/initialized') return new Response(null,{status:202});
    assert.equal(rpc.method,'tools/call');
    const {name,arguments:args} = rpc.params;
    const status = name === 'web_status';
    if (!status) {
      assert.equal(name,'web_query');
      assert.equal(args.args,'{}');
    }
    const key = status ? (calls.length ? 'finalStatus':'status') : args.command;
    calls.push(key);
    const result = status ? data[key] : {command:key,status:'ok',ok:true,value:data[key]};
    return reply({content:[{type:'text',text:JSON.stringify(result)}]});
  };
}

test('requires explicit opt-in and refuses URL overrides without a request', async () => {
  let sent = false;
  for (const args of [[],['--run'],[...optIn,'https://example.org']])
    await assert.rejects(readPalletYard(args, () => { sent = true; }), /Usage/);
  assert.equal(sent,false);
});

test('read-only snapshot uses the verified fleet sizes and discards extraneous data', async () => {
  for (const sse of [false,true]) {
    const calls = [];
    const receipt = await readPalletYard(optIn,transport(fixture(),calls,sse));
    assert.deepEqual(calls,['status','variant.list','variant.diff','experiment.results','finalStatus']);
    assert.deepEqual(receipt,{schema:'grace.realvirtual.palletyard.v1',source:'realvirtual',
      documentId:'doc_palletyard_hzmdb6',mode:'des',rows:[
        {size:2,mean:32,ci95:1.5,n:5},{size:3,mean:31,ci95:1.5,n:5},{size:4,mean:33,ci95:1.5,n:5}
      ]});
  }
});

test('rejects wrong workspace, altered variants, stale, incomplete or ambiguous results', async () => {
  for (const edit of [
    d => d.status.mode = 'hmi', d => d.status.aiEnabled = false,
    d => d.finalStatus.project.documentId = 'other',
    d => d['variant.list'].variants.pop(), d => d['variant.diff'].rows[0].base = 4,
    d => d['variant.diff'].rows[0].values.id0 = 1,
    d => d['experiment.results'].stale = true,
    d => d['experiment.results'].columns[1].kpis[0].n = 1,
    d => d['experiment.results'].columns[2].kpis[0].ci = null,
    d => d['experiment.results'].columns[1].kpis[0].mean = -1,
    d => d['experiment.results'].columns.push(d['experiment.results'].columns[0])
  ]) {
    const data = fixture();
    edit(data);
    await assert.rejects(readPalletYard(optIn, transport(data)), /PalletYard|experiments/);
  }
});

test('refuses redirects and malformed responses', async () => {
  await assert.rejects(readPalletYard(optIn, async () => Response.redirect('https://example.org/')), /refused/);
  await assert.rejects(readPalletYard(optIn, async () => Response.json({id:22})), /Unexpected/);
});
