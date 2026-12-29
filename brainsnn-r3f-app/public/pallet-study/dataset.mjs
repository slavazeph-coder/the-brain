import {actionTruth} from './scenarios.mjs';

// Generic simulated geometry plus exact event times, never a clip, a quote or
// a learning record. Prefer a complete cycle containing the triggered incident.
export function dataset(trial, row) {
  if (!row?.eligible || !trial?.rows?.includes(row) || !row.events?.length) {
    throw new Error('Replay an eligible truck with a complete synthetic move first.');
  }
  const complete = row.events.filter(e=>e.phase === 'return' && e.finished && e.to === 0);
  const delay = row.events.find(e=>e.cause && e.resource !== 'charger');
  const pick = complete.find(e=>e.move === delay?.move && e.truck === delay.truck) ?? complete[0];
  if (!pick) throw new Error('No truck completed the empty return. Choose another replay.');
  const {truck,move} = pick;
  const truth = actionTruth(row,truck,move);
  const shiftStartSec = truth[0].startSec;
  const durationSec = pick.end - shiftStartSec;
  const actions = truth.map(a=>({...a,startSec:a.startSec-shiftStartSec,endSec:a.endSec-shiftStartSec}));
  // Progress at each boundary makes partial lifts unambiguous across a pause.
  // Route progress runs from 0 at pickup to 1 at drop-off, then back to 0.
  const knots = [[0,0,0]];
  let lift = 0;
  for (const e of row.events) {
    if (e.move !== move || e.truck !== truck || e.start < shiftStartSec || e.end > pick.end) continue;
    if (e.phase === 'pickup') lift = e.progressEnd;
    else if (e.phase === 'drop') lift = 1 - e.progressEnd;
    knots.push([e.end - shiftStartSec,e.to,lift]);
  }
  return {schema:'brainsnn.pallet.synthetic.v1',source:'simulation',simulationOnly:true,
    seed:trial.seed, index:trial.index, id:row.profile.id, size:row.size, truck, move,
    distanceM:trial.inputs.distanceM, loadKg:trial.inputs.loadKg,
    shiftStartSec, durationSec, actions, knots};
}
