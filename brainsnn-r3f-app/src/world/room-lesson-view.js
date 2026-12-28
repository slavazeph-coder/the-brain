// Room 101. The clip sets the clock; these metre-scale objects, contact points
// and reach poses belong to the fictional room. No control or camera inputs.
import * as T from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const v = (x, y, z) => new T.Vector3(x, y, z);
const Y = v(0, 1, 0);
const pi = Math.PI;
function smooth(a, b, x) {
  const t = T.MathUtils.clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

// Start/end centres of each prop and the two working positions of the feet.
// The guest phone has its own protected patch, clear of the wipe stroke.
const stations = {
  towel:  [[-.51, .735, .41], [.54, .47, 1.52], [.17, .58], [.40, .87], .087],
  waste:  [[2.10, .55, 1.05], [1.55, .49, 1.86], [1.47, .96], [1.29, 1.27], .166],
  supplies: [[2.12, 1.01, 1.85], [2.125, 1.01, .29], [1.57, 1.34], [1.50, .34], .130],
  pillow: [[-.72, .81, -.80], [-.81, .88, -1.41], [.045, -.72], [.062, -1.23], .152],
  wipe: [[2.11, .92, -.54], [2.11, .92, -1.24], [1.50, -.80], [1.50, -1.02], .034],
  personal: [[2.07, .915, -.13], [2.07, .915, -.13], [1.33, .11], [1.33, .11], 0],
};

function path(skill, p) {
  const [a,b,c,d,grip] = stations[skill];
  const carry = smooth(.33, .68, p);
  const wipe = skill === 'wipe';
  const contact = smooth(.02, .215, p) * (1 - smooth(.80, .99, p));
  const obj = v(...a).lerp(v(...b), wipe ? .5 - .5 * Math.cos(3 * pi * carry) : carry);
  if (wipe) obj.x += .075 * Math.sin(6 * pi * carry);
  else {
    // Lift clear, transport, lower. Move out of the bin before walking.
    const lift = smooth(.215, .355, p) * (1 - smooth(.65, .80, p));
    obj.y = T.MathUtils.lerp(obj.y, skill === 'supplies' ? 1.25 : 1.12, lift);
    if (skill === 'towel') obj.z += .24 * Math.sin(carry * pi);
    if (skill === 'waste') obj.x += .11 * Math.sin(carry * pi);
  }
  const feet = v(c[0], 0, c[1]).lerp(v(d[0], 0, d[1]), carry);
  const hand = obj.clone().add(v(skill === 'pillow' ? .116 : 0, grip, 0));
  return {obj, feet, hand, carry, contact};
}

// Two segment inverse kinematics with a projected bend direction.
function bend(a, b, pole, length) {
  const axis = b.clone().sub(a);
  const extension = axis.length() / 2;
  axis.normalize();
  const normal = pole.addScaledVector(axis, -axis.dot(pole)).normalize();
  return a.clone().lerp(b, .5).addScaledVector(normal, Math.sqrt(Math.max(0, length ** 2 - extension ** 2)));
}

export function createRoomView(canvas) {
  const renderer = new T.WebGLRenderer({canvas, antialias:true, powerPreference:'low-power'});
  const world = new T.Scene(), camera = new T.PerspectiveCamera(35, 1, .05, 30);
  world.background = new T.Color(0x14232a);
  const sun = new T.DirectionalLight(0xffebd0, 1.85);
  sun.position.set(4.4, 6, 2);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, {left:-4, right:4, top:4, bottom:-4, near:.1, far:16});
  sun.shadow.normalBias = .017;
  sun.shadow.bias = -.0004;
  sun.shadow.radius = 3;
  const back = new T.DirectionalLight(0xb0e8ff, 1.04);
  back.position.set(-1, 3, -3);
  world.add(new T.HemisphereLight(0xfaffff, 0xecc4a8, 1.37), sun, back);

  const stock = new Map(), finishes = new Map();
  function part(parent, key, geometry, color, x=0, y=0, z=0) {
    if (!stock.has(key)) stock.set(key, geometry());
    if (!finishes.has(color)) {
      finishes.set(color, color.startsWith('!')
        ? new T.MeshBasicMaterial({color:color.slice(1)})
        : new T.MeshPhongMaterial({color, shininess:22, specular:0x1a1a19}));
    }
    const mesh = new T.Mesh(stock.get(key), finishes.get(color));
    mesh.castShadow = mesh.receiveShadow = !color.startsWith('!');
    mesh.position.set(x,y,z);
    parent.add(mesh);
    return mesh;
  }
  const group = (parent = world) => { const g = new T.Group(); parent.add(g); return g; };
  function box(g, color, x,y,z, w,h,d, r=0) {
    const m = part(g, r ? [w,h,d,r].join('_') : 'box',
      () => r ? new RoundedBoxGeometry(w,h,d,1,r) : new T.BoxGeometry(), color, x,y,z);
    if (!r) m.scale.set(w,h,d);
    return m;
  }
  function orb(g, color, x,y,z, rx, ry=rx, rz=rx) {
    const m = part(g, 'orb', () => new T.SphereGeometry(1,16,10), color, x,y,z);
    m.scale.set(rx,ry,rz);
    return m;
  }
  function rod(g, color, x,y,z, r,h) {
    const m = part(g, 'rod', () => new T.CylinderGeometry(1,1,1,20), color,x,y,z);
    m.scale.set(r,h,r);
    return m;
  }
  const oak='#a07254', brass='#cf9850', ink='#152431', teal='#1e6267';
  const sheet='#eeeeea', cream='#eee4d1', glow='!#93ffe9', night='#324651';
  const fixed = group();
  const block = (...args) => box(fixed,...args);
  // Soft contact occlusion keeps shoes and fixtures anchored at all sizes.
  const paint = document.createElement('canvas');
  paint.width = paint.height = 96;
  const ctx = paint.getContext('2d');
  const falloff = ctx.createRadialGradient(48,48,1,48,48,47);
  falloff.addColorStop(0,'rgba(9,16,24,.64)');
  falloff.addColorStop(.52,'rgba(9,16,24,.28)');
  falloff.addColorStop(1,'rgba(9,16,24,0)');
  ctx.fillStyle = falloff;
  ctx.fillRect(0,0,96,96);
  const ao = new T.CanvasTexture(paint);
  const shadowMat = new T.MeshBasicMaterial({map:ao,transparent:true,depthWrite:false});
  const plane = new T.PlaneGeometry(1,1);
  function shade(x,y,z,w,d) {
    const m=new T.Mesh(plane,shadowMat);
    m.rotation.x=-pi/2;m.position.set(x,y,z);m.scale.set(w,d,1);
    world.add(m);
    return m;
  }
  shade(-1.40,.049,-.51,3.55,3.96);
  shade(-1.9,.688,-1.28,1.59,1.22);
  shade(.54,.049,1.52,1.16,1.07);
  shade(1.88,.005,1.84,2.06,1.02);
  shade(2.1,.005,1.05,.95,.78);
  shade(2.53,.905,.52,.55,.5);
  shade(2.42,.905,-1.57,.68,.68);
  shade(2.07,.905,-.13,.33,.55);
  // Open hotel suite. North wall with padded headboard, framed print,
  // sunlit window and gathered curtain. The camera always stays inside it.
  block('#222e38', 0,-.16,0, 5.65,.30,4.65,.09);
  block('#af9073', 0,-.035,0, 5.55,.07,4.55);
  for (let i=-9;i<=9;i++) block('#977858', i*.28,.001,0,.008,.002,4.54);
  block('#456069',0,1.37,-2.28,5.63,2.74,.11);
  block(night,0,.08,-2.20,5.63,.16,.07);
  block('#445863',-2.79,1.37,-.04,.09,2.74,4.52);
  for (let i=0; i<22; i++) block('#956e51', -2.66+i*.136,1.36,-2.18,.105,2.72,.07);
  block(night,-1.4,1.94,-2.09,1.42,.94,.055);
  block(cream,-1.4,1.94,-2.052,1.35,.865,.025);
  orb(fixed,'#db7149',-1.2,2.07,-2.018,.205,.205,.013);
  orb(fixed,'#31848a',-1.55,1.85,-2.005,.45,.20,.014).rotation.z=.31;
  orb(fixed,'#284453',-1.15,1.737,-1.99,.34,.12,.015).rotation.z=-.18;
  // Hazy skyline behind the glass; a small number of repeated boxes.
  block('!#c8e1eb',1.54,1.5,-2.19,1.95,2.02,.09);
  for(let i=0;i<15;i++){
    const h=.48+.28*Math.sin(i*2.89)+.1*Math.sin(i*3);
    block('!#afccd8',.63+i*.129,.51+h*.5,-2.14,.13,h,.008);
    block('!#91b2c1',.63+i*.129,.51+h*.34,-2.132,.117,h*.68,.007);
  }
  for (const x of [.56,1.56,2.53]) block(night,x,1.5,-2.114,.05,2.12,.06);
  for (const y of [.5,1.85,2.51]) block(night,1.55,y,-2.11,2,.045,.06);
  for(const side of [.39, 2.3]) for(let j=0;j<5;j++)
    rod(fixed, j%2 ? '#ab9983' : '#c3b19c',side+.09*j,1.40,-2.02+(j%2)*.04,.075,2.60);
  block('#a9885d',1.54,.48,-2.08,2.14,.07,.26);
  block('#1a5358',-.93,.019,-.05,3.5,.032,3.65,.015);
  block('#50817c',-.93,.037,-.05,3.37,.009,3.52);
  block('#286066',-.93,.043,-.05,3.31,.006,3.46);
  for(let j=0;j<5;j++) block('#45817a',-.93,.046+j*.0001,1.25+.07*j,3.31,.001,.024);

  block('#54403b',-1.4,.24,-.51,2.17,.34,2.72,.055);
  for(let j=0;j<6;j++) block('#725947', -2.4+.40*j,.84,-2,.395,1.19,.145,.055);
  block('#c6c8c2',-1.4,.455,-.54,2.21,.21,2.69,.075);
  block(sheet,-1.4,.59,-.49,2.29,.19,2.76,.09);
  block('#d1dedc',-1.4,.69,-.53,2.25,.045,.245,.02);
  block('#217078',-1.4,.69,.43,2.29,.047,.53,.022);
  for (const z of [.22,.66]) block('#c6ac74',-1.4,.715,z,2.26,.004,.015);
  block(sheet,-1.90,.89,-1.43,.84,.31,.64,.155).rotation.x=.52;
  block('#224f5c',-1.84,.90,-1.13,.46,.37,.17,.085).rotation.x=-.26;
  rod(fixed,ink,-2.32,2.28,-1.55,.011,.94);
  rod(fixed,brass,-2.32,1.93,-1.55,.048,.16);
  orb(fixed,'!#fff1c5',-2.32,1.77,-1.55,.151);
  // Vanity, basin, stock, and housekeeping cart.
  block('#513f37',2.375,.40,-.58,.70,.76,2.69,.045);
  for(let j=0;j<4;j++){
    const z=-1.57+.658*j;
    block('#a8734f',2.015,.435,z,.035,.715,.639);
    block(brass,1.986,.65,z,.035,.021,.24);
  }
  block('#dacec1',2.34,.85,-.58,.84,.106,2.72,.031);
  rod(fixed,cream,2.42,.966,-1.57,.24,.13);
  rod(fixed,'#95b2b9',2.42,1.032,-1.57,.195,.004);
  rod(fixed,brass,2.68,1.094,-1.57,.022,.38);
  block(brass,2.594,1.28,-1.57,.201,.034,.037);
  rod(fixed,'#aa7d59',2.53,1.008,.52,.118,.21);
  for(let i=0;i<9;i++) {
    const t=i*2.4;
    const stem=orb(fixed,i%2?'#438264':'#316657',2.53+.10*Math.sin(t),1.18+.022*i,.52+.10*Math.cos(t),.048,.155,.035);
    stem.rotation.order='YXZ'; stem.rotation.set(.7,t,0);
  }
  function bin(x,z,w,d,h,color) {
    block(ink,x,.073,z,w,.082,d,.03);
    block(ink,x,.117,z,w-.025,.045,d-.025);
    for (const s of [-1,1]) {
      block(color,x+s*(w-.025)/2,h/2,z,.025,h,d);
      block(color,x,h/2,z+s*(d-.025)/2,w,h,.025);
      block(ink,x+s*(w-.025)/2,h,z,.026,.04,d);
      block(ink,x,h,z+s*(d-.025)/2,w,.04,.026);
    }
  }
  bin(.54,1.52,.60,.55,.59,'#ab7852');
  for(let i=0;i<6;i++)block('#deb580',.54,.11+.072*i,1.801,.59,.014,.008);
  bin(2.1,1.05,.41,.42,.42,night);
  block(ink,1.88,.148,1.84,1.31,.09,.65,.035);
  for(const x of [1.33,2.42])for(const z of [1.63,2.06])rod(fixed,night,x,.070,z,.07,.064).rotation.z=pi/2;
  bin(1.55,1.86,.53,.53,.58,teal);
  for(const x of [1.92,2.47])for(const z of [1.59,2.10])rod(fixed,night,x,.54,z,.022,.76);
  for(const y of [.37,.88])block(ink,2.2,y,1.84,.625,.057,.61,.025);
  for(let i=0;i<3;i++)block(i%2?cream:sheet,2.18,.45+.131*i,1.86,.47,.130,.43,.05);
  // Batch repeated static geometry by finish. Joints and props remain movable.
  const sets = new Map();
  for(const m of fixed.children){
    const key=m.geometry.uuid+m.material.uuid;
    if (!sets.has(key)) sets.set(key,[]);
    sets.get(key).push(m);
  }
  const batches = [];
  for(const items of sets.values()){
    if(items.length<2)continue;
    const base=items[0], instance=new T.InstancedMesh(base.geometry,base.material,items.length);
    instance.castShadow=base.castShadow; instance.receiveShadow=base.receiveShadow;
    items.forEach((item,i)=>{item.updateMatrix();instance.setMatrixAt(i,item.matrix);fixed.remove(item)});
    fixed.add(instance); batches.push(instance);
  }

  const props=Object.fromEntries(Object.keys(stations).map(id=>[id,group()]));
  box(props.towel, '#ffa15c',0,.022,0,.36,.094,.33,.045);
  for(const x of [-.11,.11])box(props.towel,cream,x,.070,0,.023,.005,.264);
  orb(props.waste,'#354957',0,0,0,.169,.185,.158);
  box(props.waste,'#d28b4e',0,.139,0,.125,.042,.103,.017);
  orb(props.waste,'#354957',0,.184,0,.07,.046,.052);
  rod(props.supplies,'#228073',0,0,0,.076,.20);
  rod(props.supplies,brass,0,.123,0,.045,.053);
  rod(props.supplies,cream,0,-.016,0,.077,.074);
  box(props.pillow,sheet,0,0,0,.84,.27,.6,.134);
  box(props.wipe,'#dda433',0,0,0,.26,.034,.245,.016);
  box(props.personal,'#f45d56',0,0,0,.163,.022,.294,.011);
  box(props.personal,ink,0,.012,0,.142,.006,.259,.003);
  box(props.personal,'!#fa9c96',0,.016,.10,.048,.001,.011);
  const spots=Array.from({length:7},(_,i)=>orb(world,'#916146',
    2.12+Math.sin(i*7)*.052,.905,-.56-i*.10,.036,.003,.041));
  const ring = part(world,'ring',()=>new T.TorusGeometry(1,.022,6,48),glow);
  ring.rotation.x=pi/2;
  const stop = new T.MeshBasicMaterial({color:'#ffa572'});

  const ceramic='#dedfd9', shell='#fdfff8', joint='#202e3b', steel='#516373';
  const scrubs='#196d7d', skin='#a95e41', hair='#302321';
  const body=group(), head=group(body), pelvis=group();
  // Use one skeleton and camera for both trials. All profile parts are
  // created once so switching hands or scrubbing doesn't rebuild the scene.
  const variants={robot:[],human:[],full:[],limited:[]};
  function variant(parent,kind) {
    const mesh=group(parent);variants[kind].push(mesh);return mesh;
  }
  const mint='#0ca9a5', amber='#fa8c25', beacon='!#ffce78';
  const chest=variant(body,'robot'), face=variant(head,'full');
  box(chest,joint,0,.135,0,.232,.237,.183,.051);
  for(const j of [0,1,2]) box(chest,steel,0,.108+.046*j,.018,.242,.031,.164,.015);
  rod(chest,joint,0,.486,0,.068,.124);
  box(variant(pelvis,'robot'),steel,0,0,0,.328,.176,.21,.062);
  // Rounded shell, wide visor and twin eye lights on the articulated model.
  const breast=variant(body,'full');
  box(breast,ceramic,0,.331,0,.357,.262,.24,.087);
  box(breast,mint,0,.27,0,.35,.074,.238,.035);
  box(breast,joint,0,.371,.108,.164,.083,.035,.017);
  box(breast,glow,0,.372,.128,.093,.015,.005);
  box(face,shell,0,0,0,.261,.246,.244,.09);
  box(face,'#0a1a2b',0,-.008,.059,.269,.156,.19,.067);
  for(const s of [-1,1]){
    box(face,glow,.052*s,-.005,.155,.027,.049,.006,.003);
    rod(face,mint,s*.127,-.01,0,.071,.037).rotation.z=pi/2;
    rod(face,ink,s*.147,-.01,0,.046,.011).rotation.z=pi/2;
    rod(face,glow,s*.154,-.01,0,.021,.005).rotation.z=pi/2;
  }
  // A low, rectangular sensor bar and shoulder yoke distinguish the
  // parallel-jaw model even at wide angles and without relying on colour.
  const housing=variant(head,'limited'), yoke=variant(body,'limited');
  box(yoke,night,0,.324,0,.382,.249,.258,.046);
  box(yoke,amber,0,.401,-.029,.404,.097,.244,.035);
  box(yoke,ink,0,.334,.13,.196,.093,.03,.012);
  box(yoke,beacon,0,.334,.147,.119,.013,.006);
  box(housing,steel,0,-.064,0,.198,.104,.19,.035);
  box(housing,ink,0,.019,.019,.318,.154,.271,.036);
  box(housing,amber,0,.082,.013,.321,.049,.277,.02);
  box(housing,beacon,0,.009,.156,.233,.025,.006);
  for(const s of [-1,1]){
    box(housing,amber,s*.159,.005,-.025,.021,.072,.116,.009);
    box(housing,ink,s*.17,.005,-.025,.003,.042,.082);
  }
  const top=variant(body,'human'), person=variant(head,'human');
  box(top,scrubs,0,.251,0,.373,.468,.264,.100);
  box(top,scrubs,0,.067,0,.38,.157,.261,.065);
  rod(top,skin,0,.49,0,.071,.16);
  box(top,cream,-.095,.353,.127,.067,.04,.013);
  box(variant(pelvis,'human'),night,0,0,0,.35,.208,.244,.084);
  orb(person,skin,0,0,.027,.105,.147,.11);
  orb(person,hair,0,.031,-.016,.115,.143,.127);
  orb(person,hair,0,.116,-.123,.079);
  orb(person,skin,0,-.027,.129,.017,.025,.022);
  for(const s of [-1,1]){
    orb(person,skin,s*.104,-.01,.015,.018,.034,.022);
    orb(person,hair,s*.038,0,.127,.009,.01,.007);
  }
  // Each limb's proximal joint is the origin. Its local Y axis points
  // along the bone toward the next joint, so sleeves and shells follow IK.
  function limb(radius,len,shirt,short=false) {
    const axis=group(), robo=variant(axis,'robot'), human=variant(axis,'human');
    orb(robo, joint,0,0,0,radius*.93);
    rod(robo, steel,0,len/2,0,radius*.62,len);
    const round=variant(axis,'full'), square=variant(axis,'limited');
    box(round,ceramic,0,len*.48,0,radius*1.77,len*.70,radius*1.88,radius*.77);
    rod(round,mint,0,len*.744,0,radius*.9,.042);
    rod(round,glow,0,len*.744+.023,0,radius*.81,.006);
    box(square,night,0,len*.49,0,radius*1.9,len*.68,radius*1.82,.028);
    box(square,amber,0,len*.31,0,radius*1.95,.058,radius*1.87,.014);
    if(short)box(square,amber,0,.021,0,.195,.173,.183,.037);
    const color=short ? skin : shirt;
    rod(human,color,0,len/2,0,radius*.845,len);
    orb(human,color,0,0,0,radius*.85);
    if(short){
      rod(human,shirt,0,len*.24,0,radius*1.1,len*.51);
      orb(human,shirt,0,0,0,radius*1.09);
    }
    return (a,b) => {
      axis.position.copy(a);
      const vector=b.clone().sub(a);
      axis.scale.y=vector.length()/len;
      axis.quaternion.setFromUnitVectors(Y,vector.normalize());
    };
  }
  function makeHand(palm,s) {
    box(variant(palm,'human'),skin,0,-.012,0,.09,.13,.093,.044);
    const glove=variant(palm,'full');
    box(glove,mint,0,0,0,.117,.073,.129,.033);
    box(glove,ceramic,.048*s,.013,0,.026,.048,.091,.012);
    const fingers=[-1.5,-.5,.5,1.5].map(k=>{
      const knuckle=group(glove), tip=group(knuckle);
      knuckle.position.set(.039*s,-.021,k*.029);
      box(knuckle,joint,0,-.017,0,.026,.039,.023,.01);
      tip.position.y=-.034;
      box(tip,mint,0,-.018,0,.025,.041,.022,.01);
      return {knuckle,tip};
    });
    const thumb=group(glove);
    thumb.position.set(-.041*s,-.008,.035);
    box(thumb,mint,0,-.034,0,.03,.077,.033,.014);
    const clamp=variant(palm,'limited');
    box(clamp,steel,0,0,0,.109,.076,.215,.022);
    box(clamp,amber,0,-.024,0,.12,.039,.218,.011);
    const jaws=[-1,1].map(sign=>{
      const jaw=group(clamp);
      box(jaw,amber,0,-.076,0,.084,.107,.028,.008);
      box(jaw,joint,0,-.10,-sign*.018,.08,.061,.013,.005);
      return {jaw,sign};
    });
    // Follow the authored contact interval. Open on approach and release,
    // close around a cap or tied bag, and keep a flat hand for wiping.
    return (skill,contact)=>{
      const curl=skill==='wipe' ? 0 : contact;
      for(const {knuckle,tip} of fingers){
        knuckle.rotation.z=s*(.31-.38*curl);
        tip.rotation.z=-s*(.12+.48*curl);
      }
      thumb.rotation.z=-s*(.52-.65*curl);
      const gap=skill==='waste' ? .078 : .069;
      for(const {jaw,sign} of jaws)jaw.position.z=sign*T.MathUtils.lerp(.099,gap,contact);
    };
  }
  const sides=[-1,1].map(s=>{
    const foot=group(), palm=group(), shadow=shade(0,0,0,.41,.58);
    box(foot,joint,0,-.048,.049,.146,.064,.265,.031);
    box(variant(foot,'full'),ceramic,0,-.009,.052,.132,.093,.245,.046);
    box(variant(foot,'limited'),steel,0,-.009,.052,.151,.093,.257,.024);
    box(variant(foot,'human'),night,0,-.009,.052,.132,.093,.245,.046);
    return {s,foot,shadow,palm,grasp:makeHand(palm,s),upper:limb(.082,.34,scrubs,true),lower:limb(.071,.34,skin),
      thigh:limb(.098,.407,night),shin:limb(.082,.407,night)};
  });

  function pose(skill,p,held,kind) {
    const still=held || skill==='personal';
    const {obj,feet,hand,carry,contact}=path(skill,still ? 0 : p);
    const forward=obj.clone().sub(feet);forward.y=0;forward.normalize();
    const yaw=Math.atan2(forward.x,forward.z);
    const right=v(forward.z,0,-forward.x);
    const low=Math.max(0,1.24-hand.y)*contact;
    const lean=contact*.25+low*.40;
    const steps = skill==='supplies' || skill==='towel' ? 4 : 2;
    const stride = carry*steps*pi;
    const hip=feet.clone().addScaledVector(forward,-low*.08);
    hip.y=(feet.x < .82 ? .913 : .866)-low*.30-.019*Math.sin(stride)**2;
    pelvis.position.copy(hip);pelvis.rotation.y=yaw;
    body.position.copy(hip);body.rotation.set(lean,yaw,0,'YXZ');
    head.position.set(0,.62,.022);head.rotation.x=.26 + (1-contact)*.13;
    body.updateMatrixWorld(true);
    // Use the near arm. A wide pillow is supported at both ends.
    for(const {s,foot,shadow,palm,grasp,thigh,shin,upper,lower} of sides) {
      // Plant one foot while the opposite foot advances. The wipe is
      // a stationary stance with torso rotation at the waist.
      const [, , from,to]=stations[skill];
      const strideIndex=Math.floor(carry*steps);
      const turn=(strideIndex%2===0 ? 1 : -1)===s;
      const start=turn ? strideIndex-1 : strideIndex;
      const end=turn ? strideIndex+1 : strideIndex;
      const phase=carry*steps-strideIndex;
      const stepAt=index => {
        const fraction=skill==='wipe' ? .5 : T.MathUtils.clamp(index/steps,0,1);
        const x=T.MathUtils.lerp(from[0],to[0],fraction);
        const z=T.MathUtils.lerp(from[1],to[1],fraction);
        const [pick,place]=stations[skill];
        const angle=Math.atan2(T.MathUtils.lerp(pick[0],place[0],fraction)-x,
          T.MathUtils.lerp(pick[2],place[2],fraction)-z);
        return {heel:v(x+s*.114*Math.cos(angle),0,z-s*.114*Math.sin(angle)),angle};
      };
      const first=stepAt(start),last=stepAt(end),fraction=smooth(0,1,phase);
      const heel=first.heel.lerp(last.heel,fraction);
      const floor=heel.x<.82 && heel.z<1.68 ? .047 : .001;
      heel.y=floor+.081+(skill!=='wipe' && turn ? .069*Math.sin(phase*pi) : 0);
      foot.position.copy(heel);foot.rotation.y=T.MathUtils.lerp(first.angle,last.angle,fraction);
      shadow.position.set(heel.x,floor+.002,heel.z);
      shadow.rotation.z=foot.rotation.y;
      const hipJoint=hip.clone().addScaledVector(right,s*.095);
      const knee=bend(hipJoint,heel,forward.clone(),.407);
      thigh(hipJoint,knee);shin(knee,heel);
      const shoulder=v(s*.209,.384,0).applyMatrix4(body.matrixWorld);
      const palmPos=hip.clone().addScaledVector(right,s*.293).addScaledVector(forward,.123-.08*s*Math.sin(stride));
      palmPos.y-=.208;
      const useBoth=skill==='pillow'||skill==='towel';
      const active=!still && (useBoth || s===-1);
      if(active){
        const palmOffset=useBoth ? s*(skill==='pillow' ? .195 : .098) : 0;
        const target=hand.clone().addScaledVector(right,palmOffset);
        target.y+=kind==='limited' ? .098 : kind==='full' ? .069 : .049;
        palmPos.lerp(target,contact);
      }
      if(kind!=='human')grasp(skill,active ? contact : 0);
      const elbow=bend(shoulder,palmPos,right.clone().multiplyScalar(s*.64).addScaledVector(forward,-.8).addScaledVector(Y,-.57),.341);
      palm.position.copy(palmPos);palm.rotation.y=yaw;
      upper(shoulder,elbow);lower(elbow,palmPos);
    }
    return {obj,feet,carry};
  }
  function render({skill='towel',progress=0,completed=[],held=false,view='wide',teacher=false,profile='full'}) {
    const width=Math.max(1,canvas.clientWidth || canvas.width);
    const height=Math.max(1,canvas.clientHeight || canvas.height);
    const ratio=Math.min(1.8,window.devicePixelRatio || 1,1250/Math.max(width,height));
    const w=Math.round(width*ratio), h=Math.round(height*ratio);
    if(canvas.width!==w || canvas.height!==h)renderer.setSize(w,h,false);
    const kind=teacher ? 'human' : profile;
    for(const [name,list] of Object.entries(variants)){
      for(const g of list)g.visible=name===kind || (name==='robot' && !teacher);
    }
    const {obj,feet,carry}=pose(skill,progress,held,kind);
    const stroke=skill==='wipe' ? carry : completed.includes('wipe') ? 1 : 0;
    spots.forEach((m,i)=>{m.visible=stroke<(i+.25)/21});
    for(const [id,prop] of Object.entries(props)) {
      const active=id===skill;
      const f=active ? carry : completed.includes(id) ? 1 : 0;
      prop.position.copy(active ? obj : v(...stations[id][Number(f)]));
      if(id==='pillow'){
        prop.rotation.y=.37*(1-f);
        prop.rotation.x=.52*f;
      }
      if(id==='personal')prop.rotation.y=-.35;
    }
    ring.position.copy(obj);
    ring.position.y+=.036;
    ring.visible=!teacher;
    ring.material=held||skill==='personal' ? stop : finishes.get(glow);
    ring.scale.setScalar((skill==='pillow' ? .555 : skill==='towel' ? .30 : .239)+.01*Math.sin(progress*pi*6));
    const close=view==='close';
    camera.aspect=width/height;
    const focus=feet.clone().lerp(obj,.36);
    focus.y=.86;
    if(!close)focus.lerp(v(0,.88,.10),.80);
    const offset=close ? v(skill==='waste'||skill==='supplies' ? -1.36 : .44,1.29,3.2) : v(-1.84,3.57,6.75);
    if(teacher)offset.x -= .66;
    const scale=close ? Math.max(1,(skill==='pillow' ? .96 : .82)/camera.aspect) : Math.max(.84,1.33/camera.aspect);
    camera.position.copy(focus).addScaledVector(offset,scale);
    camera.lookAt(focus);
    camera.updateProjectionMatrix();
    renderer.render(world,camera);
  }
  return {
    render,
    dispose(){
      for(const item of [...stock.values(),...finishes.values(),...batches,ao,shadowMat,plane,stop,sun.shadow])item.dispose();
      renderer.dispose();
    },
  };
}
