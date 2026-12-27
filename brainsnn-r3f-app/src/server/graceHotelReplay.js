import { exampleRoomStudy } from '../../public/connect/replay/room-study.mjs';
import { compareTaskTrials, hotelTaskExample } from '../../public/connect/replay/task-trials.mjs';
import { compareWorkforce } from '../../public/connect/replay/workforce-plan.mjs';
import { canRehearse, rehearseHandoff } from '../../public/connect/replay/continuity.mjs';
import { z } from 'zod';
import { HOTEL_LINEN_PROMPT, REPLAY_PATH } from '../place/connectPages.js';
import { faults } from '../../public/connect/replay/signals.mjs';
import { defaults, runGrace } from '../../public/connect/replay/grace.mjs';
import { runHotelMulticamTrial } from '../../public/connect/replay/multicam-trial.mjs';
import { warehouseValidation } from '../../public/connect/replay/multicam-benchmark-summary.mjs';
import { runContinuityTrial } from '../../public/connect/replay/model-robot-continuity.mjs';
import { continuityModelEvidence } from '../../public/connect/replay/continuity-model-evidence.mjs';
import { continuityModelEvidence as continuityCameraModelEvidence } from '../../public/connect/replay/continuity-camera-model-evidence.mjs';
import { trackingFeedbackFromReport } from '../../public/connect/replay/tracking-feedback.mjs';
import { reviewFile } from '../../public/connect/replay/workflow.mjs';

// This fixture is separate from the building and its evidence. Neither the
// caller nor a connector record can supply a site, a command or a model.
export const HOTEL_SOURCE = Object.freeze({
  id: 'demo-hotel-linen',
  name: 'Hotel linen run',
  demo: true,
  disclaimer: 'Fictional hotel simulation. Costs and interventions are estimates. No field trial, authorization, robot command or payment.',
});

const settings = z.strictObject({
  trips: z.number().int().min(1).max(256).optional().describe('One-way linen deliveries per shift. Default 24.'),
  targetMinutes: z.number().int().min(1).max(1440).optional().describe('Deadline in minutes for the whole shift. Default 35.'),
  fault: z.enum(faults).optional().describe('Simulate a camera blackout, position drift, stop signal, timeout without handoff or route mismatch. Each holds the plan.'),
  cart: z.enum(['blocked', 'clear', 'unknown']).optional().describe('Blocked models a recurring cart. Use unknown when the cart is out of sight.'),
  withoutHelp: z.boolean().optional().describe('Require a route independent of staff clearance. Default true.'),
  obstructionPercent: z.number().min(0).max(100).optional().describe('Chance of encountering the cart per trip. Default 35 percent.'),
  clearanceSeconds: z.number().min(0).max(3600).optional().describe('Assumed average wait for staff clearance in seconds. Default 90.'),
  budget: z.number().min(0).max(1000000).optional().describe('Illustrative US dollars available per shift. Default 10.'),
});

const workforceInput = z.strictObject({
  staff: z.number().int().min(1).max(8).optional(),
  robots: z.number().int().min(1).max(6).optional(),
  guests: z.number().int().min(0).max(30).optional().describe('Guest crossings per minute.'),
  station: z.enum(['pickup','service']).optional().describe('Service stages robots at a 20% relay.'),
  walkSpeed: z.number().min(.5).max(2.5).optional(),
  seed: z.number().int().min(1).max(999999).optional(),
});
const taskScenario = z.enum(['standard','tight-passage']);
const roomSettings = z.strictObject({
  profile:z.enum(['full','limited']).optional(),
  condition:z.enum(['clear','personal','occupied','blocked']).optional(),
});
const input = settings.extend({
  roomLesson:roomSettings.optional().describe('Rehearse the fictional Room 101 housekeeping lesson. No uploads, people or commands.'),

  taskStudy: taskScenario.optional().describe('Compare KEENON and Pudu using the fixed 120-second example. Open the demo to analyze a video privately.'),
  workforce: workforceInput.optional().describe('Include a separate round-trip comparison with manual delivery on the current path. Send {} for defaults.'),
  successor: z.strictObject({
    model: z.enum(['openai','anthropic','gemini']),
    robot: z.enum(['pudu','keenon','gausium']),
    route: z.enum(['detour','direct']),
  }).optional().describe('Optional CRUMB simulation of a replacement on the default hotel run. Use a response format, robot profile and proposed route. No inference or equipment access.'),
});

