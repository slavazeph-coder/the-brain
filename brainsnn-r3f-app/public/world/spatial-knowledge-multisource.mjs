/** BrainSNN Spatial Intelligence: local, source-scoped, read-only graph and typed query contract.
 * A hash binds bytes, not truth. No arbitrary Cypher, network access, model calls or map mutation.
 * Coordinates from different sources are never implicitly aligned or identities joined.
 */
export const GRAPH='brainsnn.spatial-graph.v1';
export const QUERY='brainsnn.spatial-query.v1';
export const RECEIPT='brainsnn.spatial-answer.v1';
export const MAX_BYTES=16*1024*1024;
const MAX_RECORDS=10000, MAX_SOURCES=8, MAX_VERTICES=500000, MAX_ROWS=100;
const encoder=new TextEncoder(), decoder=new TextDecoder('utf-8',{fatal:true});
const own=(o,k)=>Object.hasOwn(o,k);
const fail=m=>{throw Error(m);};
const need=(ok,m)=>{if(!ok)fail(m);};
const object=o=>o!==null&&typeof o==='object'&&!Array.isArray(o);
const finite=(v,min,max)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
const label=(v,n=240)=>typeof v==='string'&&v.trim().length>0&&v.length<=n&&!/[\u0000-\u001f\u007f]/u.test(v);
const key=v=>{need(label(v,200),'Invalid source record ID.');return v;};
const sorted=(a,b)=>a<b?-1:a>b?1:0;
const bytes=v=>{need(v instanceof Uint8Array&&v.byteLength>0&&v.byteLength<=MAX_BYTES,'Source must be 1 byte–16 MiB of UTF-8.');return v;};
export async function sha256(v){
  const data=typeof v==='string'?encoder.encode(v):v;
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),n=>n.toString(16).padStart(2,'0')).join('');
}
export function canonical(v,depth=0){
  need(depth<=64,'JSON nesting exceeds limit.');
  if(v===null||typeof v==='boolean'||typeof v==='string')return JSON.stringify(v);
  if(typeof v==='number'){need(Number.isFinite(v),'Non-finite JSON.');return JSON.stringify(v);}
  if(Array.isArray(v))return '['+v.map(x=>canonical(x,depth+1)).join(',')+']';
  need(object(v),'Expected plain JSON.');
  return '{'+Object.keys(v).sort(sorted).map(k=>JSON.stringify(k)+':'+canonical(v[k],depth+1)).join(',')+'}';
}
const hashObject=v=>sha256(canonical(v));
const json=v=>JSON.parse(decoder.decode(bytes(v)));
const exact=(o,required,optional=[])=>{
  need(object(o)&&required.every(k=>own(o,k))&&Object.keys(o).every(k=>required.includes(k)||optional.includes(k)),'Unexpected or missing query fields.');
  return o;
};
const FIELDS=Object.freeze({
  heightM:'number',heightMethod:'string',heightVintageYear:'number',buildingFunction:'string',roofType:'string',yearBuilt:'number',accessibleEntrance:'boolean',
  envelopeWidthM:'number',envelopeDepthM:'number',envelopeHeightM:'number',xM:'number',zM:'number',mapKind:'string',
  scaleReviewed:'boolean',mapReviewed:'boolean'
});
const KINDS=Object.freeze({
  'toronto-massing':['massing-form'],
  'world-map':['room','map-object'],
  'citygml-metadata':['building','building-part']
});
const KIND_FIELDS=Object.freeze({
  'massing-form':['heightM','heightMethod','heightVintageYear','buildingFunction','roofType','yearBuilt','accessibleEntrance'],
  'room':['envelopeWidthM','envelopeDepthM','scaleReviewed','mapReviewed'],
  'map-object':['envelopeWidthM','envelopeDepthM','envelopeHeightM','xM','zM','mapKind','accessibleEntrance'],
  'building':['heightM','buildingFunction','roofType','yearBuilt','accessibleEntrance'],
  'building-part':['heightM','buildingFunction','roofType','yearBuilt','accessibleEntrance']
});
const LIMITATIONS={
  'toronto-massing':['Municipal massing forms, not a deduplicated count of buildings.','2025 release is not a common observation date; heights are reference values, not current as-built measurements.','Bounding-box intersection is an envelope screen, not polygon intersection or legal survey.','Roof suitability, structural capacity, accessible entrances and robot clearance are not established.'],
  'world-map':['Map envelopes and review flags are declared by the source; they do not establish physical measurements or accessibility.','Unknown and no-go objects are retained, not treated as empty space.','Local X/Z coordinates are not geographically registered.'],
  'citygml-metadata':['Narrow CityGML 2.0/3.0 building metadata import only; no geometry, CRS transformation, XLink resolution or lossless round-trip.','Source codes are not decoded into building use or roof classifications.','Declared attributes are not verified physical observations.']
};
function fact(value,basis,locator,unit=null,codeSpace=null){
  return {value,status:value===null?'unknown':'provided',basis,locator,unit,codeSpace};
}
function unknown(locator,reason='not-provided'){return fact(null,reason,locator);}
function scalar(v,check,basis,locator,unit=null){return v===undefined||v===null?unknown(locator):check(v)?fact(v,basis,locator,unit):unknown(locator,'invalid-or-unsupported');}
function complete(kind,fields){
  return Object.fromEntries(KIND_FIELDS[kind].map(k=>[k,fields[k]??unknown(k)]));
}
function record(scope,kind,id,name,fields,bbox=null){
  return {id:scope+'/'+kind+'/'+encodeURIComponent(key(id)),scope,kind,sourceRecordId:id,name:label(name)?name:id,facts:complete(kind,fields),bbox};
}
function source(scope,format,hash,metaHash,details){
  return {id:scope,format,sourceSha256:hash,provenanceSha256:metaHash,...details,limitations:LIMITATIONS[format]};
}
function edge(from,to,kind){return {from,to,kind};}
function bboxGeometry(geometry,budget){
  need(object(geometry)&&['Polygon','MultiPolygon'].includes(geometry.type),'Only Polygon/MultiPolygon municipal footprints supported.');
  const polys=geometry.type==='Polygon'?[geometry.coordinates]:geometry.coordinates;
  need(Array.isArray(polys)&&polys.length>0,'Empty footprint.');
  let box=[180,90,-180,-90];
  for(const rings of polys){
    need(Array.isArray(rings)&&rings.length>0,'Empty polygon.');
    for(const ring of rings){
      need(Array.isArray(ring)&&ring.length>=4,'Invalid polygon ring.');
      for(const p of ring){
        need(++budget.count<=MAX_VERTICES,'Coordinate budget exceeded.');
        need(Array.isArray(p)&&p.length>=2&&p.length<=3&&finite(p[0],-180,180)&&finite(p[1],-90,90)&&(p.length===2||finite(p[2],-10000,10000)),'Invalid geographic coordinate.');
        box=[Math.min(box[0],p[0]),Math.min(box[1],p[1]),Math.max(box[2],p[0]),Math.max(box[3],p[1])];
      }
      need(ring[0][0]===ring.at(-1)[0]&&ring[0][1]===ring.at(-1)[1],'Unclosed footprint ring.');
    }
  }
  need(box[2]-box[0]<=180,'Antimeridian footprint not supported.');
  return box;
}
async function municipal(raw,metadata){
  const doc=json(raw),meta=json(metadata),hash=await sha256(raw),mh=await sha256(metadata);
  need(doc?.type==='FeatureCollection'&&Array.isArray(doc.features)&&doc.features.length>0&&doc.features.length<=MAX_RECORDS,'Bounded municipal FeatureCollection required.');
  need(meta?.schema==='brainsnn.municipal-block-reference.v1'&&Array.isArray(meta.layers),'Expected municipal provenance document.');
  const layer=meta.layers.find(x=>x.kind==='municipal reference massing polygons');
  need(layer?.delivered_crs==='EPSG:4326'&&layer.count===doc.features.length&&layer.height_field==='AVG_HEIGHT'&&layer.height_unit==='metres above source surface','Municipal source metadata does not match the adapter.');
  need(layer.source_dataset==='https://open.toronto.ca/dataset/3d-massing/'&&meta.licence?.name==='Open Government Licence – Toronto','Expected Toronto massing source and licence.');
  const scope='toronto-massing:'+hash+':'+mh;
  const src=source(scope,'toronto-massing',hash,mh,{label:'Toronto 2025 massing reference',sourceUrl:layer.source_dataset,licence:meta.licence.name,attribution:meta.licence.attribution,coordinateFrame:'EPSG:4326 longitude/latitude',sourceRelease:'2025',trust:'declared municipal reference; not current as-built'});
  const budget={count:0},nodes=[],edges=[],seen=new Set();
  for(const f of doc.features){
    need(f?.type==='Feature'&&object(f.properties),'Invalid municipal feature.');
    const id=key(f.id),p=f.properties;
    need(!seen.has(id),'Duplicate municipal record ID.');seen.add(id);
    need(p.source_release==='2025'&&p.as_built_verified===false,'Unexpected release or as-built claim.');
    const method=['Lidar-Derived','Site Plan'].includes(p.HEIGHT_SRC)?p.HEIGHT_SRC:null;
    const basis=method==='Lidar-Derived'?'municipal-lidar-derived':method==='Site Plan'?'municipal-site-plan':'municipal-reference-method-unknown';
    const n=record(scope,'massing-form',id,id,{
      heightM:scalar(p.AVG_HEIGHT,v=>finite(v,.001,1000),basis,'properties.AVG_HEIGHT','m'),
      heightMethod:method?fact(method,'municipal-reference','properties.HEIGHT_SRC'):unknown('properties.HEIGHT_SRC','invalid-or-unsupported'),
      heightVintageYear:scalar(p.height_data_vintage_year,v=>Number.isInteger(v)&&v>=1800&&v<=2100,'municipal-reference','properties.height_data_vintage_year','year')
    },bboxGeometry(f.geometry,budget));
    nodes.push(n);edges.push(edge(scope,n.id,'SOURCE_CONTAINS'));
  }
  return {src,nodes,edges};
}
async function world(raw){
  const w=json(raw),hash=await sha256(raw);
  need(w?.schema==='brainsnn.world.v1'&&['authored','observed','generated'].includes(w.provenance)&&finite(w.width,1,80)&&finite(w.depth,1,80)&&Array.isArray(w.objects)&&w.objects.length<=128,'Expected bounded BrainSNN World v1 map.');
  const scope='world-map:'+hash,basis='declared-'+w.provenance+'-map';
  const src=source(scope,'world-map',hash,null,{label:label(w.name)?w.name:'Local world map',sourceUrl:null,licence:null,attribution:null,coordinateFrame:'local X/Z metres; no geographic registration',sourceRelease:null,trust:basis});
  const room=record(scope,'room','room',src.label,{
    envelopeWidthM:fact(w.width,basis,'width','m'),envelopeDepthM:fact(w.depth,basis,'depth','m'),
    scaleReviewed:fact(w.scaleReviewed===true&&w.provenance!=='generated',basis,'scaleReviewed'),
    mapReviewed:fact(w.mapReviewed===true&&w.provenance!=='generated',basis,'mapReviewed')
  });
  const nodes=[room],edges=[edge(scope,room.id,'SOURCE_CONTAINS')],seen=new Set();
  for(const o of w.objects){
    need(object(o),'Invalid map object.');
    const id=key(o.id),kind=o.kind??'obstacle';
    need(!seen.has(id)&&['obstacle','unknown','no-go'].includes(kind),'Duplicate ID or unsupported map object kind.');seen.add(id);
    need(finite(o.w,.02,w.width)&&finite(o.d,.02,w.depth)&&finite(o.x,0,w.width-o.w+1e-8)&&finite(o.z,0,w.depth-o.d+1e-8),'Invalid map envelope.');
    const n=record(scope,'map-object',id,o.name,{
      mapKind:fact(kind,basis,'objects[].kind'),
      envelopeWidthM:fact(o.w,basis,'objects[].w','m'),envelopeDepthM:fact(o.d,basis,'objects[].d','m'),
      envelopeHeightM:scalar(o.h,v=>finite(v,0,20),basis,'objects[].h','m'),
      xM:fact(o.x,basis,'objects[].x','m'),zM:fact(o.z,basis,'objects[].z','m')
    });
    nodes.push(n);edges.push(edge(room.id,n.id,'ROOM_CONTAINS'));
  }
  return {src,nodes,edges};
}
const NS={
  '2.0':{core:'http://www.opengis.net/citygml/2.0',bldg:'http://www.opengis.net/citygml/building/2.0',gml:'http://www.opengis.net/gml'},
  '3.0':{core:'http://www.opengis.net/citygml/3.0',bldg:'http://www.opengis.net/citygml/building/3.0',con:'http://www.opengis.net/citygml/construction/3.0',gml:'http://www.opengis.net/gml/3.2'}
};
function directField(el,local,namespaces,convert){
  const list=Array.from(el.children).filter(x=>x.localName===local&&namespaces.includes(x.namespaceURI));
  if(!list.length)return unknown(local);
  if(list.length!==1||list[0].children.length)return unknown(local,'ambiguous-or-complex');
  return convert(list[0]);
}
async function citygml(raw){
  const xml=decoder.decode(bytes(raw));
  need(!/<!\s*(?:DOCTYPE|ENTITY)/iu.test(xml),'DTD/entity declarations are forbidden.');
  need(typeof DOMParser==='function','CityGML metadata import requires the browser XML parser.');
  const doc=new DOMParser().parseFromString(xml,'application/xml'),root=doc.documentElement;
  need(root&&!doc.getElementsByTagNameNS('*','parsererror').length,'Invalid XML.');
  const version=Object.keys(NS).find(v=>root.localName==='CityModel'&&root.namespaceURI===NS[v].core);
  need(version,'Expected CityGML 2.0 or 3.0 CityModel.');
  const ns=NS[version],hash=await sha256(raw),scope='citygml-metadata:'+hash;
  const src=source(scope,'citygml-metadata',hash,null,{label:'Imported CityGML '+version+' metadata',sourceUrl:null,licence:null,attribution:null,coordinateFrame:'not imported',sourceRelease:version,trust:'user-supplied XML; licence and physical validity unverified'});
  const all=doc.getElementsByTagName('*');
  need(all.length<=250000,'XML element budget exceeded.');
  const els=Array.from(all).filter(e=>e.namespaceURI===ns.bldg&&['Building','BuildingPart'].includes(e.localName));
  need(els.length>0&&els.length<=MAX_RECORDS,'No supported buildings or record budget exceeded.');
  const ids=new Map(),seen=new Set(),nodes=[],edges=[];
  for(const el of els){
    const id=key(el.getAttributeNS(ns.gml,'id'));
    need(!seen.has(id),'Duplicate CityGML building ID.');seen.add(id);ids.set(el,id);
    const namespaces=[ns.bldg,...(ns.con?[ns.con]:[])];
    const code=name=>directField(el,name,namespaces,e=>{
      const v=e.textContent.trim(),cs=e.getAttribute('codeSpace')||null;
      return label(v)&&(!cs||label(cs,500))?fact(v,'citygml-declared-code',name,null,cs):unknown(name,'invalid-or-unsupported');
    });
    const height=directField(el,'measuredHeight',namespaces,e=>{
      const s=e.textContent.trim(),v=Number(s),u=e.getAttribute('uom');
      return /^\d+(?:\.\d+)?$/u.test(s)&&finite(v,0,1000)&&['m','urn:ogc:def:uom:EPSG::9001'].includes(u)?fact(v,'citygml-declared','measuredHeight','m'):unknown('measuredHeight','unsupported-value-or-unit');
    });
    const year=directField(el,'yearOfConstruction',namespaces,e=>{
      const s=e.textContent.trim(),v=Number(s);
      return /^\d{4}$/u.test(s)&&Number.isInteger(v)&&v>=1000&&v<=2100?fact(v,'citygml-declared','yearOfConstruction','year'):unknown('yearOfConstruction','invalid-or-unsupported');
    });
    const n=record(scope,el.localName==='Building'?'building':'building-part',id,id,{heightM:height,buildingFunction:code('function'),roofType:code('roofType'),yearBuilt:year});
    nodes.push(n);
  }
  for(const el of els){
    let parent=el.parentElement,depth=0;
    while(parent&&!ids.has(parent)){need(++depth<=128,'XML nesting exceeds limit.');parent=parent.parentElement;}
    const nodeId=e=>scope+'/'+(e.localName==='Building'?'building':'building-part')+'/'+encodeURIComponent(ids.get(e));
    const child=nodeId(el);
    edges.push(parent?edge(nodeId(parent),child,'BUILDING_CONTAINS'):edge(scope,child,'SOURCE_CONTAINS'));
  }
  return {src,nodes,edges};
}
export async function buildGraph(inputs){
  need(Array.isArray(inputs)&&inputs.length>0&&inputs.length<=MAX_SOURCES,'Use one to eight explicit sources.');
  let declaredBytes=0;
  const snapshots=inputs.map(input=>{
    need(object(input)&&own(KINDS,input.format),'Unsupported source format.');
    const raw=bytes(input.bytes),provenance=input.format==='toronto-massing'?bytes(input.provenanceBytes):null;
    declaredBytes+=raw.byteLength+(provenance?.byteLength??0);
    need(declaredBytes<=MAX_BYTES,'Combined graph budget exceeded.');
    return {format:input.format,bytes:Uint8Array.from(raw),...(provenance?{provenanceBytes:Uint8Array.from(provenance)}:{})};
  });
  const graph={schema:GRAPH,sources:[],nodes:[],edges:[]};
  let total=0;
  for(const input of snapshots){
    need(object(input)&&own(KINDS,input.format),'Unsupported source format.');
    const raw=bytes(input.bytes);total+=raw.length;
    let result;
    if(input.format==='toronto-massing'){const m=bytes(input.provenanceBytes);total+=m.length;result=await municipal(raw,m);}
    else if(input.format==='world-map')result=await world(raw);
    else result=await citygml(raw);
    need(total<=MAX_BYTES&&graph.nodes.length+result.nodes.length<=MAX_RECORDS,'Combined graph budget exceeded.');
    need(!graph.sources.some(s=>s.id===result.src.id),'Duplicate source snapshot.');
    graph.sources.push(result.src);graph.nodes.push(...result.nodes);graph.edges.push(...result.edges);
  }
  graph.sources.sort((a,b)=>sorted(a.id,b.id));graph.nodes.sort((a,b)=>sorted(a.id,b.id));
  graph.edges.sort((a,b)=>sorted(a.from,b.from)||sorted(a.to,b.to)||sorted(a.kind,b.kind));
  return graph;
}
export function querySchema(){
  return {schema:QUERY,operations:['inventory','filter','coverage','describe','related','bbox'],kindsByFormat:KINDS,fieldsByKind:KIND_FIELDS,fieldTypes:FIELDS,maxRows:MAX_ROWS,readOnly:true,arbitraryCode:false};
}
function validate(graph,q){
  exact(q,['schema','scope','operation'],['kind','field','comparison','value','limit','nodeId','bounds']);
  need(q.schema===QUERY&&typeof q.scope==='string'&&typeof q.operation==='string','Unsupported query schema.');
  const src=graph.sources.find(s=>s.id===q.scope);
  need(src,'Select an exact source scope.');
  const op=q.operation;
  const fields={
    inventory:[],filter:['kind','field','comparison','value'],coverage:['kind','field'],
    describe:['nodeId'],related:['nodeId'],bbox:['kind','bounds']
  };
  need(own(fields,op),'Unsupported operation. No arbitrary queries.');
  exact(q,['schema','scope','operation',...fields[op]],['limit']);
  if(own(q,'limit'))need(Number.isInteger(q.limit)&&q.limit>=1&&q.limit<=MAX_ROWS,'Limit must be 1–100.');
  if(own(q,'kind'))need(KINDS[src.format].includes(q.kind),'Kind is not available in this source.');
  if(own(q,'field'))need(KIND_FIELDS[q.kind].includes(q.field),'Field is not available for this record kind.');
  if(op==='filter'){
    const type=FIELDS[q.field];
    need((type==='number'&&finite(q.value,-1e12,1e12))||(type==='string'&&label(q.value))||(type==='boolean'&&typeof q.value==='boolean'),'Invalid comparison value.');
    need((type==='number'?['eq','gt','gte','lt','lte']:['eq']).includes(q.comparison),'Unsupported comparison.');
  }
  if(op==='bbox'){
    const b=q.bounds;
    need(src.format==='toronto-massing'&&Array.isArray(b)&&b.length===4&&finite(b[0],-180,180)&&finite(b[1],-90,90)&&finite(b[2],b[0],180)&&finite(b[3],b[1],90)&&b[2]-b[0]<=180,'Only non-antimeridian geographic bounds on municipal envelopes.');
  }
  if(own(q,'nodeId'))need(typeof q.nodeId==='string'&&graph.nodes.some(n=>n.scope===src.id&&n.id===q.nodeId),'Record is not in this source.');
  return src;
}
const compare=(v,op,x)=>op==='eq'?v===x:op==='gt'?v>x:op==='gte'?v>=x:op==='lt'?v<x:v<=x;
export function executeQuery(graph,q){
  need(graph?.schema===GRAPH,'Build the graph from source bytes first.');
  const src=validate(graph,q),nodes=graph.nodes.filter(n=>n.scope===src.id),limit=q.limit??MAX_ROWS;
  const base={scope:src.id,source:src,operation:q.operation,physicalValidated:false,automaticApproval:false};
  if(q.operation==='inventory'){
    return {...base,total:nodes.length,counts:Object.fromEntries(KINDS[src.format].map(k=>[k,nodes.filter(n=>n.kind===k).length])),rows:nodes.slice(0,limit),truncated:nodes.length>limit};
  }
  if(q.operation==='describe'||q.operation==='related'){
    const n=nodes.find(n=>n.id===q.nodeId);
    const links=graph.edges.filter(e=>e.from===n.id||e.to===n.id);
    const relatedIds=new Set(links.map(e=>e.from===n.id?e.to:e.from));
    const related=nodes.filter(x=>relatedIds.has(x.id));
    return {...base,record:n,relationshipCount:links.length,relationships:links.slice(0,limit),rows:q.operation==='describe'?[n]:related.slice(0,limit),truncated:links.length>limit||related.length>limit};
  }
  const subset=nodes.filter(n=>n.kind===q.kind),matches=[],misses=[],unknowns=[];
  for(const n of subset){
    if(q.operation==='bbox'){
      const b=n.bbox,t=q.bounds;
      if(!b)unknowns.push(n);
      else (b[0]<=t[2]&&b[2]>=t[0]&&b[1]<=t[3]&&b[3]>=t[1]?matches:misses).push(n);
    }else{
      const f=n.facts[q.field];
      if(f.status!=='provided')unknowns.push(n);
      else if(q.operation==='coverage'||compare(f.value,q.comparison,q.value))matches.push(n);
      else misses.push(n);
    }
  }
  return {...base,kind:q.kind,field:q.field??null,total:subset.length,matched:matches.length,nonMatched:misses.length,unknown:unknowns.length,
    rows:matches.slice(0,limit),unknownRows:unknowns.slice(0,limit),truncated:matches.length>limit||unknowns.length>limit,
    interpretation:q.operation==='coverage'?'Matched means a value is provided, not verified.':q.operation==='bbox'?'Envelope intersection only; not exact polygon intersection.':'Unknown values are excluded from both matches and nonmatches.'};
}
export async function answer(graph,q){
  const snapshot=canonical(graph),query=JSON.parse(canonical(q));
  const result=executeQuery(JSON.parse(snapshot),query);
  return {schema:RECEIPT,graphSha256:await sha256(snapshot),querySha256:await hashObject(query),resultSha256:await hashObject(result),query,result,reviewRequired:true};
}
export async function verifyAnswer(inputs,receipt){
  need(receipt?.schema===RECEIPT,'Expected spatial answer receipt.');
  const received=JSON.parse(canonical(receipt));
  const graph=await buildGraph(inputs),replayed=await answer(graph,received.query);
  need(canonical(replayed)===canonical(received),'Receipt differs from exact source/query replay.');
  return {integrityValid:true,graphSha256:replayed.graphSha256,resultSha256:replayed.resultSha256,physicalValidated:false};
}
/** Deliberately small deterministic question grammar. Unsupported prose is refused, not guessed.
 * An authenticated Grace adapter can instead propose the same typed JSON; no LLM execution here.
 */
