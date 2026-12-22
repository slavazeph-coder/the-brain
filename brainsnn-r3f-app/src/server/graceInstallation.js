import { z } from 'zod';
import { defaults, simulate } from '../../public/connect/installation/planner.mjs';
import { sampleRooms } from '../../public/connect/installation/fixtures.mjs';

// Deliberately no site, scan, sign-off, file or command inputs. Every call
// replays the same fictional hotel from scratch, even at the inspection stage.
export const INSTALLATION_SOURCE = Object.freeze({
  id: 'demo-hotel-installation',
  name: 'Hotel minibar installation',
  demo: true,
  disclaimer: 'Fictional hotel simulation. Dimensions, costs, approvals and inspection evidence are illustrative. No physical installation has been verified or authorized.',
});

const phases = ['survey', 'recheck', 'simulated approval', 'inspection', 'correction'];
const rooms = new Set(sampleRooms().map(row => row.room));
const stage = z.number().int().min(0).max(phases.length - 1);
const input = z.strictObject({
  stage: stage.optional().describe('Replay through 0 survey (default), 1 recheck, 2 simulated approval, 3 inspection or 4 correction. A hold can stop the replay earlier.'),
  room: z.number().int().min(301).max(1210).refine(n => rooms.has(n), 'Choose rooms 01–10 on floors 3–12.').optional()
    .describe('Optional detail for one fictional room, such as 304 or 1208. The plan always covers all 100 rooms.'),
  stock: z.number().int().min(0).max(200).optional().describe(`Available compact M30 units. Default ${defaults.stock}.`),
  budget: z.number().int().min(0).max(10000000).optional().describe(`Whole Canadian dollars for moves and changes. Default ${defaults.budget}.`),
});

const count = z.number().int().nonnegative();
const empty = z.null().describe('Unavailable at this stage.');
const dimension = count.or(empty);
const model = z.enum(['M30', 'M40']);
const action = z.enum(['direct', 'stock', 'modify', 'recheck']);
const roomDetail = z.object({
  room: count, sourceId: z.string(),
  dimensionsMm: z.object({ width: dimension, height: dimension, depth: dimension, swing: dimension,
    vent: dimension, service: dimension, route: dimension }),
  missing: z.array(z.string()), issue: z.string(), action, model: model.or(empty), stockId: z.string().or(empty),
  cost: count, hours: z.number(), reason: z.string(), problem: z.string(), verified: z.boolean(),
  alternatives: z.array(z.object({ action, feasible: z.boolean(), cost: count, hours: z.number(), reason: z.string() })),
  attempts: z.array(z.object({
    proof: z.object({ model, serial: z.string(), photoId: z.string(), signoff: z.string() }),
    problem: z.string(), verified: z.boolean(),
  })),
});
const output = z.object({
  source: z.object({ id: z.literal(INSTALLATION_SOURCE.id), name: z.string(), demo: z.literal(true), disclaimer: z.string() }),
  principal: z.literal('Grace'), simulationOnly: z.literal(true), physicalValidated: z.literal(false),
  hardwareCommands: z.literal(false), paidModelCalls: z.literal(0), executed: z.literal(false),
  planId: z.string(), requestedStage: stage, stage, phase: z.enum(phases),
  options: z.object({ stock: count, budget: count, moveCost: count, modifyCost: count }),
  totalRooms: z.literal(100),
  counts: z.object({ direct: count, stock: count, modify: count, recheck: count, verified: count }),
  currency: z.literal('CAD'), cost: count, hours: z.number(), budgetShortfall: count,
  baseline: count.describe('Illustrative allowance for custom work in each resolved nonstandard room.'),
  savings: z.number().describe('Difference from the illustrative allowance for resolved rooms only.'),
  hold: z.string(), heldRooms: z.array(z.object({ room: count, problem: z.string() })),
  room: roomDetail.or(empty), demoUrl: z.string(),
});

export const installationTool = {
  name: 'plan_hotel_installation',
  title: 'Grace · Rehearse 100 hotel minibar installations',
  description: 'Fictional hotel simulation only. Compare standard fits, compact substitutions and proposed cabinet changes. Explain missing dimensions, budget holds and failed inspections. Ask about room 1208 at stages 3 and 4 to compare a rejected unit with its correction. Report only simulated verification. This cannot read a site, authorize work or place orders.',
  inputSchema: input,
  outputSchema: output,
  run(args) {
    const { room, stage: requestedStage = 0, ...options } = input.parse(args);
    const result = simulate(requestedStage, options);
    const detail = result.rows.find(row => row.room === room);
    // Project one room at most. Never pass through a raw survey or proof batch.
    return output.parse({
      ...result, source: INSTALLATION_SOURCE, principal: 'Grace', executed: false, paidModelCalls: 0,
      requestedStage, phase: phases[result.stage], totalRooms: result.rows.length, currency: 'CAD',
      budgetShortfall: Math.max(0, result.cost - result.options.budget),
      heldRooms: result.rows.filter(row => row.problem),
      room: detail ? { ...detail, dimensionsMm: detail.dimensions } : null,
      demoUrl: 'https://www.brainsnn.com/connect/installation/',
    });
  },
};
