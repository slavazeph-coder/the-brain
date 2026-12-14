import {clear, empty} from './model.mjs'

// Fictional XIO Connect incident EX-3, from grace-hub/warehouse.mjs.
// Keep the metre scale and clip the sample to the section from Robot 2 to
// packing. The back cross-aisle, other two robots and docks are outside it.
// The local origin is (7.5, 4.5) on the 18 x 24 m sample. No site survey.
export function harbour(){
  const board=empty('Harbour Road · Aisle 7',9,15)
  // Robot 2's original footprint starts at (10.9,5.2). The simulator uses
  // the centre. Speed, planning margin and rack heights are game assumptions.
  board.custom={id:'R-2',width:.6,depth:.8,margin:.05,speed:.65}
  board.world.start={x:3.7,z:1.1}
  board.goal={x:6.85,z:12.4}
  board.world.objects=[
    ['rack-3','Rack 3',1,0,2,9.5,1.75],
    ['rack-4','Rack 4',4.35,0,2,9.5,1.75],
    ['rack-5','Rack 5',7.85,0,1.15,9.5,1.75],
    ['OBJ-PAL7','Pallet',3,3.1,1.2,1,1.4],
    ['OBJ-PACK','Packing',5.8,13.5,2.4,1,.9]
  ].map(([id,name,x,z,w,d,h])=>({id,name,x,z,w,d,h,kind:'obstacle',note:''}))
  // Explicit stops keep the game's three checkpoints in the exported job.
  board.stars=[{x:3.675,z:5.3},{x:3.675,z:8.4},{x:4.7,z:11.3}]
  board.stops=structuredClone(board.stars)
  return board
}

// Propose a single change on a simulation copy. Staging C in the original
// frame spans x=7.5..10.5 and z=16.5..21. The proposed corner is (8.4,17.6).
export function movePallet(board){
  const next=structuredClone(board)
  const w=next.world,p=w.objects.find(o=>o.id==='OBJ-PAL7')
  if(next.survey||w.provenance!=='authored'||w.width!==9||w.depth!==15||w.floor||
    !p||p.kind!=='obstacle'||p.x!==3||p.z!==3.1||p.w!==1.2||p.d!==1)
    throw Error('Reopen the Harbour Road sample to try this pallet move.')
  Object.assign(p,{x:.9,z:13.1})
  if(!clear(p,next))throw Error('Staging lane C is occupied. Clear the proposed space or choose another location.')
  return next
}
