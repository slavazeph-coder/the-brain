import {simulate} from './engine.mjs';

// Compare independent stations against the same shift. Waiting trucks are
// finite buffers. Travel time, batteries, load and incident timing stay fixed.
const stations=[
  ['pickup','Pickup bay','pickup-retry'],['zone','Shared aisle','blocked-aisle'],
  ['drop','Drop bay','drop-recovery'],['charger','Charger','charger-delay']
];

export function capacityTrials(input,row,failure='',minutes=10){
  if(!row.eligible||row.physics.hold)throw Error('Review this fleet first.');
  const fault=stations.find(([id])=>id===failure);
  if(failure&&!fault)throw Error('Unknown station');
  if(!Number.isInteger(minutes)||minutes<1||minutes>60)throw Error('Invalid interruption');
  const incident=fault?{resource:failure,cause:fault[2],seconds:minutes*60,atRequest:1}:null;
  const run=parallel=>simulate(input,row.physics.adjustedProfile,row.size,{incident,trace:!parallel,parallel});
  const baseline=run(null);
  const waits=new Map();
  for(const event of baseline.events){
    if(event.phase==='wait'&&!event.cause)
      waits.set(event.resource,(waits.get(event.resource)??0)+event.end-event.start);
  }
  const trials=stations.map(([id,name])=>{
    const {completed}=run(id);
    return {id,name,waitSec:waits.get(id)??0,completed,extra:completed-baseline.completed};
  });
  const best=trials.reduce((a,b)=>b.extra>(a?.extra??0)?b:a,null);
  return {completed:baseline.completed,stations:trials,best};
}
