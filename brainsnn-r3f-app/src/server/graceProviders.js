// Native, text-only provider boundary. Payment/consent, retries and action authority
// belong to the Grace service. A configured key is not proof of account access.
// Prices are microUSD per token (USD per million tokens), reviewed 2026-12-15.
const REVIEWED_AT = '2026-12-15';
const PRICE_VERSION = '2026-12-15-standard-v1';
const LIMITS = Object.freeze({system:8192, input:32768, schema:12288, request:65536,
  response:262144, decision:65536, output:8192, schemaDepth:12, inputOverhead:8192});
const PRICES = ['priceMicrousdPerInputToken', 'priceMicrousdPerOutputToken',
  'priceMicrousdPerCachedInputToken', 'priceMicrousdPerCacheWriteInputToken',
  'priceMicrousdPerLongCacheWriteInputToken'];
const PROVIDERS = ['gemini', 'anthropic', 'openai'];
const MODEL_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const byteLength = value => Buffer.byteLength(value, 'utf8');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export const GRACE_MODEL_CATALOG = Object.freeze([
  {id:'gemini-4-neon', model:'gemini-4-neon', provider:'gemini', label:'Gemini 4 Neon',
    priceMicrousdPerInputToken:3, priceMicrousdPerOutputToken:15,
    priceMicrousdPerCachedInputToken:0.15, priceMicrousdPerCacheWriteInputToken:3,
    priceMicrousdPerLongCacheWriteInputToken:3,
    retentionDisclosure:'Paid Gemini API processing is subject to the account terms and abuse-monitoring retention. This adapter sends text only and creates no explicit cache. It does not attest to zero data retention.',
    sourceUrls:['https://aistudio.google.com/docs/models/gemini-4-neon', 'https://aistudio.google.com/docs/pricing']},
  {id:'claude-fable-5-2', model:'claude-fable-5-2', provider:'anthropic', label:'Claude Fable 5.2',
    priceMicrousdPerInputToken:8, priceMicrousdPerOutputToken:40,
    priceMicrousdPerCachedInputToken:0.2, priceMicrousdPerCacheWriteInputToken:10,
    priceMicrousdPerLongCacheWriteInputToken:16,
    retentionDisclosure:'Fable 5.2 requires 30-day retention unless Anthropic expressly authorizes a different arrangement. Tenant consent must permit this provider. No prompt cache is requested.',
    sourceUrls:['https://platform.claude.com/docs/en/models/fable-5-2/overview', 'https://platform.claude.com/docs/en/about-claude/pricing']},
  {id:'gpt-6.3-astra', model:'gpt-6.3-astra', provider:'openai', label:'GPT-6.3 Astra',
    priceMicrousdPerInputToken:8, priceMicrousdPerOutputToken:40,
    priceMicrousdPerCachedInputToken:0.4, priceMicrousdPerCacheWriteInputToken:10,
    priceMicrousdPerLongCacheWriteInputToken:20,
    retentionDisclosure:'Responses are sent with store:false and prompt caching disabled. Provider abuse-monitoring retention and the account agreement still apply; store:false is not a zero-retention guarantee.',
    sourceUrls:['https://developers.openai.com/api/docs/models/gpt-6.3-astra', 'https://developers.openai.com/api/docs/guides/your-data']},
].map(entry => Object.freeze({...entry, reviewed_at:REVIEWED_AT, priceVersion:PRICE_VERSION,
  sourceUrls:Object.freeze(entry.sourceUrls)})));