const absent = z.null().describe('Not available for this scenario.');
const metric = z.number().or(absent);
const strategy = z.enum(['detour', 'wait', 'direct']);
const forecast = z.object({
  strategy, successfulShifts: z.number().int(), lateShifts: z.number().int(), blockedShifts: z.number().int(),
  p95Seconds: metric, meanSeconds: metric, meetsTarget: z.boolean(), clearanceRequired: z.boolean(),
  currency: z.literal('USD'), shiftCost: metric, costPerJob: metric, withinBudget: z.boolean(), interventionsPer100: metric,
}).or(absent);

const output = z.object({
  source: z.object({ id: z.literal(HOTEL_SOURCE.id), name: z.string(), demo: z.literal(true), disclaimer: z.string() }),
  principal: z.literal('Grace'), simulationOnly: z.literal(true), hardwareCommands: z.literal(false),
  paidModelCalls: z.literal(0), physicalValidated: z.literal(false), executed: z.literal(false),
  decisionId: z.string(), receiptId: z.string(), status: z.enum(['ready', 'hold', 'review']),
  reason: z.string(), summary: z.string(), strategy: strategy.or(absent), blocked: z.boolean(),
  assumptions: z.array(z.string()), shiftsPerPolicy: z.number().int(),
  roomLesson: z.strictObject({
    lessonId:z.string(), principal:z.literal('Grace'), simulationOnly:z.literal(true), hardwareAuthorized:z.literal(false),
    source:z.literal('sample'),profile:roomSettings.shape.profile,condition:roomSettings.shape.condition,
    steps:z.array(z.object({skill:z.string(),reason:z.string(),status:z.enum(['simulated','hold']),simMs:z.number()})),
    summary:z.object({completed:z.number(),held:z.number(),simulationMs:z.number(),manualMs:z.number(),unassisted:z.boolean()}),
    note:z.string(),
  }).optional(),
  taskStudy: z.object({
    id:z.string(), simulationOnly:z.literal(true), executionAllowed:z.literal(false),
    scenario:taskScenario, example:z.literal(true), assumptions:z.string(),
    staffOnlyMonthlyUsd:z.number(), tied:z.boolean(), recommended:z.enum(["Keenon","Pudu"]).or(absent),
    rows:z.array(z.object({
      brand:z.string(), model:z.string(), status:z.enum(['review','hold']), reason:z.string(),
      planId:z.string(), receiptId:z.string(), completed:metric, elapsedMinutes:metric,
      hoursSavedMonthly:metric, costMonthlyUsd:metric, netMonthlyUsd:metric, firstYearNetUsd:metric,
    })),
  }).optional(),
  workforce: z.strictObject({
    simulationOnly: z.literal(true), executionAllowed: z.literal(false),
    status: z.enum(['review','hold']), reason: z.string(),
    comparison: z.strictObject({
      input: workforceInput.required(), completed: z.number(), elapsedSeconds: z.number(), staffMinutes: z.number(),
      baselineMinutes: z.number(), baselineElapsedSeconds: z.number(), baselineCompleted: z.number(),
      waitSeconds: z.number(), conflicts: z.number(), savedMinutes: z.number(), netUsd: z.number(),
      shiftUsd: z.number(), aboveBudget: z.boolean(),
      suggested: z.object({robots:z.number(),station:z.string()}).nullable(),
    }).nullable(),
  }).optional(),
  continuity: z.object({
    model: z.string(), robot: z.string(), route: z.string(), acceptedForReview: z.boolean(),
    reasons: z.array(z.string()), executionAllowed: z.literal(false),
    previousRouteRejected: z.boolean(), handoff: z.string().or(absent),
    replacementPlan: z.string().or(absent), simulationOnly: z.literal(true),
  }).optional(),
  settings: settings.required().extend({
    fault: settings.shape.fault,
    speed: z.number(), margin: z.number(), hourlyCost: z.number(), robotHourlyCost: z.number(),
  }),
  wait: forecast, detour: forecast, selected: forecast,
  specialties: z.array(z.object({ name: z.string(), detail: z.string() })),
  demoUrl: z.string().describe('Opens the interactive sample with the same simulation settings.'),
});

