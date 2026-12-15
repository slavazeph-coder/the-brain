// Warehouse review runs offline and in the authenticated Odoo view. All distances
// are metres along explicitly supplied aisle edges. No stock or motion commands.
export const SCHEMA = 'brainsnn.warehouse/v1';
export const MAX_BYTES = 2 * 1024 * 1024;
const check = (ok, message) => { if (!ok) throw Error(message); };
const code = v => typeof v === 'string' && v.trim() === v && v.length > 0 && v.length <= 96 && !/[\x00-\x1f\x7f]/.test(v);
const integer = (v, min = 0) => Number.isSafeInteger(v) && v >= min && v <= 1_000_000;
const coord = v => Number.isFinite(v) && v >= 0 && v <= 1000;
const array = (a, max, name, min = 0) => check(Array.isArray(a) && a.length >= min && a.length <= max, 'Expected '+min+'–'+max+' '+name+'.');
function index(rows, max, name, min = 0) {
  array(rows, max, name, min);
  const out = new Map();
  for (const row of rows) {
    check(code(row?.id) && !out.has(row.id), 'Missing or duplicate ID in '+name+'.');
    out.set(row.id, row);
  }
  return out;
}

export function validate(data) {
  check(data?.schema === SCHEMA && code(data.site) && code(data.revision), 'Use a BrainSNN warehouse v1 snapshot with site and revision.');
  const nodes = index(data.nodes, 500, 'nodes', 2);
  const bins = index(data.bins, 320, 'bins', 1);
  const orders = index(data.orders, 200, 'orders');
  const equipment = index(data.equipment, 80, 'vehicles');
  check(nodes.has(data.start) && nodes.has(data.finish), 'Unknown start or packing point.');
  const positions = new Set();
  for (const {x,z} of nodes.values()) {
    const key = [x,z].join(',');
    check(coord(x) && coord(z) && !positions.has(key), 'Invalid or duplicate aisle position.');
    positions.add(key);
  }
  index(data.edges, 1200, 'aisle links', 1);
  const pairs = new Set();
  for (const {a,b,closed,oneWay} of data.edges) {
    const u = nodes.get(a), v = nodes.get(b);
    const pair = JSON.stringify([a,b].sort());
    check(u && v && u !== v && !pairs.has(pair) && (u.x === v.x || u.z === v.z), 'Use unique horizontal or vertical aisle links.');
    check((closed === undefined || typeof closed === 'boolean') && (oneWay === undefined || typeof oneWay === 'boolean'), 'Invalid aisle state.');
    pairs.add(pair);
  }
  const faces = new Set(), codes = new Set(), products = new Map(), skus = new Map();
  for (const bin of bins.values()) {
    const {id, node, side, zone, capacity, qty, reserved, moves, group, sku, barcode, label, locationCode} = bin;
    const face = JSON.stringify([node,side]);
    check(nodes.has(node) && ['left','right'].includes(side) && !faces.has(face) && code(zone) && code(group), 'Invalid rack face at '+id+'.');
    check(code(locationCode) && !codes.has(locationCode), 'Missing or duplicate location barcode at '+id+'.');
    faces.add(face);
    codes.add(locationCode);
    check(integer(capacity,1) && integer(qty) && integer(reserved) && reserved <= qty && integer(moves), 'Check quantities and capacity at '+id+'.');
    if (qty) {
      check(code(sku) && code(barcode) && code(label) && (!products.has(barcode) || products.get(barcode) === sku)
        && (!skus.has(sku) || skus.get(sku) === barcode), 'Ambiguous or missing product at '+id+'.');
      products.set(barcode,sku);
      skus.set(sku,barcode);
    } else check(!sku && !barcode && moves === 0, 'An empty bin cannot have a current SKU or picks.');
  }
  for (const key of codes) check(!products.has(key), 'Location and product codes must be distinct.');
  for (const unit of equipment.values()) {
    check(nodes.has(unit.node) && ['busy','idle','down','unknown'].includes(unit.status), 'Check vehicle position and status.');
  }
  for (const order of orders.values()) {
    array(order.lines, 12, 'lines per order', 1);
    check(order.lines.reduce((total,line)=>total+(line?.qty??0)+1,0)<=10000, 'Order exceeds 10,000 scan events.');
    const seen = new Set();
    for (const line of order.lines) {
      const bin = bins.get(line?.bin);
      check(bin && !seen.has(bin.id) && code(line.sku) && integer(line.qty,1), 'Use one positive line per bin on '+order.id+'.');
      seen.add(bin.id);
    }
  }
  return {nodes,bins,orders,equipment};
}

