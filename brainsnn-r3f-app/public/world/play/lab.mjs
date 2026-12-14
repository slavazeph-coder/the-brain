import {Pilot} from './sim.mjs'
import {importWorld,plan,round} from './model.mjs'

// Run the actual game controller with ONLY the goals in an exported mission.
// Keep this portable so a CI job can replay the same stress cases using Node.
export const trials=[
 {name:'Empty · dry',settings:{}},
 {name:'Loaded · slick',settings:{surface:'slick',payload:80}},
 {name:'Depth dropout',settings:{blackout:true}},
 {name:'Odometry drift',settings:{drift:true}},
 {name:'Cargo in lane',settings:{},level:{surprise:true}}
]
export function simulate(input,trial=trials[0],onTick){
 const board=importWorld(input)
 if(input.schema!=='brainsnn.mission.v1'||!input.goals?.length||!input.robot?.width||input.motionAuthorized!==false)throw Error('Export a mission with explicit goals and robot dimensions.')
 const pilot=new Pilot(board,trial.level,plan(board),trial.settings)
 for(let i=0;i<12000&&pilot.status==='running';i++){
   pilot.tick()
   if(onTick&&pilot.telemetry.length)onTick(pilot.telemetry.at(-1))
 }
 const drop=pilot.events.some(e=>e.type==='crate-drop'),outage=pilot.events.some(e=>e.type==='blackout-start')
 const active=trial.level?.surprise?drop:trial.settings?.blackout?outage:true
 const last=pilot.telemetry.at(-1)
 return {arrival:{zone:pilot.status==='reached',parking:'unverified',handoff:'unconfirmed',offset_m:last?round(Math.hypot(last.x-board.goal.x,last.z-board.goal.z)):null,speed_mps:last?round(last.speed_mps):null},
  drops:pilot.ep.extras.map(({x0,z0,x1,z1,h})=>({x0,z0,x1,z1,h})),name:trial.name,settings:pilot.settings,limits:pilot.limits,condition_exercised:active,
  result:pilot.status==='running'?'limit':pilot.status,elapsed_s:round(pilot.time),distance_m:round(pilot.distance),
  min_clearance_m:Number.isFinite(pilot.minGap)?round(pilot.minGap):null,
  peak_pose_error_m:round(pilot.telemetry.reduce((n,s)=>Math.max(n,s.pose_error_m),0)),
  front_depth_missing_s:round(pilot.telemetry.filter(x=>!x.front_depth).length/10),
  detours:pilot.events.filter(e=>e.type==='crate-replan').length,events:pilot.events}
}