function hotelDemoUrl(config, anchor = '', successor, crew, taskStudy) {
  const query = new URLSearchParams({target:String(config.targetMinutes),trips:String(config.trips)});
  for (const key of ['fault','cart','budget','obstructionPercent','clearanceSeconds']) {
    if (config[key] !== defaults[key]) query.set(key,String(config[key]));
  }
  if (config.withoutHelp !== defaults.withoutHelp) query.set('noHelp',config.withoutHelp?'1':'0');
  if (taskStudy) query.set('taskStudy',taskStudy);
  for (const [key, value] of Object.entries(crew ?? {})) {
    if (value !== undefined) query.set('crew_' + key, String(value));
  }
  if (successor) {
    query.set('format', successor.model);
    query.set('profile', successor.robot);
    query.set('proposal', successor.route);
  }
  return `https://www.brainsnn.com${REPLAY_PATH}?${query}${anchor}`;
}

// One fixed hotel and one matched campaign per request. Zod projects just
// the comparison from the result, excluding geometry and full trial artifacts.
export const hotelReplayTool = {
  name: 'replay_hotel',
  title: 'Grace · Replay the hotel linen run',
  description: 'Use for the fictional hotel only. Ask Grace to compare waiting for staff with taking a detour. Report on-time shifts, estimated costs in USD, staff interventions per 100 trips and any hold. A ready simulation does not authorize a trial. No real site data or robot controls. With successor, report continuity.acceptedForReview separately from the original plan status. With workforce, report round-trip timing and active costs separately from the one-way forecast. With roomLesson, report Room 101 holds separately from the linen route and explain that the example teaches only simulated steps. With taskStudy, separate estimated payroll savings on the two-minute example from actual outcomes. Never recommend a held run. No payroll or collision claims.',
  inputSchema: input,
  outputSchema: output,
  run(args) {
    const { successor, workforce: crew, taskStudy: scenario, roomLesson:lesson, ...options } = input.parse(args);
    const result = runGrace(options);
    const room = lesson && exampleRoomStudy(lesson.profile, result.blocked ? 'blocked' : lesson.condition);
    const roomLink = room && new URLSearchParams({roomHand:room.profile,roomState:room.condition});
    let taskStudy;
    if (scenario) {
      const trial = compareTaskTrials(result, hotelTaskExample, {scenario});
      taskStudy = {
        id:trial.id, simulationOnly:true, executionAllowed:false, scenario, example:true,
        staffOnlyMonthlyUsd:trial.manual.costMonthlyUsd, tied:trial.tied, recommended:trial.recommended, rows:trial.rows,
        assumptions:'Separate two-minute example with two workers, 90 shifts per month and 50% payroll recovery. Two robots at USD 3 per runtime hour each. No lease, setup or remote charges. No video or field data.',
      };
    }
    let workforce;
    if (crew) {
      const limits = { simulationOnly: true, executionAllowed: false };
      if (result.blocked || result.strategy === 'wait') {
        workforce = { ...limits, status:'hold', reason:'Choose a confirmed detour or direct path with no route hold.', comparison:null };
      } else {
        const {input, result: timing, baseline, trial, suggested} = compareWorkforce(result,crew);
        const {status,reason,...metrics}=timing;
        workforce = { ...limits, status, reason, comparison: {
          input, ...metrics, baselineElapsedSeconds: baseline.elapsed, baselineCompleted:baseline.completed,
          shiftUsd: Math.round(trial.cost*100)/100, aboveBudget:trial.cost>result.config.budget,
          suggested: suggested ? { robots:suggested.robots, station:suggested.station } : null,
        }};
      }
    }
    let continuity;
    if (successor) {
      const replay = canRehearse(result) ? rehearseHandoff({
        plan: result, model: successor.model, robot: successor.robot, shortcut: successor.route === 'direct',
      }) : null;
      continuity = {
        ...successor, acceptedForReview: replay?.verdict.ok ?? false,
        reasons: replay?.verdict.reasons ?? ['requires-default-hotel-run'],
        previousRouteRejected: replay?.stale.ok === false,
        handoff: replay?.handoff ?? null, replacementPlan: replay?.replacementPlan ?? null,
        executionAllowed: false, simulationOnly: true,
      };
    }
    const { config, receipt } = result;
    const { trips, targetMinutes, cart, withoutHelp, obstructionPercent, clearanceSeconds, budget,
      speed, margin, hourlyCost, robotHourlyCost } = config;
    return output.parse({
      source: HOTEL_SOURCE, principal: result.principal, decisionId: result.id, receiptId: receipt.receiptId,
      ...(continuity ? { continuity } : {}),
      ...(workforce ? { workforce } : {}),
      ...(taskStudy ? { taskStudy } : {}),
      ...(room ? {roomLesson:{
        lessonId:room.lessonId, principal:room.principal,source:room.source,simulationOnly:true, hardwareAuthorized:false,
        profile:room.profile, condition:room.condition, steps:room.steps,summary:room.summary,
        note:'Animated instructor. Assumed hand profiles and timing only. Keep held steps with staff. No field evidence, camera input or physical learning.',
      }} : {}),
      status: result.status, reason: result.reason,
      summary: continuity ? result.summary + (continuity.acceptedForReview
        ? ' Grace accepted the simulated replacement for review only.'
        : ' Grace held the simulated replacement. Do not use it.') : result.summary,
      strategy: result.blocked ? null : result.strategy, blocked: result.blocked,
      settings: { trips, targetMinutes, cart, withoutHelp, obstructionPercent, clearanceSeconds, budget,
        ...(config.fault ? {fault: config.fault} : {}),
        speed, margin, hourlyCost, robotHourlyCost },
      assumptions: receipt.assumptions, shiftsPerPolicy: receipt.shiftsPerPolicy,
      wait: result.blocked ? null : result.wait, detour: result.blocked ? null : result.detour, selected: result.blocked ? null : result.selected, specialties: result.specialties,
      simulationOnly: result.simulationOnly, hardwareCommands: result.hardwareCommands,
      paidModelCalls: result.paidModelCalls, physicalValidated: result.physicalValidated, executed: result.executed,
      demoUrl: room ? `https://www.brainsnn.com${REPLAY_PATH}?${roomLink}#room-101` : hotelDemoUrl(config, scenario ? '#task-trial' : crew ? '#workforce' : successor ? '#continuity' : '', successor, crew, scenario),
    });
  },
};

