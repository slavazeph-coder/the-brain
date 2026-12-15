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
  const layout = await panel.evaluate((element) => {
    const bounds = (node: Element | null) => {
      if (!node) return null;
      const rect = node.getBoundingClientRect();
      return {
        left: rect.left, right: rect.right, width: rect.width, height: rect.height,
        clientWidth: node.clientWidth, scrollWidth: node.scrollWidth,
        gridTemplateColumns: getComputedStyle(node).gridTemplateColumns,
      };
    };
    return {
      viewport: {
        innerWidth: window.innerWidth,
        clientWidth: document.documentElement.clientWidth,
        visualWidth: window.visualViewport?.width,
        devicePixelRatio: window.devicePixelRatio,
      },
      panel: bounds(element)!,
      workspace: bounds(element.parentElement),
      decoder: bounds(document.querySelector('[data-testid="decoder-transcript-panel"]')),
    };
  });
  await testInfo.attach('neural-recording-layout', {
    body: Buffer.from(JSON.stringify(layout, null, 2)), contentType: 'application/json',
  });
  // A tall element capture under mobile emulation can combine a device-pixel
  // clip with the current visual viewport. Preserve actual viewport evidence
  // at two review positions, with geometry measured independently above.
  for (const [name, heading] of [
    ['header', 'Neural recordings'], ['comparison', 'Compare two windows'],
  ]) {
    const target = panel.getByRole('heading', { name: heading, exact: true });
    await target.evaluate((element) => {
      element.scrollIntoView({ block: 'start', behavior: 'instant' });
      window.scrollBy({ top: -100, behavior: 'instant' });
    });
    await expect(target).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath(`neural-recording-review-${name}.png`), scale: 'css' });
  }
  const viewportWidth = page.viewportSize()!.width;
  expect(layout.panel.left).toBeGreaterThanOrEqual(-1);
  expect(layout.panel.right).toBeLessThanOrEqual(viewportWidth + 1);
  expect(layout.panel.width).toBeLessThanOrEqual(viewportWidth + 1);
  expect(layout.panel.scrollWidth).toBeLessThanOrEqual(layout.panel.clientWidth + 1);
  expect(layout.decoder!.left).toBeGreaterThanOrEqual(-1);
  expect(layout.decoder!.right).toBeLessThanOrEqual(viewportWidth + 1);
  expect(layout.decoder!.scrollWidth).toBeLessThanOrEqual(layout.decoder!.clientWidth + 1);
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
