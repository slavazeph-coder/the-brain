import {freezeDrop,searchFix} from './fix.mjs'
import {movePallet} from './harbour.mjs'
import {check} from './project.mjs'
import {simulate} from './lab.mjs'
export function findChange({board,extras=[],settings={},harbour=false}){
 const baseline=extras.reduce(freezeDrop,board)
 let result
 if(harbour&&!extras.length&&baseline.world.objects.some(o=>o.id==='OBJ-PAL7'&&o.x===3&&o.z===3.1&&!o.locked)){
  const candidate=movePallet(baseline),p=check(candidate)
  if(!p.ok)throw Error('This change alone will not clear the job. '+p.issues[0])
  const trace=[]
  const test=simulate(p.data,{settings},s=>trace.push({x:s.x,z:s.z}))
  if(test.result!=='reached')throw Error('The pallet move alone did not clear this simulation.')
  result={ok:true,board:candidate,move:{name:'Pallet',id:'OBJ-PAL7',dx:-2.1,dz:10},seconds:test.elapsed_s,gap:test.min_clearance_m,trace,attempts:1,staging:true}
 }else result=searchFix(baseline,settings)
 if(result.ok){
   const p=check(result.board)
   if(!p.ok)return {ok:false,reason:'Candidate needs review. '+p.issues.join(' '),baseline}
 }
 return {...result,baseline}
}
if(typeof self!=='undefined'&&typeof document==='undefined')self.onmessage=({data})=>{
 try{self.postMessage(findChange(data))}catch(e){self.postMessage({ok:false,reason:e.message})}
 self.close()
}
