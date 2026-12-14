// A bounded search over authored, static copies. No SDK call or hardware dispatch.
// Each trial starts over with the same robot, goals and conditions as its baseline.
import {clear, model, plan, round} from './model.mjs'
import {Pilot} from './sim.mjs'
import {LIMITS, planningGate, normalizeWorld} from '../core.mjs'
import * as site from '../../arena/site-core.js'

function fork(input) {
  const reason = planningGate(input?.world)
  if (reason) throw Error(reason)
  const b = structuredClone(input)
  b.survey = false
  b.world.provenance = 'authored'
  // Strip any previous dispatch and evidence state. Keep editor locks intact.
  for (const key of ['approval','approved','review','motionAuthorized','source','receipt','trace']) {
    delete b[key]
    delete b.world[key]
  }
  const {floor} = normalizeWorld(b.world)
  if (floor) b.world.floor = floor
  return b
}

function placeable(item,b) {
  const {world:w} = b
  const {x,z,w:width,d:depth} = item
  if (!clear(item,b,w.fleet?.map(robot=>robot.start))) return false
  // The editor tolerates submillimetre overlap for pointer rounding. Automated
  // proposals must also satisfy exact footprint and export bounds.
  if (x+width>w.width+1e-8 || z+depth>w.depth+1e-8 || w.objects.some(other=>
    other.id!==item.id && x<other.x+other.w-1e-8 && x+width>other.x+1e-8 &&
    z<other.z+other.d-1e-8 && z+depth>other.z+1e-8)) return false
  if (!w.floor) return true
  const scene = {floor:w.floor,obstacles:[]}
  const corners = [[x,z],[x+width,z],[x+width,z+depth],[x,z+depth]]
  const core = site.default || globalThis.BrainSNNSiteCore
  // Corner tests alone miss a notch crossing the middle of a crate.
  return corners.every((p,i)=>core.segmentClear(p,corners[(i+1)%4],scene,1e-6))
}

/** Add a dropped simulation box in world metres as a fixed obstacle in a copy.
 * Multiple boxes can be captured with pilot.ep.extras.reduce(freezeDrop, board).
 * Invalid or unrepresentable drops throw instead of silently omitting a hazard.
 */
export function freezeDrop(board,box) {
  const b = fork(board)
  if (b.world.objects.length>=LIMITS.objects) throw Error('The map is full. Keep the cargo drop for manual review.')
  const {x0,z0,x1,z1,h} = box||{}
  if (![x0,z0,x1,z1,h].every(Number.isFinite) || x1-x0<.02 || z1-z0<.02 || h<=0 || h>20)
    throw Error('Invalid dropped cargo dimensions.')
  let n=1
  while (b.world.objects.some(o=>o.id==='drop-'+n)) n++
  const item = {id:'drop-'+n,name:'Dropped crate',kind:'obstacle',x:x0,z:z0,w:x1-x0,d:z1-z0,h,locked:true}
  // Incidental arcade pickups are not part of the exported mission. A dropped
  // box may obscure one in the game. Explicit stops always stay protected.
  if (!placeable(item,{...b,stars:[]})) throw Error('The dropped crate conflicts with this map or a required stop. Check the site manually.')
  b.world.objects.push(item)
  return b
}

/** One original crate, pallet or flight case, four axes, 25 cm steps up to 1 m.
 * Reruns use explicit goals only. Any success is a simulated zone arrival.
 * On a route that already finishes, require at least 2 cm more minimum clearance.
 */
export function searchFix(board,settings={}) {
  let attempts=0
  const fail = (reason,limited=false)=>({ok:false,reason,attempts,limited})
  try {
    const b=fork(board)
    const locked=new Set([...(b.lockedIds||[]), ...(settings.lockedIds||[])])
    const movable=b.world.objects.filter(o=>o.kind==='obstacle' && !o.locked && !o.fixed && o.movable!==false
      && !locked.has(o.id) && ['stack','crate','cargo'].includes(model(o)))
    if (!movable.length) return fail('No unlocked wooden crates, pallets or flight cases to move. Review the route or robot size.')
    const legs=b.stops.length+1
    const cost=legs*Math.max(1,Math.ceil((b.world.objects.length+(b.world.floor?.length||0))/24))
    let budget=160, ticks=3600, runs=0
    function run(preview) {
      const p=new Pilot({...b,stars:[]},{},preview,settings)
      runs++
      while(p.status==='running' && ticks>0) { p.tick(); ticks-- }
      if (p.status!=='reached' || !Number.isFinite(p.minGap) || p.goals.length!==legs) return null
      return {seconds:+p.time.toFixed(1),gap:round(p.minGap),trace:p.trace}
    }
    const original=plan(b)
    const baseline=original.ok ? run(original) : null
    for (const d of [.25,.50,.75,1]) for (const item of movable) {
      const {x,z,id,name}=item
      for(const [dx,dz] of [[d,0],[-d,0],[0,d],[0,-d]]) {
        if (attempts>=128 || budget<cost || ticks<=0 || runs>=5)
          return fail('Search limit reached. No verified improvement in the tested moves. Review a shorter route or another layout.',true)
        attempts++
        item.x=x+dx
        item.z=z+dz
        if(!placeable(item,b)) continue
        budget-=cost
        const preview=plan(b)
        if (!preview.ok || preview.distance<.1) continue
        const trial=run(preview)
        if (!trial || (baseline && trial.gap-baseline.gap<.02-1e-8)) continue
        return {ok:true,board:b,move:{id,name,dx,dz},attempts,baselineGap:baseline?.gap??null,...trial}
      }
      item.x=x
      item.z=z
    }
    return fail(baseline ? 'No tested move increased minimum clearance by 2 cm. Keep the original route or check the site.'
      : 'No single move up to 1 m opened a simulated route. Check clearances or try another layout.')
  } catch(e) {
    return fail(e.message || 'Review the map before testing changes.')
  }
}