const ERROR_MESSAGES = Object.freeze({
  INVALID_PROVIDER:'Select an approved Grace provider.',
  INVALID_MODEL:'The requested model is not the server-approved model.',
  PROVIDER_NOT_CONFIGURED:'This Grace provider has no valid server credential.',
  PRICE_NOT_CONFIGURED:'This model requires an explicitly reviewed server price schedule.',
  CONFIG_INVALID:'The Grace provider configuration is invalid.',
  INVALID_INPUT:'Grace accepts bounded text or JSON input only.',
  INPUT_TOO_LARGE:'The Grace provider request exceeds its size limit.',
  INVALID_SCHEMA:'The decision schema is outside the supported strict JSON subset.',
  ABORTED:'The Grace provider request was cancelled.',
  PROVIDER_TIMEOUT:'The Grace provider deadline expired.',
  PROVIDER_NETWORK:'The Grace provider connection failed.',
  PROVIDER_REDIRECT:'The Grace provider attempted an unexpected redirect.',
  PROVIDER_ACCESS_DENIED:'The provider rejected this account or model access.',
  PROVIDER_RATE_LIMITED:'The provider rate limit was reached.',
  PROVIDER_UNAVAILABLE:'The Grace provider is unavailable.',
  PROVIDER_REJECTED:'The Grace provider rejected the request.',
  PROVIDER_RESPONSE_TOO_LARGE:'The provider response exceeded its size limit.',
  PROVIDER_RESPONSE_INVALID:'The provider returned an invalid response.',
  PROVIDER_USAGE_INVALID:'Provider usage could not be reconciled with the reservation.',
  PROVIDER_MODEL_MISMATCH:'The provider returned an unapproved model identity.',
  PROVIDER_REFUSED:'The provider declined to produce a decision.',
  PROVIDER_TRUNCATED:'The provider did not finish its decision.',
  PROVIDER_UNEXPECTED_TOOL:'The provider returned an unsupported tool operation.',
  INVALID_DECISION:'The provider decision did not match the required schema.',
});

export class GraceProviderError extends Error {
  constructor(code, status = 502) {
    super(ERROR_MESSAGES[code] || ERROR_MESSAGES.PROVIDER_RESPONSE_INVALID);
    this.name = 'GraceProviderError';
    this.code = Object.hasOwn(ERROR_MESSAGES, code) ? code : 'PROVIDER_RESPONSE_INVALID';
    this.status = status;
    this.requestSent = false;
    this.costUncertain = false;
    this.reservationMicrousd = 0;
  }
}
const failure = (code, status) => new GraceProviderError(code, status);

// Check before serializing so accessors, cycles, non-JSON values and prototypes
// cannot silently change the prompt or configuration used for the reservation.
function jsonText(value, limit, code = 'INVALID_INPUT') {
  let nodes = 0;
  const active = new Set();
  function check(item, depth) {
    if (++nodes > 8192 || depth > 24) throw failure(code, 400);
    if (item === null || typeof item === 'boolean') return;
    if (typeof item === 'string') {
      if (byteLength(item) > limit) throw failure('INPUT_TOO_LARGE', 413);
      return;
    }
    if (typeof item === 'number' && Number.isFinite(item)) return;
    if (typeof item !== 'object' || active.has(item)) throw failure(code, 400);
    if (!Array.isArray(item) && ![Object.prototype, null].includes(Object.getPrototypeOf(item))) throw failure(code, 400);
    if (Object.getOwnPropertySymbols(item).length) throw failure(code, 400);
    active.add(item);
    const keys = Object.keys(item);
    const ownNames = Object.getOwnPropertyNames(item).filter(key => !(Array.isArray(item) && key === 'length'));
    if (ownNames.length !== keys.length) throw failure(code, 400);
    if (Array.isArray(item) && (keys.length !== item.length || keys.some((key, i) => key !== String(i)))) throw failure(code, 400);
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(item, key);
      if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw failure(code, 400);
      check(descriptor.value, depth + 1);
    }
    active.delete(item);
  }
  check(value, 0);
  const text = JSON.stringify(value);
  if (typeof text !== 'string') throw failure(code, 400);
  if (byteLength(text) > limit) throw failure('INPUT_TOO_LARGE', 413);
  return text;
}

const SCHEMA_KEYS = new Set(['type', 'properties', 'required', 'additionalProperties', 'items',
  'enum', 'const', 'anyOf', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum',
  'minLength', 'maxLength', 'minItems', 'maxItems', 'description', 'title']);
const TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);
const LOCAL_BOUNDS = new Set(['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum',
  'minLength', 'maxLength', 'minItems', 'maxItems']);