const cameraTrialInput = settings.extend({scenario:z.enum(['handoff','dropout']).optional()});
const trackingMetrics = z.object({idf1:z.number(),idSwitches:z.number().int(),positionRmseM:metric,precision:z.number(),recall:z.number(),
  truthSamples:z.number().int(),matchedSamples:z.number().int(),missedSamples:z.number().int(),falsePositiveSamples:z.number().int(),idTruePositiveSamples:z.number().int()});
const cameraReport = z.object({reportId:z.string(),cameraCount:z.number().int(),metrics:trackingMetrics,
  continuity:z.object({crossCameraHandoffs:z.number().int(),ambiguousTicks:z.number().int(),missingTicks:z.number().int(),maxGapSeconds:z.number()}),
  outcome:z.object({status:z.enum(['complete','hold']),findings:z.array(z.string()),delivery:z.object({pickupConfirmed:z.boolean(),handoffConfirmed:z.boolean(),elapsedSeconds:metric,confirmedTraversals:z.number().int()})})});
const trialHeader = z.object({source:output.shape.source,principal:z.literal('Grace'),simulationOnly:z.literal(true),hardwareCommands:z.literal(false),
  physicalValidated:z.literal(false),executed:z.literal(false),paidModelCalls:z.literal(0),planId:z.string(),receiptId:z.string(),forecastStatus:z.enum(['ready','hold','review']),demoUrl:z.string()});
const headerFor = (plan,anchor) => ({source:HOTEL_SOURCE,principal:'Grace',simulationOnly:true,hardwareCommands:false,physicalValidated:false,
  executed:false,paidModelCalls:0,planId:plan.id,receiptId:plan.receipt.receiptId,forecastStatus:plan.status,demoUrl:hotelDemoUrl(plan.config,anchor)});

const warehouseReport=z.object({source:z.string(),dataset:z.string(),release:z.string(),periodSeconds:z.number(),hz:z.number(),cameras:z.array(z.string()),
  overallIdf1:z.number(),idSwitches:z.number().int(),positionRmseM:z.number(),minimumIdf1:z.number(),maximumIdSwitches:z.number().int(),status:z.literal('hold')});
