#!/usr/bin/env node
// BrainSNN MCP Bridge (Layer 19) — a stdio MCP server that exposes the
// deterministic BrainSNN engine to agents (Claude Code / Codex). Every tool
// runs locally. Robot Lab review also uses the local Python planner.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

import { analyzeContentLocally } from '../src/lib/analysisEngine.js';
import { runLayerRouter, getEngineStatusSnapshot } from '../src/lib/layerRouter.js';
import { LAYER_CATALOG } from '../src/lib/layerCatalog.js';
import { computeSolitonField, exploreSolitonField } from '../src/lib/solitonLayer.js';
import { computeFirewall } from '../src/lib/firewallLayer.js';
import { computeAffect } from '../src/lib/affectLayer.js';
import { createReplayNeuralInput, deriveDecodeUncertainty } from '../src/lib/neuralInputGateway.js';
import { createScanDirector } from '../src/lib/neuralMirror/index.js';
import { compareEngineInputs, ENGINE_COMPARE_MAX_CHARS } from '../src/lib/engineComparison.js';
import { evaluatePromotion } from '../src/lib/researchDirector.js';
import { executeOperationsTool } from '../public/world/operations-tools.mjs';
import { runSiteCampaign, sampleSiteCampaign } from '../public/world/site-campaign.mjs';
import { runSiteRehearsal, sampleSiteRehearsal } from '../public/world/site-rehearsal.mjs';
import { evaluatePhoneEstimate, PHONE_MAX_BYTES } from '../public/world/phone-span.mjs';
import { analyzeFleetHistory, fleetExample } from '../public/world/fleet-history.mjs';
import { samplePhoneRoom, solvePhoneRoom } from '../public/world/phone-room.mjs';
import { SPATIAL_ENGINE_LIMITS } from '../public/world/spatial-engine.mjs';
import { prepareMapleDraft } from '../../scripts/world-noca/maple-draft.mjs';
import { reviewRobotRecord } from './robot-review.mjs';
import { reviewEmbodiedRecord } from '../public/world/embodied-tools.mjs';


const json = (obj) => ({ content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }] });
const baseScan = (content, contentType = 'text') => analyzeContentLocally({ content, contentType, forceFallback: true });

const server = new McpServer({ name: 'brainsnn', version: '0.2.0' });
const scanDirector = createScanDirector({ env: process.env });

server.tool(
  'brain_analyze',
  'Run the implemented local BrainSNN analysis stack (firewall, affect, simulated projection, soliton, receipt). Deterministic and offline; catalog size does not mean every named layer executes.',
  { content: z.string(), contentType: z.string().optional() },
  async ({ content, contentType }) => json(runLayerRouter({
    content,
    contentType: contentType || 'text',
    baseResult: baseScan(content, contentType),
    engineStatus: getEngineStatusSnapshot(process.env),
  })),
);

server.tool(
  'brain_firewall',
  'Cognitive Firewall (L4): manipulation-pressure signals, per-category breakdown, per-sentence heatmap, A-F grade and named tactics.',
  { content: z.string() },
  async ({ content }) => json(computeFirewall({ content, metrics: baseScan(content).metrics, isFallback: true })),
);

server.tool(
  'brain_affect',
  'Affective Decoder (L29): affect taxonomy on Russell\'s valence-arousal circumplex, dominant affect, and a per-sentence emotion trajectory.',
  { content: z.string() },
  async ({ content }) => {
    const b = baseScan(content);
    const firewall = computeFirewall({ content, metrics: b.metrics, isFallback: true });
    return json(computeAffect({ content, metrics: b.metrics, firewallSignals: firewall }));
  },
);

server.tool(
  'brain_soliton',
  'Layer 103 — the 39 Hz soliton field (gamma coherence, KdV solitons, spectrum, theta-gamma PAC) for a piece of content.',
  { content: z.string(), contentType: z.string().optional() },
  async ({ content, contentType }) => {
    const b = baseScan(content, contentType);
    const firewall = computeFirewall({ content, metrics: b.metrics, isFallback: true });
    const affect = computeAffect({ content, metrics: b.metrics, firewallSignals: firewall });
    return json(computeSolitonField({ content, contentType: contentType || 'text', firewallSignals: firewall, affectProfile: affect, metrics: b.metrics }));
  },
);

server.tool(
  'brain_soliton_explore',
  'Ensemble-averaged sensitivity sweep of the soliton field across a driver axis (pressure / suppression / trustErosion / valence / arousal).',
  { axis: z.string().optional(), base: z.string().optional(), steps: z.number().optional() },
  async ({ axis, base, steps }) => json(exploreSolitonField({ axis, base, steps })),
);

