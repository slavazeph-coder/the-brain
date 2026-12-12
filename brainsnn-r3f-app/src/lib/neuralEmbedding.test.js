import assert from 'node:assert/strict';
import { describe, it } from '../test/tinyVitest.js';
import { makeNeuralEmbeddingTestReceipt } from '../test/neuralEmbeddingFixture.js';
import {
  normalizeNeuralEmbeddingReceipt, summarizeNeuralEmbeddingReceipt,
  compareNeuralEmbeddingWindows, UNIVERSAL_BRAIN_MODALITIES,
} from './neuralEmbedding.js';

function rejected(change, pattern) {
  const receipt = makeNeuralEmbeddingTestReceipt();
  change(receipt);
  assert.throws(() => normalizeNeuralEmbeddingReceipt(receipt), pattern);
}

describe('Universal Brain recording embeddings', () => {
  it('round-trips exact source, model and values without granting execution authority', () => {
    const source = makeNeuralEmbeddingTestReceipt();
    const normalized = normalizeNeuralEmbeddingReceipt(JSON.parse(JSON.stringify(source)));
    assert.deepEqual(normalized, source);
    const summary = summarizeNeuralEmbeddingReceipt(normalized);
    assert.equal(summary.inferenceClaim, 'imported-unverified');
    assert.equal(summary.sourceKind, 'synthetic');
    assert.equal(summary.windowCount, 2);
    assert.equal(summary.embeddingDim, 128);
    assert.equal(summary.startS, 0);
    assert.equal(summary.endS, 16);
    assert.equal(summary.clockId, 'fixture-clock');
    assert(summary.limitations.some((item) => item.includes('synthetic')));
    normalized.windows[0].embedding[0] = 42;
    assert.equal(source.windows[0].embedding[0], 1);
  });

  it('accepts all five supported neuroimaging modalities without mapping them to senses', () => {
    for (const modality of UNIVERSAL_BRAIN_MODALITIES) {
      const receipt = makeNeuralEmbeddingTestReceipt();
      receipt.source.modality = modality;
      assert.equal(normalizeNeuralEmbeddingReceipt(receipt).source.modality, modality);
    }
    for (const modality of ['cl1', 'spikes', 'touch', 'camera', 'decoded_text', 'EEG']) {
      rejected((receipt) => { receipt.source.modality = modality; }, /modality/);
    }
  });

  it('validates each released encoder width and rejects large or arbitrary model labels', () => {
    for (const [size, dimension] of Object.entries({ xtiny: 128, tiny: 192, small: 384, base: 768 })) {
      const receipt = makeNeuralEmbeddingTestReceipt();
      receipt.model.size = size;
      receipt.model.id = `facebook/universal-brain-${size}`;
      receipt.model.embeddingDim = dimension;
      for (const window of receipt.windows) window.embedding = Array(dimension).fill(0.1);
      assert.equal(normalizeNeuralEmbeddingReceipt(receipt).model.embeddingDim, dimension);
    }
    rejected((receipt) => { receipt.model.size = 'large'; }, /Model size/);
    rejected((receipt) => { receipt.model.id = 'brainsnn-trained-model'; }, /Model ID/);
    rejected((receipt) => { receipt.model.embeddingDim = 192; }, /dimension/);
    rejected((receipt) => { receipt.windows[0].embedding.pop(); }, /128 embedding/);
  });

  it('rejects missing or inflated provenance and unknown schema fields', () => {
    rejected((receipt) => { receipt.schemaVersion = 'brainsnn.neural-input.v1'; }, /schemaVersion/);
    rejected((receipt) => { delete receipt.source.sha256; }, /fields/);
    rejected((receipt) => { receipt.source.sha256 = 'unverified'; }, /SHA-256/);
    rejected((receipt) => { receipt.model.revision = 'main'; }, /revision/);
    rejected((receipt) => { receipt.model.codeRevision = 'e'.repeat(40); }, /code revision/);
    rejected((receipt) => { receipt.execution.authenticated = true; }, /fields/);
    rejected((receipt) => { receipt.decodedText = 'move forward'; }, /fields/);
    rejected((receipt) => { receipt.source.recordingId = '<img src=x>'; }, /Recording ID/);
    rejected((receipt) => { receipt.source.fileBytes = 1024 ** 3 + 1; }, /byte count/);
    rejected((receipt) => { receipt.source.kind = 'biological-verified'; }, /kind/);
    rejected((receipt) => { receipt.processing.packageVersion = 'unversioned'; }, /version/);
    rejected((receipt) => { receipt.model.weightsLicense = 'MIT'; }, /Weights license/);
  });

  it('never coerces use declarations or permissions from strings and numbers', () => {
    for (const [field, valid] of Object.entries(makeNeuralEmbeddingTestReceipt().usage)) {
      for (const invalid of [!valid, String(valid), Number(valid), null]) {
        rejected((receipt) => { receipt.usage[field] = invalid; });
      }
    }
    rejected((receipt) => { receipt.execution.inferenceExecuted = 'true'; }, /Inference/);
    rejected((receipt) => { receipt.execution.backend = 'random_projection'; }, /backend/);
  });

  it('rejects nonfinite, unbounded, boolean and numeric-string embeddings', () => {
    for (const invalid of [NaN, Infinity, -Infinity, 1e6 + 1, '0.1', true, null, {}]) {
      rejected((receipt) => { receipt.windows[0].embedding[0] = invalid; }, /Embedding value/);
    }
    rejected((receipt) => { receipt.processing.elapsedMs = Infinity; }, /Elapsed/);
    rejected((receipt) => { receipt.windows[0].embedding = new Float32Array(128); }, /embedding/);
    rejected((receipt) => { delete receipt.windows[0].embedding[1]; }, /Embedding value/);
    rejected((receipt) => { delete receipt.windows[0]; }, /Window/);
  });

  it('bounds recording time and counts while allowing intentionally overlapping windows', () => {
    rejected((receipt) => { receipt.windows = []; }, /1–64/);
    rejected((receipt) => { receipt.windows = Array(65).fill(receipt.windows[0]); }, /1–64/);
    for (const invalid of [0, -1, 61, '8', NaN]) {
      rejected((receipt) => { receipt.windows[0].durationS = invalid; }, /duration/);
    }
    rejected((receipt) => { receipt.windows[1].startS = 0; }, /increase/);
    rejected((receipt) => { receipt.windows[1].startS = 86399; }, /24 hours/);
    rejected((receipt) => { receipt.windows[0].index = 2; }, /index/);
    rejected((receipt) => { receipt.windows[0].tokenCount = 0; }, /token count/);
    rejected((receipt) => { receipt.windows[0].tokenCount = 65537; }, /token count/);
    const overlap = makeNeuralEmbeddingTestReceipt();
    overlap.windows[1].startS = 4;
    assert.equal(normalizeNeuralEmbeddingReceipt(overlap).windows[1].startS, 4);
  });

  it('computes known orthogonal, identical and opposite-vector feature similarities', () => {
    const receipt = makeNeuralEmbeddingTestReceipt();
    const orthogonal = compareNeuralEmbeddingWindows(receipt, 0, 1);
    assert.equal(orthogonal.cosineSimilarity, 0);
    assert.equal(orthogonal.l2Distance, Math.sqrt(2));
    assert.equal(orthogonal.compatible, true);
    assert.deepEqual(compareNeuralEmbeddingWindows(receipt, 0, 0), {
      compatible: true, cosineSimilarity: 1, l2Distance: 0,
    });
    receipt.windows[1].embedding = receipt.windows[0].embedding.map((value) => -value);
    assert.equal(compareNeuralEmbeddingWindows(receipt, 0, 1).cosineSimilarity, -1);
    assert.equal(compareNeuralEmbeddingWindows(receipt, 0, 1).l2Distance, 2);
    receipt.windows[0].embedding = receipt.windows[0].embedding.map((value) => value * 1e-200);
    receipt.windows[1].embedding = [...receipt.windows[0].embedding];
    assert.equal(compareNeuralEmbeddingWindows(receipt, 0, 1).cosineSimilarity, 1);
    receipt.windows[1].embedding.fill(0);
    assert.equal(compareNeuralEmbeddingWindows(receipt, 0, 1).l2Distance, 1e-200);
  });

  it('reports cosine as undefined for zero norms and rejects invalid comparisons', () => {
    const receipt = makeNeuralEmbeddingTestReceipt();
    receipt.windows[0].embedding.fill(0);
    assert.equal(compareNeuralEmbeddingWindows(receipt, 0, 1).cosineSimilarity, null);
    for (const index of [-1, 2, 0.5, '0', NaN]) {
      assert.throws(() => compareNeuralEmbeddingWindows(receipt, index, 1), /index/);
    }
    receipt.usage.controlAllowed = true;
    assert.throws(() => compareNeuralEmbeddingWindows(receipt, 0, 1), /Control permission/);
  });
});
