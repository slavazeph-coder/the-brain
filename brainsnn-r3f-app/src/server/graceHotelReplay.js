import { compareWorkforce } from '../../public/connect/replay/workforce-plan.mjs';
import { canRehearse, rehearseHandoff } from '../../public/connect/replay/continuity.mjs';
import { z } from 'zod';
import { HOTEL_LINEN_PROMPT, REPLAY_PATH } from '../place/connectPages.js';
import { faults } from '../../public/connect/replay/signals.mjs';
import { defaults, runGrace } from '../../public/connect/replay/grace.mjs';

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
const input = settings.extend({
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
    fault: input.shape.fault,
    speed: z.number(), margin: z.number(), hourlyCost: z.number(), robotHourlyCost: z.number(),
  }),
  wait: forecast, detour: forecast, selected: forecast,
  specialties: z.array(z.object({ name: z.string(), detail: z.string() })),
  demoUrl: z.string().describe('Opens the interactive sample with the same simulation settings.'),
});

// One fixed hotel and one matched campaign per request. Zod projects just
// the comparison from the result, excluding geometry and full trial artifacts.
export const hotelReplayTool = {
  name: 'replay_hotel',
  title: 'Grace · Replay the hotel linen run',
  description: 'Use for the fictional hotel only. Ask Grace to compare waiting for staff with taking a detour. Report on-time shifts, estimated costs in USD, staff interventions per 100 trips and any hold. A ready simulation does not authorize a trial. No real site data or robot controls. With successor, report continuity.acceptedForReview separately from the original plan status. With workforce, report round-trip timing and active costs separately from the one-way forecast. No payroll or collision claims.',
  inputSchema: input,
  outputSchema: output,
  run(args) {
    const { successor, workforce: crew, ...options } = input.parse(args);
    const result = runGrace(options);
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
    const query = new URLSearchParams({ target: String(targetMinutes), trips: String(trips) });
    for (const key of ['fault', 'cart', 'budget', 'obstructionPercent', 'clearanceSeconds']) {
      if (config[key] !== defaults[key]) query.set(key, String(config[key]));
    }
    if (withoutHelp !== defaults.withoutHelp) query.set('noHelp', withoutHelp ? '1' : '0');
    if (crew) {
      for (const [key,value] of Object.entries(crew)) if (value !== undefined) query.set('crew_' + key,String(value));
    }
    if (successor) {
      query.set('format', successor.model);
      query.set('profile', successor.robot);
      query.set('proposal', successor.route);
    }
    return output.parse({
      source: HOTEL_SOURCE, principal: result.principal, decisionId: result.id, receiptId: receipt.receiptId,
      ...(continuity ? { continuity } : {}),
      ...(workforce ? { workforce } : {}),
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
      demoUrl: `https://www.brainsnn.com${REPLAY_PATH}?${query}${crew ? '#workforce' : successor ? '#continuity' : ''}`,
    });
  },
};

export function registerHotelPrompt(server) {
  server.registerPrompt('hotel_linen_run', { title: 'Compare hotel linen routes', description: HOTEL_LINEN_PROMPT }, () => ({
    messages: [{ role: 'user', content: { type: 'text', text: HOTEL_LINEN_PROMPT } }],
  }));
}