server.tool(
  'brain_layers',
  'List the BrainSNN layer catalog (id, name, group, blurb).',
  {},
  async () => json({ total: LAYER_CATALOG.length, layers: LAYER_CATALOG }),
);

server.tool(
  'brain_decode',
  'Neural decoder gateway (L19): analyze an authorized decoded transcript (output of a communication decoder) through the full BrainSNN stack, with a decode-uncertainty label. Transcript-in only — no raw signals; a real external decoder is wired via NEURAL_DECODER_URL on the server.',
  { decodedText: z.string(), confidence: z.number().optional(), decoder: z.string().optional(), modality: z.string().optional() },
  async ({ decodedText, confidence, decoder, modality }) => {
    const envelope = createReplayNeuralInput({ decodedText, confidence, decoder, modality, source: 'mcp', consentConfirmed: true });
    const result = runLayerRouter({ content: envelope.decodedText, baseResult: baseScan(envelope.decodedText), engineStatus: getEngineStatusSnapshot(process.env) });
    return json({ neuralInput: envelope, uncertainty: deriveDecodeUncertainty(envelope), result });
  },
);

server.tool(
  'brain_multimodal_scan',
  'Run the CPU-first Scan Director on a bounded brainsnn.multimodal.v1 JSON input. Returns a canonical predicted Neural Mirror timeline plus separate deterministic creative signals. The default neural model is explicitly untrained and the result is not a measured brain scan.',
  {
    inputJson: z.string(),
    ablation: z.enum(['vision', 'audio', 'language', 'vision+audio', 'vision+language', 'audio+language', 'all']).optional(),
  },
  async ({ inputJson, ablation }) => {
    if (inputJson.length > 500_000) throw new Error('inputJson exceeds the 500,000-character MCP limit.');
    let input;
    try {
      input = JSON.parse(inputJson);
    } catch {
      throw new Error('inputJson must be valid JSON.');
    }
    return json(await scanDirector.run(input, { ablation: ablation || 'all' }));
  },
);

const transport = new StdioServerTransport();
server.tool(
  'brain_compare',
  'Compare original and candidate text with the same deterministic scorer. Returns exact text hashes, source spans, signal regressions and a review record. Does not verify facts, measure market outcomes, accept work or promote context.',
  {
    original: z.string().min(1).max(ENGINE_COMPARE_MAX_CHARS),
    candidate: z.string().min(1).max(ENGINE_COMPARE_MAX_CHARS),
    limits: z.object({ maxTrustDrop: z.number().min(0).max(100).optional(), maxPressureIncrease: z.number().min(0).max(1).optional() }).optional(),
  },
  async (input) => json(compareEngineInputs(input)),
);

server.tool(
  'brain_promotion_check',
  'Check supplied model benchmark records for completion, measured scores, compatible dataset/split and latency constraints. Returns eligibility only; it does not independently verify benchmark provenance, train, deploy or promote a model.',
  {
    candidate: z.record(z.unknown()),
    champion: z.record(z.unknown()).nullable().optional(),
    minDelta: z.number().min(0).max(2).optional(),
    maxLatencyIncreaseFraction: z.number().min(0).optional(),
  },
  async (input) => json(evaluatePromotion(input)),
);

const localAnalysis = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
function localInput(text, limit) {
  if (Buffer.byteLength(text, 'utf8') > limit) throw Error('Input exceeds the UTF-8 byte limit.');
  try { return JSON.parse(text); }
  catch { throw Error('requestJson must contain valid JSON.'); }
}

server.registerTool('brain_maple_draft', {
  title: 'Preview the fictional Maple Court draft',
  description: 'Show five fields and their review status from a fixed fictional loss packet. Accepts no input. No browser session, form submission, customer records or approval.',
  inputSchema: z.object({}).strict(),
  annotations: localAnalysis,
}, async () => {
  const { mode, fictional, source, fields, submitted, measurementVerified, hardwareCommands } = prepareMapleDraft();
  return json({ mode, fictional, source, fields, submitted, measurementVerified, hardwareCommands });
});

server.registerTool('brain_phone_span', {
  title: 'Check two phone readings',
  description: 'Check a two-pass brainsnn.phone-span.v1 capture or a pair of typed readings in metres. Agreement cannot verify absolute accuracy. No map changes or approvals.',
  inputSchema: z.object({
    requestJson: z.string().min(1).max(PHONE_MAX_BYTES)
      .describe('Up to 16 KiB. Use original capture JSON, or {"source":"phone-readings","lengthsM":[1,1.005]}.'),
  }).strict(),
  annotations: localAnalysis,
}, async ({ requestJson }) => json({
  ...evaluatePhoneEstimate(localInput(requestJson, PHONE_MAX_BYTES)),
  hardwareCommands: false, status: 'estimate', physicalValidated: false,
}));

