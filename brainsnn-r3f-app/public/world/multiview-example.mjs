import {cameraModel,project} from './multiview-evidence.mjs';
import {digest} from './world-replay-core.mjs';
const sub=(a,b)=>a.map((x,i)=>x-b[i]),cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],unit=a=>a.map(v=>v/Math.hypot(...a));
export async function authoredMultiview(){
  const centres=[[-3,3,3],[3,3,3],[-3,2,-3],[3,2,-3]],target=[0,0,0],roomSha256=await digest('authored room calibration fixture');
  const cameras=await Promise.all(centres.map(async(centreM,i)=>{
    const forward=unit(sub(target,centreM)),right=unit(cross(forward,[0,1,0])),down=cross(forward,right);
    const R=[0,1,2].map(k=>[right[k],down[k],forward[k]]);
    return cameraModel({id:'cam-'+String.fromCharCode(97+i),sourceSha256:await digest('authored camera '+i),width:640,height:480,fx:520,fy:520,cx:319.5,cy:239.5,centreM,cameraToWorldRotation:R,offsetS:i*.02,lens:'undistorted-pinhole'});
  }));
  const frames=[];
  for(let i=0;i<=20;i++){
    const timeS=i/5,point=[-.8+i*.08,.6,-.25+.15*Math.sin(i/4)];
    const observations=await Promise.all(cameras.map(async(c,j)=>{
      const p=project(c,point).pixel;
      return {cameraId:c.id,videoTimeS:timeS+c.offsetS,pixel:p,sigmaPx:1,frameSha256:await digest('authored view '+i+'/'+j),role:j===3?'holdout':'fit'};
    }));
    frames.push({timeS,points:[{id:'calibration-cart',observations}]});
  }
  return {schema:'brainsnn.multiview-evidence.v1',scope:'calibration-target',authorization:{localOnly:true,authorizedRecording:true,consentedParticipants:false,identityTracking:false},roomSha256,frame:'right-handed-y-up-local-m',cameras,timeToleranceS:.01,reprojectionGatePx:4,maxSpeedMps:2,frames};
}
