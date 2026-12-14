// Experimental planar handling parameters for the three game chassis.
// These assumptions have no authority over a site profile or physical motion.
export const tareKg = (b) => b.custom ? 85 : ({rover:85,pip:14,atlas:205})[b.bot]
export function conditions(c={}) {
  const percent = +c?.payload
  return {
    payload: Number.isFinite(percent) ? Math.min(100,Math.max(0,Math.round(percent))) : 0,
    surface: ['sealed','damp','slick'].includes(c?.surface) ? c.surface : 'sealed',
    drift: c?.drift===true, blackout:c?.blackout===true, arcade:c?.arcade===true
  }
}
export function handling(board, input) {
  const c = conditions(input), base = tareKg(board)
  const load = base*c.payload/100
  // Constant drive force, and a separate effective floor traction limit.
  // Combined yaw and longitudinal slip are not resolved by this model.
  const traction = {sealed:.65,damp:.08,slick:.038}[c.surface]*9.81
  const factor = Math.min(base/(base+load),traction/1.0)
  return {baseKg:base,loadKg:load,maxAccel:factor,maxYawAccel:3*factor}
}
export function previewHeading(b, result){
  const a=b.world.start, next=result.route?.find(p=>Math.hypot(p.x-a.x,p.z-a.z)>.35)||b.goal
  return Math.atan2(next.z-a.z,next.x-a.x)
}
