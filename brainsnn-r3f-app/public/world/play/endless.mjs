import {point,clear,prop,plan,empty,dist,center} from './model.mjs'
import {rng} from '../autonomy.mjs'

// Generate until at least one order visits all three pickups on a clear planning grid.
// A simulated obstacle can still cut off that route during the episode.
export function endless(seed){
 const pick=rng((seed>>>0)||1)
 for(let attempt=0;attempt<24;attempt++){
   const b=empty('Endless shift '+seed)
   b.bot=['pip','rover','atlas'][Math.floor(pick()*3)]
   const random=(min,max)=>Math.round(10*(min+pick()*(max-min)))/10
   b.world.start=point([1.48,random(1.4,6.6)]);b.goal=point([11.5,random(1.4,6.6)])
   b.stars=[3.45,6.5,9.55].map(x=>point([x,random(1.35,6.65)]))
   for(const type of ['rack','plant','stack','crate','cargo','barrels','crate','barrier','crate','cone','stack','cone']){
    for(let j=0;j<18;j++){
     const x=random(.84,12.15),z=random(.82,7.18)
     const o=prop(type,x,z,'b'+b.world.objects.length)
     if(!clear(o,b)||[b.world.start,b.goal,...b.stars].some(p=>dist(center(o),p)<1.6))continue
     if(!plan({...b,world:{...b.world,objects:[...b.world.objects,o]}},b.world.start,b.stars).ok)continue
     b.world.objects.push(o);break
    }
   }
   if(b.world.objects.length>=7)return b
 }
 throw Error('Could not generate a clear route.')
}
