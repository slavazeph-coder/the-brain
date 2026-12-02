/** Portable review exports for authored trade coordination envelopes.
 * These files do not replace the source IFC or certify engineering/code compliance.
 */
import {sha256} from './projects-sha256.mjs';
import {crc32} from '../walk/walk-zip.mjs';
import {checkCoordination} from './trade-coordination.mjs';

const encoder = new TextEncoder();
const SHA = /^[a-f0-9]{64}$/;
const IFC_GUID = /^[0-3][0-9A-Za-z_$]{21}$/;
const GUID_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';
const TRADES = Object.freeze({
  hvac: {label:'HVAC', entity:'IFCDUCTSEGMENT', system:'VENTILATION'},
  water: {label:'Water', entity:'IFCPIPESEGMENT', system:'DOMESTICCOLDWATER'},
  drainage: {label:'Drainage', entity:'IFCPIPESEGMENT', system:'DRAINAGE'},
  power: {label:'Power', entity:'IFCCABLESEGMENT', system:'ELECTRICAL'},
  lighting: {label:'Lighting', entity:'IFCCABLESEGMENT', system:'LIGHTING'},
  gas: {label:'Gas', entity:'IFCPIPESEGMENT', system:'GAS'},
  pool: {label:'Pool', entity:'IFCPIPESEGMENT', system:'WATERSUPPLY'},
  fire: {label:'Fire sprinklers', entity:'IFCPIPESEGMENT', system:'FIREPROTECTION'},
});
const SCOPE = 'Authored coordination study using conservative rectangular segment envelopes and source obstacle bounds. These are design proxies, not original IFC geometry, fittings, verified clearances or installation instructions. Engineering performance and regulatory compliance have not been assessed.';
const fail = message => { throw new Error(message); };
const plain = (value, name, max=2000) => {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value) || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) fail(`Invalid ${name}.`);
  return value;
};
const finite = (value, name, lo=-1e7, hi=1e7) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < lo || value > hi) fail(`Invalid ${name}.`);
  return value;
};
const vec = (value, name) => {
  if (!Array.isArray(value) || value.length !== 3) fail(`Invalid ${name}.`);
  return value.map(n => finite(n,name));
};
const list = (value, name, max) => {
  if (!Array.isArray(value) || value.length > max) fail(`Invalid ${name}.`);
  return value;
};
const unique = (values, name) => { if (new Set(values).size !== values.length) fail(`Repeated ${name}.`); };
const hex = bytes => Array.from(bytes,n=>n.toString(16).padStart(2,'0')).join('');
const sourceToIFC = point => [point[0],-point[2],point[1]];
const lengthOf = route => route.points.slice(1).reduce((sum,p,i)=>sum+Math.hypot(...p.map((n,k)=>n-route.points[i][k])),0);

/** Hash the complete exact JSON snapshot, including rates, review notes and route edits. */
export function coordinationModelSha256(model) {
  const bytes = encoder.encode(JSON.stringify(model));
  if (bytes.length > 4*1024*1024) fail('The coordination model exceeds 4 MiB.');
  return hex(sha256(bytes));
}

