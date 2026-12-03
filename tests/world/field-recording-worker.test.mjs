import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { unzip } from '../../brainsnn-r3f-app/public/walk/walk-zip.mjs';

const originalSelf = globalThis.self;
const worker = {};
globalThis.self = worker;
await import('../../brainsnn-r3f-app/public/world/field-recording-worker.mjs');
after(() => { if (originalSelf === undefined) delete globalThis.self; else globalThis.self = originalSelf; });

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const decoder = new TextDecoder();
const pathText = '# Seconds and metres\n0 0 0 0 0 0 0 1\n1 3 4 0 0 0 0 1\n';
const cloudText = 'VERSION 0.7\nFIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nWIDTH 1\nHEIGHT 1\nPOINTS 1\nDATA ascii\n1 2 3\n';
const namedFile = (text, name) => new File([text], name);

async function send(data) {
  const replies = [];
  worker.postMessage = value => replies.push(value);
  await worker.onmessage({ data });
  assert.equal(replies.length, 1);
  return replies[0];
}

test('a worker exports exact sources, normalized files and independently verifiable provenance', async () => {
  const primaryFile = namedFile(pathText, 'tracking.TUM');
  const companionFile = namedFile(cloudText, 'scan.pcd');
  const opened = await send({ action: 'parse', primary: { file: primaryFile, format: 'tum', upAxis: 'z' },
    companion: { file: companionFile, format: 'pcd', upAxis: 'z' } });
  assert.equal(opened.primary.summaries[0].distanceM, 5);
  assert.deepEqual(opened.companion.recording.points, [[1, 3, -2]]);
  assert.equal(opened.primary.source.sha256, digest(pathText));
  assert.equal(opened.companion.source.sha256, digest(cloudText));

  const { bundle } = await send({ action: 'export', ...opened, primaryFile, companionFile, authored: false });
  assert.ok(bundle instanceof Blob);
  const entries = new Map((await unzip(await bundle.arrayBuffer())).map(({ name, data }) => [name, data]));
  const receipt = JSON.parse(decoder.decode(entries.get('review.json')));
  assert.equal(receipt.schema, 'brainsnn.field-recording-review.v1');
  assert.equal(receipt.evidence, 'source-declared');
  assert.equal(receipt.alignment, 'user-declared-shared-frame');
  assert.equal(receipt.trackSummaries[0].distanceM, 5);
  assert.equal(decoder.decode(entries.get('sources/recording.tum')), pathText);
  assert.equal(decoder.decode(entries.get('sources/companion.pcd')), cloudText);
  for (const source of receipt.sources) {
    assert.equal(source.sha256, digest(entries.get(source.sourcePath)));
    assert.equal(source.normalizedSha256, digest(entries.get(source.normalizedPath)));
    assert.equal(source.bytes, entries.get(source.sourcePath).byteLength);
  }
});

test('export rejects a replacement file even if it has the same name and size', async () => {
  const name = 'tracking.tum';
  const primaryFile = namedFile(pathText, name);
  const opened = await send({ action: 'parse', primary: { file: primaryFile, format: 'tum', upAxis: 'y' } });
  const replacement = namedFile(pathText.replace('3 4', '4 3'), name);
  assert.equal(replacement.size, primaryFile.size);
  const outcome = await send({ action: 'export', ...opened, primaryFile: replacement, authored: false });
  assert.match(outcome.error, /original recording changed/i);
});
