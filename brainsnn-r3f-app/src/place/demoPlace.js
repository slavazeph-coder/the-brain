import { PLACE_SCHEMA } from './placeRecord.js';

/**
 * Maple Court: a made-up building for trying the connector in Claude or
 * ChatGPT without an account, and the account an app-directory reviewer uses.
 *
 * It is deliberately uneven, because real records are. The basement and unit
 * 3B were walked and photographed; 4B was not entered, so its own valves are
 * unknown and its breaker panel is estimated from 3B's floor plan. That gap is
 * what the demo is for: the right answer to "water is coming through the
 * ceiling in 4B, where's the shutoff?" is the B-stack riser, which is on
 * record, and an honest "4B's own valves are not recorded yet".
 *
 * Phone numbers use 555-01xx, the range reserved for fiction. Brands are Acme.
 */

const WALK = '2026-12-12';
const MANAGER = 'Building manager';
const photo = (n, caption = '') => `photo:walk-${WALK}/${String(n).padStart(3, '0')}${caption ? ` ${caption}` : ''}`;
const seen = (value, evidence, at = WALK, by = MANAGER) => ({ value, status: 'observed', by, at, evidence });
const inferred = (value, basis, at = WALK, by = MANAGER) => ({ value, status: 'estimated', by, at, basis });
const unknown = (next) => ({ value: null, status: 'unknown', next });

const A_STACK = ['1A', '2A', '3A', '4A'];
const B_STACK = ['1B', '2B', '3B', '4B'];
const ALL_UNITS = ['1A', '1B', '2A', '2B', '3A', '3B', '4A', '4B'];
const SAME_PLAN_AS_3B = 'Same floor plan as 3B, where the panel was photographed in the hall closet. 4B has not been walked.';

/** @template T @param {T} value @returns {T} */
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

