import { z } from 'zod';
import { runScenarios } from '../../public/pallet-study/scenarios.mjs';
import { defaults } from '../../public/pallet-study/engine.mjs';
import { plan, advise, modelName, option } from '../../public/pallet-study/study.mjs';

// Only a bounded example is accessible over public MCP. Footage, quotes,
// reviewed timestamps and the benchmark reader stay outside this endpoint.
export const PALLET_SOURCE = 'demo-pallet-shift';
const inputSchema = z.strictObject({
  syntheticShifts: z.number().int().min(8).max(100).optional().describe('Paired synthetic stress tests across all twelve fleets. No field data or learning.'),
  seed: z.number().int().min(0).max(4294967295).optional().describe('Random seed for the optional stress test.'),
  moves: z.number().int().min(1).max(500).optional().describe('Example shift backlog, up to 500 pallets.'),
  shiftHours: z.number().int().min(1).max(24).optional(),
  loadKg: z.number().int().min(1).max(10000).optional().describe('Combined pallet and load mass in kilograms.'),
  distanceM: z.number().min(1).max(1000).optional().describe('One-way travel distance in metres.'),
  manualSec: z.number().min(1).max(3600).optional().describe('Example full manual cycle, including return.'),
  recoverablePct: z.number().min(0).max(100).optional().describe('Percent of freed hours that actually reduce payroll.'),
  downtimePct: z.number().min(0).max(100).optional(),
});
const absent = z.null().describe('Unavailable for excluded fleets or when payback is impossible.');
const nullable = z.number().or(absent);
const outputSchema = z.object({
  source: z.literal(PALLET_SOURCE), principal: z.literal('Grace'), simulationOnly: z.literal(true),
  hardwareCommands: z.literal(false), physicalValidated: z.literal(false), example: z.literal(true),
  status: z.enum(['hold','compare']), candidate: z.string().or(absent), reason: z.string(),
  assumptions: z.object({
    moves:z.number(), shiftHours:z.number(), loadKg:z.number(), distanceM:z.number(), manualSec:z.number(),
    shiftsYear:z.number(), laborUsd:z.number(), setupUsd:z.number(), downtimePct:z.number(),
    oversightPct:z.number(), recoverablePct:z.number(),
  }),
  disclaimer: z.string(), openExample: z.string(),
  stress: z.object({
    count:z.number(), seed:z.number(), basis:z.string(),
    summary:z.array(z.object({
      id:z.string(),size:z.number(),covered:z.number(),eligibleCount:z.number(),coveragePct:z.number(),
      meanSavingsUsd:z.number(),meanNet3yrUsd:z.number(),worstIndex:z.number(),worstUnmet:z.number(),
    })),
  }).optional(),
  options: z.array(z.object({
    id:z.string(), model:z.string(), trucks:z.number(), exclusion:z.string(),
    completed:z.number(), manualMoves:z.number(), waitingMinutes:nullable, freedHoursPerYear:nullable,
    annualSavingsUsd:nullable, upfrontUsd:nullable, netThreeYearsUsd:nullable, paybackMonths:nullable,
  })),
});

export const palletTool = {
  name:'compare_pallet_fleets',
  title:'Grace · Compare automated forklift fleets',
  description:'Compare one to four AGILOX, Seegrid and VisionNav trucks on a fictional pallet route. Report holds, assumptions and remaining manual work. Cash recovery and prices are illustrations. Never authorize a purchase or movement. Optionally stress-test the example with syntheticShifts and seed. Use the browser for private video and approved learning.',
  inputSchema, outputSchema,
  async run(args) {
    const {syntheticShifts,seed=42,...fields}=inputSchema.parse(args);
    const assumptions = {...defaults, ...fields};
    const study = plan(assumptions);
    const { best, rows } = study;
    const stress=syntheticShifts ? await runScenarios(assumptions,study.fleet,{seed,count:syntheticShifts}) : null;
    const candidate = best.eligible && best.unmet === 0 && best.net3yrUsd > 0 ? option(best) : null;
    return outputSchema.parse({
      source:PALLET_SOURCE, principal:'Grace', simulationOnly:true, hardwareCommands:false, physicalValidated:false,
      example:true, status:candidate ? 'compare':'hold', candidate, reason:advise(study).join('. '), assumptions,
      disclaimer:'Fictional warehouse. Operating speeds, staffing and USD costs are examples. Verify the site and supplier quotes. No equipment connection, purchase or approval.',
      openExample:'https://www.brainsnn.com/pallet-study.html',
      ...(stress ? {stress:{...stress,basis:'Equal-weight synthetic disruptions. Coverage is the share fully served. Costs assume USD. Indices start at zero. The candidate describes the base shift only.'}} : {}),
      options:rows.map(row=>{
        const amount = n => row.eligible && n != null ? Math.round(n*100)/100 : null;
        return {
          id:option(row), model:modelName(row.profile), trucks:row.size, exclusion:row.reason,
          completed:row.completed, manualMoves:row.unmet, waitingMinutes:amount(row.waitSec/60),
          freedHoursPerYear:amount(row.freedHours), annualSavingsUsd:amount(row.savingsUsd),
          upfrontUsd:amount(row.capexUsd), netThreeYearsUsd:amount(row.net3yrUsd), paybackMonths:amount(row.paybackMonths),
        };
      }),
    });
  },
};
