import test from 'node:test';
import assert from 'node:assert/strict';
import {detectPhoneTile, snapPhonePoint, trackPhonePoints} from '../../brainsnn-r3f-app/public/world/phone-room-tracks.mjs';
import {samplePhoneVideo} from '../../brainsnn-r3f-app/public/world/phone-room-video.mjs';

const corners=[{u:84,v:46},{u:220,v:58},{u:256,v:177},{u:57,v:184}];
function raster(sample,width=320,height=240) {
  const rgba=new Uint8ClampedArray(width*height*4);
  for (let y=0; y<height; y++) for (let x=0; x<width; x++) {
    const i=(y*width+x)*4;
    rgba[i]=rgba[i+1]=rgba[i+2]=sample(x,y);
    rgba[i+3]=255;
  }
  return {width,height,rgba};
}

// Antialiased square with visible perspective distortion. Simulate a small
// translation and rotation, exposure changes and independent pixel noise.
function scene(dx=0,dy=0,angle=0,gain=1,offset=0,noise=0) {
  const c=Math.cos(angle),s=Math.sin(angle);
  const expected=corners.map(({u,v})=>({
    u:160+dx+c*(u-160)-s*(v-120),
    v:120+dy+s*(u-160)+c*(v-120),
  }));
  const sides=expected.map((p,i)=>{
    const q=expected[(i+1)%4];
    const a=q.u-p.u,b=q.v-p.v,d=Math.hypot(a,b);
    return (x,y)=>(a*(y-p.v)-b*(x-p.u))/d;
  });
  let seed=109;
  const image=raster((x,y)=>{
    let coverage=1;
    for (const f of sides) coverage*=Math.max(0,Math.min(1,.5+f(x,y)));
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return offset+gain*(38+164*coverage)+noise*(seed/4294967296-.5);
  });
  return {...image,expected};
}

function near(a,b,tolerance) {
  assert.ok(Math.hypot(a.u-b.u,a.v-b.v)<tolerance,JSON.stringify({a,b,tolerance}));
}

test('a single bright or dark quadrilateral gives clockwise, subpixel corner suggestions',()=>{
  for (const image of [scene(),scene(3.2,-6,.07,-1,255,12)]) {
    const hit=detectPhoneTile(image);
    assert.equal(hit.length,4);
    hit.forEach((p,i)=>near(p,image.expected[i],1));
    const snapped=snapPhonePoint(image,{u:image.expected[0].u+4,v:image.expected[0].v-3});
    near(snapped,image.expected[0],1);
  }
});

test('no reference is invented from a flat frame, a circle, a boundary or competing tiles',()=>{
  const flat=raster(()=>70);
  assert.deepEqual(detectPhoneTile(flat),[]);
  assert.deepEqual(snapPhonePoint(flat,{u:50.5,v:67}),{u:50.5,v:67});
  assert.deepEqual(detectPhoneTile(raster((u,v)=>Math.hypot(u-160,v-110)<47?180:0)),[]);
  assert.deepEqual(detectPhoneTile(raster((u,v)=>v<90&&u>20&&u<130?200:15)),[]);
  assert.deepEqual(detectPhoneTile(raster((u,v)=>u%160>34&&u%160<117&&v>85&&v<186?240:20)),[]);
  assert.deepEqual(detectPhoneTile(raster((u,v)=>u>50&&u<180&&v>50&&v<180?115:104)),[]);
});

test('bidirectional tracking handles a subpixel shift, rotation, exposure and noise',()=>{
  const first=scene(), moved=scene(-17.45,13.75,.041,.74,13,9);
  for (const frame of [first,moved]) {
    const result=trackPhonePoints(first,frame,corners);
    assert.equal(result.length,corners.length);
    result.forEach((p,i)=>{
      assert.equal(p.ok,true,JSON.stringify(p));
      assert.ok(p.score>=.82 && p.score<=1 && p.errorPx<=1.1);
      near(p,frame.expected[i],.75);
    });
  }
});

test('repeated texture, straight edges, occlusion and image boundaries fail closed',()=>{
  const tiled=raster((u,v)=>(((u/12)|0)+((v/12)|0))%2?210:26);
  assert.equal(trackPhonePoints(tiled,tiled,[{u:120,v:84}])[0].reason,'repeated-feature');
  const line=raster((u,v)=>v<100?221:17);
  assert.equal(trackPhonePoints(line,line,[{u:65,v:100}])[0].reason,'weak-feature');
  const first=scene(), moved=scene(8,3);
  for (let y=0; y<72; y++) for (let x=0; x<120; x++) moved.rgba.fill(0,(y*320+x)*4,(y*320+x+1)*4);
  const result=trackPhonePoints(first,moved,[...corners,{u:1,v:1}]);
  assert.deepEqual(result.map(row=>row.ok),[false,true,true,true,false]);
  assert.equal(result[4].reason,'border');
  assert.equal(result[0].u,corners[0].u);
  assert.equal(result[0].score,0);
  assert.equal(result[0].errorPx,null);
});

test('inputs and requested work are bounded, with no mutation of callers',()=>{
  const image=scene(), copy=structuredClone(image);
  const points=Object.freeze([Object.freeze({u:84.125,v:46.625})]);
  const hit=trackPhonePoints(image,image,points)[0];
  assert.equal(hit.ok,true);
  near(hit,points[0],1e-6);
  assert.deepEqual(image,copy);
  assert.throws(()=>trackPhonePoints(image,raster(()=>0,120,120),points),/agree/);
  assert.throws(()=>trackPhonePoints(image,image,Array(197).fill(points[0])),/196/);
  assert.throws(()=>trackPhonePoints(image,image,[{u:-1,v:5}]),/inside/);
  assert.throws(()=>snapPhonePoint(image,{u:0,v:NaN}),/inside/);
  assert.throws(()=>snapPhonePoint(image,points[0],1000),/radius/);
  assert.throws(()=>detectPhoneTile({...image,rgba:image.rgba.subarray(4)}),/RGBA/);
  assert.throws(()=>detectPhoneTile({...image,width:2**33}),/RGBA/);
});

test('rejects invalid, cancelled and playlist input before any media element is created',async()=>{
  const file=new File(['#EXTM3U\n#EXT-X-VERSION:4\n'],'clip.mp4',{type:'video/mp4'});
  await assert.rejects(samplePhoneVideo(file),/MP4/);
  await assert.rejects(samplePhoneVideo(file,{count:17}),/16 frames/);
  await assert.rejects(samplePhoneVideo(file,{signal:AbortSignal.abort()}),{name:'AbortError'});
  await assert.rejects(samplePhoneVideo('https://example.invalid/clip.mp4'),/local/);
});