export const DEMO_PLACE = deepFreeze({
  schema: PLACE_SCHEMA,
  id: 'demo-maple-court',
  demo: true,
  disclaimer: 'Maple Court is a made-up demo building. Its names, phone numbers and equipment are invented so anyone can try the connector.',
  name: 'Maple Court',
  kind: 'Eight-unit apartment building',
  address: 'Demo building, no real address',
  floors: 4,
  units: ALL_UNITS,
  contacts: [
    { role: 'Building manager', phone: '555-0142', hours: 'Weekdays 8:00 to 17:00' },
    { role: 'On-call maintenance', phone: '555-0199', hours: 'Evenings, nights and weekends' },
  ],
  emergency: 'Fire, smoke or anyone hurt: call 911. Gas smell: leave the building first, then call the gas utility emergency line or 911 from outside.',
  safety: {
    water: 'If water is near outlets, light fixtures or a breaker panel, stay out of it and call the on-call number before touching anything electrical.',
    gas: 'If you smell gas, leave the building now and keep others out. Do not flip switches, use phones or light anything inside. Call the gas utility emergency line or 911 from outside. The meter valve is for the utility or emergency crews.',
    electric: 'Sparks, smoke or a burning smell: call 911. Do not touch a panel that is wet, hot or buzzing.',
  },
  walks: [
    {
      id: `walk-${WALK}`,
      at: WALK,
      by: MANAGER,
      covered: 'Basement utility room, electrical room, exterior meters and unit 3B',
      notCovered: 'All other unit interiors, including 4B',
      photos: 46,
    },
  ],
  shutoffs: [
    {
      id: 'sh-water-main',
      utility: 'water',
      label: 'Main water shutoff',
      serves: ALL_UNITS,
      location: seen('Basement utility room, on the incoming pipe at the north wall, just before the meter. Blue lever handle.', photo(14)),
      steps: ['Turn the blue lever a quarter turn so it sits across the pipe.', 'This stops water to all eight units. Tell residents.'],
    },
    {
      id: 'sh-riser-a',
      utility: 'water',
      label: 'A-stack riser valve',
      serves: A_STACK,
      location: seen('Basement utility room, behind the boiler: the left vertical pipe marked A, red handle.', photo(19)),
      steps: ['Turn the red handle clockwise until it stops.', 'This stops water to 1A, 2A, 3A and 4A only.'],
    },
    {
      id: 'sh-riser-b',
      utility: 'water',
      label: 'B-stack riser valve',
      serves: B_STACK,
      location: seen('Basement utility room, behind the boiler: the right vertical pipe marked B, red handle.', photo(21)),
      steps: ['Turn the red handle clockwise until it stops.', 'This stops water to 1B, 2B, 3B and 4B only.'],
    },
    {
      id: 'sh-3b-fixtures',
      utility: 'water',
      label: 'Unit 3B fixture valves',
      serves: ['3B'],
      location: seen('Under the kitchen sink and behind the toilet. Small oval handles.', photo(33)),
      steps: ['Turn each oval handle clockwise until it stops.', 'This stops water to that fixture only.'],
    },
    {
      id: 'sh-4b-fixtures',
      utility: 'water',
      label: 'Unit 4B fixture valves',
      serves: ['4B'],
      location: unknown('Not tagged yet: 4B was not entered on the last walk. Use the B-stack riser valve until they are photographed.'),
      steps: [],
    },
    {
      id: 'sh-gas-meter',
      utility: 'gas',
      label: 'Gas meter valve',
      serves: ALL_UNITS,
      location: seen('Outside, north wall, at the gas meter. The valve is on the pipe before the meter.', photo(6)),
      steps: ['For the gas utility or emergency crews. If you smell gas, leave and call from outside.'],
    },
    {
      id: 'sh-electric-main',
      utility: 'electric',
      label: 'Main electrical disconnect',
      serves: ALL_UNITS,
      location: seen('Basement electrical room, gray cabinet labeled MAIN, top handle.', photo(9)),
      steps: ['Pull the MAIN handle down to OFF.', 'This cuts power to the whole building, including the sump pump and hallway lights.'],
    },
    {
      id: 'sh-3b-panel',
      utility: 'electric',
      label: 'Unit 3B breaker panel',
      serves: ['3B'],
      location: seen('Hall closet by the 3B entry door, at shoulder height.', photo(35)),
      steps: ['Switch off the breaker for the affected circuit, or the main breaker at the top for the whole unit.'],
    },
    {
      id: 'sh-4b-panel',
      utility: 'electric',
      label: 'Unit 4B breaker panel',
      serves: ['4B'],
      location: inferred('Hall closet by the 4B entry door.', SAME_PLAN_AS_3B),
      steps: ['Switch off the breaker for the affected circuit, or the main breaker at the top for the whole unit.'],
    },
  ],
  assets: [
    {
      id: 'as-boiler',
      type: 'boiler',
      name: 'Boiler',
      aliases: ['heat', 'heating', 'furnace', 'radiator', 'radiators'],
      unit: null,
      location: seen('Basement utility room, center of the room.', photo(17)),
      facts: {
        make: seen('Acme Heating', photo(18, 'rating plate')),
        model: seen('AH-199', photo(18, 'rating plate')),
        serial: seen('AH199-1406-22817', photo(18, 'rating plate')),
        installed: inferred('2014', 'Serial number date code 1406 reads as June 2014. No install invoice on file.'),
        warranty: unknown('No paperwork on file. Ask the owner for the install invoice.'),
      },
    },
    {
      id: 'as-water-heater',
      type: 'water heater',
      name: 'Water heater',
      aliases: ['hot water', 'hot water tank', 'tank'],
      unit: null,
      location: seen('Basement utility room, east wall, left of the boiler.', photo(23)),
      facts: {
        make: seen('Acme Water Systems', photo(24, 'rating plate')),
        model: seen('AW-100G', photo(24, 'rating plate')),
        capacity: seen('100 gallons', photo(24, 'rating plate')),
        fuel: seen('Natural gas', photo(24, 'rating plate')),
        installed: seen('May 2019', photo(25, 'installer sticker')),
        warranty: inferred('Ended May 2025', 'A 6-year tank warranty counted from the installer sticker. No warranty paperwork on file.'),
      },
    },
    {
      id: 'as-sump-pump',
      type: 'sump pump',
      name: 'Sump pump',
      aliases: ['sump', 'pit', 'flood pump'],
      unit: null,
      location: seen('Basement, northeast corner: the covered pit by the floor drain.', photo(27)),
      facts: {
        make: unknown('The label cannot be read through the pit cover. Photograph it at the next pump test.'),
        installed: unknown('No record. Ask the owner or the last plumber.'),
      },
    },
    {
      id: 'as-backflow',
      type: 'backflow preventer',
      name: 'Backflow preventer',
      aliases: ['backflow', 'rpz', 'check valve'],
      unit: null,
      location: seen('Basement utility room, on the main just after the meter.', photo(15)),
      facts: {
        lastTest: seen('Passed on March 14, 2026', photo(16, 'test tag')),
        nextTest: seen('Due March 2027', photo(16, 'test tag')),
      },
    },
    {
      id: 'as-main-panel',
      type: 'electrical panel',
      name: 'Main electrical panel',
      aliases: ['breaker', 'breakers', 'electric', 'electrical', 'power', 'disconnect'],
      unit: null,
      location: seen('Basement electrical room, gray cabinet labeled MAIN.', photo(9)),
      facts: {
        rating: seen('400 amps', photo(10, 'panel label')),
      },
    },
    {
      id: 'as-4b-panel',
      type: 'electrical panel',
      name: 'Unit 4B breaker panel',
      aliases: ['breaker', 'breakers', 'electric', 'electrical', 'power'],
      unit: '4B',
      location: inferred('Hall closet by the 4B entry door.', SAME_PLAN_AS_3B),
      facts: {},
    },
    {
      id: 'as-4b-kitchen-faucet',
      type: 'faucet',
      name: 'Unit 4B kitchen faucet',
      aliases: ['kitchen', 'sink', 'tap', 'drip'],
      unit: '4B',
      location: inferred('Kitchen sink.', 'From the August 2026 plumbing invoice. 4B has not been walked.'),
      facts: {
        make: unknown('Not recorded. The invoice says only "cartridge replaced". Photograph it on the next visit.'),
      },
    },
  ],
  history: [
    {
      id: 'ev-2026-12-12-walk',
      at: WALK,
      what: 'Walk: basement, electrical room, exterior meters and unit 3B tagged (46 photos). 4B not entered.',
      by: MANAGER,
      status: 'observed',
      evidence: `walk-${WALK}`,
    },
    {
      id: 'ev-2026-11-03-boiler',
      at: '2026-11-03',
      what: 'Annual boiler service: burner cleaned, igniter replaced.',
      by: 'Heating contractor',
      assetId: 'as-boiler',
      cost: '$340',
      status: 'observed',
      evidence: 'invoice H-4471 (photo)',
    },
    {
      id: 'ev-2026-10-02-sump',
      at: '2026-10-02',
      what: 'Sump pump test: float lifted, pump ran and cleared the pit.',
      by: MANAGER,
      assetId: 'as-sump-pump',
      status: 'observed',
      evidence: 'video of the test',
    },
    {
      id: 'ev-2026-08-19-4b-faucet',
      at: '2026-08-19',
      what: 'Kitchen faucet cartridge replaced after a drip.',
      by: 'Plumbing contractor',
      unit: '4B',
      assetId: 'as-4b-kitchen-faucet',
      cost: '$180',
      status: 'observed',
      evidence: 'invoice P-2209 (photo)',
    },
    {
      id: 'ev-2026-03-14-backflow',
      at: '2026-03-14',
      what: 'Annual backflow test passed.',
      by: 'Certified backflow tester',
      assetId: 'as-backflow',
      status: 'observed',
      evidence: photo(16, 'test tag'),
    },
    {
      id: 'ev-2025-11-10-boiler',
      at: '2025-11-10',
      what: 'Annual boiler service.',
      by: 'Heating contractor',
      assetId: 'as-boiler',
      status: 'estimated',
      basis: 'Reported by the previous manager. No invoice on file.',
    },
    {
      id: 'ev-2025-06-02-water-heater',
      at: '2025-06-02',
      what: 'Water heater flushed.',
      by: 'Unknown',
      assetId: 'as-water-heater',
      status: 'estimated',
      basis: 'A handwritten date on the tank. No invoice on file.',
    },
  ],
});
