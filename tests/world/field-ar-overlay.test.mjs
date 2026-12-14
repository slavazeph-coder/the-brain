import {test} from 'node:test';
import assert from 'node:assert/strict';
import {drawOverlay} from '../../brainsnn-r3f-app/public/world/field-ar-overlay.mjs';
import {TRADES} from '../../brainsnn-r3f-app/public/world/trade-coordination.mjs';

const camera = {width:800,height:480,cx:400,cy:240,fx:400,fy:400};
const pose = {rotation:[1,0,0,0,-1,0,0,0,-1], translation:[0,0,4]};
const building = (obstacles=[],routes=[]) => ({obstacles,routes});
const box = (id,min,max) => ({id,name:id,min,max});
const line = (id,trade,y) => ({id,name:id,trade,points:[[-2,y,0],[2,y,0]],width:.1,height:.025});
const wall = box('Wall',[-1.5,-1,-.2],[1.5,1,0]);

// Record the actual canvas drawing arguments. Near-plane and edge-of-image
// cases should never send outsize or non-finite path vertices to the rasterizer.
function render(model, options={}) {
  const strokes=[], labels=[], vertices=[], badges=[];
  let saves=0;
  const point = (x,y) => {
    assert.ok(x>=-1e-6 && x<=camera.width+1e-6 && y>=-1e-6 && y<=camera.height+1e-6,
      'Expected clipped coordinates, got '+[x,y]);
    vertices.push([x,y]);
  };
  const ctx = {
    canvas:{clientWidth:800}, save(){saves++;}, restore(){saves--;},
    beginPath(){},closePath(){},fill(){},moveTo:point,lineTo:point,arc:point,
    stroke(){strokes.push([this.strokeStyle,this.lineDashOffset]);},
    setLineDash(){},roundRect(x,y,w,h){badges.push({x,y,w,h});},
    measureText:t=>({width:t.length*7}),fillText:t=>labels.push(t)
  };
  const result = drawOverlay(ctx,{model,camera,pose,...options});
  assert.equal(saves,0);
  return {...result,strokes,labels,vertices,badges};
}

test('hidden or unregistered frames never retain picks', () => {
  const model = building([wall]);
  const shown = render(model);
  assert.equal(shown.drawn,1);
  assert.equal(shown.pick(400,240),'Wall');
  assert.equal(shown.pick(260,335),'Wall');
  assert.equal(shown.pick(240,240),null);
  assert.equal(shown.pick(NaN,240),null);
  for (const opts of [{opacity:0},{pose:null},{camera:null}]) {
    const hidden=render(model,opts);
    assert.equal(hidden.drawn,0);
    assert.equal(hidden.pick(400,240),null);
    assert.equal(hidden.vertices.length,0);
  }
});

test('partially visible boxes stop at the camera and frame edges', () => {
  const hidden = [
    box('behind',[-1,-1,4.1],[1,1,5]),
    box('off-image',[-100,-1,0],[-95,1,1]),
  ];
  assert.equal(render(building(hidden)).vertices.length,0);
  const cut=render(building([...hidden,box('front',[.1,-1,2],[1,1,6])]));
  assert.equal(cut.drawn,1);
  assert.equal(cut.pick(750,240),'front');
  assert.equal(cut.pick(800.1,240),null);
  assert.equal(cut.pick(410,240),null);
  assert.equal(cut.pick(50,240),null);
  assert.equal(render(building([], [line('supply','hvac',1)]), {
    mode:'systems',pose:{...pose,translation:[0,0,-2]}}).vertices.length,0);
});

test('peel reveals separately pickable materials and does not alter model geometry', () => {
  const layers=[
    {...box('framing',[-1.5,-1,-.2],[1.5,1,-.05]),color:'#a0b0d0',pattern:'stud'},
    {...box('finish',[-1.5,-1,-.05],[1.5,1,0]),color:'#eeeedd',pattern:'board'}
  ];
  const input={layers,mode:'wall'}, original=structuredClone(input);
  const closed = render(building([wall]),{...input,reveal:0});
  assert.equal(closed.drawn,1);
  assert.equal(closed.pick(320,240),'finish');
  const open = render(building([wall]),{...input,reveal:1});
  assert.equal(open.drawn,2);
  assert.equal(open.pick(320,240),'framing');
  assert.equal(open.pick(495,240),'finish');
  assert.deepEqual(input,original);
  assert.equal(render(building([wall]),{mode:'wall'}).pick(320,240),'Wall');
});