const fleetId = z.string().min(1).max(96);
server.registerTool('brain_fleet_history', {
  title: 'Compare robot travel and waiting by zone and shift',
  description: 'Summarize a single-floor brainsnn.fleet-history.v1 bundle up to 1 MiB. Omit requestJson only for an authored example. Use local hours and Sunday 0 through Saturday 6. Returns descriptive totals and charger screening. No robot commands.',
  inputSchema: z.object({
    requestJson: z.string().min(1).max(SPATIAL_ENGINE_LIMITS.requestBytes).optional(),
    options: z.object({
      site: fleetId.optional(), floor: fleetId.optional(), layout: fleetId.optional(),
      compareLayout: fleetId.optional(), zone: fleetId.optional(),
      weekday: z.number().int().min(0).max(6).optional(),
      startHour: z.number().int().min(0).max(23).optional(),
      endHour: z.number().int().min(1).max(24).optional(),
      from: z.string().max(48).optional(), to: z.string().max(48).optional(),
    }).strict().optional(),
  }).strict(),
  annotations: localAnalysis,
}, async ({ requestJson, options }) => {
  const bundle = requestJson === undefined ? fleetExample() : localInput(requestJson, SPATIAL_ENGINE_LIMITS.requestBytes);
  const { cells, ...summary } = analyzeFleetHistory(bundle, options);
  return json({ ...summary, cellCount: cells.length, cellsOmitted: true });
});

server.registerTool('brain_phone_room', {
  title: 'Estimate a room from marked phone views',
  description: 'Estimate floor dimensions, camera poses, openings and objects from marked frames and a known rectangle. Omit requestJson for an authored example. Returns the local report, including assumptions, checks and an unreviewed World. Accepts measurements only. No file access, model calls or physical authorization.',
  inputSchema: z.object({
    requestJson: z.string().min(1).max(SPATIAL_ENGINE_LIMITS.requestBytes).optional()
      .describe('A brainsnn.phone-room.v1 JSON string up to 1 MiB in UTF-8.'),
  }).strict(),
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}, async ({ requestJson }) => {
  let input;
  if (requestJson === undefined) input = samplePhoneRoom();
  else {
    if (Buffer.byteLength(requestJson, 'utf8') > SPATIAL_ENGINE_LIMITS.requestBytes)
      throw Error('Phone room JSON exceeds 1 MiB.');
    try { input = JSON.parse(requestJson); }
    catch { throw Error('requestJson must contain valid phone room JSON.'); }
  }
  return { content: [{ type: 'text', text: JSON.stringify(solvePhoneRoom(input)) }] };
});

server.registerTool('brain_site_campaign', {
  title: 'Compare site dispatch policies',
  description: 'Compare paired dispatch shifts offline. Omit requestJson for a synthetic pallet blockage. No approval, spending, or hardware control.',
  inputSchema:z.object({requestJson:z.string().min(1).max(SPATIAL_ENGINE_LIMITS.requestBytes).optional()}).strict(),
  annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
},async({requestJson})=>{
  if(requestJson!==undefined&&Buffer.byteLength(requestJson)>SPATIAL_ENGINE_LIMITS.requestBytes)throw Error('Campaign exceeds 1 MiB.');
  const request=requestJson===undefined?sampleSiteCampaign():JSON.parse(requestJson);
  return {content:[{type:'text',text:JSON.stringify(runSiteCampaign(request))}]};
});

server.registerTool('brain_site_rehearsal', {
  title: 'Rehearse a site change locally',
  description: 'Simulate a BrainSNN site rehearsal v1 scenario. Omit requestJson for the fictional pump hall. Returns the input and report with baseline and proposed routes, network connectivity and sensor evidence when supplied. Runs offline with no hardware control, field approval or model calls.',
  inputSchema: z.object({
    requestJson: z.string().min(1).max(SPATIAL_ENGINE_LIMITS.requestBytes).optional()
      .describe('A brainsnn.site-rehearsal.v1 JSON string up to 1 MiB in UTF-8.'),
  }).strict(),
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}, async ({ requestJson }) => {
  let input;
  if (requestJson === undefined) input = sampleSiteRehearsal();
  else {
    if (Buffer.byteLength(requestJson, 'utf8') > SPATIAL_ENGINE_LIMITS.requestBytes)
      throw Error('Site rehearsal JSON exceeds 1 MiB.');
    try { input = JSON.parse(requestJson); }
    catch { throw Error('requestJson must contain valid site rehearsal JSON.'); }
  }
  // Keep the same compact, directly verifiable bundle as the offline CLI.
  const text = JSON.stringify({ input, report: runSiteRehearsal(input) });
  return { content: [{ type: 'text', text }] };
});

