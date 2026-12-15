import test from 'node:test';
import assert from 'node:assert/strict';
import {createGraceProviders, GRACE_MODEL_CATALOG, GraceProviderError} from '../../brainsnn-r3f-app/src/server/graceProviders.js';

const keys = {GEMINI_API_KEY:'gemini-server-secret', ANTHROPIC_API_KEY:'anthropic-server-secret', OPENAI_API_KEY:'openai-server-secret'};
const schema = {type:'object', properties:{
  outcome:{type:'string', enum:['resolved', 'retry', 'human_required']},
  confidence:{type:'number', minimum:0, maximum:1},
  reason:{type:'string', minLength:1, maxLength:64},
  action:{type:['string', 'null']},
}, required:['outcome', 'confidence', 'reason', 'action'], additionalProperties:false};
const decision = {outcome:'resolved', confidence:0.9, reason:'Evidence supports the safe task.', action:null};
const args = provider => ({provider, system:'Use the evidence to propose a bounded decision.',
  input:{task:'Inspect the simulated work.', evidence:['simulation completed']}, schema, maxOutputTokens:512});

function fixture(provider, value = decision) {
  const text = JSON.stringify(value);
  if (provider === 'gemini') return {responseId:'gemini_response_1', modelVersion:'gemini-4-neon',
    candidates:[{finishReason:'STOP', content:{role:'model', parts:[{text:'Hidden thought', thought:true}, {text}]}}],
    usageMetadata:{promptTokenCount:100, cachedContentTokenCount:20, candidatesTokenCount:10, thoughtsTokenCount:5, totalTokenCount:115}};
  if (provider === 'anthropic') return {id:'msg_anthropic_1', model:'claude-fable-5-2', type:'message', role:'assistant', stop_reason:'end_turn',
    content:[{type:'thinking', thinking:'Hidden thought', signature:'signed'}, {type:'text', text}],
    usage:{input_tokens:100, output_tokens:25, cache_creation_input_tokens:0, cache_read_input_tokens:0}};
  return {id:'resp_openai_1', model:'gpt-6.3-astra', status:'completed', error:null, incomplete_details:null,
    output:[{type:'reasoning', summary:[]}, {type:'message', status:'completed', role:'assistant', content:[{type:'output_text', text}]}],
    usage:{input_tokens:200, input_tokens_details:{cached_tokens:20, cache_write_tokens:0},
      output_tokens:50, output_tokens_details:{reasoning_tokens:40}, total_tokens:250}};
}

function jsonResponse(data, options = {}) {
  return new Response(JSON.stringify(data), {status:200, headers:{'Content-Type':'application/json'}, ...options});
}

function mocked(provider, options = {}) {
  const requests = [];
  const adapter = createGraceProviders({env:keys, now:() => Date.parse('2026-12-15T12:00:00Z'),
    fetchImpl:async (url, init) => { requests.push({url, init}); return jsonResponse(fixture(provider)); }, ...options});
  return {adapter, requests};
}

function safeError(error, code, {sent = true, uncertain = true} = {}) {
  assert.ok(error instanceof GraceProviderError);
  assert.equal(error.code, code);
  assert.equal(error.requestSent, sent);
  assert.equal(error.costUncertain, uncertain);
  assert.equal(error.reservationMicrousd > 0, sent);
  for (const key of Object.values(keys)) assert.equal(JSON.stringify(error).includes(key) || error.message.includes(key), false);
  return true;
}

test('catalog uses reviewed provider IDs and never equates credentials with live availability', () => {
  const {adapter} = mocked('gemini');
  assert.deepEqual(GRACE_MODEL_CATALOG.map(entry => entry.model), ['gemini-4-neon', 'claude-fable-5-2', 'gpt-6.3-astra']);
  assert.deepEqual(GRACE_MODEL_CATALOG.map(entry => [entry.priceMicrousdPerInputToken, entry.priceMicrousdPerOutputToken]), [[3, 15], [8, 40], [8, 40]]);
  const catalog = adapter.catalog();
  assert.equal(catalog.length, 3);
  for (const entry of catalog) {
    assert.equal(entry.configured, true);
    assert.equal(entry.priceConfigured, true);
    assert.equal(entry.availability, 'unverified');
    assert.equal(entry.reviewed_at, '2026-12-15');
    assert.equal(entry.configurationCheckedAt, '2026-12-15T12:00:00.000Z');
    assert.ok(entry.retentionDisclosure.length > 40);
  }
  assert.match(catalog.find(entry => entry.provider === 'anthropic').retentionDisclosure, /30-day retention/);
  for (const key of Object.values(keys)) assert.equal(JSON.stringify(catalog).includes(key), false);
  catalog[0].sourceUrls.push('https://untrusted.test');
  catalog[0].model = 'changed';
  assert.equal(adapter.catalog()[0].sourceUrls.length, 2);
  assert.equal(adapter.catalog()[0].model, 'gemini-4-neon');
  assert.throws(() => { GRACE_MODEL_CATALOG[0].model = 'changed'; }, TypeError);
});

