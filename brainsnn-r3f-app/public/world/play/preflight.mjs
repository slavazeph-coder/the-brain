// Early compatibility check for exported game missions. The SDK must still
// validate the original bytes. This never issues or implies permission to move.
import {LIMITS, normalizeWorld, planningGate, floorSegmentClear} from '../core.mjs'

const inRange=(n,low,high)=>Number.isFinite(n)&&n>=low&&n<=high
const distance=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z)
const requireCheck=(ok,message)=>{if(!ok)throw Error(message)}

// The Python runner tests closed segments against closed, expanded rectangles.
// Sampling just the route vertices would silently miss crossings.
function touches(a,b,obstacle,radius){
 let entry=0,exit=1
 for(const [key,size] of [['x','w'],['z','d']]){
  const v=b[key]-a[key],low=obstacle[key]-radius,high=obstacle[key]+obstacle[size]+radius
  if(v===0){
   if(a[key]<low||a[key]>high)return false
  }else{
   const u=(low-a[key])/v,w=(high-a[key])/v
   entry=Math.max(entry,Math.min(u,w));exit=Math.min(exit,Math.max(u,w))
   if(entry>exit)return false
  }
 }
 return true
}

function checkGeometry(world,route,robot){
 const {width,depth,objects,floor}=world
 const radius=Math.hypot(robot.width,robot.depth)/2+robot.margin
 // A normalized full rectangle uses the same inclusive bounds as an implicit floor.
 const rectangle=floor?.length===4&&floor.every(([x,z])=>(x===0||x===width)&&(z===0||z===depth))
 const ring=rectangle ? undefined : floor
 requireCheck(route.length*((ring?.length||0)+objects.length)<=1_000_000,'Split this mission to fit the SDK preview budget.')
 for(let i=0;i<route.length;i++){
  const current=route[i],last=route[i-1]
  requireCheck(inRange(current.x,radius,width-radius)&&inRange(current.z,radius,depth-radius),'The route leaves the usable floor. Check the robot size and margin.')
  if(!last)continue
  requireCheck(!objects.some(o=>touches(last,current,o,radius)),'The route crosses an obstacle or restricted space. Replan before exporting.')
  requireCheck(!ring||floorSegmentClear(last,current,ring,radius),'The route is too close to the floor boundary. Replan before exporting.')
 }
}

// Returned lengths are metres along the exact exported polyline. Seconds
// are nominal (path length / profile speed), independent of simulation time.
export function preflight(mission){
 const result={ok:false,issues:[],legs:[],distance:0,seconds:0}
 try{
  requireCheck(mission?.schema==='brainsnn.mission.v1'&&mission.motionAuthorized===false,'Choose a motion-disabled mission v1 export.')
  const {world,robot,route,goals,source}=mission
  requireCheck(['game','survey'].includes(source)&&['observed','authored'].includes(world?.provenance)&&
   (source!=='survey'||world.provenance==='observed'),'Check the mission source and floor provenance.')
  requireCheck(world.scaleReviewed===true&&world.mapReviewed===true,'Review the scale and map before export.')
  requireCheck(typeof robot?.id==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(robot.id)&&
   inRange(robot.width,.1,5)&&inRange(robot.depth,.1,5)&&inRange(robot.speed,.01,3)&&inRange(robot.margin,0,2),'Check the robot ID, dimensions, speed and margin.')
  requireCheck(Array.isArray(route)&&route.length>=2&&route.length<=20000,'Use a route with 2 to 20,000 points.')
  requireCheck(Array.isArray(goals)&&goals.length>=1&&goals.length<=17,'Use 1 to 17 goals for compatibility with the game and SDK.')
  const valid=p=>inRange(p?.x,0,world.width)&&inRange(p?.z,0,world.depth)
  requireCheck(valid(world.start)&&route.every(valid)&&goals.every(valid),'Place the start, route and goals on the map.')
  if(Object.hasOwn(world,'floor')){
   requireCheck(Array.isArray(world.floor)&&world.floor.every(v=>Array.isArray(v)&&v.length===2&&
    inRange(v[0],0,world.width)&&inRange(v[1],0,world.depth)),'Use floor vertices in [x, z] metres within the map.')
  }
  const normalized=normalizeWorld(world)
  const gate=planningGate(normalized)
  requireCheck(!gate,gate)
  requireCheck(new TextEncoder().encode(JSON.stringify(mission,null,2)).length<=LIMITS.json,'Split the export into files of at most 2 MiB.')
  requireCheck(distance(route[0],world.start)<1e-7,'The route starts away from the specified start.')
  requireCheck(distance(route.at(-1),goals.at(-1))<1e-7,'The route does not finish at the last goal.')

  let start=0
  for(const [index,goal] of goals.entries()){
   let end=route.length-1
   if(index<goals.length-1){
    end=start+1
    while(end<route.length-1&&distance(route[end],goal)>=1e-7)end++
    requireCheck(end<route.length-1,'Goal '+(index+1)+' is missing or out of order. Replan the route.')
   }
   requireCheck(distance(route[start],route[end])>=1e-6,'Consecutive goals must be distinct. Check goal '+(index+1)+'.')
   let metres=0
   for(let i=start;i<end;i++)metres+=distance(route[i],route[i+1])
   const seconds=metres/robot.speed
   result.legs.push({distance:metres,seconds})
   result.distance+=metres
   if(seconds>=180)result.issues.push('Leg '+(index+1)+' takes '+seconds.toFixed(1)+' s. Add a stop to keep each leg under 180 s.')
   start=end
  }
  result.seconds=result.distance/robot.speed
  if(result.seconds>1200)result.issues.push('Split this job into missions of at most 1200 s each.')
  checkGeometry(normalized,route,robot)
  result.ok=result.issues.length===0
 }catch(error){
  result.issues.push(error.message||'Review the mission data.')
 }
 return result
}
