// One transient, same-origin transfer. No input URLs, cloud credentials or
// authorization state are carried into the simulation.
import {importWorld} from './model.mjs'

export const captureHref='/world/?open=add-photos-or-a-walkthrough'

export function simulationCopy(content){
  if(typeof content!=='string'||content.length>512*1024||new TextEncoder().encode(content).length>512*1024)throw Error('Use a map up to 512 KiB.')
  const {schema,world,robot,goal,motionAuthorized}=JSON.parse(content)
  if(schema!=='brainsnn.workspace-snapshot.v1'||motionAuthorized!==false||!['observed','authored'].includes(world?.provenance)||robot?.width==null)throw Error('Open a reviewed simulation map from World Builder.')
  const goals=goal===null?[]:[{x:goal.x,z:goal.z}]
  // importWorld checks scale, geometry, robot limits and goal bounds.
  const board=importWorld({schema:'brainsnn.mission.v1',world,robot,goals,motionAuthorized:false})
  board.survey=false
  board.world.provenance='authored'
  for(const o of board.world.objects){
    const original=world.objects.find(item=>item.id===o.id)
    if(original?.locked||original?.fixed||original?.movable===false)o.locked=true
  }
  return {board,options:{build:true,settings:{},source:{kind:'builder',needsGoal:true},note:'World Builder copy · confirm destination'}}
}

export async function takeCapture(win=window){
  if(win.location.hash.startsWith('#room=')){
    const encoded=win.location.hash.slice(6)
    win.history.replaceState(null,'',win.location.pathname)
    const {decodeChallenge,roomFor,robotFor}=await import('../game-core.mjs')
    const room=encoded.length<=2000&&decodeChallenge(encoded)
    if(!room)throw Error('Invalid practice room. Open the level and try again.')
    const {level,moves}=room,world=roomFor(level,moves)
    const robot={id:level.robot,...robotFor(level)}
    const board=importWorld({schema:'brainsnn.mission.v1',world,robot,goals:[level.goal],motionAuthorized:false})
    for(const o of board.world.objects)if(!level.movable.includes(o.id))o.locked=true
    return {board,options:{build:true,settings:{},source:{kind:'practice',level:level.id},note:level.title+' · practice room'}}
  }
  const match=/^#builder=([0-9a-f-]{36})$/.exec(win.location.hash)
  if(!match)return null
  const nonce=match[1],target=win.opener,origin=win.location.origin
  win.history.replaceState(null,'',win.location.pathname)
  const retry='Open Play this map again in World Builder.'
  if(!target||target.closed||origin==='null')throw Error(retry)
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{cleanup();reject(Error(retry))},15000)
    function cleanup(){win.removeEventListener('message',receive);clearTimeout(timer)}
    function receive({source,origin:from,data}){
      if(from!==origin||source!==target||data?.nonce!==nonce||data.type!=='brainsnn-play-map')return
      cleanup()
      let ok=false
      try{const next=simulationCopy(data.content);ok=true;resolve(next)}
      catch(error){reject(error)}
      target.postMessage({type:'brainsnn-play-result',nonce,ok},origin)
    }
    win.addEventListener('message',receive)
    try{target.postMessage({type:'brainsnn-play-ready',nonce},origin)}
    catch{cleanup();reject(Error(retry))}
  })
}