for (const provider of ['gemini', 'anthropic', 'openai']) {
  test(`${provider} emits the native JSON request and accounts for hidden thinking`, async () => {
    const {adapter, requests} = mocked(provider);
    const result = await adapter.generate(args(provider));
    assert.deepEqual(result.decision, decision);
    assert.equal(result.provider, provider);
    assert.equal(result.priceVersion, '2026-12-15-standard-v1');
    assert.equal(requests.length, 1);
    const {url, init} = requests[0], body = JSON.parse(init.body);
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal instanceof AbortSignal);
    for (const secret of Object.values(keys)) assert.equal(url.includes(secret) || init.body.includes(secret), false);
    let grammar;
    if (provider === 'gemini') {
      assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent');
      assert.deepEqual(init.headers, {'Content-Type':'application/json', 'x-goog-api-key':keys.GEMINI_API_KEY});
      assert.equal(body.systemInstruction.parts[0].text, args(provider).system);
      assert.equal(body.contents[0].role, 'user');
      assert.equal(body.contents[0].parts[0].text, JSON.stringify(args(provider).input));
      assert.equal(body.generationConfig.responseMimeType, 'application/json');
      assert.equal(body.generationConfig.maxOutputTokens, 512);
      assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, 'MEDIUM');
      grammar = body.generationConfig.responseJsonSchema;
      assert.deepEqual(result.usage, {inputTokens:100, outputTokens:15});
      assert.equal(result.costMicrousd, 468);
    } else if (provider === 'anthropic') {
      assert.equal(url, 'https://api.anthropic.com/v1/messages');
      assert.deepEqual(init.headers, {'Content-Type':'application/json', Authorization:`Bearer ${keys.ANTHROPIC_API_KEY}`, 'anthropic-version':'2026-10-21'});
      assert.equal(body.max_tokens, 512);
      assert.equal(body.model, 'claude-fable-5-2');
      assert.equal(body.system, args(provider).system);
      assert.equal(body.messages[0].content, JSON.stringify(args(provider).input));
      assert.equal(body.output_config.effort, 'medium');
      assert.equal(body.output_config.format.type, 'json_schema');
      for (const key of ['tool_choice', 'tools', 'thinking', 'temperature', 'top_p', 'top_k']) assert.equal(Object.hasOwn(body, key), false);
      grammar = body.output_config.format.schema;
      assert.deepEqual(result.usage, {inputTokens:100, outputTokens:25});
      assert.equal(result.costMicrousd, 1800);
    } else {
      assert.equal(url, 'https://api.openai.com/v1/responses');
      assert.deepEqual(init.headers, {'Content-Type':'application/json', Authorization:`Bearer ${keys.OPENAI_API_KEY}`});
      assert.equal(body.instructions, args(provider).system);
      assert.equal(body.input[0].content[0].type, 'input_text');
      assert.equal(body.input[0].content[0].text, JSON.stringify(args(provider).input));
      assert.equal(body.max_output_tokens, 512);
      assert.equal(body.store, false);
      assert.equal(body.truncation, 'disabled');
      assert.equal(body.service_tier, 'default');
      assert.deepEqual(body.prompt_cache_options, {mode:'explicit'});
      assert.equal(body.reasoning.effort, 'medium');
      assert.equal(body.text.format.strict, true);
      assert.equal(body.text.format.type, 'json_schema');
      grammar = body.text.format.schema;
      assert.deepEqual(result.usage, {inputTokens:200, outputTokens:50});
      assert.equal(result.costMicrousd, 3448);
    }
    assert.equal(Object.hasOwn(body, 'tools'), false);
    assert.equal(grammar.properties.confidence.minimum, undefined);
    assert.equal(grammar.properties.reason.maxLength, undefined);
    assert.equal(grammar.additionalProperties, false);
    assert.deepEqual(grammar.required, schema.required);
    const bound = adapter.upperBound(args(provider));
    assert.equal(bound.requestBytes, Buffer.byteLength(init.body));
    assert.equal(bound.inputTokens, bound.requestBytes + 8192);
    assert.equal(bound.outputTokens, 512);
    assert.ok(bound.costMicrousd > result.costMicrousd);
  });
}

