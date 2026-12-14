// Timed rehearsal on a single deck. All motion and all labels here are authored.
import {empty,prop,plan,mission,robots} from './model.mjs'
import {simulate} from './lab.mjs'

export const chapters=[
 ['Spiral garage','Use the ramp rise to distinguish identical decks.',2,3.2,0,'Basket'],
 ['Night ward','Match the ward sign after an elevator ride.',1,3.6,1,'Linen bin'],
 ['High racks','Check the rack end against yesterday’s survey.',3,4,2,'Carton'],
 ['Site change','A new barrier makes yesterday’s route obsolete.',2,3,3,'Tool case'],
 ['Blackout','Recover a missing height sample using two beacons.',1,3.4,4,'Parcel']
]
export function readings(i){
 const [, ,deck,h]=chapters[i]
 const obs=Array.from({length:17},(_,j)=>({height:i===4&&j>10?null:h*deck*j/16+.045*Math.sin(j),turn:j*Math.PI/4}))
 const code=(k)=>[11+k*7+i,36-k*4+i]
 const found=code(deck)
 const fits=[1,2,3].filter(k=>code(k).every((x,j)=>x===found[j])&&(obs.at(-1).height==null||Math.abs(k*h-obs.at(-1).height)<.25))
 return {obs,found,levels:[1,2,3].map(k=>({deck:k,code:code(k),height:k*h})),match:fits.length===1?fits[0]:null}
}
export function floor(i){
 const b=empty(chapters[i][0]),x=6.5
 b.world.objects=[prop('rack',3,1.1,'a'),prop('rack',10,6.9,'b'),prop('barrels',2.6,6.8,'c'),prop('crate',10.2,1.2,'d')]
 if(i===3)b.world.objects.push(prop('barrier',9.6,4,'new'))
 b.stars=[3.8,x,7.45].map(x=>({x,z:4}))
 b.stops=structuredClone(b.stars)
 return b
}
// A person carries an object across the path. Include the load AND the carrier.
export function crossing(i,t){
 const z=Math.max(.8,Math.min(7.2,4+(t-[9.3,16,15,10,12][i])*.72))
 return [{x:6.5,z,r:.46},{x:5.93,z,r:.34}]
}
export function rehearse(i,delay){
 if(!chapters[i]||![0,2,6].includes(delay))throw Error('Unknown exercise')
 const b=floor(i),path=plan(b)
 if(!path.ok)throw Error(path.error)
 const samples=[]
 let gap=Infinity,closest=0
 const result=simulate(mission(b),{name:'Crossing',settings:i===4?{blackout:true}:{}},s=>{
   const t=delay+s.t
   for(const o of crossing(i,t)){
     const d=Math.hypot(s.x-o.x,s.z-o.z)-o.r-Math.hypot(robots.rover.width,robots.rover.depth)/2
     if(d<gap){gap=d;closest=t}
   }
   samples.push({t,x:s.x,z:s.z})
 })
 return {board:b,delay,samples,closest,gap,passed:result.result==='reached'&&gap>=robots.rover.margin,result,motionAuthorized:false}
}

// Validate the compact offline SDK format again at the browser trust boundary.
export function recording(v){
 const ok=(n,max=1e5)=>Number.isFinite(n)&&Math.abs(n)<=max
 const xyz=a=>Array.isArray(a)&&a.length===3&&a.every(x=>ok(x))
 if(v?.schema!=='brainsnn.signal.v1'||v.motionAuthorized!==false||
    !['object','mapping'].includes(v.kind)||!Array.isArray(v.frames)||v.frames.length<2||v.frames.length>6000)throw Error('Choose a Signal recording from the offline SDK.')
 let prev=-1
 return {kind:v.kind,frames:v.frames.map(f=>{
   if(!ok(f?.t)||f.t<0||f.t<=prev||!xyz(f.position)||typeof f.flagged!=='boolean'||
     (f.hands!=null&&(!Array.isArray(f.hands)||f.hands.length!==2||!f.hands.every(xyz)))||
     !Array.isArray(f.q)||f.q.length!==4||!f.q.every(x=>ok(x,1))||Math.abs(Math.hypot(...f.q)-1)>.001)
       throw Error('Invalid time, pose or quality flag.')
   prev=f.t
   return {t:f.t,p:f.position,q:f.q,hands:f.hands,flagged:f.flagged}
 })}
}

// Overlay a caller-registered metric clip (X,Y on the floor, Z up) on the demo.
// Never extrapolate an object's position or silently fill rejected intervals.
export function compareClip(i,clip,delay){
 if(clip.kind!=='object'||clip.frames[0].t!==0)throw Error('Use an object clip starting at zero.')
 const frames=clip.frames
 if(frames.some((f,n)=>f.flagged||(n&&f.t-frames[n-1].t>.201)))throw Error('Review only. Flagged samples or gaps above 200 ms.')
 if(frames.some(({p:[x,y]})=>x<0||x>13||y<0||y>8))throw Error('Register XY in the 13 × 8 m rehearsal floor first.')
 const {samples,result}=rehearse(i,delay)
 let j=1,min=Infinity,time=0
 for(const s of samples){
   if(s.t>frames.at(-1).t)break
   while(frames[j].t<s.t)j++
   const a=frames[j-1],b=frames[j],u=(s.t-a.t)/(b.t-a.t)
   const [x,y]=a.p.map((v,d)=>v+(b.p[d]-v)*u)
   const gap=Math.hypot(s.x-x,s.z-y)-.46-Math.hypot(robots.rover.width,robots.rover.depth)/2
   if(gap<min){min=gap;time=s.t}
 }
 if(!Number.isFinite(min))throw Error('No overlapping motion samples.')
 return {motionAuthorized:false,minGap:min,time,full:frames.at(-1).t>=samples.at(-1).t&&result.result==='reached'}
}
