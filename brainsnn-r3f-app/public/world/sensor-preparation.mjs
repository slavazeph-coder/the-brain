/** Offline sensor timing and stationary bias checks; no direct hardware access. */
function sensorCore(){
 const vec=v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite);
 const add=(a,b)=>a.map((x,i)=>x+b[i]),sub=(a,b)=>a.map((x,i)=>x-b[i]),mul=(a,s)=>a.map(x=>x*s),dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0),norm=a=>Math.hypot(...a);
 const mv=(R,v)=>[dot(R.slice(0,3),v),dot(R.slice(3,6),v),dot(R.slice(6,9),v)];
 const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
 const EPS=1e-7;
 function clockFit(pairs,tol=.005){
  if(!Array.isArray(pairs)||pairs.length<5||pairs.length>40||!Number.isFinite(tol)||tol<.0001||tol>.02)throw Error("Need 3 sync fit events and 2 held-out checks.");
  if(!pairs.every(p=>p&&Number.isFinite(p.imu)&&Number.isFinite(p.lidar)&&["fit","check"].includes(p.role))||new Set(pairs.map(p=>p.imu)).size!==pairs.length||new Set(pairs.map(p=>p.lidar)).size!==pairs.length)throw Error("Invalid or repeated synchronization events.");
  const fit=pairs.filter(p=>p.role==="fit"),check=pairs.filter(p=>p.role==="check");if(fit.length<3||check.length<2||Math.max(...fit.map(p=>p.imu))-Math.min(...fit.map(p=>p.imu))<1)throw Error("Insufficient synchronization fit span.");
  const x=fit.reduce((s,p)=>s+p.imu,0)/fit.length,y=fit.reduce((s,p)=>s+p.lidar,0)/fit.length;
  const rate=fit.reduce((s,p)=>s+(p.imu-x)*(p.lidar-y),0)/fit.reduce((s,p)=>s+(p.imu-x)**2,0);
  if(!Number.isFinite(rate)||Math.abs(rate-1)>.001)throw Error("Clock rate differs by >1000 ppm.");
  const convert=t=>y+(t-x)*rate,residuals=pairs.map(p=>({role:p.role,seconds:Math.abs(convert(p.imu)-p.lidar)}));
  if(Math.max(...residuals.map(p=>p.seconds))>tol)throw Error("Synchronization residual exceeds tolerance.");
  return {rate,offset:y-rate*x,residuals,convert,range:[Math.min(...pairs.map(p=>p.imu)),Math.max(...pairs.map(p=>p.imu))]};
 }
 function prepare(data){
  if(data?.schema!=="brainsnn.raw-sensor-log.v1"||!Array.isArray(data.imu)||data.imu.length<50||data.imu.length>200000||!Array.isArray(data.scans)||data.scans.length<2||data.scans.length>600)throw Error("Invalid raw sensor log or capacity.");
  const c=data.calibration,R=c?.imuToLidar,g=c?.gravity,station=c?.stationary;
  if(!Array.isArray(R)||R.length!==9||!R.every(Number.isFinite)||!vec(g)||norm(g)<9||norm(g)>10.5||c.initialStationary!==true||!vec(c.leverArmMeters)||norm(c.leverArmMeters)>.02||!Array.isArray(station)||station.length!==2||!station.every(Number.isFinite)||station[1]-station[0]<1)throw Error("Require externally known gravity, stationary start and colocated IMU (<=2 cm lever arm).");
  const axes=[R.slice(0,3),R.slice(3,6),R.slice(6,9)];if(Math.abs(dot(cross(axes[0],axes[1]),axes[2])-1)>1e-5||axes.some((a,i)=>axes.some((b,j)=>Math.abs(dot(a,b)-(i===j?1:0))>1e-5)))throw Error("Expected a proper IMU-to-LiDAR rotation.");
  const clock=clockFit(c.clockPairs,c.toleranceSeconds??.005),[lo,hi]=clock.range.map(clock.convert);
  let last=-Infinity;
  const imu=data.imu.map(p=>{if(!p||!Number.isFinite(p.t)||p.t<=last||!vec(p.gyroRadS)||!vec(p.accelMps2)||norm(p.gyroRadS)>20||norm(p.accelMps2)>100)throw Error("Invalid ordered IMU sample.");last=p.t;return {t:clock.convert(p.t),g:mv(R,p.gyroRadS),a:mv(R,p.accelMps2)};});
  const stationary=imu.filter(p=>p.t>=station[0]-EPS&&p.t<=station[1]+EPS);
  if(stationary.length<30||stationary.at(-1).t-stationary[0].t<.9||station[0]<lo-EPS||station[1]>hi+EPS||Math.abs(data.scans[0]?.t-station[1])>.02)throw Error("Stationary samples must cover at least 0.9 seconds and end at the initial scan.");
  const mean=key=>mul(stationary.map(p=>p[key]).reduce(add,[0,0,0]),1/stationary.length),gyroBias=mean("g"),accelMean=mean("a"),accelBias=add(accelMean,g);
  const rms=(key,m)=>Math.sqrt(stationary.reduce((s,p)=>s+norm(sub(p[key],m))**2,0)/stationary.length);
  if(norm(gyroBias)>.2||norm(accelBias)>1.5||rms("g",gyroBias)>.03||rms("a",accelMean)>.25)throw Error("Stationary bias check failed.");
  for(const p of imu){p.g=sub(p.g,gyroBias);p.a=sub(p.a,accelBias);}
  function at(t){let l=0,r=imu.length-1;while(l+1<r){const m=(l+r)>>1;if(imu[m].t<=t)l=m;else r=m;}const a=imu[l],b=imu[r];if(t<a.t-EPS||t>b.t+EPS||b.t-a.t>.06)throw Error("IMU sample coverage missing or gap >60 ms.");const k=Math.max(0,Math.min(1,(t-a.t)/(b.t-a.t)));return{g:add(mul(a.g,1-k),mul(b.g,k)),a:add(mul(a.a,1-k),mul(b.a,k))};}
  function integrate(a,b){if(a===b)return at(a);let prev=at(a),t=a,gs=[0,0,0],as=[0,0,0];let l=0,r=imu.length;while(l<r){const m=(l+r)>>1;if(imu[m].t<=a+EPS)l=m+1;else r=m;}const cuts=[];for(let i=l;i<imu.length&&imu[i].t<b-EPS;i++)cuts.push(imu[i].t);cuts.push(b);for(const u of cuts){if(u-t>.06+EPS)throw Error("IMU coverage gap >60 ms.");const next=at(u);gs=add(gs,mul(add(prev.g,next.g),(u-t)/2));as=add(as,mul(add(prev.a,next.a),(u-t)/2));prev=next;t=u;}return {g:mul(gs,1/(b-a)),a:mul(as,1/(b-a))};}
  const origin=data.scans[0].t;let prior=null;
  const frames=data.scans.map(s=>{if(!s||!Number.isFinite(s.t)||s.t<lo-EPS||s.t>hi+EPS||(prior!==null&&(s.t<=prior||s.t-prior>2))||!Array.isArray(s.points)||s.points.length<30||s.points.length>4000||!s.points.every(p=>Array.isArray(p)&&[3,6,7].includes(p.length)&&p.every(Number.isFinite)&&norm(p.slice(0,3))<=100&&(p.length<6||p.slice(3,6).every(v=>Number.isInteger(v)&&v>=0&&v<=255))&&(p.length!==7||(p[6]>=-.2&&p[6]<=0))))throw Error("Invalid scan timestamps, rows or synchronization range.");
    const v=integrate(prior??s.t,s.t);prior=s.t;return {t:s.t-origin,points:s.points,gyroRadS:v.g,accelMps2:v.a};});
  return {sequence:{schema:"brainsnn.live-scans.v1",mode:"lidar-imu",gravity:g,initialVelocity:[0,0,0],frames},receipt:{schema:"brainsnn.sensor-preparation.v1",clock:{rate:clock.rate,offset:clock.offset,residuals:clock.residuals},gyroBias,accelBias,stationarySamples:stationary.length,imuToLidar:R,frames:frames.length,hardwareValidated:false,leverArmCompensated:false,stationaryOperatorDeclared:true}};
 }
 function fixture(){const clock=t=>t*1.00002+.031;return {schema:"brainsnn.raw-sensor-log.v1",calibration:{clockPairs:[0,1,2,3,4].map((t,i)=>({imu:t,lidar:clock(t),role:i%2===0?"fit":"check"})),stationary:[clock(.05),clock(1.1)],gravity:[0,-9.81,0],initialStationary:true,leverArmMeters:[0,0,0],imuToLidar:[1,0,0,0,1,0,0,0,1]},imu:Array.from({length:401},(_,i)=>({t:i/100,gyroRadS:[.01,-.02,.005],accelMps2:[.1,9.71,.05]})),scans:[1.1,1.2,1.3].map(t=>({t:clock(t),points:Array.from({length:40},(_,i)=>[i*.04,Math.sin(i)*.2,1])}))};}
 return {clockFit,prepare,fixture};
}
export const {clockFit,prepare,fixture}=sensorCore();