// Dijkstra with deterministic tie breaking in source order. Only connected nodes
// are visitable. A line crossing another line on screen never creates a turn.
function network(data,nodes,blocked) {
  const adj = new Map(data.nodes.map(n=>[n.id,[]]));
  const keys = new Set(data.edges.map(e=>e.id));
  for (const key of blocked) check(keys.has(key), 'Unknown aisle closure.');
  for (const edge of data.edges) {
    const {a,b,id,closed,oneWay} = edge;
    if (closed || blocked.has(id)) continue;
    const p = nodes.get(a), q = nodes.get(b);
    const length = Math.hypot(q.x-p.x,q.z-p.z);
    adj.get(a).push({to:b,length,id});
    if (!oneWay) adj.get(b).push({to:a,length,id});
  }
  const trees = new Map();
  return (start,end) => {
    if (!trees.has(start)) {
      const todo = new Set([start]), cost = new Map([[start,0]]), prev = new Map();
      while (todo.size) {
        let at;
        for (const n of todo) if (at === undefined || cost.get(n) < cost.get(at)) at = n;
        todo.delete(at);
        for (const {to,length,id} of adj.get(at)) {
          const d = cost.get(at) + length;
          if (d < (cost.get(to) ?? Infinity)) {
            prev.set(to,{at,id});
            cost.set(to,d);
            todo.add(to);
          }
        }
      }
      trees.set(start,{cost,prev});
    }
    const {cost,prev} = trees.get(start);
    if (!cost.has(end)) return {distance:Infinity};
    const path = [end], edges = [];
    for (let n=end; n!==start;) {
      const {at,id} = prev.get(n);
      path.push(at); edges.push(id); n=at;
    }
    return {distance:cost.get(end),path:path.reverse(),edges:edges.reverse()};
  };
}

export function directions(path,nodes) {
  const segments = [];
  for (let i=1; i<path.length; i++) {
    const p=nodes.get(path[i-1]), q=nodes.get(path[i]);
    const dx=q.x-p.x, dz=q.z-p.z;
    const heading = dx>0?1:dx<0?3:dz>0?2:0;
    const last = segments.at(-1);
    if (last?.heading === heading) last.metres += Math.abs(dx+dz);
    else segments.push({heading,metres:Math.abs(dx+dz),turn:last?['Continue','Right','Turn back','Left'][(heading-last.heading+4)%4]:'Head'});
  }
  return segments.map(({turn,heading,metres}) => turn+' '+['north','east','south','west'][heading]+' '+Number(metres.toFixed(2))+' m');
}