test('trade filters hide other routes and animated dashes do not change tap coordinates', () => {
  const model=building([], [line('duct','hvac',.5),line('pipe','water',-.5)]);
  const a=render(model,{mode:'systems',trade:'water',phase:0});
  const b=render(model,{mode:'systems',trade:'water',phase:.5});
  assert.equal(a.pick(400,190),null);
  assert.equal(a.pick(400,290),'pipe');
  assert.equal(b.pick(400,295),'pipe','tap target accommodates thin lines');
  assert.deepEqual(a.labels,['pipe']);
  assert.ok(a.strokes.some(([color])=>color===TRADES.water.color));
  assert.ok(!a.strokes.some(([color])=>color===TRADES.hvac.color));
  assert.notDeepEqual(a.strokes,b.strokes);
  const candidate=render(model,{mode:'clash',proposed:true,routeId:'duct'});
  assert.ok(candidate.strokes.some(([color])=>color==='#69ffb7'));
  assert.ok(candidate.strokes.some(([color])=>color===TRADES.water.color));
});

test('clash pins identify the visible route, skip points outside the view and bound dense markers', () => {
  const model=building([], [line('duct','hvac',.5),line('pipe','water',-.5)]);
  const issue={point:[0,0,0],routeId:'duct',trade:'hvac',otherId:'pipe',otherTrade:'water',kind:'hard-clash'};
  const issues=[issue,{...issue,point:[0,0,5]},{...issue,point:[10,0,0]}];
  const view=render(model,{mode:'clash',trade:'water',issues});
  assert.equal(view.pick(400,240),'pipe');
  assert.equal(view.labels.filter(v=>v==='!').length,1);
  assert.ok(view.labels.includes('Clash'));
  const hidden=render(model,{mode:'clash',trade:'power',issues});
  assert.equal(hidden.vertices.length,0);
  const dense=render(model,{mode:'clash',issues:Array(40).fill(issue)});
  assert.equal(dense.omitted,8);
  assert.equal(dense.labels.filter(v=>v==='!').length,32);
});

test('labels can be tapped and do not obstruct the registration square', () => {
  const anchor={center:[.75,.36,0],size:.60,yaw:0};
  const view=render(building([wall]),{selectedId:'Wall',anchor});
  assert.equal(view.badges.length,1);
  const {x,y,w,h}=view.badges[0];
  assert.equal(view.pick(x+w*.5,y+h*.5),'Wall');
  assert.ok(x+w<=445 || y+h<=174 || x>=505 || y>=234);
});

test('dense wireframes batch strokes without dropping selectable components', () => {
  const obstacles = Array.from({length:512},(_,i) => {
    const x = i%32 * .2 - 3.2, y = Math.floor(i/32)*.2 - 1.6;
    return box('section-'+i,[x,y,-.01],[x+.18,y+.18,0]);
  });
  const view = render(building(obstacles),{selectedId:'section-0'});
  assert.equal(view.drawn,512);
  assert.ok(view.strokes.length<20);
  assert.ok(view.labels.includes('section-0'));
  assert.equal(view.pick(89,391),'section-0');
  assert.equal(view.pick(709,91),'section-511');
});

test('a declared wall face takes precedence over the longest side on short returns', () => {
  const layers=[
    {...box('back',[-.2,-.8,-1.6],[.2,.8,-.8]),color:'#a0b0d0'},
    {...box('finish',[-.2,-.8,-.8],[.2,.8,0]),color:'#eeeedd'}
  ];
  const view=render(building(),{mode:'wall',wallFace:'+Z',layers});
  assert.equal(view.pick(390,240),'back');
  assert.equal(view.pick(410,240),'finish');
});

test('manual alignment to a full wall does not suppress component labels', () => {
  const anchor={center:[0,0,0],size:8,height:4.8,yaw:0};
  const view=render(building([wall]),{selectedId:'Wall',anchor});
  assert.deepEqual(view.labels,['Wall']);
});
