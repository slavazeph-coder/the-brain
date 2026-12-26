// Independent unicycle tracking exercise on the planned outbound path.
// Uses the same mapped obstacles and footprint as the preview. These sampled
// poses are a diagnostic, never coordinates for a motor or a replacement route.
import { buildTruth, scoreFootprint } from '../../world/autonomy.mjs';

export function checkTracking(row, lookahead) {
  if (!row?.route || row.route.length < 2 || ![.3,.8,1.5].includes(lookahead)) {
    throw Error('Select an available hotel route and a lookahead distance.');
  }
  const route = row.route;
  const truth = buildTruth({width:21, depth:14, objects:row.obstacles.map((o,i) => ({...o,id:String(i),h:2.6}))});
  const body = {width:row.widthM, depth:row.depthM};
  const pose = {...route[0], th:Math.atan2(route[1].z-route[0].z, route[1].x-route[0].x)};
  const distance = p => Math.hypot(p.x-pose.x,p.z-pose.z);
  const trace = [];
  let minClearance = Infinity, target = 1;
  // Scale dt so low-speed trials cover the same spatial interval.
  const ds = .04, dt = ds / row.speedMps;
  let outcome = 'timeout';
  for (let i=0; i<2000; i++) {
    trace.push({x:pose.x,z:pose.z});
    const score = scoreFootprint(truth,body,pose);
    minClearance = Math.min(minClearance,score.clearance);
    if (score.keepOut || score.contact || score.clearance < row.marginM) {
      outcome = 'stop';
      break;
    }
    if (distance(route.at(-1)) <= .08) {outcome='arrived'; break;}
    while (target < route.length-1 && distance(route[target]) < lookahead) target++;
    const goal = route[target];
    const angle = Math.atan2(goal.z-pose.z,goal.x-pose.x) - pose.th;
    const curvature = 2*Math.sin(angle) / Math.max(ds,distance(goal));
    const turn = Math.max(-1.2,Math.min(1.2,row.speedMps*curvature))*dt;
    pose.x += ds*Math.cos(pose.th + turn/2);
    pose.z += ds*Math.sin(pose.th + turn/2);
    pose.th += turn;
  }
  return {outcome,minClearance,trace};
}
