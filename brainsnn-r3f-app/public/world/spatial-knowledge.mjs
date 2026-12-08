/** Bounded, read-only spatial facts and frame-bound semantic advisory evidence.
 * The graph is rebuilt from retained source bytes. It is not a physical safety controller.
 * No arbitrary Cypher, JavaScript, model commands, network access or cross-frame registration.
 */
export const GRAPH_SCHEMA='brainsnn.spatial-knowledge.v1';
export const QUERY_SCHEMA='brainsnn.spatial-query.v1';
export const ADVICE_SCHEMA='brainsnn.semantic-advice.v1';
const MAX_BYTES=8*1024*1024, MAX_NODES=10000, MAX_COORDS=200000, MAX_RESULTS=500;
const ID=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/u, HASH=/^[0-9a-f]{64}$/u;
const encoder=new TextEncoder();
function fail(s){throw Error(s);}
function check(ok,s){if(!ok)fail(s);}
function obj(v){return v!==null&&typeof v==='object'&&!Array.isArray(v);}
function keys(v,required,optional=[]){check(obj(v)&&required.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>required.includes(k)||optional.includes(k)),'Unexpected or missing fields.');}
function str(v,max=200){check(typeof v==='string'&&v.trim().length>0&&v.length<=max&&!/[\u0000-\u001f\u007f]/u.test(v),'Invalid text.');return v;}
function id(v){check(typeof v==='string'&&ID.test(v),'Invalid source object ID.');return v;}
function num(v,min,max){check(typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max,'Numeric input outside bounds.');return v;}
function optional(v,min,max){return v==null?null:num(v,min,max);}
function hash(v){check(typeof v==='string'&&HASH.test(v),'Expected lowercase SHA-256.');return v;}
export async function sha256(textOrBytes){const bytes=typeof textOrBytes==='string'?encoder.encode(textOrBytes):textOrBytes;return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');}
function sourceText(text){check(typeof text==='string'&&encoder.encode(text).length>0&&encoder.encode(text).length<=MAX_BYTES,'Source must be at most 8 MiB.');return text;}
function canonical(value){
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(obj(value))return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
  check(value===null||typeof value==='string'||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value),'Unsupported value.');
  return JSON.stringify(value);
}
const fact=(value,basis,field)=>({value,basis:value===null?'unknown':basis,field});
const blank=(field)=>fact(null,'unknown',field);
const ATTRS=['heightM','functionCode','roofTypeCode','yearBuilt','widthM','depthM','kind','reviewStatus','heightSource','observationDate'];
const TYPES=['World','Object','UnknownArea','BuildingReference','Building','BuildingPart','RoofSurface','WallSurface','GroundSurface','Door','Window'];
function attributes(values={}){return Object.fromEntries(ATTRS.map(k=>[k,values[k]??blank(k)]));}
function node(sourceHash,sourceId,type,attrs,position=null,parent=null){
  return {id:sourceHash+':'+id(sourceId),sourceId,type,attributes:attributes(attrs),position,parent:parent===null?null:sourceHash+':'+id(parent)};
}
function positionLocal(x,z,w,d){return {frame:'local-xz-m',x:x+w/2,z:z+d/2,bounds:[x,z,x+w,z+d],basis:'source-rectangle-centre'};}
function fromWorld(data,sourceHash){
  check(obj(data)&&data.schema==='brainsnn.world.v1','BrainSNN World v1 required.');
  const w=num(data.width,.01,1000),d=num(data.depth,.01,1000);
  check(['observed','authored','generated'].includes(data.provenance),'Unsupported map provenance.');
  check(Array.isArray(data.objects)&&data.objects.length<=128,'Too many map objects.');
  const basis=data.provenance==='observed'?'observed-map-representation':data.provenance==='authored'?'authored':'generated-hypothesis';
  const review=data.provenance!=='generated'&&data.mapReviewed===true&&data.scaleReviewed===true?'review-flags-present':'review-required';
  const root=node(sourceHash,'world','World',{widthM:fact(w,basis,'width'),depthM:fact(d,basis,'depth'),reviewStatus:fact(review,'source-declaration','mapReviewed/scaleReviewed')});
  const nodes=[root];
  for(const o of data.objects){
    check(obj(o),'Invalid map object.');
    const x=num(o.x,0,w),z=num(o.z,0,d),ow=num(o.w,.001,w),od=num(o.d,.001,d);
    check(x+ow<=w+1e-7&&z+od<=d+1e-7,'Object outside map envelope.');
    const kind=o.kind??'obstacle';check(['obstacle','unknown'].includes(kind),'Unsupported map object kind.');
    const sourceId='object:'+id(o.id);
    nodes.push(node(sourceHash,sourceId,kind==='unknown'?'UnknownArea':'Object',{
      heightM:kind==='unknown'?blank('h'):fact(optional(o.h,0,1000),basis,'h'),
      widthM:fact(ow,basis,'w'),depthM:fact(od,basis,'d'),kind:fact(kind,basis,'kind'),
      reviewStatus:fact(review,'source-declaration','mapReviewed/scaleReviewed')
    },positionLocal(x,z,ow,od),'world'));
  }
  return {nodes,sourceKind:'world-map',frame:'local-xz-m',scope:str(data.name??'Unnamed world'),attribution:null,
    limitations:['Map rectangles are representations, not independently surveyed geometry. Unknown areas are not empty or navigable.','Local coordinates are not registered to geographic data.']};
}
function polygonBounds(geometry,budget){
  check(obj(geometry)&&['Polygon','MultiPolygon'].includes(geometry.type),'Only Polygon or MultiPolygon reference footprints are supported.');
  const polys=geometry.type==='Polygon'?[geometry.coordinates]:geometry.coordinates;
  check(Array.isArray(polys)&&polys.length>0,'Missing polygons.');
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
  for(const rings of polys){
    check(Array.isArray(rings)&&rings.length>0,'Missing rings.');
    for(const ring of rings){
      check(Array.isArray(ring)&&ring.length>=4,'Incomplete ring.');
      check(ring[0][0]===ring.at(-1)[0]&&ring[0][1]===ring.at(-1)[1],'Unclosed ring.');
      for(const p of ring){
        check(Array.isArray(p)&&(p.length===2||p.length===3),'Invalid coordinate.');
        check(++budget.count<=MAX_COORDS,'Coordinate budget exceeded.');
        const x=num(p[0],-180,180),y=num(p[1],-90,90);
        if(p.length===3)num(p[2],-20000,20000);
        minX=Math.min(minX,x);minY=Math.min(minY,y);maxX=Math.max(maxX,x);maxY=Math.max(maxY,y);
      }
    }
  }
  check(maxX-minX<180&&maxY>minY&&maxX>minX,'Unsupported or degenerate geographic extent.');
  return [minX,minY,maxX,maxY];
}
function fromToronto(data,sourceHash){
  check(obj(data)&&data.type==='FeatureCollection'&&Array.isArray(data.features)&&data.features.length<=MAX_NODES,'Bounded GeoJSON FeatureCollection required.');
  const budget={count:0},nodes=[];
  for(const f of data.features){
    check(obj(f)&&f.type==='Feature'&&obj(f.properties),'Invalid massing feature.');
    const p=f.properties;
    check(p.source_release==='2025'&&p.as_built_verified===false,'Expected the municipal 2025 reference schema (not a general GeoJSON importer).');
    const b=polygonBounds(f.geometry,budget),basis='municipal-reference';
    const height=optional(p.AVG_HEIGHT,0,1000);
    nodes.push(node(sourceHash,id(f.id),'BuildingReference',{
      heightM:fact(height===0?null:height,basis,'AVG_HEIGHT'),
      heightSource:fact(p.HEIGHT_SRC==null?null:str(p.HEIGHT_SRC),basis,'HEIGHT_SRC'),
      observationDate:fact(p.actual_observation_date==null?null:str(p.actual_observation_date),basis,'actual_observation_date'),
      reviewStatus:fact('as-built-unverified','source-declaration','as_built_verified')
    },{frame:'wgs84-lonlat',lon:(b[0]+b[2])/2,lat:(b[1]+b[3])/2,bounds:b,basis:'bounding-box-midpoint'}));
  }
  return {nodes,sourceKind:'toronto-massing-2025',frame:'wgs84-lonlat',scope:'Toronto 2025 municipal reference subset',
    attribution:'Contains information licensed under the Open Government Licence – Toronto (https://open.toronto.ca/open-data-licence/).',
    limitations:['Rows are reference polygon features/parts, not guaranteed unique buildings.','Height vintage varies; roof type, roof material, entrances, use and current as-built are not verified.','Geographic proximity uses footprint bounding-box midpoints, not boundaries or navigable distance.']};
}
const CORE='http://www.opengis.net/citygml/2.0',BLDG='http://www.opengis.net/citygml/building/2.0',GML='http://www.opengis.net/gml';
function fromCityGML(text,sourceHash,parser){
  check(!/<!\s*(?:DOCTYPE|ENTITY)/iu.test(text),'DTD and entity declarations are not allowed.');
  check(parser&&typeof parser.parseFromString==='function','CityGML requires a local XML parser.');
  const doc=parser.parseFromString(text,'application/xml'),root=doc.documentElement;
  check(root&&root.localName==='CityModel'&&root.namespaceURI===CORE&&!doc.getElementsByTagName('parsererror').length,'Only well-formed CityGML 2.0 CityModel supported.');
  const children=[...root.getElementsByTagNameNS(BLDG,'*')];
  check(children.length<=MAX_COORDS,'XML element budget exceeded.');
  const kinds=new Set(['Building','BuildingPart','RoofSurface','WallSurface','GroundSurface','Door','Window']);
  const selected=children.filter(el=>kinds.has(el.localName));check(selected.length>0&&selected.length<=MAX_NODES,'No supported building elements, or too many.');
  const selectedSet=new Set(selected);
  const sourceId=el=>id(el.getAttributeNS(GML,'id'));
  function direct(el,key){
    const matches=[...el.children].filter(c=>c.namespaceURI===BLDG&&c.localName===key);
    if(matches.length!==1)return null;
    return matches[0];
  }
  function code(el,key){const v=direct(el,key)?.textContent?.trim();return v?str(v,160):null;}
  const nodes=[];
  for(const el of selected){
    let parent=el.parentElement;while(parent&&!selectedSet.has(parent))parent=parent.parentElement;
    const h=direct(el,'measuredHeight'),heightText=h?.textContent?.trim();
    const validHeight=h&&['m','metre','meter','urn:ogc:def:uom:UCUM::m'].includes(h.getAttribute('uom'))&&heightText&&/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u.test(heightText);
    const height=validHeight?num(Number(heightText),0,1000):null;
    const year=code(el,'yearOfConstruction');
    nodes.push(node(sourceHash,sourceId(el),el.localName,{
      heightM:fact(height,'citygml-source','bldg:measuredHeight'),
      functionCode:fact(code(el,'function'),'citygml-source','bldg:function'),
      roofTypeCode:fact(code(el,'roofType'),'citygml-source','bldg:roofType'),
      yearBuilt:fact(year&&/^\d{4}$/u.test(year)?Number(year):null,'citygml-source','bldg:yearOfConstruction'),
      reviewStatus:fact('source-declared-not-verified','source-declaration','CityGML')
    },null,parent?sourceId(parent):null));
  }
  return {nodes,sourceKind:'citygml-2-building-subset',frame:null,scope:'CityGML 2.0 building semantic subset',attribution:null,
    limitations:['Inline building, part, roof/wall/ground surfaces and openings with gml:id only. No XLink resolution, CRS transformation, geometry import, non-building modules or lossless round trip.','Original XML is retained separately in the bundle. Coded values are not translated or inferred.','Use pykci for full CityGML/Neo4j/3D Tiles interoperability.']};
}
export async function buildGraph(kind,text,{parser}={}){
  text=sourceText(text);const sourceSha256=await sha256(text);
  const parsed=kind==='world-map'?fromWorld(JSON.parse(text),sourceSha256):kind==='toronto-massing-2025'?fromToronto(JSON.parse(text),sourceSha256):
    kind==='citygml-2-building-subset'?fromCityGML(text,sourceSha256,parser):fail('Unsupported source kind.');
  const nodes=parsed.nodes.sort((a,b)=>a.id.localeCompare(b.id,'en')),ids=new Set(nodes.map(n=>n.id));
  check(ids.size===nodes.length,'Duplicate source object ID.');
  check(nodes.every(n=>n.parent===null||ids.has(n.parent)),'Missing parent node.');
  const relationships=nodes.filter(n=>n.parent!==null).map(n=>({from:n.parent,to:n.id,type:'CONTAINS',basis:'source-hierarchy'}));
  const graph={schema:GRAPH_SCHEMA,sourceSha256,sourceKind:parsed.sourceKind,frame:parsed.frame,scope:parsed.scope,attribution:parsed.attribution,nodes,relationships,limitations:parsed.limitations,hardwareCommandsAllowed:false,physicalValidated:false};
  return {...graph,graphSha256:await sha256(canonical(graph))};
}
export async function verifySourceBundle(bundle,options={}){
  keys(bundle,['schema','sourceText','graph']);
  check(bundle.schema==='brainsnn.spatial-source-bundle.v1'&&obj(bundle.graph),'Invalid source bundle.');
  const rebuilt=await buildGraph(bundle.graph.sourceKind,bundle.sourceText,options);
  check(canonical(rebuilt)===canonical(bundle.graph),'Graph does not reproduce from retained source.');
  return rebuilt;
}
export async function verifyQueryReceipt(bundle,receipt,options={}){
  const rebuilt=await verifySourceBundle(bundle,options);
  check(obj(receipt)&&obj(receipt.query),'Invalid query receipt.');
  const result=await queryGraph(rebuilt,receipt.query);
  check(canonical(result)===canonical(receipt),'Query receipt does not reproduce.');
  return result;
}
export function querySchema(){return {schema:QUERY_SCHEMA,operations:['list','count','get','near'],types:TYPES,attributes:ATTRS,filters:['eq','gt','gte','lt','lte','unknown'],limit:MAX_RESULTS,readOnly:true,hardwareCommandsAllowed:false};}
function haversine(lon1,lat1,lon2,lat2){
  const rad=Math.PI/180,dlat=(lat2-lat1)*rad,dlon=(lon2-lon1)*rad;
  const a=Math.sin(dlat/2)**2+Math.cos(lat1*rad)*Math.cos(lat2*rad)*Math.sin(dlon/2)**2;
  return 6371008.8*2*Math.asin(Math.sqrt(Math.min(1,Math.max(0,a))));
}
async function assertGraph(graph){
  check(obj(graph)&&graph.schema===GRAPH_SCHEMA&&graph.hardwareCommandsAllowed===false&&graph.physicalValidated===false,'Invalid graph.');
  const {graphSha256,...body}=graph;check(hash(graphSha256)===await sha256(canonical(body)),'Graph digest mismatch.');
}
export async function queryGraph(graph,query){
  await assertGraph(graph);
  keys(query,['schema','operation'],['type','filters','id','near','limit']);
  check(query.schema===QUERY_SCHEMA&&['list','count','get','near'].includes(query.operation),'Unsupported query.');
  const limit=query.limit===undefined?100:num(query.limit,1,MAX_RESULTS);check(Number.isInteger(limit),'Limit must be integer.');
  check(query.type===undefined||TYPES.includes(query.type),'Unknown node type.');
  check((query.operation==='get')===(query.id!==undefined),'Get requires exactly a source ID.');
  if(query.id!==undefined)id(query.id);
  check((query.operation==='near')===(query.near!==undefined),'Near requires exactly one search centre.');
  const filters=query.filters??[];check(Array.isArray(filters)&&filters.length<=8,'Too many filters.');
  for(const f of filters){
    keys(f,['attribute','operator'],['value']);check(ATTRS.includes(f.attribute)&&['eq','gt','gte','lt','lte','unknown'].includes(f.operator),'Unknown filter.');
    if(f.operator==='unknown')check(!Object.hasOwn(f,'value'),'Unknown filter has no value.');
    else if(f.operator==='eq')check(typeof f.value==='string'&&f.value.length<=200||typeof f.value==='number'&&Number.isFinite(f.value),'Invalid equality value.');
    else num(f.value,-1e9,1e9);
  }
  let near=null;
  if(query.near!==undefined){
    near=query.near;
    if(graph.frame==='local-xz-m'){keys(near,['frame','x','z','radiusM']);num(near.x,-1000,1000);num(near.z,-1000,1000);}
    else if(graph.frame==='wgs84-lonlat'){keys(near,['frame','lon','lat','radiusM']);num(near.lon,-180,180);num(near.lat,-90,90);}
    else fail('No spatial coordinates in this source.');
    check(near.frame===graph.frame,'Coordinate frame mismatch.');num(near.radiusM,.01,100000);
  }
  const candidates=graph.nodes.filter(n=>(query.type===undefined||n.type===query.type)&&(query.id===undefined||n.sourceId===id(query.id)));
  const matched=[],unknownIds=[],excludedIds=[];
  for(const n of candidates){
    let unknown=false,no=false,distanceM=null;
    for(const f of filters){
      const value=n.attributes[f.attribute].value;
      if(f.operator==='unknown'){if(value!==null)no=true;continue;}
      if(value===null){unknown=true;continue;}
      if(f.operator==='eq'){if(value!==f.value)no=true;continue;}
      if(typeof value!=='number'){unknown=true;continue;}
      if(!({gt:value>f.value,gte:value>=f.value,lt:value<f.value,lte:value<=f.value}[f.operator]))no=true;
    }
    if(near){
      if(!n.position||n.position.frame!==near.frame)unknown=true;
      else{distanceM=near.frame==='local-xz-m'?Math.hypot(n.position.x-near.x,n.position.z-near.z):haversine(n.position.lon,n.position.lat,near.lon,near.lat);if(distanceM>near.radiusM)no=true;}
    }
    if(no)excludedIds.push(n.id);else if(unknown)unknownIds.push(n.id);else matched.push({node:n,distanceM});
  }
  if(near)matched.sort((a,b)=>a.distanceM-b.distanceM||a.node.id.localeCompare(b.node.id,'en'));
  const receipt={schema:'brainsnn.spatial-query-receipt.v1',sourceSha256:graph.sourceSha256,graphSha256:graph.graphSha256,query,
    counts:{candidates:candidates.length,matched:matched.length,excluded:excludedIds.length,unknown:unknownIds.length},
    matchedIds:matched.map(r=>r.node.id),unknownIds,rows:query.operation==='count'?[]:matched.slice(0,limit),truncated:query.operation!=='count'&&matched.length>limit,
    limitations:graph.limitations,attribution:graph.attribution,physicalValidated:false,hardwareCommandsAllowed:false,reviewRequired:true};
  return {...receipt,receiptSha256:await sha256(canonical(receipt))};
}
/** Model output is a hypothesis, never geometry, a planner command or a verified fact. */
export async function reviewSemanticAdvice(graph,frame,advice,{nowMs=Date.now()}={}){
  await assertGraph(graph);
  keys(frame,['schema','frameSha256','graphSha256','capturedAtMs','visibleSourceIds']);
  check(frame.schema==='brainsnn.perception-frame.v1'&&hash(frame.graphSha256)===graph.graphSha256,'Perception frame uses another graph revision.');
  hash(frame.frameSha256);num(frame.capturedAtMs,0,9e15);num(nowMs,0,9e15);
  check(frame.capturedAtMs<=nowMs&&nowMs-frame.capturedAtMs<=30000,'Perception frame is stale or future-dated.');
  check(Array.isArray(frame.visibleSourceIds)&&frame.visibleSourceIds.length<=128,'Invalid perception anchors.');
  const ids=new Set(graph.nodes.map(n=>n.sourceId)),visible=new Set(frame.visibleSourceIds.map(id));
  check(visible.size===frame.visibleSourceIds.length&&[...visible].every(v=>ids.has(v)),'Unbound or duplicate perception anchors.');
  keys(advice,['schema','frameSha256','graphSha256','model','observations']);
  check(advice.schema===ADVICE_SCHEMA&&hash(advice.frameSha256)===frame.frameSha256&&hash(advice.graphSha256)===graph.graphSha256,'Stale or mismatched model output.');
  str(advice.model,160);
  check(Array.isArray(advice.observations)&&advice.observations.length<=32,'Too many advisory observations.');
  const observations=advice.observations.map(o=>{
    keys(o,['sourceId','description','suggestedReview']);
    check(o.sourceId===null||visible.has(id(o.sourceId)),'Model observation not anchored to this frame.');
    return {sourceId:o.sourceId,description:str(o.description,500),suggestedReview:str(o.suggestedReview,300),basis:'model-hypothesis-unverified'};
  });
  const receipt={schema:'brainsnn.semantic-review.v1',graphSha256:graph.graphSha256,frameSha256:frame.frameSha256,frameContextSha256:await sha256(canonical(frame)),model:advice.model,observations,
    reviewRequired:true,modelExecutionVerified:false,frameAcquisitionVerified:false,geometryChanged:false,hardwareCommandsAllowed:false,physicalValidated:false};
  return {...receipt,receiptSha256:await sha256(canonical(receipt))};
}