test('all system, input, schema and output allowances contribute to the reservation', () => {
  const {adapter} = mocked('openai');
  const short = adapter.upperBound(args('openai'));
  const moreInput = adapter.upperBound({...args('openai'), input:'x'.repeat(30000)});
  const moreSystem = adapter.upperBound({...args('openai'), system:'x'.repeat(8000)});
  const moreSchema = adapter.upperBound({...args('openai'), schema:{...schema, description:'x'.repeat(2000)}});
  const moreOutput = adapter.upperBound({...args('openai'), maxOutputTokens:8192});
  for (const bound of [moreInput, moreSystem, moreSchema, moreOutput]) assert.ok(bound.costMicrousd > short.costMicrousd);
  assert.ok(moreInput.inputTokens < 272000);
  assert.equal(moreOutput.costMicrousd - short.costMicrousd,
    (moreOutput.requestBytes - short.requestBytes) * 20 + (8192 - 512) * 40);
});

test('cache tiers are charged using their documented separate counters', async () => {
  const anthropic = fixture('anthropic');
  anthropic.usage.cache_read_input_tokens = 50;
  anthropic.usage.cache_creation_input_tokens = 30;
  anthropic.usage.cache_creation = {ephemeral_5m_input_tokens:10, ephemeral_1h_input_tokens:20};
  const fable = createGraceProviders({env:keys, fetchImpl:async () => jsonResponse(anthropic)});
  const fableResult = await fable.generate(args('anthropic'));
  assert.deepEqual(fableResult.usage, {inputTokens:180, outputTokens:25});
  assert.equal(fableResult.costMicrousd, 2230);

  const openai = fixture('openai');
  openai.usage.input_tokens_details.cache_write_tokens = 30;
  openai.usage.input_tokens_details.cache_write_tokens_details = {ttl_30m_tokens:10, ttl_12h_tokens:20};
  const astra = createGraceProviders({env:keys, fetchImpl:async () => jsonResponse(openai)});
  const astraResult = await astra.generate(args('openai'));
  assert.deepEqual(astraResult.usage, {inputTokens:200, outputTokens:50});
  assert.equal(astraResult.costMicrousd, 3708);
});

test('fractional microUSD rates round only the summed request charge', async () => {
  const data = fixture('gemini');
  data.usageMetadata = {promptTokenCount:3, cachedContentTokenCount:3, candidatesTokenCount:1, totalTokenCount:4};
  const adapter = createGraceProviders({env:keys, fetchImpl:async () => jsonResponse(data)});
  const result = await adapter.generate(args('gemini'));
  assert.equal(result.costMicrousd, 16); // 0.45 + 15, rounded up once.
});

test('provider selection, model pins, schema and credentials fail closed before any HTTP', async () => {
  let calls = 0;
  const adapter = createGraceProviders({env:{}, fetchImpl:async () => { calls++; throw new Error('must not call'); }});
  assert.equal(adapter.catalog().every(entry => !entry.configured && entry.availability === 'unverified'), true);
  await assert.rejects(adapter.generate(args('gemini')), error => safeError(error, 'PROVIDER_NOT_CONFIGURED', {sent:false, uncertain:false}));
  await assert.rejects(adapter.generate({...args('gemini'), provider:'http://untrusted.test'}), error => safeError(error, 'INVALID_PROVIDER', {sent:false, uncertain:false}));
  await assert.rejects(adapter.generate({...args('gemini'), model:'other-model'}), error => safeError(error, 'INVALID_MODEL', {sent:false, uncertain:false}));
  assert.equal(calls, 0);
});