function prepareSchema(value) {
  const schema = JSON.parse(jsonText(value, LIMITS.schema, 'INVALID_SCHEMA'));
  let count = 0;
  function visit(node, depth) {
    if (!object(node) || ++count > 256 || depth > LIMITS.schemaDepth ||
        Object.keys(node).some(key => !SCHEMA_KEYS.has(key))) throw failure('INVALID_SCHEMA', 400);
    if (node.type === undefined && !Array.isArray(node.anyOf)) throw failure('INVALID_SCHEMA', 400);
    const types = Array.isArray(node.type) ? node.type : [node.type];
    if (node.type !== undefined && (!types.length || new Set(types).size !== types.length || types.some(type => !TYPES.has(type)))) throw failure('INVALID_SCHEMA', 400);
    if (types.includes('object')) {
      if (!object(node.properties) || node.additionalProperties !== false || !Array.isArray(node.required)) throw failure('INVALID_SCHEMA', 400);
      const keys = Object.keys(node.properties);
      if (keys.length > 64 || keys.some(key => key.length > 128) || node.required.length !== keys.length ||
          new Set(node.required).size !== keys.length || node.required.some(key => typeof key !== 'string' || !Object.hasOwn(node.properties, key))) throw failure('INVALID_SCHEMA', 400);
      for (const child of Object.values(node.properties)) visit(child, depth + 1);
    } else if (['properties', 'required', 'additionalProperties'].some(key => Object.hasOwn(node, key))) throw failure('INVALID_SCHEMA', 400);
    if (types.includes('array')) {
      if (!object(node.items)) throw failure('INVALID_SCHEMA', 400);
      visit(node.items, depth + 1);
    } else if (Object.hasOwn(node, 'items')) throw failure('INVALID_SCHEMA', 400);
    if (Object.hasOwn(node, 'anyOf')) {
      if (!Array.isArray(node.anyOf) || node.anyOf.length < 1 || node.anyOf.length > 8) throw failure('INVALID_SCHEMA', 400);
      for (const child of node.anyOf) visit(child, depth + 1);
    }
    if (Object.hasOwn(node, 'enum') && (!Array.isArray(node.enum) || !node.enum.length || node.enum.length > 64)) throw failure('INVALID_SCHEMA', 400);
    if (Object.hasOwn(node, 'enum') && Object.hasOwn(node, 'const')) throw failure('INVALID_SCHEMA', 400);
    for (const key of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum']) {
      if (Object.hasOwn(node, key) && (!types.some(type => type === 'number' || type === 'integer') || !Number.isFinite(node[key]))) throw failure('INVALID_SCHEMA', 400);
    }
    for (const key of ['minLength', 'maxLength', 'minItems', 'maxItems']) {
      if (Object.hasOwn(node, key) && (!Number.isSafeInteger(node[key]) || node[key] < 0 ||
          !types.includes(key.endsWith('Length') ? 'string' : 'array'))) throw failure('INVALID_SCHEMA', 400);
    }
    for (const [min, max] of [['minimum', 'maximum'], ['minLength', 'maxLength'], ['minItems', 'maxItems']]) {
      if (node[min] !== undefined && node[max] !== undefined && node[min] > node[max]) throw failure('INVALID_SCHEMA', 400);
    }
    for (const key of ['description', 'title']) {
      if (Object.hasOwn(node, key) && (typeof node[key] !== 'string' || byteLength(node[key]) > 2048)) throw failure('INVALID_SCHEMA', 400);
    }
  }
  visit(schema, 0);
  if (schema.type !== 'object' || schema.anyOf) throw failure('INVALID_SCHEMA', 400);
  function grammar(node) {
    return Object.fromEntries(Object.entries(node).filter(([key]) => !LOCAL_BOUNDS.has(key)).map(([key, value]) => {
      if (key === 'const') return ['enum', [value]];
      if (key === 'properties') return [key, Object.fromEntries(Object.entries(value).map(([name, child]) => [name, grammar(child)]))];
      if (key === 'items') return [key, grammar(value)];
      if (key === 'anyOf') return [key, value.map(grammar)];
      return [key, value];
    }));
  }
  return {schema, grammar:grammar(schema)};
}

function equalJson(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && equalJson(a[key], b[key]));
}

function matchesSchema(value, schema, depth = 0) {
  if (depth > LIMITS.schemaDepth + 1) return false;
  const types = schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type];
  const typeMatches = type => ({null:value === null, object:object(value), array:Array.isArray(value),
    string:typeof value === 'string', number:typeof value === 'number' && Number.isFinite(value),
    integer:Number.isSafeInteger(value), boolean:typeof value === 'boolean'})[type];
  if (types.length && !types.some(typeMatches)) return false;
  if (schema.enum && !schema.enum.some(item => equalJson(value, item))) return false;
  if (Object.hasOwn(schema, 'const') && !equalJson(value, schema.const)) return false;
  if (schema.anyOf && !schema.anyOf.some(child => matchesSchema(value, child, depth + 1))) return false;
  if (object(value) && schema.properties && (Object.keys(value).some(key => !Object.hasOwn(schema.properties, key)) ||
      schema.required.some(key => !Object.hasOwn(value, key)) ||
      Object.keys(value).some(key => !matchesSchema(value[key], schema.properties[key], depth + 1)))) return false;
  if (Array.isArray(value) && schema.items && (!value.every(item => matchesSchema(item, schema.items, depth + 1)) ||
      (schema.minItems !== undefined && value.length < schema.minItems) || (schema.maxItems !== undefined && value.length > schema.maxItems))) return false;
  if (typeof value === 'string') {
    const length = [...value].length;
    if ((schema.minLength !== undefined && length < schema.minLength) || (schema.maxLength !== undefined && length > schema.maxLength)) return false;
  }
  if (typeof value === 'number' && ((schema.minimum !== undefined && value < schema.minimum) ||
      (schema.maximum !== undefined && value > schema.maximum) ||
      (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) ||
      (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum))) return false;
  return true;
}

