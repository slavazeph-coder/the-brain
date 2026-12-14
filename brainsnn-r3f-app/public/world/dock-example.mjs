import {DOCK_SCHEMA} from './dock-analysis.mjs';
import {modelPoints,viewMatrix} from './dock-view.mjs';
import {project,transformPoint} from './dock-fit.mjs';

const clamp = x => Math.max(0, Math.min(1,x));
function ease(t, start, end) {
  const a = clamp((t-start)/(end-start));
  return a*a*(3-2*a);
}

// Ground truth is only used to paint the left-hand illustration and generate
// pixel observations. Analysis receives no trajectory or reference poses.
export function examplePoses(t) {
  const truck = {x:8.6-3.6*ease(t,0,3)+ease(t,4,5.4),
    y:2.4+3*ease(t,7.5,11)-2.8*ease(t,12.6,15.8), z:0,
    yaw:Math.PI-Math.PI/2*ease(t,5.4,7.5)};
  const pallet = {x:truck.x+1.22*Math.cos(truck.yaw), y:truck.y+1.22*Math.sin(truck.yaw),
    yaw:truck.yaw,z:.19*(ease(t,3.1,3.9)-ease(t,11.4,12.4))};
  if (t<3) pallet.x = 3.78;
  if (t>12.4) pallet.y = 6.62;
  return [truck,pallet];
}

export function dockExample() {
  const matrix = viewMatrix([5,-8,8],[6,4,.9],818);
  const pixels = xyz => project(matrix,xyz);
  const controls = [[0,0,0],[12,0,0],[12,8,0],[0,8,0],[.6,8,2.7],[3.4,8,2.7],[8.6,8,2.7],[11.4,8,2.7]]
    .map(p => [...p, ...pixels(p)]);
  const tracks = [['forklift',3.3,1.26,2.2],['pallet',1.08,1.18,1.2]].map(([kind,length,width,height]) =>
    ({id:kind+'-1',kind,length,width,height,model:modelPoints(kind,length,width,height)}));
  const frames = Array.from({length:161},(_,i)=>{
    const t = i/10;
    const poses = examplePoses(t);
    const observations = tracks.map((track,j)=>({
      id:track.id,
      keypoints:track.model.map((local,k)=>{
        if (j === 1 && i >= 49 && i <= 53) return null;
        if ((k*19+i)%31 === 0) return null;
        const [u,v] = pixels(transformPoint(poses[j],local));
        const outlier = !j && k===5 && i%17<4;
        return [u+.38*Math.sin(i+7*k)+(outlier ? 21 : 0),v+.33*Math.cos(i*3+k),.92];
      })
    }));
    return {t,observations};
  });
  return {schema:DOCK_SCHEMA,origin:'authored',viewId:'Example-01',width:960,height:540,
    dock:{width:12,depth:8,bays:[2,6,10].map((x,i)=>({x,id:'0'+(i+1),width:2.8,depth:2.6}))},
    controls,tracks,frames};
}
