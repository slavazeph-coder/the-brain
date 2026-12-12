import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { makeNeuralEmbeddingTestReceipt } from '../../src/test/neuralEmbeddingFixture.js';

// These are authored contract vectors, never pretrained inference evidence.
const upload = (receipt = makeNeuralEmbeddingTestReceipt(), name = 'authored-fixture.json') => ({
  name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(receipt)),
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('brainsnn:force-brain-2d', '1'));
  await page.goto('/app/research');
  await expect(page.getByTestId('neural-recording-panel')).toBeVisible();
});

test('reviews and compares a local receipt, exports it exactly, and clears failed replacements', async ({ page }, testInfo) => {
  const panel = page.getByTestId('neural-recording-panel');
  const sentBodies: string[] = [];
  page.on('request', (request) => { if (request.postData()) sentBodies.push(request.postData()!); });
  const receipt = makeNeuralEmbeddingTestReceipt();
  await panel.getByLabel('Open embedding receipt').setInputFiles(upload(receipt));
  await expect(panel.getByRole('status')).toContainText('Opened 2 windows');
  await expect(panel).toContainText('Synthetic source');
  await expect(panel).toContainText('Imported result · execution unverified');
  await expect(panel).toContainText('128 values per window');
  await panel.getByRole('button', { name: 'Compare features' }).click();
  await expect(panel.locator('dd').filter({ hasText: /^0\.000000$/ })).toBeVisible();
  await expect(panel.locator('dd').filter({ hasText: /^1\.414214$/ })).toBeVisible();
  const downloaded = page.waitForEvent('download');
  await panel.getByRole('button', { name: 'Download checked receipt' }).click();
  const download = await downloaded;
  expect(JSON.parse(await readFile((await download.path())!, 'utf8'))).toEqual(receipt);
  expect(sentBodies.some((body) => body.includes(receipt.source.recordingId))).toBe(false);
  expect(await page.evaluate((marker) => Object.values(localStorage).some((value) => value.includes(marker)), receipt.source.recordingId)).toBe(false);
  await panel.screenshot({ path: testInfo.outputPath('neural-recording-review.png') });
  const invalid = makeNeuralEmbeddingTestReceipt();
  invalid.usage.commercialUse = true;
  await panel.getByLabel('Open embedding receipt').setInputFiles(upload(invalid));
  await expect(panel.getByRole('alert')).toContainText('Commercial use must be false');
  await expect(panel.getByRole('button', { name: 'Download checked receipt' })).toHaveCount(0);
  await expect(panel.getByText('Cosine similarity', { exact: true })).toHaveCount(0);
  await expect(panel.getByRole('status')).toContainText('No recording result is open');
});

test('rejects an oversized file and clears the preceding source', async ({ page }) => {
  const panel = page.getByTestId('neural-recording-panel');
  await panel.getByLabel('Open embedding receipt').setInputFiles(upload());
  await expect(panel).toContainText('authored-contract-fixture');
  await panel.getByLabel('Open embedding receipt').setInputFiles({
    name: 'oversized.json', mimeType: 'application/json', buffer: Buffer.alloc(2 * 1024 * 1024 + 1, ' '),
  });
  await expect(panel.getByRole('alert')).toContainText('at most 2 MiB');
  await expect(panel.getByText('authored-contract-fixture', { exact: true })).toHaveCount(0);
  await panel.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(panel.getByRole('alert')).toHaveCount(0);
});

test('an older file read cannot replace a newer recording selection', async ({ page }) => {
  await page.evaluate(() => {
    const original = File.prototype.text;
    File.prototype.text = function () {
      if (this.name !== 'delayed.json') return original.call(this);
      return new Promise((resolve, reject) => {
        (window as any).releaseNeuralFixture = () => original.call(this).then(resolve, reject);
      });
    };
  });
  const panel = page.getByTestId('neural-recording-panel');
  await panel.getByLabel('Open embedding receipt').setInputFiles(upload(undefined, 'delayed.json'));
  const next = makeNeuralEmbeddingTestReceipt();
  next.source.recordingId = 'newer-contract-fixture';
  await panel.getByLabel('Open embedding receipt').setInputFiles(upload(next));
  await expect(panel).toContainText('newer-contract-fixture');
  await page.evaluate(async () => { await (window as any).releaseNeuralFixture(); });
  await expect(panel.getByText('authored-contract-fixture', { exact: true })).toHaveCount(0);
  await expect(panel.getByText('newer-contract-fixture', { exact: true })).toBeVisible();
});