test('unknown server pins require explicitly reviewed and versioned prices', async () => {
  let calls = 0;
  const env = {...keys, GRACE_OPENAI_MODEL:'gpt-reviewed-test'};
  const fetchImpl = async () => { calls++; const data = fixture('openai'); data.model = env.GRACE_OPENAI_MODEL; return jsonResponse(data); };
  const unavailable = createGraceProviders({env, fetchImpl});
  assert.equal(unavailable.catalog().find(entry => entry.provider === 'openai').priceConfigured, false);
  assert.equal(unavailable.catalog().find(entry => entry.provider === 'openai').priceMicrousdPerInputToken, null);
  await assert.rejects(unavailable.generate(args('openai')), error => safeError(error, 'PRICE_NOT_CONFIGURED', {sent:false, uncertain:false}));
  assert.equal(calls, 0);
  const schedule = {'openai:gpt-reviewed-test':{reviewed:true, reviewed_at:'2026-12-15', priceVersion:'approved-test-v1',
    priceMicrousdPerInputToken:1, priceMicrousdPerOutputToken:2, priceMicrousdPerCachedInputToken:0.1,
    priceMicrousdPerCacheWriteInputToken:1.25, priceMicrousdPerLongCacheWriteInputToken:2.5}};
  const configured = createGraceProviders({env:{...env, GRACE_MODEL_PRICES_JSON:JSON.stringify(schedule)}, fetchImpl});
  const result = await configured.generate({...args('openai'), model:'gpt-reviewed-test'});
  assert.equal(result.model, 'gpt-reviewed-test');
  assert.equal(result.costMicrousd, 282);
  assert.equal(result.priceVersion, 'approved-test-v1');
  assert.equal(calls, 1);
  for (const invalid of ['{', JSON.stringify({'openai:gpt-reviewed-test':{...schedule['openai:gpt-reviewed-test'], reviewed:false}}),
    JSON.stringify({'openai:gpt-reviewed-test':{...schedule['openai:gpt-reviewed-test'], priceMicrousdPerOutputToken:-1}})]) {
    const broken = createGraceProviders({env:{...env, GRACE_MODEL_PRICES_JSON:invalid}, fetchImpl});
    await assert.rejects(broken.generate(args('openai')), error => safeError(error, 'CONFIG_INVALID', {sent:false, uncertain:false}));
  }
  assert.equal(calls, 1);
});