function checked(model, report, options={}) {
  if (model?.schema !== 'brainsnn.trade-coordination.v1' || report?.schema !== 'brainsnn.trade-review.v1') fail('Unsupported coordination model or review.');
  if (model.source?.units !== 'm' || model.source.coordinateFrame !== 'right-handed-y-up' || !SHA.test(model.source.sha256)) fail('A metric Y-up source with its exact SHA-256 is required.');
  if (report.sourceSha256 !== model.source.sha256 || report.codeCompliance !== 'not-assessed') fail('Review source or qualification does not match this coordination model.');
  const modelSha256 = coordinationModelSha256(model);
  if (options.modelSha256 !== undefined && options.modelSha256 !== modelSha256) fail('Model snapshot changed after the export hash was computed.');
  plain(model.name,'model name',240); plain(model.source.name,'source name',1000); plain(model.source.kind,'source kind',100);
  plain(String(model.source.revision),'source revision',100); plain(String(model.source.scaleStatus),'scale status',200);
  if (!/^[A-Z]{3}$/.test(model.currency)) fail('Use a three-letter currency code.');
  const bounds = model.bounds;
  vec(bounds?.min,'bounds minimum'); vec(bounds?.max,'bounds maximum');
  if (bounds.max.some((n,i)=>n<=bounds.min[i])) fail('Coordination bounds must have positive extents.');
  const routes = list(model.routes,'routes',256), obstacles = list(model.obstacles,'obstacles',1024);
  unique(routes.map(r=>r.id),'route IDs'); unique(obstacles.map(o=>o.id),'obstacle IDs');
  for (const r of routes) {
    plain(r.id,'route ID',100); plain(r.name,'route name',240);
    if (!r.id || !Object.hasOwn(TRADES,r.trade)) fail('A route needs an ID and supported trade.');
    list(r.points,'route points',64); if (r.points.length<2) fail('A route needs at least two points.');
    r.points.forEach(p=>vec(p,'route point'));
    for (let i=1;i<r.points.length;i++) if (Math.hypot(...r.points[i].map((n,k)=>n-r.points[i-1][k]))<1e-8) fail('Route segments must have nonzero length.');
    finite(r.width,'route width',.000001,1000); finite(r.height,'route height',.000001,1000); finite(r.clearance,'route clearance',0,1000);
    if (typeof r.locked!=='boolean') fail('Invalid route lock.');
    if (r.unitCost!==null) finite(r.unitCost,'unit cost',0,1e9);
  }
  for (const o of obstacles) {
    plain(o.id,'obstacle ID',100); plain(o.name,'obstacle name',240); if (!o.id) fail('An obstacle needs an ID.');
    vec(o.min,'obstacle minimum');vec(o.max,'obstacle maximum');
    if(o.max.some((n,i)=>n<=o.min[i])) fail('Obstacle bounds must have positive extents.');
    if(o.ifcGlobalId!==undefined&&!IFC_GUID.test(o.ifcGlobalId)) fail('Invalid source IFC GlobalId.');
  }
  for (const name of ['jurisdiction','codeEdition','reviewer','notes']) plain(model.review?.[name]??'',`review ${name}`,name==='notes'?12000:500);
  const rows = list(report.routes,'route quantities',256);
  if (rows.length!==routes.length) fail('Route quantities do not match this model.');
  unique(rows.map(r=>r.id),'quantity route IDs');
  const quantityById = new Map(rows.map(r=>[r.id,r]));
  for (const route of routes) {
    const row=quantityById.get(route.id), length=lengthOf(route);
    if (!row || row.trade!==route.trade || row.unitCost!==route.unitCost || !Number.isFinite(row.length) || Math.abs(row.length-length)>.001) fail('Route quantities are stale. Recheck the current model.');
    finite(row.bends,'bend count',0,62); if(!Number.isInteger(row.bends)) fail('Invalid bend count.');
    if(route.unitCost===null ? row.totalCost!==null : !Number.isFinite(row.totalCost)||Math.abs(row.totalCost-length*route.unitCost)>.011) fail('Route pricing is stale. Recheck the current model.');
  }
  // The bounded checker can produce more than 4,096 genuine conflicts. Use its
  // actual output as the report limit, so valid geometry never loses every export.
  const currentReport = checkCoordination(model);
  const issues = list(report.issues,'issues',currentReport.issues.length), checks=list(report.checks,'checks',256);
  unique(issues.map(i=>i.id),'issue IDs');
  for (const issue of issues) {
    plain(issue.id,'issue ID',240);plain(issue.message,'issue message',8000);vec(issue.point,'issue location');
    if (!['hard-clash','clearance','outside-bounds','self-clash'].includes(issue.kind) || issue.status!=='open' || !routes.some(r=>r.id===issue.routeId&&r.trade===issue.trade)) fail('Invalid coordination issue.');
    if (issue.otherType==='route' ? !routes.some(r=>r.id===issue.otherId) : issue.otherType==='obstacle' ? !obstacles.some(o=>o.id===issue.otherId) : issue.otherType!=='boundary') fail('Issue refers to an unknown coordination element.');
  }
  for(const check of checks) {
    plain(check.id,'check ID',240);plain(check.message,'check message',8000);
    if(!['pass','fail','needs-review'].includes(check.status)) fail('Invalid review check status.');
  }
  // A source hash alone cannot detect moved routes, removed issues or invented passes.
  // Recompute against this exact model before publishing any review or exchange file.
  if(JSON.stringify(currentReport)!==JSON.stringify(report)) fail('The coordination review is stale or modified. Recheck the current model.');
  const createdAt=options.createdAt??new Date().toISOString();
  if(typeof createdAt!=='string'||!Number.isFinite(Date.parse(createdAt))) fail('Invalid export date.');
  return {modelSha256,quantityById,createdAt:new Date(createdAt).toISOString()};
}

