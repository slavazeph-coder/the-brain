import {checkActions,exactKeys,tenth} from './labels.mjs';

// No footage, filenames, free text, user identities, prices or truck commands.
const recordKeys=['id','approvedAt','version','source','distanceM','loadKg','seconds','dropSec','method','observed','suggested'];
const between=(v,min,max)=>Number.isFinite(v) && v>=min && v<=max;
export function verify(run) {
  if (!exactKeys(run,recordKeys) || run.version!==1 || run.source!=='operator-confirmed-video' ||
      typeof run.id!=='string'|| !/^[a-f0-9]{64}$/.test(run.id) || !Number.isSafeInteger(run.approvedAt) ||
      !between(run.approvedAt,1,8640000000000000) || !between(run.distanceM,1,1000) ||
      !Number.isInteger(run.loadKg) || !between(run.loadKg,1,10000) ||
      tenth(run.seconds)!==run.seconds || tenth(run.dropSec)!==run.dropSec || !between(run.seconds,1,3600) || !between(run.dropSec,0.1,run.seconds-0.0999)) throw new Error('Invalid observation');
  if(run.method==='manual' && run.observed===null && run.suggested===null) return run;
  if(!['motion','sam-qwen'].includes(run.method)) throw new Error('Unknown labeling method');
  checkActions(run.observed,0,run.seconds,run.dropSec);
  checkActions(run.suggested,0,run.seconds);
  return run;
}
