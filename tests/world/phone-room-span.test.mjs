import test from 'node:test';
import assert from 'node:assert/strict';
import {samplePhoneRoom,solvePhoneRoom} from '../../brainsnn-r3f-app/public/world/phone-room.mjs';
import {bindPhoneRoomSpan} from '../../brainsnn-r3f-app/public/world/phone-room-span.mjs';

const report=solvePhoneRoom(samplePhoneRoom());
function capture(length=.9,height=0){
  const sample=(x,y,time)=>({point:[x,y,0],camera:[x+(time>2?.4:0),y,1],time,tracking:'normal',depthResidualM:null});
  return {schema:'brainsnn.phone-span.v1',sessionId:'46d7750e-7461-4932-97e4-eeae3bf30645',
    source:'webxr-plane',units:'m',metricVerified:false,passes:[
      {a:sample(0,0,1),b:sample(length-.004,height,2)},
      {a:sample(0,0,3),b:sample(length+.004,height,4)}
    ]};
}
function panel(){
  const file={},from={},to={},clear={},status={classList:{add(){},remove(){}}};
  const fields={file,from,to,clear,result:status};
  const setRoom=bindPhoneRoomSpan(id=>fields[id.slice(5)],(el,options)=>{el.options=options;});
  setRoom(report);
  function open(raw){
    file.files=[raw.text?raw:new File([JSON.stringify(raw)],'phone.json')];
    return file.onchange();
  }
  function choose(a,b){from.value=a;to.value=b;to.onchange();return status.textContent;}
  return {file,from,to,clear,status,setRoom,open,choose};
}

test('phone estimates compare selected floor marks without changing the room, checks or review flags',async()=>{
  const before=structuredClone(report);
  const {open,choose,from,to,status,clear}=panel();
  assert.ok(from.disabled&&to.disabled);
  await open(capture());
  assert.equal(from.value,'');
  assert.equal(to.value,'');
  assert.equal(from.disabled,false);
  assert.match(status.textContent,/0\.8 cm/);
  assert.match(choose('J1','J1'),/two different/);
  assert.match(choose('J1','J2'),/authored example.*10\.0 cm shorter/);
  assert.match(choose('A','J1'),/35\.0 cm longer/);
  await open(capture(1));
  assert.match(choose('J2','J1'),/Difference under/);
  clear.onclick();
  assert.ok(from.disabled&&to.disabled);
  assert.doesNotMatch(status.textContent,/cm/);
  assert.deepEqual(report,before);
});

test('rejects typed, tampered and sloped spans, dropping the previous result on replacement',async()=>{
  const {open,choose,status,from,to}=panel();
  await open(capture());
  choose('J1','J2');
  for(const invalid of [{source:'phone-readings',lengthsM:[1,1]},{...capture(),metricVerified:true},capture(.9,.1)]){
    await open(invalid);
    assert.ok(from.disabled&&to.disabled);
    assert.doesNotMatch(status.textContent,/shorter/);
  }
  assert.match(status.textContent,/height/);
});

test('room edits, a replacement file or clearing discard a delayed file read',async()=>{
  for(const action of ['edit','new','clear']){
    const {open,clear,setRoom,file,from,status}=panel();
    let finish;
    const pending=open({size:500,text:()=>new Promise(resolve=>{finish=resolve;})});
    if(action==='edit')setRoom(null);
    if(action==='clear')clear.onclick();
    if(action==='new')await open(capture(1.2));
    const expected=status.textContent;
    finish(JSON.stringify(capture()));
    await pending;
    assert.equal(status.textContent,expected);
    assert.equal(file.disabled,action==='edit');
    assert.equal(from.disabled,action!=='new');
  }
});
