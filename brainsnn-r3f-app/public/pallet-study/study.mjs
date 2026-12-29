import {defaults, profiles, profileLimits, compare} from './engine.mjs';
import {readTimeline} from './labels.mjs';
import {reviewMove} from './capture.mjs';

const keys = Object.keys(profileLimits);
const fields = obj => obj && typeof obj === 'object' && !Array.isArray(obj) ? Object.keys(obj) : [];
const pick = (obj, names) => Object.fromEntries(names.map(key => [key, obj[key]]));
export const modelName = p => p.brand + ' ' + p.model;
export const option = r => r.profile.id + '-' + r.size;
export const usd = n => n.toLocaleString('en-US', {style:'currency',currency:'USD',maximumFractionDigits:0});
export const schema = 'brainsnn.grace.pallet.v1';

function check(ok) { if (!ok) throw new Error('Invalid pallet study. Open a complete, unchanged study from Grace.'); }
function exact(obj, names) {
  const actual = fields(obj);
  check(actual.length === names.length && names.every(k => Object.hasOwn(obj,k)));
}

// A single plan drives the controls, comparison, playback and the exported review.
// A hold can never be promoted to a recommendation by selecting another row.
export function plan(inputs = defaults, fleet = profiles, evidence = null, selected = null) {
  exact(inputs, Object.keys(defaults));
  check(Array.isArray(fleet) && fleet.length === profiles.length);
  const clean = profiles.map((p,i) => {
    check(fleet[i]?.id === p.id);
    return {...p, ...pick(fleet[i],keys)};
  });
  if (evidence !== null) {
    const reviewed = reviewMove({...evidence, distanceM:inputs.distanceM,loadKg:inputs.loadKg});
    const annotated=Object.hasOwn(evidence,'annotation');
    exact(evidence, [...Object.keys(reviewed.evidence),...(annotated?['annotation']:[])]);
    check(Object.keys(reviewed.evidence).every(k=>evidence[k]===reviewed.evidence[k]) && inputs.manualSec === reviewed.manualSec);
    if(annotated) reviewed.evidence.annotation=readTimeline(evidence.annotation,reviewed.evidence);
    evidence = reviewed.evidence;
  }
  const rows = compare(inputs, clean);
  const best = rows[0];
  const current = selected === null ? best : rows.find(r=>option(r)===selected);
  check(current);
  return {inputs:{...inputs}, fleet:clean, evidence, rows, best, current};
}

export function advise({best:r, current, rows, inputs}) {
  const name = r.size + ' × ' + modelName(r.profile);
  if (!r.eligible) return ['Hold this move', 'All three models exceed a load or battery limit. Check the measurements and equipment ratings before comparing costs.'];
  if (r.unmet) return ['Keep manual coverage', 'Even the highest output leaves ' + r.unmet + ' of ' + inputs.moves + ' moves for staff. I included those trips in the costs. Test a longer shift or another route.'];
  if (r.net3yrUsd <= 0) return ['Keep the manual plan', 'No fleet that finishes the shift recovers more than its upfront cost in three years. Check wage recovery, quotes and service costs.'];
  const larger = rows.find(other=>other.profile.id===r.profile.id && other.size===r.size+1);
  let detail = 'This covers all ' + inputs.moves + ' moves and gives the highest three-year net among fleets that finish.';
  if (larger && larger.completed === r.completed) detail += ' One more truck adds no deliveries.';
  if (current !== r && current.eligible) {
    if (current.unmet) detail += ' Your selection leaves ' + current.unmet + ' for staff.';
    else if (r.net3yrUsd > current.net3yrUsd) detail += ' That’s ' + usd(r.net3yrUsd-current.net3yrUsd) + ' more than this selection.';
  }
  return ['Test ' + name, detail];
}

// Carry fixed model IDs and editable numbers only. No filename, raw clip, links,
// free text, executable actions or client-provided financial totals.
export function pack(state) {
  return {schema:state.evidence?.annotation?'brainsnn.grace.pallet.v2':schema, principal:'Grace', simulationOnly:true, inputs:state.inputs,
    fleet:state.fleet.map(p=>pick(p,['id',...keys])), evidence:state.evidence, selected:option(state.current)};
}

export function reopen(data) {
  exact(data,['schema','principal','simulationOnly','inputs','fleet','evidence','selected']);
  check(data.schema === (data.evidence?.annotation?'brainsnn.grace.pallet.v2':schema) && data.principal === 'Grace' && data.simulationOnly === true &&
    Array.isArray(data.fleet) && data.fleet.length === profiles.length && typeof data.selected==='string');
  data.fleet.forEach(p=>exact(p,['id',...keys]));
  return plan(data.inputs,data.fleet,data.evidence,data.selected);
}

export function benchmark(data) {
  check(data?.schema === 'grace.realvirtual.palletyard.v1' && data.source === 'realvirtual' &&
    data.documentId === 'doc_palletyard_hzmdb6' && data.mode === 'des' &&
    Array.isArray(data.rows) && data.rows.length === 3);
  return data.rows.map(({size,mean,ci95,n},i)=>{
    check(size === i+2 && [mean,ci95].every(v=>Number.isFinite(v) && v>=0 && v<1e6) &&
      Number.isInteger(n) && n>=2 && n<=999);
    return {size,mean,ci95,n};
  });
}

// Bounded local requests only. No job records, arbitrary commands or network calls.
export function askGrace(state, message) {
  const phrase = message.toLowerCase().trim().replace(/^(?:grace[, ]+)?(?:try|show|compare|simulate|replay|test)\s+/, '').replace(/[.?!]$/,'');
  if (/^(?:best|best fleet|your choice|recommend)$/.test(phrase)) return {...state,current:state.best};
  const match = /^(?:(\d{1,4}) (?:(?:pallet )?moves|pallets)(?: in (\d{1,2}) (?:hours|h))?)?(?: with )?(?:([1-4]) (agilox|seegrid|visionnav)(?: trucks?| forklifts?)?)?$/.exec(phrase);
  if (!match || (!match[1]&&!match[3])) throw new Error('Try “260 moves in 8 hours”, “2 Seegrid” or “best fleet”. I only compare simulations.');
  const inputs = {...state.inputs};
  if (match[1]) inputs.moves = Number(match[1]);
  if (match[2]) inputs.shiftHours = Number(match[2]);
  const selected = match[3] ? match[4]+'-'+match[3] : null;
  return plan(inputs,state.fleet,state.evidence,selected);
}