// Exact open travelling-salesperson problem, with fixed dispatch and pack nodes.
// Subsets cover up to 12 bin lines. Retain the final leg when comparing tours.
export function plan(data,orderId,closures=[]) {
  const {nodes,bins,orders}=validate(data), order=orders.get(orderId);
  check(order,'Select an available order.');
  const route=network(data,nodes,new Set(closures));
  const stops=order.lines.map(line=>{
    const bin=bins.get(line.bin);
    check(bin.sku===line.sku && bin.qty>=line.qty,'Stock has changed at '+bin.id+'. Review this order.');
    return {...line,node:bin.node,zone:bin.zone,label:bin.label,barcode:bin.barcode,locationCode:bin.locationCode};
  });
  const n=stops.length, size=1<<n;
  const ids=[...stops.map(s=>s.node),data.start,data.finish];
  const legs=ids.map(a=>ids.map(b=>route(a,b)));
  const costs=new Float64Array(size*n).fill(Infinity), parent=new Int16Array(size*n).fill(-1);
  for (let i=0;i<n;i++) costs[(1<<i)*n+i]=legs[n][i].distance;
  for (let mask=1;mask<size;mask++) for (let i=0;i<n;i++) {
    const cost=costs[mask*n+i];
    if (!Number.isFinite(cost)) continue;
    for (let j=0;j<n;j++) if (!(mask & (1<<j))) {
      const next=(mask | (1<<j))*n+j, candidate=cost+legs[i][j].distance;
      if (candidate < costs[next]) { costs[next]=candidate; parent[next]=i; }
    }
  }
  let distance=Infinity,last=-1,mask=size-1;
  for (let i=0;i<n;i++) {
    const total=costs[mask*n+i]+legs[i][n+1].distance;
    if (total<distance) {distance=total;last=i;}
  }
  check(last!==-1,'No complete route to all bins and packing. Check closed aisles and one-way links.');
  const sequence=[];
  while(last!==-1) {
    sequence.unshift(last);
    const prior=parent[mask*n+last];
    mask^=1<<last;
    last=prior;
  }
  let from=n, listedFrom=n, listed=0;
  const path=[data.start], edges=[];
  const visits=[...sequence,n+1].map((to,i)=>{
    const leg=legs[from][to], start=path.length-1;
    from=to;
    const original=i===n?n+1:i;
    listed+=legs[listedFrom][original].distance;
    listedFrom=original;
    path.push(...leg.path.slice(1)); edges.push(...leg.edges);
    return {...(stops[to]??{node:data.finish,pack:true}),start,end:path.length-1,distance:leg.distance,directions:directions(leg.path,nodes)};
  });
  return {orderId,distance,listed:Number.isFinite(listed)?listed:null,path,edges,visits};
}

// One scan of the location followed by one scan per unit. Re-derive progress
// from the ledger instead of trusting a stored index or a "completed" flag.
export function review(route,scans) {
  array(scans,10000,'scan events');
  let index=0,located=false,units=0;
  for (const code of scans) {
    const visit=route.visits[index];
    check(visit && !visit.pack,'All picks checked. Review the packing leg.');
    check(code===(located?visit.barcode:visit.locationCode),located?'Product code does not match '+visit.sku+'.':'Scan the location for '+visit.bin+' first.');
    if (!located) located=true;
    else if (++units===visit.qty) {index++;located=false;units=0;}
  }
  const visit=route.visits[index];
  return {index,visit,located,units,expected:visit.pack?null:located?visit.barcode:visit.locationCode};
}

// One independent move into a compatible empty slot. A 30-day outbound
// visit count is a proxy for trip frequency, not a forecast of labour savings.
export function suggest(data,closures=[]) {
  const {nodes}=validate(data), path=network(data,nodes,new Set(closures));
  const occupied=new Set(data.orders.flatMap(o=>o.lines.map(l=>l.bin)));
  const cost=new Map(data.bins.map(b=>[b.id,path(data.start,b.node).distance+path(b.node,data.finish).distance]));
  const choices=[];
  for (const from of data.bins) {
    if (!from.qty || from.reserved || !from.moves || occupied.has(from.id) || !Number.isFinite(cost.get(from.id))) continue;
    for (const to of data.bins) {
      if (to.qty || occupied.has(to.id) || to.group!==from.group || from.qty>to.capacity) continue;
      const saving=(cost.get(from.id)-cost.get(to.id))*from.moves;
      if (saving>0) choices.push({from:from.id,to:to.id,sku:from.sku,moves:from.moves,saving});
    }
  }
  choices.sort((a,b)=>b.saving-a.saving);
  const used=new Set();
  return choices.filter(c=>{
    if (used.has(c.from)||used.has(c.to)) return false;
    used.add(c.from); used.add(c.to); return true;
  });
}
