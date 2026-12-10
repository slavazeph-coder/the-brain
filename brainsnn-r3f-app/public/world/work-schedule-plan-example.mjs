import {SCHEDULE_SCHEMA, validateBaseline} from './work-schedule.mjs';
import {createDefaultPlan, validatePlan} from './work-schedule-plan.mjs';

// A second, explicitly fictional programme for the unchanged doorway fixture.
// Never apply these quantities or lifecycle assumptions to an arbitrary upload.
const SCENE_SHA256 = 'de42eded50d2d8d6a3b727a08ef68703f8f86c78142ed98ae174d7eb61114331';
const IDS = {
  door:'fb7f3300-65a2-5fa1-bf99-3408e3de140c',
  plinth:'87117438-ba3d-5362-b999-4a3aae5b6dd8',
  cabinet:'41beeac8-2307-558d-8126-822bdb1d2384',
  wall:'da897b3a-3ad5-5693-b642-f52974d62707',
  floor:'647dcc94-89cd-5937-b0ea-54c99bfc2f07',
};
const SOURCE = 'Authored fit-out rehearsal; fictional programme and declarations, not field evidence.';

export function hasConstructionPlanExample(binding) {
  return binding?.sceneSha256 === SCENE_SHA256;
}

export function makeConstructionPlanExample(binding, parts) {
  if (!hasConstructionPlanExample(binding)) throw Error('Open the bundled doorway example to try this authored construction plan.');
  const task = (id, name, start, finish, predecessors, componentIds, crew = 'Fit-out crew') =>
    ({id,name,start,finish,predecessors,crew,equipment:'',zone:'Authored service room',componentIds});
  const baseline = validateBaseline({schema:SCHEDULE_SCHEMA,binding,activities:[
    task('receive','Receive the plinth','2026-12-01','2026-12-02',[],[IDS.door]),
    task('remove-cabinet','Remove the existing cabinet','2026-12-01','2026-12-02',[],[IDS.cabinet]),
    task('install-plinth','Install the new plinth','2026-12-03','2026-12-05',['receive','remove-cabinet'],[IDS.plinth]),
    task('inspect-plinth','Inspect the installed plinth','2026-12-06','2026-12-06',['install-plinth'],[IDS.plinth],'Inspector'),
    task('handover','Review the service room','2026-12-07','2026-12-07',['inspect-plinth'],[IDS.floor,IDS.wall,IDS.door],'Reviewer'),
  ]},binding,parts);
  const plan = structuredClone(createDefaultPlan(baseline));
  for (const link of plan.links) {
    link.role = link.componentId === IDS.door ? 'access' : link.activityId === 'remove-cabinet' ? 'demolition-input'
      : link.activityId === 'install-plinth' ? 'construction-output' : link.activityId === 'inspect-plinth' ? 'inspection-target' : 'context';
    link.source = SOURCE;
  }
  plan.resources = [
    {id:'fitout',name:'Fit-out people',unit:'people',capacity:2,source:SOURCE},
    {id:'reviewer',name:'Review and inspection',unit:'people',capacity:1,source:SOURCE},
  ];
  plan.assignments = baseline.activities.map(activity => ({activityId:activity.id,
    resourceId:['inspect-plinth','handover'].includes(activity.id) ? 'reviewer' : 'fitout',
    units:['inspect-plinth','handover'].includes(activity.id) ? 1 : 2,source:SOURCE}));
  plan.quantities = [
    {id:'new-plinth',activityId:'install-plinth',componentId:IDS.plinth,kind:'count',unit:'count',amount:1,
      basis:'authored',source:SOURCE,rate:{amount:340,currency:'CAD',source:'Authored illustrative supply rate per plinth; no market quote.'}},
    {id:'plinth-volume',activityId:'install-plinth',componentId:IDS.plinth,kind:'volume',unit:'m3',amount:0.528,
      basis:'authored',source:'Authored 1.6 × 0.3 × 1.1 m envelope; excludes voids and connections.',rate:null},
    {id:'removed-cabinet',activityId:'remove-cabinet',componentId:IDS.cabinet,kind:'count',unit:'count',amount:1,
      basis:'authored',source:SOURCE,rate:{amount:75,currency:'CAD',source:'Authored illustrative removal rate per cabinet; no market quote.'}},
  ];
  plan.scenarios = [
    {id:'single-crew',name:'One crew sequence',source:SOURCE,changes:[],capacities:[],releases:[],levelResources:true},
    {id:'parallel-crews',name:'Two parallel crews',source:SOURCE,changes:[],
      capacities:[{resourceId:'fitout',capacity:4}],releases:[],levelResources:true},
  ];
  return {baseline,events:[],plan:validatePlan(plan,baseline),asOf:'2026-12-01T09:00:00.000Z',scenarioId:'baseline'};
}