const cameraOutput = trialHeader.extend({scenario:z.enum(['handoff','dropout']),status:z.enum(['complete','hold']),reason:z.string(),report:cameraReport.nullable(),warehouseValidation:warehouseReport});
export const hotelMulticamTool = {
  name:'test_hotel_multicam',title:'Grace · Test hotel multi-camera tracking',
  description:'Run a repeatable three-camera fictional hotel tracking experiment, either a handoff or dropout. It measures synthetic asset identity, position and one traversal. A complete traversal is not a completed shift or approval. No video, live cameras, person identities, physical commands or paid inference.',
  inputSchema:cameraTrialInput,outputSchema:cameraOutput,
  run(args) {
    const {scenario='handoff',...config}=cameraTrialInput.parse(args);
    const plan=runGrace(config);
    const header=headerFor(plan,'#multicam-trial');
    if (plan.blocked) return cameraOutput.parse({...header,scenario,status:'hold',reason:plan.reason,report:null,warehouseValidation});
    const report=runHotelMulticamTrial(plan,{scenario});
    return cameraOutput.parse({...header,scenario,status:report.outcome.status,reason:report.outcome.status==='hold'
      ? 'Hold the next simulation and review the missing or uncertain observation.' : 'One simulated traversal was confirmed. Record a whole shift separately.',report,warehouseValidation});
  },
};

const continuityTrialInput = settings.extend({scenario:z.enum(['standard','tight-passage']).optional(),
  cameraDropout:z.boolean().optional().describe('Simulate reviewing a missing camera handoff before comparing the models and robot brands.')});
const modelRun=z.object({model:z.string(),provider:z.string(),execution:z.enum(['recorded-local','adapter-fixture']),contextSha256:z.string(),accepted:z.boolean(),
  mutationRejected:z.boolean(),action:z.string(),responseSha256:z.string()});
const robotRun=z.object({brand:z.string(),model:z.string(),planId:z.string(),receiptId:z.string(),widthM:z.number(),depthM:z.number(),speedMps:z.number(),
  marginM:z.number(),status:z.enum(['ready','hold','review']),strategy:z.string(),onTimeShifts:metric,totalShifts:z.number().int(),distanceM:metric,shiftCostUsd:metric,approval:z.string()});
const continuityOutput=trialHeader.extend({scenario:z.enum(['standard','tight-passage']),mission:z.object({trips:z.number().int(),targetMinutes:z.number(),budget:z.number(),withoutHelp:z.boolean()}),
  missionSha256:z.string(),contextSha256:z.string(),historySha256:z.string(),reviewedDecision:z.string(),approval:z.string(),passageWidthM:metric,
  modelQualification:z.enum(['staff-intervention','camera-dropout']),
  trackingReference:z.object({planId:z.string(),receiptId:z.string(),reportId:z.string(),outcome:z.enum(['complete','hold'])}).nullable(),
  modelRuns:z.array(modelRun),robotRuns:z.array(robotRun),reportSha256:z.string(),note:z.string()});
export const hotelContinuityTool={
  name:'test_hotel_continuity',title:'Grace · Compare model and robot continuity',
  description:'Compare two robot-brand planning envelopes on the same fictional hotel mission. Shows two earlier recorded local AI model checks and current deterministic adapter checks; does not call those models live or reuse approval. A private outcome or live device cannot be supplied to this public simulation.',
  inputSchema:continuityTrialInput,outputSchema:continuityOutput,
  run(args) {
    const {scenario='standard',cameraDropout=false,...config}=continuityTrialInput.parse(args);
    let plan=runGrace(config),review=null;
    if (cameraDropout && !plan.blocked) {
      const trackingFeedback=trackingFeedbackFromReport(plan,runHotelMulticamTrial(plan,{scenario:'dropout'}));
      plan=runGrace({...plan.config,cart:'unknown'});
      review=reviewFile(plan,null,{source:null,trackingFeedback});
    }
    const report=runContinuityTrial(plan,{review,recorded:continuityModelEvidence,recordedCamera:continuityCameraModelEvidence,scenario});
    return continuityOutput.parse({...report,...headerFor(plan,'#continuity-panel'),note:'Recorded model executions use their original qualification context. Current adapter checks and robot simulations use this request. Every robot trial requires fresh review.'});
  },
};

export const hotelTools=Object.freeze([hotelReplayTool,hotelMulticamTool,hotelContinuityTool]);

export function registerHotelPrompt(server) {
  server.registerPrompt('hotel_linen_run', { title: 'Compare hotel linen routes', description: HOTEL_LINEN_PROMPT }, () => ({
    messages: [{ role: 'user', content: { type: 'text', text: HOTEL_LINEN_PROMPT } }],
  }));
}
