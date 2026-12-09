/** Offline GCC-PHAT synchronization of explicitly recorded calibration events.
 * Positive lag means the sensor signal occurs later in its local window.
 * No microphone access, audio recognition, voice or identity analysis.
 */
import {digest} from './world-replay-core.mjs';
const MAX_SAMPLES=131072;
const check=(ok,msg)=>{if(!ok)throw Error(msg);};
function n(v,a,b){check(typeof v==='number'&&Number.isFinite(v)&&v>=a&&v<=b,'Numeric input outside bounds.');return v;}
function fft(re,im,inverse=false){
  const N=re.length;
  for(let i=1,j=0;i<N;i++){let bit=N>>1;for(;j&bit;bit>>=1)j^=bit;j^=bit;if(i<j){[re[i],re[j]]=[re[j],re[i]];[im[i],im[j]]=[im[j],im[i]];}}
  for(let m=2;m<=N;m*=2){const angle=(inverse?2:-2)*Math.PI/m,wr=Math.cos(angle),wi=Math.sin(angle);
    for(let i=0;i<N;i+=m){let ur=1,ui=0;
      for(let j=i;j<i+m/2;j++){const k=j+m/2,ar=re[k]*ur-im[k]*ui,ai=re[k]*ui+im[k]*ur;
        re[k]=re[j]-ar;im[k]=im[j]-ai;re[j]+=ar;im[j]+=ai;const nr=ur*wr-ui*wi;ui=ur*wi+ui*wr;ur=nr;}
    }
  }
  if(inverse)for(let i=0;i<N;i++){re[i]/=N;im[i]/=N;}
}
function signal(v){
  check((Array.isArray(v)||v instanceof Float32Array||v instanceof Float64Array)&&v.length>=128&&v.length<=MAX_SAMPLES,'PCM window size outside bounds.');
  let mean=0;for(const s of v)mean+=n(s,-1,1);mean/=v.length;
  let power=0;const a=Float64Array.from(v,(x,i)=>{const y=(x-mean)*(.5-.5*Math.cos(2*Math.PI*i/(v.length-1)));power+=y*y;return y;});
  check(power/v.length>1e-10,'Silent or insufficient-energy calibration window.');
  return a;
}
export function gccPhat(reference,sensor,sampleRate,maxLagS=.15){
  const rate=n(sampleRate,8000,48000);check(Number.isInteger(rate),'Sample rate must be integer.');
  check(reference.length===sensor.length,'Equal-length calibration windows required.');
  const a=signal(reference),b=signal(sensor),maxLag=Math.floor(n(maxLagS,.001,.5)*rate);
  check(maxLag>=1&&maxLag<a.length/2,'Lag budget must be below half the window.');
  let N=1;while(N<a.length+b.length)N*=2;
  const ar=new Float64Array(N),ai=new Float64Array(N),br=new Float64Array(N),bi=new Float64Array(N);
  ar.set(a);br.set(b);fft(ar,ai);fft(br,bi);
  let usable=0;
  for(let i=0;i<N;i++){
    // sensor * conjugate(reference): delayed sensor produces positive lag.
    const re=br[i]*ar[i]+bi[i]*ai[i],im=bi[i]*ar[i]-br[i]*ai[i],mag=Math.hypot(re,im);
    if(mag>1e-10){br[i]=re/mag;bi[i]=im/mag;usable++;}
    else{br[i]=0;bi[i]=0;}
  }
  check(usable>N*.005,'Insufficient spectral content.');
  fft(br,bi,true);const at=k=>br[(k+N)%N];
  let best=-Infinity,index=0;
  for(let k=-maxLag;k<=maxLag;k++){const x=at(k);if(x>best){best=x;index=k;}}
  const exclusion=Math.max(2,Math.round(rate*.001));
  let other=0;
  for(let k=-maxLag;k<=maxLag;k++)if(Math.abs(k-index)>exclusion)other=Math.max(other,Math.abs(at(k)));
  const ratio=best/Math.max(other,1e-12);
  check(best>.01&&ratio>=1.5&&Math.abs(index)<maxLag,'Ambiguous or boundary correlation peak; use a cleaner calibration event.');
  const l=at(index-1),r=at(index+1),den=l-2*best+r;
  const fraction=Math.abs(den)>1e-12?Math.max(-.5,Math.min(.5,.5*(l-r)/den)):0;
  return {lagSamples:index+fraction,lagS:(index+fraction)/rate,peakRatio:ratio,peak:best,sampleRate:rate};
}
function median(xs){const a=[...xs].sort((x,y)=>x-y),i=Math.floor(a.length/2);return a.length%2?a[i]:(a[i-1]+a[i])/2;}
/** 3–5 independent event windows with explicit local time origins and sound path distances.
 * Input is PCM JSON only, never a network URL or unconsented recording. */
