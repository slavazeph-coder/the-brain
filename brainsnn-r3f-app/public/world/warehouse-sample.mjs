import {SCHEMA} from './warehouse-core.mjs';

// Positions are aisle access points measured from the north-west corner.
// A rack stands either west (left) or east (right) of its access point.
export function sample() {
  const nodes=[],edges=[],bins=[];
  const add=(id,x,z)=>nodes.push({id,x,z});
  const link=(a,b,id=a+' / '+b)=>edges.push({id,a,b});
  const products=['Filter cartridge','Roller bearing','Drive belt','Cable sleeve','Seal kit','Sensor mount','Hose adapter','Motor brush'];
  const counts=[0,12,18,24,9,0,20,8,21,14,23,18,6,16,20,22];
  add('Dispatch',1,32);
  add('West',1,28);
  add('East',33,28);
  add('Packing',33,32);
  link('Dispatch','West');
  link('West','A0');
  link('D0','East');
  link('East','Packing');
  const zones='ABCD';
  for (let i=0;i<4;i++) {
    const zone=zones[i], x=5+i*8;
    let num=0;
    for (let j=0;j<=10;j++) {
      const id=zone+j, z=28-j*2.5;
      add(id,x,z);
      if (j>0) link(zone+(j-1),id);
      if (j%5===0) {
        if (i) link(zones[i-1]+j,id,['South','Centre','North'][j/5]+' · '+zones[i-1]+'–'+zone);
        continue;
      }
      for (const side of ['left','right']) {
        const index=i*16+num++, name=zone+'-'+String(num).padStart(2,'0');
        const qty=name==='C-08'?29:counts[(num-1+i*3)%16];
        bins.push({id:name,node:id,zone,side,locationCode:name,group:'standard case',capacity:24,qty,
          sku:qty?'PT-'+(1200+index):'', label:qty?products[(index+i)%products.length]:'Empty',
          barcode:qty?'BS'+(7000+index):'', reserved:0,moves:qty?(index*37)%84+2:0});
      }
    }
  }
  for (const [id,x,z,via] of [['Intake',1,15.5,'A5'],['Reserve',33,15.5,'D5'],['Service',1,3,'A10']]) {
    add(id,x,z);link(id,via);
  }
  const equipment=[{id:'FL-01',node:'Intake',status:'busy'},{id:'FL-02',node:'Reserve',status:'idle'},{id:'FL-03',node:'Service',status:'down'}];
  const order=(id,picks)=>({id,lines:picks.map(([name,qty])=>{
    const bin=bins.find(b=>b.id===name);
    if (!bin?.qty || bin.qty<qty) throw Error('Check sample stock at '+name);
    bin.reserved+=qty;
    return {sku:bin.sku,bin:name,qty};
  })});
  const orders=[
    order('WH-1042',[['D-09',1],['A-03',1],['C-02',1],['A-14',1],['B-13',1],['D-04',1]]),
    order('WH-1043',[['C-05',2],['A-08',1],['B-07',2]]),
    order('WH-1044',[['D-07',1],['B-12',1]])
  ];
  return {schema:SCHEMA,site:'West distribution centre',revision:'example-1',start:'Dispatch',finish:'Packing',nodes,edges,bins,equipment,orders};
}