function priceUnits(value) {
  // Decimal rates are converted to integers once; round the total once, not each token.
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1000000 ||
      Math.abs(value * 1000000 - Math.round(value * 1000000)) > 0.0001) throw failure('CONFIG_INVALID', 503);
  return BigInt(Math.round(value * 1000000));
}
function charge(parts) {
  const units = parts.reduce((sum, [tokens, rate]) => sum + BigInt(tokens) * priceUnits(rate), 0n);
  const total = Number((units + 999999n) / 1000000n);
  if (!Number.isSafeInteger(total)) throw failure('PROVIDER_USAGE_INVALID');
  return total;
}

function reviewedPrices(raw) {
  if (raw === undefined || raw === '') return {entries:{}, invalid:false};
  try {
    if (typeof raw !== 'string' || byteLength(raw) > 32768) throw new Error();
    const entries = JSON.parse(raw);
    if (!object(entries) || Object.keys(entries).length > 32) throw new Error();
    for (const [key, entry] of Object.entries(entries)) {
      const provider = key.split(':')[0], model = key.slice(provider.length + 1);
      if (!PROVIDERS.includes(provider) || !MODEL_PATTERN.test(model) || !object(entry) || entry.reviewed !== true ||
          typeof entry.priceVersion !== 'string' || !/^[A-Za-z0-9._:-]{1,96}$/.test(entry.priceVersion) ||
          typeof entry.reviewed_at !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(entry.reviewed_at) ||
          new Date(entry.reviewed_at).toISOString().slice(0, 10) !== entry.reviewed_at) throw new Error();
      for (const key of PRICES) priceUnits(entry[key]);
      if (entry.priceMicrousdPerInputToken <= 0 || entry.priceMicrousdPerOutputToken <= 0) throw new Error();
    }
    return {entries, invalid:false};
  } catch { return {entries:{}, invalid:true}; }
}

function count(value, optional = false) {
  if (value === undefined && optional) return 0;
  if (!Number.isSafeInteger(value) || value < 0 || value > 100000000) throw failure('PROVIDER_USAGE_INVALID');
  return value;
}

