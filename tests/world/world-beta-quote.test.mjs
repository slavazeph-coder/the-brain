import test from 'node:test';
import assert from 'node:assert/strict';
import {estimateQuote} from '../../brainsnn-r3f-app/scripts/world-beta-quote.mjs';
const rate={schema:'brainsnn.beta-rate-card.v1',currency:'CAD',rateCardId:'authored-test-rates',
  minimumMinor:1000,setupMinor:500,jobMinorByEngine:{'registered-visual-mesh':100},
  uploadGiBMinor:20,artifactGiBMinor:40,reviewHourMinor:600};
const req={schema:'brainsnn.beta-quote-request.v1',jobs:[{engine:'registered-visual-mesh',count:2}],
  uploadBytes:1024**3/2,artifactBytes:1024**3,reviewMinutes:30};
test('explicit rates and byte fractions produce deterministic minor-unit estimate',()=>{
  const q=estimateQuote(rate,req);
  assert.equal(q.subtotalMinor,1050);
  assert.equal(q.paymentAuthorized,false);
  assert.equal(q.computeCostVerified,false);
  assert.equal(q.status,'estimate-requires-approval');
  assert.equal(estimateQuote({...rate,minimumMinor:2000},req).subtotalMinor,2000);
});
test('no implicit prices, unsafe quantities or duplicate engines',()=>{
  assert.throws(()=>estimateQuote(rate,{...req,jobs:[{engine:'unknown',count:1}]}),/unpriced/);
  assert.throws(()=>estimateQuote(rate,{...req,jobs:[...req.jobs,...req.jobs]}),/Duplicate/);
  assert.throws(()=>estimateQuote(rate,{...req,uploadBytes:-1}),/upload bytes/);
  assert.throws(()=>estimateQuote({...rate,reviewHourMinor:0.1},req),/review tariff/);
});
