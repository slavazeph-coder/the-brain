export const statusColour={busy:'#f4ae36',idle:'#29c9a1',down:'#fc5357',unknown:'#91a4b9'};
export function binColour(bin,layer) {
  if(bin.qty>bin.capacity) return '#fc484f';
  if(!bin.qty) return '#718598';
  if(layer==='moves') return bin.moves>=55?'#ec9941':bin.moves>=20?'#5782dc':'#93adc8';
  if(layer==='reserved') return bin.reserved?'#b78bff':'#8096a8';
  return bin.qty===bin.capacity?'#ffb74d':bin.qty/bin.capacity>=0.7?'#35b894':'#5898dc';
}
export function sceneData(data) {
  const nodes=new Map(data.nodes.map(n=>[n.id,n]));
  const racks=data.bins.map(b=>({...b,x:nodes.get(b.node).x+(b.side==='left'?-1.97:1.97),z:nodes.get(b.node).z}));
  const xs=data.nodes.map(n=>n.x), zs=data.nodes.map(n=>n.z);
  const west=Math.min(...xs)-3, north=Math.min(...zs)-3, east=Math.max(...xs)+3, south=Math.max(...zs)+3;
  const zones=new Map();
  for(const r of racks) {
    if(!zones.has(r.zone)) zones.set(r.zone,{name:r.zone,x:nodes.get(r.node).x,z:r.z});
    const zone=zones.get(r.zone);
    zone.z=Math.max(zone.z,r.z);
  }
  return {data,nodes,racks,west,north,east,south,width:east-west,depth:south-north,cx:(east+west)/2,cz:(north+south)/2,zones:[...zones.values()]};
}
export function routePose(route,nodes,metres) {
  if(!route) return null;
  const p=route.path;
  for(let i=1;i<p.length;i++) {
    const a=nodes.get(p[i-1]),b=nodes.get(p[i]);
    const d=Math.hypot(b.x-a.x,b.z-a.z);
    if(metres<=d || i===p.length-1) {
      const dx=(b.x-a.x)/d, dz=(b.z-a.z)/d;
      const t=Math.max(0,Math.min(d,metres));
      return {x:a.x+dx*t,z:a.z+dz*t,dx,dz};
    }
    metres-=d;
  }
  return {...nodes.get(p[0]),dx:0,dz:-1};
}

// Also used on phones without WebGL. Distances and directions always come
// from the same plan, regardless of which camera is selected.
export function floorView(host,select) {
  const canvas=document.createElement('canvas'), c=canvas.getContext('2d');
  host.replaceChildren(canvas);
  let state,pose,scale=1,targets=[];
  function draw(){
    if(!state||!host.clientWidth) return;
    const {scene:s,route,layer,selected,closures,index}=state;
    const w=host.clientWidth,h=host.clientHeight,k=Math.min(2,devicePixelRatio||1);
    canvas.width=w*k;canvas.height=h*k;
    c.scale(k,k);
    const m=Math.min((w-25)/s.width,(h-18)/s.depth)*scale;
    const px=x=>w/2+(x-s.cx)*m,pz=z=>h/2+(z-s.cz)*m;
    function rect(x,z,a,b,colour){c.fillStyle=colour;c.fillRect(px(x-a/2),pz(z-b/2),a*m,b*m);}
    function label(x,z,txt,colour,bg){
      c.font='bold '+Math.max(10,Math.min(14,m*.88))+'px system-ui';
      c.textAlign='center';c.textBaseline='middle';
      if(bg){c.fillStyle=bg;c.fillRect(px(x)-c.measureText(txt).width/2-4,pz(z)-9,c.measureText(txt).width+8,18);}
      c.fillStyle=colour;c.fillText(txt,px(x),pz(z));
    }
    function link(a,b,colour,width) {
      c.beginPath();c.moveTo(px(a.x),pz(a.z));c.lineTo(px(b.x),pz(b.z));c.strokeStyle=colour;c.lineWidth=width;c.stroke();
    }
    rect(s.cx,s.cz,s.width,s.depth,'#203346');
    const node=id=>s.nodes.get(id);
    for(const e of s.data.edges) {
      const a=node(e.a),b=node(e.b);
      link(a,b,e.closed||closures.includes(e.id)?'#e85b64':'#405269',m*.88);
      if(e.oneWay) label((a.x+b.x)/2,(a.z+b.z)/2,b.x>a.x?'→':b.x<a.x?'←':b.z>a.z?'↓':'↑','#fff');
    }
    targets=[];
    for(const b of s.racks) {
      if(b.id===selected) rect(b.x,b.z,2,2.46,'#fff');
      rect(b.x,b.z,1.68,2.2,binColour(b,layer));
      rect(b.x,b.z+.91,1.68,.25,'#0004');
      if(m>12) label(b.x,b.z,b.id.split('-').at(-1).slice(-2),'#081423');
      targets.push({x:px(b.x),y:pz(b.z),id:b.id});
    }
    for(const zone of s.zones) label(zone.x,zone.z+1.5,zone.name,'#dce6fa','#102030');
    if(route) {
      for(let i=1;i<route.path.length;i++) link(node(route.path[i-1]),node(route.path[i]),'#80fcef',Math.max(3,m*.23));
      route.visits.forEach((v,i)=>{
        if(v.pack) return;
        const b=s.racks.find(b=>b.id===v.bin);
        label(b.x,b.z,String(i+1),i===index?'#fff':'#061820',i===index?'#106ad1':'#78fcec');
      });
    }
    for(const e of s.data.equipment) {
      const a=node(e.node);
      label(a.x,a.z,e.id,statusColour[e.status],'#061820');
    }
    for(const [id,name] of [[s.data.start,'Start'],[s.data.finish,'Pack']]) label(node(id).x,node(id).z,name,'#fff','#102030');
    if(pose) {c.fillStyle='#fff';c.beginPath();c.arc(px(pose.x),pz(pose.z),6,0,2*Math.PI);c.fill();}
  }
  canvas.onclick=e=>{
    const hit=targets.find(t=>Math.abs(t.x-e.offsetX)<=10 && Math.abs(t.y-e.offsetY)<=12);
    if(hit)select(hit.id);
  };
  const ro=new ResizeObserver(draw);ro.observe(host);
  return {update(value){state=value;draw();},move(v){pose=v;draw();},destroy(){ro.disconnect();canvas.remove();}};
}