function billedUsage(provider, data, rates, bound) {
  let inputTokens, outputTokens, parts;
  if (provider === 'gemini') {
    const usage = data.usageMetadata;
    if (!object(usage)) throw failure('PROVIDER_USAGE_INVALID');
    inputTokens = count(usage.promptTokenCount);
    outputTokens = count(usage.candidatesTokenCount) + count(usage.thoughtsTokenCount, true);
    const cached = count(usage.cachedContentTokenCount, true);
    if (cached > inputTokens || count(usage.toolUsePromptTokenCount, true) !== 0 ||
        (usage.totalTokenCount !== undefined && count(usage.totalTokenCount) !== inputTokens + outputTokens)) throw failure('PROVIDER_USAGE_INVALID');
    parts = [[inputTokens - cached, rates.priceMicrousdPerInputToken], [cached, rates.priceMicrousdPerCachedInputToken]];
  } else if (provider === 'anthropic') {
    const usage = data.usage;
    if (!object(usage)) throw failure('PROVIDER_USAGE_INVALID');
    const uncached = count(usage.input_tokens), cached = count(usage.cache_read_input_tokens, true);
    const writes = count(usage.cache_creation_input_tokens, true);
    let shortWrites = 0, longWrites = 0;
    if (usage.cache_creation !== undefined && usage.cache_creation !== null) {
      if (!object(usage.cache_creation)) throw failure('PROVIDER_USAGE_INVALID');
      shortWrites = count(usage.cache_creation.ephemeral_5m_input_tokens);
      longWrites = count(usage.cache_creation.ephemeral_1h_input_tokens);
    }
    if (shortWrites + longWrites !== writes) throw failure('PROVIDER_USAGE_INVALID');
    inputTokens = uncached + cached + writes;
    outputTokens = count(usage.output_tokens); // Includes Fable adaptive thinking.
    parts = [[uncached, rates.priceMicrousdPerInputToken], [cached, rates.priceMicrousdPerCachedInputToken],
      [shortWrites, rates.priceMicrousdPerCacheWriteInputToken], [longWrites, rates.priceMicrousdPerLongCacheWriteInputToken]];
  } else {
    const usage = data.usage;
    if (!object(usage) || !object(usage.input_tokens_details) || !object(usage.output_tokens_details)) throw failure('PROVIDER_USAGE_INVALID');
    inputTokens = count(usage.input_tokens);
    outputTokens = count(usage.output_tokens); // Includes reasoning_tokens; never add it again.
    const cached = count(usage.input_tokens_details.cached_tokens);
    const writes = count(usage.input_tokens_details.cache_write_tokens, true);
    let shortWrites = 0, longWrites = 0;
    const details = usage.input_tokens_details.cache_write_tokens_details;
    if (details !== undefined && details !== null) {
      if (!object(details)) throw failure('PROVIDER_USAGE_INVALID');
      shortWrites = count(details.ttl_30m_tokens);
      longWrites = count(details.ttl_12h_tokens);
    }
    if (shortWrites + longWrites !== writes || cached + writes > inputTokens ||
        count(usage.output_tokens_details.reasoning_tokens) > outputTokens ||
        count(usage.total_tokens) !== inputTokens + outputTokens) throw failure('PROVIDER_USAGE_INVALID');
    parts = [[inputTokens - cached - writes, rates.priceMicrousdPerInputToken], [cached, rates.priceMicrousdPerCachedInputToken],
      [shortWrites, rates.priceMicrousdPerCacheWriteInputToken], [longWrites, rates.priceMicrousdPerLongCacheWriteInputToken]];
  }
  if (inputTokens > bound.inputTokens || outputTokens > bound.outputTokens) throw failure('PROVIDER_USAGE_INVALID');
  const costMicrousd = charge([...parts, [outputTokens, rates.priceMicrousdPerOutputToken]]);
  if (costMicrousd > bound.costMicrousd) throw failure('PROVIDER_USAGE_INVALID');
  return {usage:{inputTokens, outputTokens}, costMicrousd};
}

function responseIdentity(data, provider, model) {
  const responseId = provider === 'gemini' ? data.responseId : data.id;
  const reported = provider === 'gemini' ? data.modelVersion : data.model;
  if (typeof responseId !== 'string' || !/^[A-Za-z0-9._:+=/-]{1,256}$/.test(responseId)) throw failure('PROVIDER_RESPONSE_INVALID');
  // Providers may report the dated/numbered snapshot behind a stable model name.
  const suffix = typeof reported === 'string' && reported.startsWith(`${model}-`) ? reported.slice(model.length + 1) : '';
  if (reported !== model && !/^\d{4}-\d{2}-\d{2}$/.test(suffix) && !(provider === 'gemini' && /^\d{3}$/.test(suffix))) throw failure('PROVIDER_MODEL_MISMATCH');
  return responseId;
}

