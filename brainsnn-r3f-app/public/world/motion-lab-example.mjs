import {SCENE_SCHEMA} from './motion-lab-core.mjs';
const I=[0,0,0,1];
export function makeExample({offsetM=0,clearanceM=.04,delayTicks=24}={}) {
  const arm=(id,x,yaw)=>({id,uncertaintyM:.015,maxJointSpeedRadS:1.6,
    profile:{schema:'brainsnn.serial-arm.v1',kind:'serial-revolute',id,label:`${id} (authored)`,basis:'Authored two-link planar demonstration, not OEM data',linkRadiusM:.035,
      basePose:{frameId:'map',childFrameId:id,position:[x,-2,.75],orientation:[0,0,Math.sin(yaw/2),Math.cos(yaw/2)]},
      joints:[{name:'shoulder',axis:[0,0,1],origin:{position:[0,0,0],orientation:I},limits:{lower:-Math.PI,upper:Math.PI}},
        {name:'elbow',axis:[0,0,1],origin:{position:[.65,0,0],orientation:I},limits:{lower:-2.7,upper:2.7}}],tool:{position:[.35,0,0],orientation:I},homeJoints:[Math.PI/2,0]},
    waypoints:[[Math.PI/2,0],[0,0],[Math.PI/2,0]]});
  return {schema:SCENE_SCHEMA,clearanceM,maxDelayTicks:delayTicks,world:{schema:'brainsnn.world.v1',name:'Authored two-arm workcell',width:4.5,depth:4,objects:[],start:{x:1,z:1},provenance:'authored',scaleReviewed:true,mapReviewed:true},
    arms:[arm('arm-a',1.5,0),arm('arm-b',3+offsetM,Math.PI)]};
}
// Fixed, inspectable synthetic scenarios; all rejected rows are retained. No external datasets or learned policies.
export function campaignScenes(){
  const rows=[-.25,-.1,0,.1,.35,.9].flatMap(offsetM=>[.02,.08].map(clearanceM=>makeExample({offsetM,clearanceM})));
  rows[0].world.name='Control: conflicting final parked poses';for(const a of rows[0].arms)a.waypoints.pop();
  rows[1].world.name='Control: unknown geometry';rows[1].world.objects.push({id:'unknown-zone',name:'Unseen shelf',x:2.2,z:1.95,w:.2,d:.1,h:.01,kind:'unknown'});
  return rows;
}