test('only fixed provider endpoints and validated credential/workspace headers are used', async () => {
  const {adapter, requests} = mocked('anthropic', {env:{...keys, ANTHROPIC_WORKSPACE_ID:'wrksp_test',
    OPENAI_BASE_URL:'https://untrusted.test', ANTHROPIC_BASE_URL:'https://untrusted.test', GEMINI_API_ENDPOINT:'https://untrusted.test'}});
  await adapter.generate(args('anthropic'));
  assert.equal(requests[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(requests[0].init.headers['anthropic-workspace-id'], 'wrksp_test');
  assert.throws(() => createGraceProviders({env:{...keys, ANTHROPIC_WORKSPACE_ID:'workspace\r\nattack'}}), {code:'CONFIG_INVALID'});
  const malformed = createGraceProviders({env:{OPENAI_API_KEY:'key\r\nattack'}});
  await assert.rejects(malformed.generate(args('openai')), error => safeError(error, 'PROVIDER_NOT_CONFIGURED', {sent:false, uncertain:false}));
});

test('schema and input validation bound UTF-8 bytes, serialized requests and nested JSON', async () => {
  const {adapter, requests} = mocked('gemini');
  const cases = [
    [{...args('gemini'), input:'é'.repeat(17000)}, 'INPUT_TOO_LARGE'],
    [{...args('gemini'), system:'é'.repeat(5000)}, 'INPUT_TOO_LARGE'],
    [{...args('gemini'), input:'a' + '\n'.repeat(32767)}, 'INPUT_TOO_LARGE'],
    [{...args('gemini'), maxOutputTokens:8193}, 'INVALID_INPUT'],
    [{...args('gemini'), maxOutputTokens:1.1}, 'INVALID_INPUT'],
    [{...args('gemini'), input:{unsupported:undefined}}, 'INVALID_INPUT'],
    [{...args('gemini'), input:{bad:Infinity}}, 'INVALID_INPUT'],
    [{...args('gemini'), input:new Date()}, 'INVALID_INPUT'],
    [{...args('gemini'), schema:{...schema, additionalProperties:true}}, 'INVALID_SCHEMA'],
    [{...args('gemini'), schema:{...schema, required:['outcome']}}, 'INVALID_SCHEMA'],
    [{...args('gemini'), schema:{...schema, '$ref':'https://untrusted.test/schema'}}, 'INVALID_SCHEMA'],
    [{...args('gemini'), schema:{...schema, properties:{...schema.properties, reason:{type:'string', pattern:'.*'}}}}, 'INVALID_SCHEMA'],
  ];
  const cycle = {}; cycle.self = cycle;
  cases.push([{...args('gemini'), input:cycle}, 'INVALID_INPUT']);
  const accessor = {};
  Object.defineProperty(accessor, 'secret', {enumerable:true, get() { throw new Error('must not evaluate'); }});
  cases.push([{...args('gemini'), input:accessor}, 'INVALID_INPUT']);
  const hiddenSerialization = {};
  Object.defineProperty(hiddenSerialization, 'toJSON', {value() { throw new Error('must not evaluate'); }});
  cases.push([{...args('gemini'), input:hiddenSerialization}, 'INVALID_INPUT']);
  for (const [request, code] of cases) await assert.rejects(adapter.generate(request), error => safeError(error, code, {sent:false, uncertain:false}));
  assert.equal(requests.length, 0);
});

test('JSON schema is checked locally even when the provider grammar omits bounds', async () => {
  for (const invalid of [ {...decision, confidence:1.1}, {...decision, reason:''}, {...decision, reason:'x'.repeat(65)},
    {...decision, outcome:'run_shell'}, {...decision, extra:'unchecked'}, {...decision, action:3} ]) {
    const adapter = createGraceProviders({env:keys, fetchImpl:async () => jsonResponse(fixture('anthropic', invalid))});
    await assert.rejects(adapter.generate(args('anthropic')), error => {
      safeError(error, 'INVALID_DECISION', {uncertain:false});
      assert.equal(error.costMicrousd, 1800);
      assert.deepEqual(error.usage, {inputTokens:100, outputTokens:25});
      assert.equal(error.responseId, 'msg_anthropic_1');
      return true;
    });
  }
});

test('strict arrays, nested nullable objects, const and anyOf are locally enforced', async () => {
  const complexSchema = {type:'object', properties:{
    items:{type:'array', minItems:1, maxItems:2, items:{type:'integer', minimum:1, maximum:3}},
    detail:{type:['object', 'null'], properties:{tag:{type:'string', const:'checked'}}, required:['tag'], additionalProperties:false},
    choice:{anyOf:[{type:'string', enum:['pass']}, {type:'null'}]},
  }, required:['items', 'detail', 'choice'], additionalProperties:false};
  const good = {items:[1, 2], detail:{tag:'checked'}, choice:null};
  const {adapter, requests} = mocked('gemini', {fetchImpl:async (url, init) => { requests.push({url, init}); return jsonResponse(fixture('gemini', good)); }});
  assert.deepEqual((await adapter.generate({...args('gemini'), schema:complexSchema})).decision, good);
  const grammar = JSON.parse(requests[0].init.body).generationConfig.responseJsonSchema;
  assert.deepEqual(grammar.properties.detail.properties.tag.enum, ['checked']);
  for (const value of [{...good, items:[]}, {...good, items:[1, 2, 3]}, {...good, items:[4]},
    {...good, detail:{tag:'unchecked'}}, {...good, choice:'fail'}]) {
    const bad = createGraceProviders({env:keys, fetchImpl:async () => jsonResponse(fixture('gemini', value))});
    await assert.rejects(bad.generate({...args('gemini'), schema:complexSchema}), {code:'INVALID_DECISION', costUncertain:false});
  }
});

test('refused and truncated responses retain known billed usage without becoming a decision', async () => {
  const cases = [
    ['gemini', data => { data.candidates[0].finishReason = 'MAX_TOKENS'; }, 'PROVIDER_TRUNCATED'],
    ['gemini', data => { data.promptFeedback = {blockReason:'SAFETY'}; }, 'PROVIDER_REFUSED'],
    ['anthropic', data => { data.stop_reason = 'refusal'; }, 'PROVIDER_REFUSED'],
    ['anthropic', data => { data.stop_reason = 'max_tokens'; }, 'PROVIDER_TRUNCATED'],
    ['openai', data => { data.status = 'incomplete'; data.incomplete_details = {reason:'max_output_tokens'}; }, 'PROVIDER_TRUNCATED'],
    ['openai', data => { data.output[1].content = [{type:'refusal', refusal:'Private provider text'}]; }, 'PROVIDER_REFUSED'],
  ];
  for (const [provider, mutate, code] of cases) {
    const data = fixture(provider); mutate(data);
    const adapter = createGraceProviders({env:keys, fetchImpl:async () => jsonResponse(data)});
    await assert.rejects(adapter.generate(args(provider)), error => {
      safeError(error, code, {uncertain:false});
      assert.ok(error.costMicrousd > 0);
      assert.equal(error.message.includes('Private provider text'), false);
      return true;
    });
  }
});

test('unexpected tools, model substitutions and invalid JSON never produce executable decisions', async () => {
  const cases = [
    ['gemini', data => { data.candidates[0].content.parts.push({functionCall:{name:'execute', args:{}}}); }, 'PROVIDER_UNEXPECTED_TOOL'],
    ['anthropic', data => { data.content.push({type:'tool_use', name:'execute', input:{}}); }, 'PROVIDER_UNEXPECTED_TOOL'],
    ['openai', data => { data.output.push({type:'function_call', name:'execute', arguments:'{}'}); }, 'PROVIDER_UNEXPECTED_TOOL'],
    ['openai', data => { data.output[1].content[0].text = '```json\n{}\n```'; }, 'INVALID_DECISION'],
    ['openai', data => { data.model = 'unapproved-model'; }, 'PROVIDER_MODEL_MISMATCH', true],
    ['anthropic', data => { data.id = 'private\ninvalid'; }, 'PROVIDER_RESPONSE_INVALID', true],
  ];
  for (const [provider, mutate, code, uncertain = false] of cases) {
    const data = fixture(provider); mutate(data);
    const adapter = createGraceProviders({env:keys, fetchImpl:async () => jsonResponse(data)});
    await assert.rejects(adapter.generate(args(provider)), error => safeError(error, code, {uncertain}));
  }
});

test('malformed, missing and inconsistent usage retains the full reservation', async () => {
  const cases = [
    ['gemini', data => { delete data.usageMetadata; }],
    ['gemini', data => { data.usageMetadata.promptTokenCount = '100'; }],
    ['gemini', data => { data.usageMetadata.cachedContentTokenCount = 101; }],
    ['gemini', data => { data.usageMetadata.thoughtsTokenCount = 6; }],
    ['gemini', data => { data.usageMetadata.candidatesTokenCount = -1; }],
    ['gemini', data => { data.usageMetadata.toolUsePromptTokenCount = 1; }],
    ['anthropic', data => { data.usage.output_tokens = 1.5; }],
    ['anthropic', data => { data.usage.output_tokens = 513; }],
    ['anthropic', data => { data.usage.cache_creation_input_tokens = 1; }],
    ['anthropic', data => { data.usage.cache_read_input_tokens = null; }],
    ['openai', data => { delete data.usage.output_tokens_details; }],
    ['openai', data => { data.usage.output_tokens_details.reasoning_tokens = 51; }],
    ['openai', data => { data.usage.total_tokens = 251; }],
    ['openai', data => { data.usage.input_tokens_details.cache_write_tokens = 1; }],
    ['openai', data => { data.usage.input_tokens_details.cached_tokens = 201; }],
    ['openai', data => { data.usage.input_tokens = 100000000; data.usage.total_tokens = 100000050; }],
  ];
  for (const [provider, mutate] of cases) {
    const data = fixture(provider); mutate(data);
    const adapter = createGraceProviders({env:keys, fetchImpl:async () => jsonResponse(data)});
    const bound = adapter.upperBound(args(provider));
    await assert.rejects(adapter.generate(args(provider)), error => {
      safeError(error, 'PROVIDER_USAGE_INVALID');
      assert.equal(error.reservationMicrousd, bound.costMicrousd);
      assert.equal(Object.hasOwn(error, 'costMicrousd'), false);
      return true;
    });
  }
});

test('HTTP errors and redirects never disclose provider content or silently retry', async () => {
  for (const [status, code] of [[301, 'PROVIDER_REDIRECT'], [401, 'PROVIDER_ACCESS_DENIED'], [403, 'PROVIDER_ACCESS_DENIED'],
    [429, 'PROVIDER_RATE_LIMITED'], [500, 'PROVIDER_UNAVAILABLE'], [400, 'PROVIDER_REJECTED']]) {
    let calls = 0;
    const adapter = createGraceProviders({env:keys, fetchImpl:async () => { calls++; return new Response(`private error ${keys.OPENAI_API_KEY}`, {status}); }});
    await assert.rejects(adapter.generate(args('openai')), error => safeError(error, code));
    assert.equal(calls, 1);
  }
  const redirected = jsonResponse(fixture('openai'));
  Object.defineProperty(redirected, 'redirected', {value:true});
  const adapter = createGraceProviders({env:keys, fetchImpl:async () => redirected});
  await assert.rejects(adapter.generate(args('openai')), error => safeError(error, 'PROVIDER_REDIRECT'));
});

test('network failure strips secrets and retains uncertain spend', async () => {
  const adapter = createGraceProviders({env:keys, fetchImpl:async () => { throw new Error(`private ${keys.OPENAI_API_KEY}`); }});
  await assert.rejects(adapter.generate(args('openai')), error => safeError(error, 'PROVIDER_NETWORK'));
});

test('timeout bounds a fetch that ignores AbortSignal', async () => {
  let signal;
  const adapter = createGraceProviders({env:keys, timeoutMs:15, fetchImpl:(_url, init) => { signal = init.signal; return new Promise(() => {}); }});
  const start = Date.now();
  await assert.rejects(adapter.generate(args('openai')), error => safeError(error, 'PROVIDER_TIMEOUT'));
  assert.ok(Date.now() - start < 1000);
  assert.equal(signal.aborted, true);
});

test('timeout also bounds and cancels a stalled response stream', async () => {
  let cancelled = false;
  const stream = new ReadableStream({start(controller) { controller.enqueue(new TextEncoder().encode('{')); }, cancel() { cancelled = true; }});
  const adapter = createGraceProviders({env:keys, timeoutMs:15, fetchImpl:async () => new Response(stream, {headers:{'Content-Type':'application/json'}})});
  await assert.rejects(adapter.generate(args('openai')), error => safeError(error, 'PROVIDER_TIMEOUT'));
  assert.equal(cancelled, true);
});

test('external cancellation distinguishes unsent work from uncertain provider spend', async () => {
  let calls = 0;
  const adapter = createGraceProviders({env:keys, fetchImpl:() => { calls++; return new Promise(() => {}); }});
  const before = new AbortController(); before.abort(new Error(keys.OPENAI_API_KEY));
  await assert.rejects(adapter.generate({...args('openai'), signal:before.signal}), error => safeError(error, 'ABORTED', {sent:false, uncertain:false}));
  assert.equal(calls, 0);
  const during = new AbortController();
  const pending = adapter.generate({...args('openai'), signal:during.signal});
  during.abort(new Error(keys.OPENAI_API_KEY));
  await assert.rejects(pending, error => safeError(error, 'ABORTED'));
  assert.equal(calls, 1);
});

test('response bounds cover declared length, streamed bytes, decision text and invalid UTF-8', async () => {
  let cancelled = false;
  const giant = new ReadableStream({start(controller) { controller.enqueue(new Uint8Array(262145)); }, cancel() { cancelled = true; }});
  const cases = [
    [() => jsonResponse({}, {headers:{'Content-Type':'application/json', 'Content-Length':'262145'}}), 'PROVIDER_RESPONSE_TOO_LARGE'],
    [() => new Response(giant, {headers:{'Content-Type':'application/json'}}), 'PROVIDER_RESPONSE_TOO_LARGE'],
    [() => new Response(new Uint8Array([0xff, 0xfe]), {headers:{'Content-Type':'application/json'}}), 'PROVIDER_RESPONSE_INVALID'],
    [() => new Response('not JSON', {headers:{'Content-Type':'application/json'}}), 'PROVIDER_RESPONSE_INVALID'],
    [() => new Response('{}', {headers:{'Content-Type':'text/html'}}), 'PROVIDER_RESPONSE_INVALID'],
  ];
  for (const [response, code] of cases) {
    const adapter = createGraceProviders({env:keys, fetchImpl:async () => response()});
    await assert.rejects(adapter.generate(args('openai')), error => safeError(error, code));
  }
  assert.equal(cancelled, true);
  const data = fixture('openai'); data.output[1].content[0].text = ' '.repeat(65537);
  const adapter = createGraceProviders({env:keys, fetchImpl:async () => jsonResponse(data)});
  await assert.rejects(adapter.generate(args('openai')), error => safeError(error, 'INVALID_DECISION', {uncertain:false}));
});
