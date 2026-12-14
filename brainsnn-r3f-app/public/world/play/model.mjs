import {SCHEMA,routeWorld,normalizeWorld,planningGate} from '../core.mjs'
export const robots={
 rover:{id:'rover',name:'Rover',role:'Delivery bot',width:.78,depth:.86,margin:.1,speed:.65},
 pip:{id:'pip',name:'Pip',role:'Compact scout',width:.4,depth:.4,margin:.10,speed:.86},
 atlas:{id:'atlas',name:'Atlas',role:'Cargo hauler',width:1.04,depth:1.12,margin:.12,speed:.52}
}
export const items={
 crate:['Wooden crate',1.22,1.22,1.14],stack:['Pallet',1.54,1.54,1.5],cargo:['Flight case',1.3,1.3,1],cone:['Cone',.6,.6,.82],barrier:['Barrier',1.8,.5,.95],rack:['Shelving',2,1,1.75],barrels:['Drums',1.38,1.38,1.24],plant:['Planter',.85,.85,1.35]
}
export function prop(type,x,z,id){
 const [name,w,d,h]=items[type]
 return {id,name,w,d,h,x:round(x-w/2),z:round(z-d/2),kind:'obstacle',note:'model/'+type}
}
export function model(o){const t=o.note?.split('/')[1];return Object.hasOwn(items,t)&&o.note==='model/'+t&&Math.abs(items[t][1]-o.w)<.01&&Math.abs(items[t][2]-o.d)<.01?t:null}
export const round=n=>Math.round(n*1000)/1000
export const point=([x,z])=>({x,z})
export const dist=(p,q)=>Math.hypot(p.x-q.x,p.z-q.z)
export const inside=(p,o,pad=0)=>p.x>=o.x-pad&&p.z>=o.z-pad&&p.x<=o.x+o.w+pad&&p.z<=o.z+o.d+pad
export const center=o=>({x:o.x+o.w/2,z:o.z+o.d/2})
export function clear(o,board,extra=[]){
 const {world:w,goal,stars,stops}=board
 return o.x>=0&&o.z>=0&&o.x+o.w<=w.width+.0001&&o.z+o.d<=w.depth+.0001&&
 !w.objects.some(b=>b.id!==o.id&&o.x<b.x+b.w-.001&&o.z<b.z+b.d-.001&&o.x+o.w>b.x+.001&&o.z+o.d>b.z+.001)&&
 ![w.start,goal,...stars,...stops,...extra].some(p=>inside(p,o,.24))
}
export function empty(name='My warehouse',width=13,depth=8){
 const world=normalizeWorld({schema:SCHEMA,width,depth,name,provenance:'authored',scaleReviewed:true,mapReviewed:true,objects:[],start:{x:1.4,z:depth/2}})
 return {world,goal:{x:width-1.4,z:depth/2},bot:'rover',stars:[],stops:[],survey:false}
}
export const levels=[
 {name:'First Delivery',description:'Collect the stars and reach the green pad.',tip:'Tap stars to add stops. Drag crates to change the route.',start:[1.55,4.65],goal:[11.35,3.9],stars:[[3.3,4.65],[6.25,2.55],[9.25,4.8]],bot:'rover',objects:[
 ['rack',1.75,.86],['plant',3.32,.84],['stack',10.12,1.1],['cargo',11.8,1.05],['cone',9.0,1.28],
 ['crate',4.85,4.05],['crate',4.85,5.39],['cargo',7.75,2.91],
 ['cone',.87,6.76],['stack',2.27,6.95],['barrels',11.74,6.8],['crate',10.15,7],['barrier',7.47,6.69]]},
 {name:'Narrow Passage',description:'Slip through the gap or move the wall.',tip:'Try Pip for tight spaces. You can switch bots at any time before a run.',start:[1.35,5.8],goal:[11.45,2.3],stars:[[2,2],[6.5,4],[10.45,6.2]],bot:'pip',objects:[
 ['rack',2.73,.78],['rack',10.3,7.21],['plant',12.09,6.86],['cargo',4.5,1],['crate',4.5,2.42],['crate',4.5,5.55],['stack',4.5,7],['barrels',8.6,1.1],['crate',8.6,2.5],['crate',8.6,5.55],['cargo',8.6,7],['barrier',1.62,3.78],['cone',11,4]]},
 {name:'Heavy Lifting',description:'Clear a lane for Atlas and its cargo.',tip:'Open a gap in the middle. Large robots need wider turns.',bot:'atlas',start:[1.5,4],goal:[11.5,4],stars:[[3.8,2.1],[6.5,4.02],[9.8,5.9]],objects:[
 ['barrels',1,1.1],['plant',2.5,7.16],['rack',4.7,6.93],['rack',9.35,.8],['crate',6.5,.95],['crate',6.5,2.28],['cargo',6.5,5.9],['crate',6.5,7.23],['barrier',3.76,4.5],['cone',9,2.8],['stack',11.75,6.9]]},
 {name:'Blind Corner',description:'Find a detour when cargo drops mid-run.',tip:'Rover senses new obstacles. Leave space for a second route.',start:[1.5,2],goal:[11.48,5.81],stars:[[2.5,5.75],[6.5,3.8],[10.6,2]],bot:'rover',surprise:true,objects:[
 ['plant',.97,6.83],['stack',4.65,1.08],['crate',4.65,2.54],['barrels',8.55,5.86],['cargo',8.55,7.29],['rack',10,.75],['barrier',1.1,3.61],['cone',11.85,3.76],['crate',5.44,6.57]]},
 {name:'Night Shift',description:'Use the scanner to see through the dark.',tip:'Switch on Scan for the robot’s view of free space and obstacles.',start:[1.5,6.1],goal:[11.5,1.32],stars:[[1.4,1.56],[6.48,6.56],[11.6,6.33]],bot:'pip',night:true,objects:[
 ['barrier',1.2,4.65],['stack',3.39,1.05],['crate',3.37,2.5],['cone',3.39,3.6],['rack',5,5.1],['cargo',6.43,1.86],['barrels',8.24,6.7],['crate',8.53,5.3],['crate',8.53,3.66],['rack',11.75,2.96],['plant',8.57,.78]]},
 {name:'Rush Hour',description:'Collect all three stars as the floor changes.',tip:'Expect two cargo drops. Move new obstacles if the robot gets stuck.',bot:'rover',surprise:true,twice:true,start:[1.25,3.94],goal:[11.58,3.94],stars:[[1.36,6.55],[6.99,1.66],[10.96,6.52]],objects:[
 ['stack',1.2,1.13],['cargo',3.56,.87],['crate',5.16,1.12],['crate',3.08,6.83],['barrels',4.55,7.16],['rack',6.6,6.95],['barrier',8.85,1.02],['crate',8.77,2.1],['cargo',8.77,6.26],['cone',11.18,1.04],['plant',12.28,1.24]]}
]
export function levelBoard(index){
 const l=levels[index],b=empty(l.name)
 b.world.start=point(l.start);b.goal=point(l.goal);b.bot=l.bot;b.stars=l.stars.map(point)
 b.world.objects=l.objects.map(([type,x,z],i)=>prop(type,x,z,'p'+i))
 return b
}
const shortError=(e,i,stops)=>{
 if(e.message.includes('start is blocked'))return 'Clear more space around your robot.'
 if(e.message.includes('close to'))return i===stops.length?'Clear the space around the green pad.':'Stop '+(i+1)+' is too close to an obstacle.'
 return 'No clear path. Move an obstacle or try a smaller bot.'
}
export function plan(b,start=b.world.start,stops=b.stops) {
 const bot=b.custom||robots[b.bot],g=planningGate(b.world)
 if(g)return {ok:false,error:g,route:[]}
 const route=[start],goals=[...stops,b.goal],milestones=[]
 let distance=0,area=0,p=start
 for(const [i,goal] of goals.entries()){
    try{
     const r=routeWorld({...b.world,start:p},bot,goal)
     route.push(...r.route.slice(1));distance+=r.distance;area=r.reachableArea
     milestones.push(distance);p=goal
    }catch(e){return {ok:false,error:shortError(e,i,stops),route,blocked:goal}}
 }
 return {ok:true,distance,area,goals,milestones,route,seconds:distance/bot.speed}
}
export function optimize(b){
 const permutations=a=>a.length===0?[[]]:a.flatMap((p,i)=>permutations(a.filter((_,j)=>j!==i)).map(r=>[p,...r]))
 if(b.stars.length>3)throw Error('Choose up to three stars.')
 let best=null
 for(const stops of permutations(b.stars)){
   const r=plan(b,b.world.start,stops)
   if(r.ok&&(!best||r.distance<best.distance))best={distance:r.distance,stops}
 }
 return best
}
export const collectRadius=.5
export function mission(b){
 const p=plan(b)
 if(!p.ok||p.distance<.1)throw Error(p.error||'Place the pad farther away.')
 const {id,width,depth,margin,speed}=b.custom||robots[b.bot]
 const survey=b.survey&&b.world.provenance==='observed'&&b.world.scaleReviewed&&b.world.mapReviewed
 return {schema:'brainsnn.mission.v1',world:normalizeWorld(b.world),robot:{id,width,depth,margin,speed},goals:p.goals,route:p.route,source:survey?'survey':'game',motionAuthorized:false}
}
export function importWorld(data){
 const mission=data.schema==='brainsnn.mission.v1'
 const world=normalizeWorld(mission?data.world:data),error=planningGate(world)
 if(error)throw Error(error)
 const validPoint=p=>p&&Number.isFinite(p.x)&&p.x>=0&&p.x<=world.width&&Number.isFinite(p.z)&&p.z>=0&&p.z<=world.depth
 const goals=mission&&Array.isArray(data.goals)?data.goals:[]
 if(goals.length>17||!goals.every(validPoint))throw Error('Invalid mission stop list.')
 const goal=goals.at(-1)||{x:world.width*.82,z:world.depth*.5}
 let custom=null
 if(mission&&data.robot?.width!=null){
   const {id,width,depth,margin,speed}=data.robot
   if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(id)||![width,depth,speed,margin].every(Number.isFinite)||width<.1||width>5||depth<.1||depth>5||speed<.01||speed>3||margin<0||margin>2)throw Error('Invalid robot profile.')
   if(!Object.hasOwn(robots,id)||['width','depth','margin','speed'].some(k=>robots[id][k]!==data.robot[k]))custom={id,width,depth,margin,speed}
 }
 return {world,custom,bot:mission&&Object.hasOwn(robots,data.robot?.id)?data.robot.id:'rover',stars:[],goal,stops:goals.slice(0,-1),survey:!mission&&data.provenance==='observed'&&world.provenance==='observed'}
}
