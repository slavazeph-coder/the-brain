import test from 'node:test';
import assert from 'node:assert/strict';
import {validateGaussianMaterialBuffers,validateGaussianMaterialView} from '../../brainsnn-r3f-app/public/world/visual-viewer.mjs';

function materials(){return {normals:new Float32Array([0,0,1,0,1,0,0,0,0]),linearAlbedo:new Float32Array([.2,.3,.4,.6,.5,.4,0,0,0]),roughness:new Float32Array([.4,.8,0]),metallic:new Float32Array([1,0,0]),partIndex:new Float32Array([7,9,-1]),coverage:new Uint8Array([1,2,0])};}

test('material GPU rows preserve supplied order, unknown state, accepted state and independent ownership',()=>{
  const input=materials(),packed=validateGaussianMaterialBuffers(input,3);
  assert.equal(packed.length,30);
  assert.deepEqual(Array.from(packed.slice(0,3)),[0,0,1]);
  assert.deepEqual(Array.from(packed.slice(16,20)),[input.roughness[1],input.metallic[1],2,9]);
  assert.deepEqual(Array.from(packed.slice(26,30)),[0,0,0,-1]);
  input.normals[2]=0;input.linearAlbedo[0]=1;input.coverage[1]=0;
  assert.equal(packed[2],1);assert.ok(Math.abs(packed[3]-.2)<1e-7);assert.equal(packed[18],2);
});

test('material GPU validation refuses mismatched rows, absent normals and invalid optical values',()=>{
  for(const change of [x=>{x.normals=new Float32Array(3);},x=>{x.normals[0]=NaN;},x=>{x.normals[2]=0;},x=>{x.linearAlbedo[2]=1.01;},x=>{x.roughness[0]=-1;},x=>{x.metallic[0]=2;},x=>{x.coverage[2]=3;},x=>{x.partIndex[0]=.5;}]){
    const input=materials();change(input);assert.throws(()=>validateGaussianMaterialBuffers(input,3));
  }
  assert.throws(()=>validateGaussianMaterialBuffers(materials(),0));
  assert.throws(()=>validateGaussianMaterialBuffers(materials(),100001));
});

test('material lights are normalized copies with a bounded explicit display mode',()=>{
  const value={mode:'lit',lightDirection:[0,3,4],lightColor:[1,.5,.2],intensity:2,ambient:.05},checked=validateGaussianMaterialView(value);
  assert.deepEqual(checked.lightDirection,[0,.6,.8]);
  value.lightDirection[1]=100;value.lightColor[1]=0;
  assert.equal(checked.lightColor[1],.5);assert.equal(checked.lightDirection[1],.6);
  assert.equal(validateGaussianMaterialView().mode,'original');
  for(const bad of [{mode:'path-traced'},{lightDirection:[0,0,0]},{lightDirection:[0,Infinity,1]},{lightColor:[1,-.1,0]},{intensity:11},{ambient:2},{unknown:true},null])assert.throws(()=>validateGaussianMaterialView(bad));
});
