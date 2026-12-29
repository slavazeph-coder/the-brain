// Offline generation using exactly the same synthetic events as the browser.
import {mkdir,writeFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {join} from 'node:path';
import {replayScenario} from '../../public/pallet-study/scenarios.mjs';
import {dataset} from '../../public/pallet-study/dataset.mjs';

const {values} = parseArgs({options:{
  out:{type:'string'}, seed:{type:'string',default:'42'}, count:{type:'string',default:'8'},
  model:{type:'string',default:'visionnav'}, size:{type:'string',default:'1'},
}});
function number(name,min,max) {
  const n = Number(values[name]);
  if (!/^\d+$/.test(values[name]) || !Number.isInteger(n) || n < min || n > max) {
    throw new Error(`Expected --${name} from ${min} to ${max}`);
  }
  return n;
}
const seed = number('seed',0,4294967295);
const count = number('count',1,1000);
const size = number('size',1,4);
if (!values.out || !['visionnav','agilox','seegrid'].includes(values.model)) {
  throw new Error('Specify --out NEW_DIRECTORY and optionally --model visionnav|agilox|seegrid');
}
await mkdir(values.out);
for (let i=0; i<count; i++) {
  const trial = replayScenario(undefined,undefined,seed,i);
  const row = trial.rows.find(r=>r.profile.id === values.model && r.size === size);
  const path = join(values.out,`move-${String(i).padStart(4,'0')}.json`);
  await writeFile(path,JSON.stringify(dataset(trial,row),null,2)+'\n',{flag:'wx'});
}
console.log(`Saved ${count} synthetic manifests to ${values.out}`);