export async function synchronize(raw){
  check(typeof raw==='string'&&new TextEncoder().encode(raw).length<=24*1024*1024,'PCM request exceeds 24 MiB.');
  const x=JSON.parse(raw);
  check(x&&x.schema==='brainsnn.audio-calibration.v1'&&x.authorizedCalibration===true&&x.localOnly===true,'Authorized local calibration required.');
  check(Object.keys(x).every(k=>['schema','authorizedCalibration','localOnly','referenceCameraId','sensorCameraId','sampleRate','soundSpeedMps','maxLagS','events'].includes(k)),'Unsupported request fields.');
  const validId=id=>typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/u.test(id);
  check(validId(x.referenceCameraId)&&validId(x.sensorCameraId)&&x.referenceCameraId!==x.sensorCameraId,'Distinct camera IDs required.');
  const speed=n(x.soundSpeedMps,300,380),rate=n(x.sampleRate,8000,48000),maxLag=n(x.maxLagS,.001,.5);
  check(Array.isArray(x.events)&&x.events.length>=3&&x.events.length<=5,'Use three to five independent calibration events.');
  const events=[];let lastR=-Infinity,lastS=-Infinity;
  for(const e of x.events){
    check(e&&Object.keys(e).length===6&&['referenceStartS','sensorStartS','referenceDistanceM','sensorDistanceM','reference','sensor'].every(k=>Object.hasOwn(e,k)),'Invalid calibration event.');
    const referenceStartS=n(e.referenceStartS,0,600),sensorStartS=n(e.sensorStartS,0,600);
    check(referenceStartS>=lastR&&sensorStartS>=lastS,'Calibration windows must be non-overlapping and ordered.');
    const r=n(e.referenceDistanceM,0,100),s=n(e.sensorDistanceM,0,100);
    check(Array.isArray(e.reference)&&Array.isArray(e.sensor),'PCM arrays required.');
    const g=gccPhat(e.reference,e.sensor,rate,maxLag);
    const acousticDelayS=(s-r)/speed,offsetS=sensorStartS-referenceStartS+g.lagS-acousticDelayS;
    check(Math.abs(offsetS)<=30,'Clock offset outside supported range.');
    lastR=referenceStartS+e.reference.length/rate;lastS=sensorStartS+e.sensor.length/rate;
    events.push({referenceStartS,sensorStartS,acousticDelayS,offsetS,...g});
  }
  const offsetS=median(events.map(e=>e.offsetS)),maxResidualS=Math.max(...events.map(e=>Math.abs(e.offsetS-offsetS)));
  const report={schema:'brainsnn.audio-calibration-report.v1',sourceSha256:await digest(raw),referenceCameraId:x.referenceCameraId,sensorCameraId:x.sensorCameraId,
    suggestedVideoOffsetS:offsetS,maxResidualS,events,consistentWithin10Ms:maxResidualS<=.01,
    convention:'videoTime = masterTime + offset; acoustic travel correction subtracted',
    reviewRequired:true,physicalValidated:false,hardwareCommandsAllowed:false,limits:['Relative calibration on supplied PCM windows only. No absolute timestamp, calibrated microphone position or drift qualification.','Consistency does not prove ±10 ms accuracy against independent ground truth. Offset not automatically applied.']};
  return {...report,reportSha256:await digest(JSON.stringify(report))};
}
export function authoredSyncRequest(){
  const sampleRate=8000,delay=48,events=[];
  for(let j=0;j<3;j++){
    const reference=Array(2048).fill(0),sensor=Array(2048).fill(0);let random=9871+j*109;
    for(let i=450;i<1050;i++){random=(Math.imul(random,1664525)+1013904223)>>>0;const v=((random/4294967296)*2-1)*.8*Math.sin(Math.PI*(i-450)/600);reference[i]=v;sensor[i+delay]=v;}
    events.push({referenceStartS:j, sensorStartS:j+.02, referenceDistanceM:1,sensorDistanceM:1.343,reference,sensor});
  }
  return JSON.stringify({schema:'brainsnn.audio-calibration.v1',authorizedCalibration:true,localOnly:true,referenceCameraId:'cam-a',sensorCameraId:'cam-b',sampleRate,soundSpeedMps:343,maxLagS:.05,events});
}
