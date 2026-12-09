/** Environment evidence for offline planning studies. No weather forecast, sensor control,
 * physical risk limits, licensed model artifacts, or inferred local weather. */
import {digest} from './world-replay-core.mjs';
const SCHEMA='brainsnn.environment-grid.v1', MAX=8*1024*1024;
const E=new TextEncoder(),hash=/^[a-f0-9]{64}$/u;
function req(ok,msg){if(!ok)throw Error(msg);}
function obj(x){return x&&typeof x==='object'&&!Array.isArray(x);}
function fields(x,required,optional=[]){req(obj(x)&&required.every(k=>Object.hasOwn(x,k))&&Object.keys(x).every(k=>required.includes(k)||optional.includes(k)),'Invalid fields.');}
function n(x,a,b){req(typeof x==='number'&&Number.isFinite(x)&&x>=a&&x<=b,'Value outside finite bounds.');return x;}
function s(x,limit=180){req(typeof x==='string'&&x.trim()&&x.length<=limit&&!/[\u0000-\u001f\u007f]/u.test(x),'Invalid text.');return x;}
function iso(x){req(typeof x==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/u.test(x),'Use explicit UTC timestamp.');const t=Date.parse(x);req(Number.isFinite(t)&&new Date(t).toISOString()===(x.length===20?x.replace('Z','.000Z'):x),'Invalid calendar timestamp.');return t;}
const vars=['temperatureC','dewPointC','windEastMps','windNorthMps'];
const bounds={temperatureC:[-100,80],dewPointC:[-100,80],windEastMps:[-150,150],windNorthMps:[-150,150]};
function canonical(x){if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';if(obj(x))return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';return JSON.stringify(x);}
function snapshot(x){return JSON.parse(JSON.stringify(x));}
export async function parseEnvironment(raw){
  req(typeof raw==='string'&&E.encode(raw).length>0&&E.encode(raw).length<=MAX,'Environment file exceeds 8 MiB.');
  const x=JSON.parse(raw);
  fields(x,['schema','provider','provenance','license','issuedAt','validAt','frame','grid','members']);
  req(x.schema===SCHEMA&&['forecast','observation-grid','authored-study'].includes(x.provenance),'Unsupported environment schema or provenance.');
  fields(x.license,['name','attribution','useScope']);
  req(['research-only','operator-licensed','authored'].includes(x.license.useScope),'Explicit use scope required.');
  req(x.provenance!=='authored-study'||x.license.useScope==='authored','Authored-study license expected.');
  // Model-specific and commercial licensing is a human review gate, not self-certified by this field.
  const issued=iso(x.issuedAt),valid=iso(x.validAt);
  req(valid>=issued&&valid-issued<=7*86400000,'Invalid forecast time horizon.');
  fields(x.frame,['kind','registrationSha256']);
  req(x.frame.kind==='right-handed-y-up-local-m'&&typeof x.frame.registrationSha256==='string'&&hash.test(x.frame.registrationSha256),'Explicit shared coordinate registration required.');
  fields(x.grid,['x0','z0','spacingM','columns','rows']);
  const g=x.grid,cols=n(g.columns,1,256),rows=n(g.rows,1,256);req(Number.isInteger(cols)&&Number.isInteger(rows),'Integer grid dimensions required.');
  n(g.x0,-1e6,1e6);n(g.z0,-1e6,1e6);n(g.spacingM,1,10000);
  const count=cols*rows;
  req(Array.isArray(x.members)&&x.members.length>=1&&x.members.length<=64&&x.members.length*count*4<=600000,'Ensemble budget exceeded.');
  for(const member of x.members){
    fields(member,vars);
    for(const key of vars){
      const values=member[key];req(Array.isArray(values)&&values.length===count,'Grid member length mismatch.');
      for(const v of values)if(v!==null)n(v,...bounds[key]);
    }
    for(let i=0;i<count;i++)if(member.temperatureC[i]!==null&&member.dewPointC[i]!==null)
      req(member.dewPointC[i]<=member.temperatureC[i]+0.01,'Dew point exceeds temperature; source needs review.');
  }
  const body={...snapshot(x),provider:s(x.provider),license:{name:s(x.license.name),attribution:s(x.license.attribution,400),useScope:x.license.useScope},
    sourceText:raw,sourceSha256:await digest(raw),limits:['Provider values are not field measurements unless independently evidenced.','Grid cell forecasts do not resolve indoor air flow, gusts, obstacles or localized icing.','No safety thresholds or automated control. License and registration require independent review.'],physicalValidated:false,hardwareCommandsAllowed:false};
  return {...body,gridSha256:await digest(canonical(body))};
}
function quantile(a,p){const sorted=[...a].sort((a,b)=>a-b),k=(sorted.length-1)*p,i=Math.floor(k);return sorted[i]+(sorted[Math.min(i+1,sorted.length-1)]-sorted[i])*(k-i);}
function stats(values,total){
  return {memberCount:total,knownCount:values.length,unknownCount:total-values.length,mean:values.length?values.reduce((s,v)=>s+v,0)/values.length:null,
    p10:values.length>=2?quantile(values,.1):null,p90:values.length>=2?quantile(values,.9):null};
}
/** Nearest cell only, with no extrapolation, no stale reuse or filling missing member values. */
export async function environmentAt(grid,{x,z,validAt,registrationSha256}){
  const {gridSha256,...body}=grid;req(hash.test(gridSha256)&&await digest(canonical(body))===gridSha256,'Grid digest mismatch.');
  req(grid.frame.registrationSha256===registrationSha256,'Environment registration mismatch.');
  req(iso(validAt)===iso(grid.validAt),'Environment time mismatch.');
  n(x,-1e6,1e6);n(z,-1e6,1e6);
  const g=grid.grid,c=Math.round((x-g.x0)/g.spacingM),r=Math.round((z-g.z0)/g.spacingM);
  const inside=c>=0&&r>=0&&c<g.columns&&r<g.rows;
  const values={};
  for(const key of vars)values[key]=stats(inside?grid.members.map(m=>m[key][r*g.columns+c]).filter(v=>v!==null):[],grid.members.length);
  const wind=inside?grid.members.map(m=>[m.windEastMps[r*g.columns+c],m.windNorthMps[r*g.columns+c]]).filter(v=>v.every(a=>a!==null)).map(v=>Math.hypot(...v)):[];
  values.windSpeedMps=stats(wind,grid.members.length);
  const receipt={schema:'brainsnn.environment-sample.v1',gridSha256,sourceSha256:grid.sourceSha256,registrationSha256,validAt,x,z,inside,
    cell:inside?{column:c,row:r,x:g.x0+c*g.spacingM,z:g.z0+r*g.spacingM}:null,values,provenance:grid.provenance,provider:grid.provider,license:grid.license,
    reviewRequired:true,physicalValidated:false,hardwareCommandsAllowed:false};
  return {...receipt,receiptSha256:await digest(canonical(receipt))};
}
export async function authoredEnvironment(registrationSha256){
  const grid={schema:SCHEMA,provider:'Authored environmental scenario (not a forecast)',provenance:'authored-study',license:{name:'BrainSNN authored fixture',attribution:'Synthetic test data',useScope:'authored'},
    issuedAt:'2026-12-07T00:00:00Z',validAt:'2026-12-07T01:00:00Z',frame:{kind:'right-handed-y-up-local-m',registrationSha256},
    grid:{x0:0,z0:0,spacingM:100,columns:2,rows:2},members:[{temperatureC:[-2,-1,0,1],dewPointC:[-4,-3,-2,-1],windEastMps:[4,5,6,7],windNorthMps:[2,3,4,5]},
      {temperatureC:[0,1,2,3],dewPointC:[-3,-2,-1,0],windEastMps:[6,7,8,null],windNorthMps:[3,4,5,6]}]};
  return parseEnvironment(JSON.stringify(grid));
}