export function compileQuestion(scope,kind,question){
  need(label(question,240),'Use a supported question up to 240 characters.');
  const s=question.trim().toLowerCase().replace(/\?$/u,'').trim();
  const base={schema:QUERY,scope};
  if(['what is here','inventory','how many records'].includes(s))return {...base,operation:'inventory'};
  const coverage=/^(?:coverage of|what do we know about) (height|roof type|building function|year built|accessible entrance|map kind)$/u.exec(s);
  const fields={'height':'heightM','roof type':'roofType','building function':'buildingFunction','year built':'yearBuilt','accessible entrance':'accessibleEntrance','map kind':'mapKind'};
  if(coverage)return {...base,operation:'coverage',kind,field:fields[coverage[1]]};
  const h=/^(?:how many|list) (forms|buildings|building parts) (?:are )?(taller than|at least|shorter than) (\d+(?:\.\d+)?) m$/u.exec(s);
  if(h){need(kind===({'forms':'massing-form','buildings':'building','building parts':'building-part'})[h[1]],'Question record type does not match the selected source/kind.');return {...base,operation:'filter',kind,field:'heightM',comparison:({'taller than':'gt','at least':'gte','shorter than':'lt'})[h[2]],value:Number(h[3])};}
  if(s==='list unknown regions')return {...base,operation:'filter',kind:'map-object',field:'mapKind',comparison:'eq',value:'unknown'};
  if(s==='list no-go regions')return {...base,operation:'filter',kind:'map-object',field:'mapKind',comparison:'eq',value:'no-go'};
  fail('Unsupported question. Use a listed question or the typed query contract; no answer was invented.');
}