const operationsSeeds = z.array(z.number().int().min(0).max(2147483647)).min(1).max(5).optional();
const operationsInput = text => {
  if (Buffer.byteLength(text,'utf8') > 2 * 1024 * 1024) throw Error('Operations JSON exceeds 2 MiB.');
  return JSON.parse(text);
};
server.tool('brain_operations_crew_example',
  'Return an authored Operations Crew request with frozen demand, three lift configurations, a named decision owner and explicit simulation selection limits. No model call or plant action.',
  {}, async () => json(executeOperationsTool('brain_operations_crew_example')));
server.tool('brain_operations_crew',
  'Execute six departments and thirty deterministic checks against paired simulations. Select a configuration only within supplied policy; return source-bound findings, real study/CSV artifacts and a verifiable receipt. Missing field observations stay unavailable. No ERP/MES writes, payment or hardware commands.',
  {requestJson:z.string().max(1024*1024)},
  async ({requestJson}) => json(executeOperationsTool('brain_operations_crew',{request:operationsInput(requestJson)})));
server.tool('brain_operations_crew_verify',
  'Verify an Operations Crew receipt and every exported artifact, optionally bound to its original request. Checks integrity, not authenticated authorship or physical qualification.',
  {receiptJson:z.string().max(4*1024*1024),requestJson:z.string().max(1024*1024).optional()},
  async ({receiptJson,requestJson}) => {
    if (Buffer.byteLength(receiptJson,'utf8')>4*1024*1024) throw Error('Crew receipt exceeds 4 MiB.');
    return json(executeOperationsTool('brain_operations_crew_verify',{receipt:JSON.parse(receiptJson),...(requestJson?{request:operationsInput(requestJson)}:{})}));
  });
server.tool('brain_operations_example',
  'Return an authored warehouse or service-delivery operations scenario. Geometry, equipment and timings are editable assumptions.',
  {kind:z.enum(['warehouse','service-delivery']).optional()},
  async args => json(executeOperationsTool('brain_operations_example',args)));
server.tool('brain_operations_compare',
  'Run the same demand against two equipment configurations with deterministic event simulation. Returns measured software outputs, queues and unfinished work. No hardware control or field-performance claim.',
  {baselineJson:z.string().max(2*1024*1024),candidateJson:z.string().max(2*1024*1024),seeds:operationsSeeds,includeTrace:z.boolean().optional()},
  async ({baselineJson,candidateJson,...args}) => json(executeOperationsTool('brain_operations_compare',{...args,baseline:operationsInput(baselineJson),candidate:operationsInput(candidateJson)})));
server.tool('brain_operations_propose',
  'Run a bounded local Grace experiment such as compare one lift against two, compare two shuttles against four, or close lift-1 for 600 seconds. Returns computed outcomes and saved input hashes.',
  {baselineJson:z.string().max(2*1024*1024),command:z.string().min(1).max(500),seeds:operationsSeeds},
  async ({baselineJson,...args}) => json(executeOperationsTool('brain_operations_propose',{...args,baseline:operationsInput(baselineJson)})));
server.tool('brain_operations_rank',
  'Compare up to twelve equipment alternatives using simulated throughput, unfinished work and entered equipment costs. Returns a nondominated set with source hashes. No purchase or execution.',
  {baselineJson:z.string().max(2*1024*1024),candidatesJson:z.string().max(2*1024*1024),seeds:operationsSeeds,minimumThroughput:z.number().min(0).max(1e6).optional()},
  async ({baselineJson,candidatesJson,...args}) => json(executeOperationsTool('brain_operations_rank',{...args,baseline:operationsInput(baselineJson),candidates:operationsInput(candidatesJson)})));

server.tool('brain_embodied_review',
  'Reproduce grip-trial metrics and matched controller comparisons from an exported native episode or study. Retains failures, model identity and sensory ablations. Review only; no hardware command or biological-learning claim.',
  {recordJson:z.string().max(32*1024*1024)},
  async ({recordJson})=>json(await reviewEmbodiedRecord(recordJson)));

server.registerTool('brain_robot_review', {
  title: 'Review a Robot Lab simulation',
  description: 'Check the original Robot Lab Save JSON export and recompute the local tabletop route, including blocked runs. Optional native mode also reruns the grip and learned selector. Offline review only. Does not authenticate the issuer, approve deployment or move hardware.',
  inputSchema: {
    recordJson: z.string().min(1).max(512 * 1024),
    recomputeNative: z.boolean().optional(),
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}, async args => json(await reviewRobotRecord(args)));

await server.connect(transport);
console.error('BrainSNN MCP server ready on stdio.');
