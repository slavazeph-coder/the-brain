// Python adapter doubles -> real JSON -> browser contract. This qualifies
// interoperability only; the fixture deliberately does not run a model.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizeNeuralEmbeddingReceipt, summarizeNeuralEmbeddingReceipt,
  compareNeuralEmbeddingWindows,
} from '../../brainsnn-r3f-app/src/lib/neuralEmbedding.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const output = execFileSync(process.env.BRAINSNN_PYTHON || 'python', ['-c',
  'import json; from test_universal_brain import build_contract_fixture_receipt; print(json.dumps(build_contract_fixture_receipt()))',
], {
  cwd: root,
  env: { ...process.env, PYTHONPATH: resolve(root, 'tests/neural') },
  encoding: 'utf8',
  maxBuffer: 2 * 1024 * 1024,
});
const original = JSON.parse(output);
const receipt = normalizeNeuralEmbeddingReceipt(original);
assert.deepEqual(receipt, original);
assert.equal(receipt.source.kind, 'synthetic');
assert.equal(summarizeNeuralEmbeddingReceipt(receipt).inferenceClaim, 'imported-unverified');
const comparison = compareNeuralEmbeddingWindows(receipt, 0, 1);
assert(Math.abs(comparison.cosineSimilarity - 1) < 1e-12);
assert.equal(comparison.l2Distance, 0);
console.log('Python-to-browser receipt contract passed (explicit test doubles; no native inference).');