const xml = value => String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const html = xml;
const number = value => Number(value.toFixed(6)).toString();
const csv = value => {
  let s = String(value??'');
  // Quoting alone does not stop a spreadsheet executing an imported formula.
  if(typeof value==='string'&&/^[\s]*[=+@-]/u.test(s)) s="'"+s;
  return '"'+s.replaceAll('"','""')+'"';
};

export function reportCSV(model, report) {
  const {modelSha256,quantityById}=checked(model,report);
  const fields=['route_id','name','trade','length_m','bends','width_m','height_m','clearance_m','currency','unit_cost_per_m','total_cost','pricing_status','source_sha256','model_sha256','quantity_scope','code_compliance'];
  const rows=model.routes.map(route=>{
    const r=quantityById.get(route.id);
    return [route.id,route.name,route.trade,number(r.length),r.bends,route.width,route.height,route.clearance,model.currency,r.unitCost,r.totalCost,r.unitCost===null?'unpriced':'operator-supplied rate',model.source.sha256,modelSha256,'Authored route centreline; fittings, labour and tax excluded','not-assessed'];
  });
  return [fields,...rows].map(row=>row.map(csv).join(',')).join('\r\n')+'\r\n';
}

export function reportHTML(model, report, options={}) {
  const {modelSha256,quantityById,createdAt}=checked(model,report,options);
  const knownSubtotal=report.routes.reduce((sum,r)=>sum+(r.totalCost??0),0),unpriced=report.routes.filter(r=>r.unitCost===null).length;
  const routes=model.routes.map(route=>{const r=quantityById.get(route.id);return `<tr><th>${html(route.name)}</th><td>${html(TRADES[route.trade].label)}</td><td>${number(r.length)}</td><td>${r.bends}</td><td>${r.unitCost===null?'Unpriced':html(model.currency)+' '+r.unitCost.toFixed(2)}</td><td>${r.totalCost===null?'Unpriced':html(model.currency)+' '+r.totalCost.toFixed(2)}</td></tr>`;}).join('');
  const issues=report.issues.map(i=>`<tr><th>${html(i.kind)}</th><td>${html(i.routeId)} / ${html(i.otherId)}</td><td>${html(i.message)}</td><td>${i.point.map(number).join(', ')}</td><td>Open</td></tr>`).join('');
  const checks=report.checks.map(c=>`<tr><th>${html(c.id)}</th><td>${html(c.status)}</td><td>${html(c.message)}</td></tr>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>${html(model.name)} · Trade coordination review</title>
<style>body{font:15px/1.5 system-ui,sans-serif;color:#172331;max-width:1100px;margin:40px auto;padding:0 24px}h1{font-size:30px;line-height:1.2}h2{margin-top:32px}p,td,dd{overflow-wrap:anywhere}.scope{padding:16px;border:2px solid #9b6b15;background:#fff8e8}table{border-collapse:collapse;width:100%;margin:16px 0;font-size:13px}th,td{text-align:left;vertical-align:top;border:1px solid #cdd5de;padding:8px}thead{background:#edf2f6}dl{display:grid;grid-template-columns:170px 1fr;gap:6px 12px}dt{font-weight:650}dd{margin:0}.muted{color:#465366}.notes{white-space:pre-wrap}@media print{body{margin:0;max-width:none;font-size:11px}h2{break-after:avoid}tr{break-inside:avoid}thead{display:table-header-group}.scope{background:none}}@media(max-width:650px){dl{display:block}dt{margin-top:10px}table{font-size:11px}th,td{padding:5px}}</style></head><body>
<p class="muted">BrainSNN · Preliminary coordination review</p><h1>${html(model.name)}</h1><p class="scope">${html(SCOPE)}</p>
<dl><dt>Exported</dt><dd>${html(createdAt)}</dd><dt>Source</dt><dd>${html(model.source.name)} · ${html(model.source.kind)} · revision ${html(model.source.revision)}</dd><dt>Source SHA-256</dt><dd>${model.source.sha256}</dd><dt>Model SHA-256</dt><dd>${modelSha256}</dd><dt>Scale status</dt><dd>${html(model.source.scaleStatus)}</dd><dt>Coordinates</dt><dd>Metres, right-handed Y-up. IFC and BCF exports use (x, −z, y).</dd><dt>Study bounds</dt><dd>${model.bounds.min.map(number).join(', ')} to ${model.bounds.max.map(number).join(', ')}</dd><dt>Jurisdiction</dt><dd>${html(model.review.jurisdiction||'Not supplied')}</dd><dt>Code edition</dt><dd>${html(model.review.codeEdition||'Not supplied')}</dd><dt>Reviewer</dt><dd>${html(model.review.reviewer||'Not supplied')} (local record; identity not authenticated)</dd><dt>Code compliance</dt><dd>Not assessed</dd></dl>
<h2>Coordination results</h2><p>${report.issues.length} open issue${report.issues.length===1?'':'s'} in the represented envelopes. An absence of detected conflicts does not establish buildability, maintenance access or clearance in unmodelled space.</p>
<table><thead><tr><th>Kind</th><th>Elements</th><th>Finding</th><th>Location (m)</th><th>Status</th></tr></thead><tbody>${issues||'<tr><td colspan="5">No conflicts detected within the represented geometry.</td></tr>'}</tbody></table>
<h2>Checks and review requirements</h2><table><thead><tr><th>Check</th><th>Result</th><th>Detail</th></tr></thead><tbody>${checks||'<tr><td colspan="3">No additional requirements evaluated.</td></tr>'}</tbody></table>
<h2>Route quantities and entered rates</h2><p>Lengths describe authored centreline paths. Rectangular envelopes can overlap at bends. Fittings, equipment, installation labour, tax and system sizing are excluded. Rates are entered by the operator and have not been verified against a quote.</p><table><thead><tr><th>Route</th><th>Trade</th><th>Length (m)</th><th>Bends</th><th>Rate / m</th><th>Extended cost</th></tr></thead><tbody>${routes||'<tr><td colspan="6">No routes.</td></tr>'}</tbody></table><p><strong>Known priced subtotal: ${html(model.currency)} ${knownSubtotal.toFixed(2)}.</strong> ${unpriced} route${unpriced===1?'':'s'} unpriced${unpriced?'; this is a partial subtotal':''}.</p>
<h2>Review notes</h2><p class="notes">${html(model.review.notes||'No notes recorded.')}</p><p class="muted">Use your browser’s Print command to save this report as PDF. Retain the coordination JSON and matching model hash with the exported IFC and BCF.</p></body></html>`;
}

function uuid(seed) {
  const bytes=sha256(encoder.encode('brainsnn-trade-coordination.v1:'+seed)).slice(0,16);
  // RFC 9562 UUIDv8: deterministic application-defined hash payload.
  bytes[6]=(bytes[6]&15)|128;bytes[8]=(bytes[8]&63)|128;
  const s=hex(bytes);return `${s.slice(0,8)}-${s.slice(8,12)}-${s.slice(12,16)}-${s.slice(16,20)}-${s.slice(20)}`;
}
function ifcGuid(seed) {
  let n=BigInt('0x'+uuid(seed).replaceAll('-','')),out='';
  for(let i=0;i<22;i++){out=GUID_CHARS[Number(n&63n)]+out;n>>=6n;}
  return out;
}
const basis = model => model.source.sha256+':';
const segmentGuid = (model,route,index) => ifcGuid(basis(model)+'route:'+route.id+':segment:'+index);
const obstacleGuid = (model,obstacle) => ifcGuid(basis(model)+'obstacle:'+obstacle.id);
const stepNumber = value => {
  const s=finite(value,'IFC number',-1e15,1e15).toString().toUpperCase(),[m,e]=s.split('E');
  return (m.includes('.')?m:m+'.')+(e===undefined?'':'E'+e);
};
const stepString = value => "'"+[...String(value)].map(ch=>{
  const cp=ch.codePointAt(0);
  if(ch==="'")return "''";if(ch==='\\')return '\\\\';
  return cp>=32&&cp<127?ch:cp<=0xffff?'\\X2\\'+cp.toString(16).padStart(4,'0').toUpperCase()+'\\X0\\':'\\X4\\'+cp.toString(16).padStart(8,'0').toUpperCase()+'\\X0\\';
}).join('')+"'";

/** IFC4 study model: conservative boxes for each route segment and each source obstacle. */
export function coordinationIFC(model, report, options={}) {
  const {modelSha256,createdAt}=checked(model,report,options),rows=[],base=basis(model),elements=[],groups=new Map();
  const add=s=>{rows.push(s);return '#'+rows.length;};
  const point=p=>add('IFCCARTESIANPOINT(('+p.map(stepNumber).join(',')+'))');
  const origin=point([0,0,0]),z=add('IFCDIRECTION((0.,0.,1.))'),x=add('IFCDIRECTION((1.,0.,0.))');
  const world=add(`IFCAXIS2PLACEMENT3D(${origin},${z},${x})`),origin2=add(`IFCAXIS2PLACEMENT2D(${point([0,0])},$)`);
  const context=add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-06,${world},$)`);
  const body=add(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,${context},$,.MODEL_VIEW.,$)`);
  const unit=add('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)'),units=add(`IFCUNITASSIGNMENT((${unit}))`);
  const project=add(`IFCPROJECT('${ifcGuid(base+'project')}',$,${stepString(model.name)},${stepString(SCOPE)},$,$,$,(${context}),${units})`);
  const placement=add(`IFCLOCALPLACEMENT($,${world})`);
  const site=add(`IFCSITE('${ifcGuid(base+'site')}',$,'Coordination site',$,$,${placement},$,$,.ELEMENT.,$,$,$,$,$)`);
  const building=add(`IFCBUILDING('${ifcGuid(base+'building')}',$,'Coordination building',$,$,${placement},$,$,.ELEMENT.,$,$,$)`);
  const storey=add(`IFCBUILDINGSTOREY('${ifcGuid(base+'storey')}',$,'Coordination study',$,$,${placement},$,$,.ELEMENT.,0.)`);
  [[project,site],[site,building],[building,storey]].forEach(([a,b],i)=>add(`IFCRELAGGREGATES('${ifcGuid(base+'aggregate:'+i)}',$,$,$,${a},(${b}))`));
  function props(element,key,values) {
    const records=Object.entries(values).filter(([,v])=>v!==null&&v!==undefined).map(([k,v])=>{
      const literal=typeof v==='boolean'?`IFCBOOLEAN(.${v?'T':'F'}.)`:typeof v==='number'?`IFCREAL(${stepNumber(v)})`:`IFCTEXT(${stepString(v)})`;
      return add(`IFCPROPERTYSINGLEVALUE(${stepString(k)},$,${literal},$)`);
    });
    const pset=add(`IFCPROPERTYSET('${ifcGuid(base+key+':properties')}',$,'Pset_BrainSNN_TradeCoordination',$,(${records.join(',')}))`);
    add(`IFCRELDEFINESBYPROPERTIES('${ifcGuid(base+key+':property-relation')}',$,$,$,(${element}),${pset})`);
  }
  const common={SourceSha256:model.source.sha256,ModelSha256:modelSha256,SourceKind:model.source.kind,SourceRevision:String(model.source.revision),ScaleStatus:model.source.scaleStatus,Units:'m',GeometryScope:'conservative-authored-envelope',MetricVerified:false,EngineeringDesignVerified:false,CodeCompliance:'not-assessed'};
  props(project,'project',{...common,Scope:SCOPE,SourceCoordinates:'right-handed-y-up',ExportCoordinates:'right-handed-z-up; (x,y,z) -> (x,-z,y)',StudyBoundsMin:JSON.stringify(model.bounds.min),StudyBoundsMax:JSON.stringify(model.bounds.max),Jurisdiction:model.review.jurisdiction,CodeEdition:model.review.codeEdition,Reviewer:model.review.reviewer,OpenIssues:report.issues.length});
  function box(lo,hi) {
    const min=[lo[0],-hi[2],lo[1]],max=[hi[0],-lo[2],hi[1]],size=max.map((v,i)=>v-min[i]);
    const loc=point([(min[0]+max[0])/2,(min[1]+max[1])/2,min[2]]);
    const local=add(`IFCLOCALPLACEMENT(${placement},${add(`IFCAXIS2PLACEMENT3D(${loc},${z},${x})`)})`);
    const profile=add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${origin2},${stepNumber(size[0])},${stepNumber(size[1])})`);
    const solid=add(`IFCEXTRUDEDAREASOLID(${profile},${world},${z},${stepNumber(size[2])})`);
    const shape=add(`IFCSHAPEREPRESENTATION(${body},'Body','SweptSolid',(${solid}))`);
    return {local,shape:add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${shape}))`)};
  }
  for(const obstacle of model.obstacles) {
    const b=box(obstacle.min,obstacle.max),key='obstacle:'+obstacle.id;
    const e=add(`IFCBUILDINGELEMENTPROXY('${obstacleGuid(model,obstacle)}',$,${stepString(obstacle.name)},'Source axis-aligned bounds; not original IFC geometry.','Coordination obstacle',${b.local},${b.shape},${stepString(obstacle.id)},.NOTDEFINED.)`);
    elements.push(e);props(e,key,{...common,CoordinationId:obstacle.id,GeometryScope:'source-obstacle-axis-aligned-bounds',SourceIfcGlobalId:obstacle.ifcGlobalId});
  }
  for(const route of model.routes) {
    const trade=TRADES[route.trade];
    for(let i=0;i<route.points.length-1;i++) {
      const a=route.points[i],b=route.points[i+1],r=[route.width/2,route.height/2,route.width/2];
      const shape=box(a.map((n,k)=>Math.min(n,b[k])-r[k]),a.map((n,k)=>Math.max(n,b[k])+r[k]));
      const key='route:'+route.id+':segment:'+i;
      const e=add(`${trade.entity}('${segmentGuid(model,route,i)}',$,${stepString((route.name+' / '+(i+1)).slice(0,255))},'Conservative segment envelope; fittings and system performance not modelled.','Authored coordination envelope',${shape.local},${shape.shape},${stepString(route.id+':'+i)},.NOTDEFINED.)`);
      elements.push(e);if(!groups.has(route.trade))groups.set(route.trade,[]);groups.get(route.trade).push(e);
      props(e,key,{...common,CoordinationId:route.id,SegmentIndex:i,Trade:route.trade,StartSourceYUp:JSON.stringify(a),EndSourceYUp:JSON.stringify(b),CentrelineLengthMetres:Math.hypot(...b.map((n,k)=>n-a[k])),WidthMetres:route.width,HeightMetres:route.height,RequestedClearanceMetres:route.clearance,ClearanceIncludedInBody:false,Locked:route.locked,UnitCostPerMetre:route.unitCost,Currency:model.currency});
    }
  }
  if(elements.length)add(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${ifcGuid(base+'containment')}',$,$,$,(${elements.join(',')}),${storey})`);
  for(const [trade,members] of groups) {
    const info=TRADES[trade],system=add(`IFCDISTRIBUTIONSYSTEM('${ifcGuid(base+'system:'+trade)}',$,${stepString(info.label+' coordination')},'Authored study; network connectivity and sizing are not verified.','Authored coordination',$,.${info.system}.)`);
    add(`IFCRELASSIGNSTOGROUP('${ifcGuid(base+'system-members:'+trade)}',$,$,$,(${members.join(',')}),$,${system})`);
  }
  const output=`ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('Authored envelope coordination study; no MVD conformance asserted'),'2;1');\nFILE_NAME('trade-coordination.ifc',${stepString(createdAt)},('BrainSNN'),('BrainSNN'),'BrainSNN trade coordination','BrainSNN','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${rows.map((row,i)=>'#'+(i+1)+'='+row+';').join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
  if(encoder.encode(output).length>32*1024*1024)fail('The IFC export exceeds 32 MiB. Reduce the coordination study.');
  return output;
}

/** BCF needs explicit topic directory entries; the general walk ZIP writer forbids them. */
function bcfZip(entries, createdAt) {
  if(entries.length>20000)fail('Too many BCF entries.');
  const parts=[],directory=[],names=new Set(),d=new Date(createdAt),year=Math.min(2107,Math.max(1980,d.getUTCFullYear()));
  const time=d.getUTCHours()<<11|d.getUTCMinutes()<<5|Math.floor(d.getUTCSeconds()/2),date=(year-1980)<<9|(d.getUTCMonth()+1)<<5|d.getUTCDate();
  let offset=0;
  for(const entry of entries) {
    if(!/^(?:bcf\.version|[a-f0-9-]{36}\/(?:markup\.bcf|viewpoint\.bcfv)?)$/.test(entry.name)||names.has(entry.name))fail('Invalid BCF archive entry.');
    names.add(entry.name);const name=encoder.encode(entry.name),data=encoder.encode(entry.data),crc=crc32(data),folder=entry.name.endsWith('/');
    const local=new DataView(new ArrayBuffer(30)),central=new DataView(new ArrayBuffer(46));
    local.setUint32(0,0x04034b50,true);local.setUint16(4,20,true);local.setUint16(6,0x800,true);local.setUint16(10,time,true);local.setUint16(12,date,true);
    local.setUint32(14,crc,true);local.setUint32(18,data.length,true);local.setUint32(22,data.length,true);local.setUint16(26,name.length,true);
    central.setUint32(0,0x02014b50,true);central.setUint16(4,20,true);central.setUint16(6,20,true);central.setUint16(8,0x800,true);central.setUint16(12,time,true);central.setUint16(14,date,true);
    central.setUint32(16,crc,true);central.setUint32(20,data.length,true);central.setUint32(24,data.length,true);central.setUint16(28,name.length,true);central.setUint32(38,folder?0x10:0,true);central.setUint32(42,offset,true);
    parts.push(new Uint8Array(local.buffer),name,data);directory.push(new Uint8Array(central.buffer),name);offset+=30+name.length+data.length;
    if(offset>32*1024*1024)fail('The BCF export exceeds 32 MiB.');
  }
  const centralSize=directory.reduce((sum,p)=>sum+p.length,0),end=new DataView(new ArrayBuffer(22));
  end.setUint32(0,0x06054b50,true);end.setUint16(8,entries.length,true);end.setUint16(10,entries.length,true);end.setUint32(12,centralSize,true);end.setUint32(16,offset,true);
  const out=new Uint8Array(offset+centralSize+22);let at=0;
  for(const p of [...parts,...directory,new Uint8Array(end.buffer)]){out.set(p,at);at+=p.length;}
  return out;
}
const xmlPoint=(name,p)=>`<${name}><X>${p[0]}</X><Y>${p[1]}</Y><Z>${p[2]}</Z></${name}>`;

/** BCF2.1 issues refer to the matching coordinated IFC, not to replaced source solids. */
export function coordinationBCF(model, report, options={}) {
  const {modelSha256,createdAt}=checked(model,report,options),entries=[{name:'bcf.version',data:'<?xml version="1.0" encoding="UTF-8"?><Version VersionId="2.1"/>'}];
  const projectGuid=ifcGuid(basis(model)+'project'),author=model.review.reviewer||'BrainSNN local coordination review';
  const routes=new Map(model.routes.map(r=>[r.id,r])),obstacles=new Map(model.obstacles.map(o=>[o.id,o]));
  for(const issue of report.issues) {
    const topic=uuid(basis(model)+'issue:'+issue.id),view=uuid(basis(model)+'issue-view:'+issue.id+':'+modelSha256);
    const route=routes.get(issue.routeId),other=routes.get(issue.otherId),selection=[];
    const include=r=>r.points.slice(1).forEach((_,i)=>selection.push(segmentGuid(model,r,i)));
    include(route);if(issue.otherType==='route'&&other)include(other);
    if(issue.otherType==='obstacle')selection.push(obstacleGuid(model,obstacles.get(issue.otherId)));
    const ids=[...new Set(selection)];
    const description=`${issue.message}\n${SCOPE}\nSource SHA-256: ${model.source.sha256}\nModel SHA-256: ${modelSha256}\nSource revision: ${model.source.revision}\nRoute: ${issue.routeId}; other: ${issue.otherId}.\nIssue location (Y-up metres): ${JSON.stringify(issue.point)}.\nViewpoint matches trade-coordination.ifc in Z-up metres. Code compliance: not assessed.`;
    const markup=`<?xml version="1.0" encoding="UTF-8"?><Markup><Header><File IfcProject="${projectGuid}" isExternal="true"><Filename>trade-coordination.ifc</Filename><Date>${createdAt}</Date></File></Header><Topic Guid="${topic}" TopicType="Clash" TopicStatus="Open"><Title>${xml(issue.kind+': '+route.name)}</Title><Priority>${issue.kind==='clearance'?'Normal':'High'}</Priority><Labels>${xml(route.trade)}</Labels><CreationDate>${createdAt}</CreationDate><CreationAuthor>${xml(author)}</CreationAuthor><Description>${xml(description)}</Description></Topic><Viewpoints Guid="${view}"><Viewpoint>viewpoint.bcfv</Viewpoint><Index>0</Index></Viewpoints></Markup>`;
    const target=sourceToIFC(issue.point),camera=target.map((v,i)=>v+[5,-5,5][i]),norm=Math.sqrt(3),direction=[-1/norm,1/norm,-1/norm],up=[-1/Math.sqrt(6),1/Math.sqrt(6),2/Math.sqrt(6)];
    const components=ids.map(id=>`<Component IfcGuid="${id}"><OriginatingSystem>BrainSNN</OriginatingSystem></Component>`).join('');
    const viewpoint=`<?xml version="1.0" encoding="UTF-8"?><VisualizationInfo Guid="${view}"><Components><Selection>${components}</Selection><Visibility DefaultVisibility="true"/></Components><OrthogonalCamera>${xmlPoint('CameraViewPoint',camera)}${xmlPoint('CameraDirection',direction)}${xmlPoint('CameraUpVector',up)}<ViewToWorldScale>8</ViewToWorldScale></OrthogonalCamera></VisualizationInfo>`;
    entries.push({name:topic+'/',data:''},{name:topic+'/markup.bcf',data:markup},{name:topic+'/viewpoint.bcfv',data:viewpoint});
  }
  return bcfZip(entries,createdAt);
}