function decisionText(provider, data) {
  const pieces = [];
  function add(text) {
    if (typeof text !== 'string') throw failure('PROVIDER_RESPONSE_INVALID');
    pieces.push(text);
  }
  if (provider === 'gemini') {
    if (data.promptFeedback?.blockReason) throw failure('PROVIDER_REFUSED');
    if (!Array.isArray(data.candidates) || data.candidates.length !== 1) throw failure('PROVIDER_RESPONSE_INVALID');
    const candidate = data.candidates[0];
    if (candidate.finishReason === 'MAX_TOKENS') throw failure('PROVIDER_TRUNCATED');
    if (candidate.finishReason !== 'STOP') throw failure('PROVIDER_REFUSED');
    if (candidate.content?.role !== 'model' || !Array.isArray(candidate.content.parts)) throw failure('PROVIDER_RESPONSE_INVALID');
    for (const part of candidate.content.parts) {
      if (!object(part) || part.functionCall || part.executableCode || part.codeExecutionResult) throw failure('PROVIDER_UNEXPECTED_TOOL');
      if (part.thought === true) continue;
      add(part.text);
    }
  } else if (provider === 'anthropic') {
    if (data.stop_reason === 'max_tokens' || data.stop_reason === 'pause_turn') throw failure('PROVIDER_TRUNCATED');
    if (data.stop_reason === 'tool_use') throw failure('PROVIDER_UNEXPECTED_TOOL');
    if (data.stop_reason !== 'end_turn') throw failure('PROVIDER_REFUSED');
    if (data.type !== 'message' || data.role !== 'assistant' || !Array.isArray(data.content)) throw failure('PROVIDER_RESPONSE_INVALID');
    for (const part of data.content) {
      if (!object(part)) throw failure('PROVIDER_RESPONSE_INVALID');
      if (part.type === 'thinking' || part.type === 'redacted_thinking') continue;
      if (part.type !== 'text') throw failure('PROVIDER_UNEXPECTED_TOOL');
      add(part.text);
    }
  } else {
    if (data.status !== 'completed' || data.error || data.incomplete_details) throw failure('PROVIDER_TRUNCATED');
    if (!Array.isArray(data.output)) throw failure('PROVIDER_RESPONSE_INVALID');
    let messages = 0;
    for (const item of data.output) {
      if (!object(item)) throw failure('PROVIDER_RESPONSE_INVALID');
      if (item.type === 'reasoning') continue;
      if (item.type !== 'message') throw failure('PROVIDER_UNEXPECTED_TOOL');
      if (++messages !== 1 || item.role !== 'assistant' || item.status !== 'completed' || !Array.isArray(item.content)) throw failure('PROVIDER_RESPONSE_INVALID');
      for (const part of item.content) {
        if (part?.type === 'refusal') throw failure('PROVIDER_REFUSED');
        if (part?.type !== 'output_text') throw failure('PROVIDER_RESPONSE_INVALID');
        add(part.text);
      }
    }
    if (messages !== 1) throw failure('PROVIDER_RESPONSE_INVALID');
  }
  const text = pieces.join('');
  if (!text || byteLength(text) > LIMITS.decision) throw failure('INVALID_DECISION');
  return text;
}

function abortable(promise, signal) {
  return new Promise((resolve, reject) => {
    const aborted = () => { cleanup(); reject(signal.reason); };
    const cleanup = () => signal.removeEventListener('abort', aborted);
    signal.addEventListener('abort', aborted, {once:true});
    Promise.resolve(promise).then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
    if (signal.aborted) aborted();
  });
}

async function readResponse(response, signal) {
  if (!/^application\/(?:json|[a-z0-9.+-]+\+json)(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) throw failure('PROVIDER_RESPONSE_INVALID');
  const length = response.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > LIMITS.response)) throw failure('PROVIDER_RESPONSE_TOO_LARGE');
  if (!response.body || typeof response.body.getReader !== 'function') throw failure('PROVIDER_RESPONSE_INVALID');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const {done, value} = await abortable(reader.read(), signal);
      if (done) break;
      if (!(value instanceof Uint8Array)) throw failure('PROVIDER_RESPONSE_INVALID');
      size += value.byteLength;
      if (size > LIMITS.response) throw failure('PROVIDER_RESPONSE_TOO_LARGE');
      chunks.push(value);
    }
    let data;
    try { data = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(Buffer.concat(chunks, size))); }
    catch { throw failure('PROVIDER_RESPONSE_INVALID'); }
    if (!object(data)) throw failure('PROVIDER_RESPONSE_INVALID');
    return data;
  } finally {
    // Do not await a provider-controlled stream cancellation before releasing the caller.
    try { Promise.resolve(reader.cancel()).catch(() => {}); } catch {}
    try { reader.releaseLock(); } catch {}
  }
}

/**
 * GRACE_<PROVIDER>_MODEL pins a reviewed model. Unknown pins require
 * GRACE_MODEL_PRICES_JSON keyed by "provider:model" with reviewed:true,
 * reviewed_at, priceVersion and all five catalog price fields. Keys stay server-side.
 */
