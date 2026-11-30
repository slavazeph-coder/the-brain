/** Score the predeclared research comparison from pklot_anchor_check.py. */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { evaluateCameraZone, parseCameraEvidence, registerCameraZone } from '../../brainsnn-r3f-app/public/world/site-camera-zones.mjs';

const [work, ...days] = process.argv.slice(2);
if (!work || days.join(',') !== '2012-09-14,2012-09-15') throw Error('Expected the two frozen confirmation dates.');
const polygon = [[278,230],[290,186],[324,185],[308,230]].map(([x,y]) => [x/1280,y/720]);
const threshold = 0.15;
const counters = () => ({trueOccupied:0, missedOccupied:0, falseFlag:0, unflaggedEmpty:0, unscorable:0});
const both = () => ({bottomCenter:counters(), boxCenter:counters()});

function tally(counts, truth, flag) {
  if (truth === 'occupied') counts[flag ? 'trueOccupied' : 'missedOccupied']++;
  else if (truth === 'empty') counts[flag ? 'falseFlag' : 'unflaggedEmpty']++;
  else if (truth === 'unscorable') counts.unscorable++;
  else throw Error('Unexpected ground truth.');
}

function statistics(counts) {
  const occupied = counts.trueOccupied + counts.missedOccupied;
  const empty = counts.falseFlag + counts.unflaggedEmpty;
  return {...counts,occupied,empty,recall:occupied ? counts.trueOccupied/occupied : null,
    emptyFalsePositiveRate:empty ? counts.falseFlag/empty : null};
}

const perDate = {}, pooled = both(), observedPreviews = new Set();
for (const day of days) {
  const input = filename => readFile(join(work,day,filename),'utf8');
  const bundle = await parseCameraEvidence(await input('observations.json'));
  const labels = JSON.parse(await input('truth.json'));
  if (bundle.cameraId !== 'PUCPR' || bundle.viewId !== 'PUCPR-fixed' || bundle.visitId !== 'PUCPR-'+day ||
      bundle.frames.length !== 64 || labels.length !== 64) throw Error('Unexpected camera, visit or frame count.');
  const settings = {
    zoneName:'PKLot PUCPR space 1', polygon, classes:['LightVehicle'], threshold,
  };
  const zones = {
    bottomCenter: registerCameraZone(bundle, bundle.frames[0].id, settings),
    boxCenter: registerCameraZone(bundle, bundle.frames[0].id, {...settings, anchor:'box-center'}),
  };
  if (zones.boxCenter.anchor !== 'box-center') throw Error('Production evaluator lacks the box-center registration.');
  const counts = both();
  for (const [i,frame] of bundle.frames.entries()) {
    if (frame.capturedAtUtc !== labels[i].utc || observedPreviews.has(frame.image.sha256)) {
      throw Error('Frame timestamp changed or a preview was repeated.');
    }
    observedPreviews.add(frame.image.sha256);
    for (const [name, zone] of Object.entries(zones)) {
      const flag = evaluateCameraZone(bundle, frame.id, zone).status === 'occupied-candidate';
      tally(counts[name], labels[i].truth, flag);
      tally(pooled[name], labels[i].truth, flag);
    }
  }
  perDate[day] = {bottomCenter:statistics(counts.bottomCenter),boxCenter:statistics(counts.boxCenter)};
}
const aggregate = {bottomCenter:statistics(pooled.bottomCenter),boxCenter:statistics(pooled.boxCenter)};
for (const score of Object.values(aggregate)) {
  score.meetsGate = score.occupied >= 10 && score.empty >= 20 && score.recall >= .90 && score.emptyFalsePositiveRate <= .05;
}
const report = {cameraId:'PUCPR', space:1, model:'WALDO 4.1-S', class:'LightVehicle', threshold,
  gate:{minOccupied:10,minEmpty:20,minRecall:.90,maxEmptyFalsePositiveRate:.05}, perDate,aggregate};
await writeFile(join(work,'comparison.json'), JSON.stringify(report,null,2)+'\n', {flag:'wx'});
console.log(JSON.stringify(report));
