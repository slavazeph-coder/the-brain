/** Authored cabinet and box fixture; every numeric physical input is invented test data. */
import {createTwin,makeDocument,validateTwin,emptyPhysics,sha256} from './operational-twin.mjs';

export async function interactiveRoomExample(){
  const definitions=[
    ['floor_observed','floor',[0,-.05,0],[6,.1,5]],
    ['cabinet-left','Cabinet left support',[-1.6,.45,0],[.1,.9,.8]],
    ['cabinet-right','Cabinet right support',[-.4,.45,0],[.1,.9,.8]],
    ['cabinet-top','Cabinet top',[-1,.95,0],[1.3,.1,.8]],
    ['drawer','Sliding drawer proxy',[-1,.78,0],[1.1,.2,.6]],
    ['door','Hinged door proxy',[-1,.39,-.45],[1.1,.5,.04]],
    ['box','Free box on floor',[1,.2,0],[.4,.4,.4]],
  ];
  const objects=definitions.map(([name,label,centre,size],i)=>({name,label,centre,size,yaw_degrees:0,provenance:'authored-example',componentId:`00000000-0000-5000-8000-${String(i+1).padStart(12,'0')}`}));
  const geometryHash=await sha256(JSON.stringify(objects));
  const scene={schema:'brainsnn.scene.v1',source:'Authored interactive cabinet and box. No scan or physical measurements.',units:'m',scale:{source:'authored-example',verified:false},floor_y:0,walls:[],objects,openings:[],
    metricVerified:false,physicalRobotValidated:false,componentGraph:{schema:'brainsnn.component-graph.v1',sourceSha256:geometryHash,contentSha256:geometryHash,revision:0,components:objects.map((p,index)=>({componentId:p.componentId,kind:'object',index,sourceName:p.name}))}};
  const bytes=JSON.stringify(scene),sceneSha=await sha256(bytes),twin=createTwin(scene,sceneSha),ids=Object.fromEntries(objects.map(p=>[p.name,p.componentId]));
  const doc=await makeDocument({id:'interactive-fixture-v1',title:'Authored cabinet simulation inputs',revision:'1',body:[
    'AUTHORED SOFTWARE FIXTURE. These dimensions, masses, friction values and materials are invented for executable regression checks, not measured physical properties.',
    'Coordinates are metres, right handed with Y up. Bounds and positions are exactly the authored component geometry in this fixture.',
    'Every proxy uses sliding friction 0.6, torsional friction length 0.005 m and rolling friction length 0.0001 m. These are test values, not a material lookup.',
    'Drawer mass: 2 kg. Door mass: 3 kg. Box mass: 1 kg. Fixed cabinet and floor have no dynamics mass assigned.',
    'Drawer moves along negative Z from 0 to 0.5 m; door rotates about positive Y from 0 to 90 degrees. Both start at 0.',
    'The box bottom contacts the authored floor. Its primary support is the floor. No grasp, robot command or physical stability is asserted.',
  ].join('\n')});
  twin.documents=[doc];for(const a of twin.assets)a.documentIds=[doc.id];
  for(const name of ['cabinet-right','cabinet-top','drawer','door'])twin.assets.find(a=>a.componentId===ids[name]).parentComponentId=ids['cabinet-left'];
  twin.joints=[
    {id:'drawer-slide',componentId:ids.drawer,type:'prismatic',axis:[0,0,-1],originMeters:[-1,.78,0],min:0,max:.5,home:0,unit:'m',authorship:'operator-authored'},
    {id:'door-hinge',componentId:ids.door,type:'revolute',axis:[0,1,0],originMeters:[-1.55,.39,-.45],min:0,max:90,home:0,unit:'degrees',authorship:'operator-authored'},
  ];
  const evidence=locator=>({basis:'authored-example',documentId:doc.id,locator});
  const property=(value,unit,locator)=>({value,unit,evidence:value===null?null:evidence(locator)});
  twin.physics=emptyPhysics();twin.physics.scaleEvidence=evidence('line 2');
  twin.physics.parts=objects.map(p=>({componentId:p.componentId,mode:p.name==='box'?'free':['drawer','door'].includes(p.name)?'jointed':'fixed',
    mass:property(({drawer:2,door:3,box:1})[p.name]??null,'kg','line 4'),friction:property([.6,.005,.0001],'mu,m,m','line 3'),material:property(p.name==='box'?'authored box proxy':'authored cabinet/floor proxy','label','line 1')}));
  twin.physics.supports=[{componentId:ids.box,supportComponentId:ids.floor_observed,evidence:evidence('line 6')}];
  return {scene,bytes,sceneSha,twin:await validateTwin(twin,scene,sceneSha),ids};
}