export function createGraceProviders({env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 25000, now = Date.now} = {}) {
  if (!object(env) || typeof fetchImpl !== 'function' || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000 || typeof now !== 'function') throw failure('CONFIG_INVALID', 503);
  const overrides = reviewedPrices(env.GRACE_MODEL_PRICES_JSON);
  const entries = GRACE_MODEL_CATALOG.map(base => {
    const prefix = `GRACE_${base.provider.toUpperCase()}`;
    const model = env[`${prefix}_MODEL`] || base.model;
    const key = env[`${base.provider.toUpperCase()}_API_KEY`] || (base.provider === 'gemini' ? env.GOOGLE_API_KEY : '');
    const validModel = typeof model === 'string' && MODEL_PATTERN.test(model);
    const override = validModel && overrides.entries[`${base.provider}:${model}`];
    const pricing = override || (model === base.model ? base : null);
    const configured = typeof key === 'string' && key.length > 0 && key.length <= 4096 && !/[\r\n\x00]/.test(key) && key.trim() === key;
    const rates = Object.fromEntries(PRICES.map(name => [name, pricing ? pricing[name] : null]));
    return {...base, id:validModel ? model : base.model, model:validModel ? model : base.model,
      label:model === base.model ? base.label : `${base.provider} server-pinned model`, ...rates,
      sourceUrls:model === base.model ? base.sourceUrls : [],
      priceVersion:pricing?.priceVersion || null, reviewed_at:pricing?.reviewed_at || null,
      configured, priceConfigured:Boolean(pricing) && !overrides.invalid, validModel, key:configured ? key : '',
      configurationError:overrides.invalid ? 'CONFIG_INVALID' : !validModel ? 'INVALID_MODEL' : !pricing ? 'PRICE_NOT_CONFIGURED' : null};
  });
  const workspace = env.ANTHROPIC_WORKSPACE_ID;
  if (workspace !== undefined && (typeof workspace !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(workspace))) throw failure('CONFIG_INVALID', 503);

  function catalog() {
    return entries.map(({key, validModel, ...entry}) => ({...entry, sourceUrls:[...entry.sourceUrls],
      availability:'unverified', configurationCheckedAt:new Date(now()).toISOString()}));
  }

  function prepare({provider, model, system, input, schema, maxOutputTokens = 2048} = {}) {
    const entry = entries.find(item => item.provider === provider);
    if (!entry) throw failure('INVALID_PROVIDER', 400);
    if (!entry.validModel || (model !== undefined && model !== entry.model)) throw failure('INVALID_MODEL', 400);
    if (entry.configurationError) throw failure(entry.configurationError, 503);
    if (!entry.priceConfigured) throw failure('PRICE_NOT_CONFIGURED', 503);
    if (typeof system !== 'string' || !system.trim() || !Number.isSafeInteger(maxOutputTokens) ||
        maxOutputTokens < 1 || maxOutputTokens > LIMITS.output) throw failure('INVALID_INPUT', 400);
    if (byteLength(system) > LIMITS.system) throw failure('INPUT_TOO_LARGE', 413);
    let text;
    if (typeof input === 'string') {
      text = input;
      if (!text.trim()) throw failure('INVALID_INPUT', 400);
      if (byteLength(text) > LIMITS.input) throw failure('INPUT_TOO_LARGE', 413);
    } else {
      if (!object(input) && !Array.isArray(input)) throw failure('INVALID_INPUT', 400);
      text = jsonText(input, LIMITS.input);
    }
    const preparedSchema = prepareSchema(schema);
    let body, endpoint, headers;
    if (provider === 'gemini') {
      endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(entry.model)}:generateContent`;
      headers = {'Content-Type':'application/json', 'x-goog-api-key':entry.key};
      body = {contents:[{role:'user', parts:[{text}]}], systemInstruction:{parts:[{text:system}]},
        generationConfig:{candidateCount:1, maxOutputTokens, responseMimeType:'application/json',
          responseJsonSchema:preparedSchema.grammar, thinkingConfig:{thinkingLevel:'MEDIUM'}}};
    } else if (provider === 'anthropic') {
      endpoint = 'https://api.anthropic.com/v1/messages';
      headers = {'Content-Type':'application/json', Authorization:`Bearer ${entry.key}`, 'anthropic-version':'2026-10-21'};
      if (workspace) headers['anthropic-workspace-id'] = workspace;
      body = {model:entry.model, max_tokens:maxOutputTokens, system, messages:[{role:'user', content:text}],
        output_config:{effort:'medium', format:{type:'json_schema', schema:preparedSchema.grammar}}};
    } else {
      endpoint = 'https://api.openai.com/v1/responses';
      headers = {'Content-Type':'application/json', Authorization:`Bearer ${entry.key}`};
      body = {model:entry.model, instructions:system, input:[{role:'user', content:[{type:'input_text', text}]}],
        max_output_tokens:maxOutputTokens, store:false, truncation:'disabled', reasoning:{effort:'medium'},
        prompt_cache_options:{mode:'explicit'}, service_tier:'default',
        text:{format:{type:'json_schema', name:'grace_decision', strict:true, schema:preparedSchema.grammar}}};
    }
    const encoded = JSON.stringify(body), requestBytes = byteLength(encoded);
    if (requestBytes > LIMITS.request) throw failure('INPUT_TOO_LARGE', 413);
    // UTF-8 bytes bound ordinary text tokenization; ample extra tokens cover provider
    // envelopes and compiled schema. This stays below the 272K long-context tariff.
    const inputTokens = requestBytes + LIMITS.inputOverhead;
    const maximumInputRate = Math.max(...PRICES.filter(key => key !== 'priceMicrousdPerOutputToken').map(key => entry[key]));
    const bound = {provider, model:entry.model, inputTokens, outputTokens:maxOutputTokens,
      costMicrousd:charge([[inputTokens, maximumInputRate], [maxOutputTokens, entry.priceMicrousdPerOutputToken]]),
      priceVersion:entry.priceVersion, requestBytes};
    return {entry, schema:preparedSchema.schema, endpoint, headers, body:encoded, bound};
  }

  function upperBound(args) { return prepare(args).bound; }

  async function generate(args) {
    const prepared = prepare(args);
    const {entry, endpoint, headers, body, bound, schema} = prepared;
    if (!entry.configured) throw failure('PROVIDER_NOT_CONFIGURED', 503);
    const signal = args?.signal;
    if (signal !== undefined && (!signal || typeof signal.aborted !== 'boolean' || typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function')) throw failure('INVALID_INPUT', 400);
    if (signal?.aborted) throw failure('ABORTED', 499);
    const controller = new AbortController();
    const externalAbort = () => controller.abort(failure('ABORTED', 499));
    signal?.addEventListener('abort', externalAbort, {once:true});
    const timer = setTimeout(() => controller.abort(failure('PROVIDER_TIMEOUT', 504)), timeoutMs);
    let requestSent = false, billing, responseId;
    try {
      if (signal?.aborted) externalAbort();
      if (controller.signal.aborted) throw controller.signal.reason;
      requestSent = true;
      const response = await abortable(fetchImpl(endpoint, {method:'POST', headers, body, redirect:'error', signal:controller.signal}), controller.signal);
      if (!response || typeof response.status !== 'number' || !response.headers) throw failure('PROVIDER_RESPONSE_INVALID');
      if (response.redirected || (response.status >= 300 && response.status < 400) || (response.url && response.url !== endpoint)) throw failure('PROVIDER_REDIRECT');
      if (response.status < 200 || response.status >= 300) {
        const code = response.status === 401 || response.status === 403 ? 'PROVIDER_ACCESS_DENIED'
          : response.status === 429 ? 'PROVIDER_RATE_LIMITED'
          : response.status >= 500 ? 'PROVIDER_UNAVAILABLE' : 'PROVIDER_REJECTED';
        throw failure(code, 503);
      }
      const data = await readResponse(response, controller.signal);
      responseId = responseIdentity(data, entry.provider, entry.model);
      billing = billedUsage(entry.provider, data, entry, bound);
      const text = decisionText(entry.provider, data);
      let decision;
      try { decision = JSON.parse(text); } catch { throw failure('INVALID_DECISION'); }
      if (!matchesSchema(decision, schema)) throw failure('INVALID_DECISION');
      if (!billing.usage.inputTokens || !billing.usage.outputTokens) {
        billing = undefined;
        throw failure('PROVIDER_USAGE_INVALID');
      }
      return {decision, model:entry.model, provider:entry.provider, responseId, ...billing, priceVersion:entry.priceVersion};
    } catch (cause) {
      const error = controller.signal.aborted ? controller.signal.reason : cause instanceof GraceProviderError ? cause : failure('PROVIDER_NETWORK');
      error.requestSent = requestSent;
      error.costUncertain = requestSent && !billing;
      error.reservationMicrousd = requestSent ? bound.costMicrousd : 0;
      error.provider = entry.provider;
      error.model = entry.model;
      error.priceVersion = entry.priceVersion;
      if (responseId) error.responseId = responseId;
      if (billing) Object.assign(error, billing);
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', externalAbort);
      controller.abort();
    }
  }
  return Object.freeze({catalog, upperBound, generate});
}
