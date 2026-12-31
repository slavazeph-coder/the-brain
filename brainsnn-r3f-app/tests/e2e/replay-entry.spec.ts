import { expect, test } from '@playwright/test';

test('BrainSNN and XIO Connect both link to the full hotel simulation', async ({ page }) => {
  for (const path of ['/', '/connect/']) {
    await page.goto(path);
    if (path === '/') await page.getByRole('button', { name: 'Open menu' }).click();
    const start = page.getByRole('link', { name: 'Try the hotel with Grace' });
    await expect(start).toHaveAttribute('href', '/connect/replay/');
    await start.click();
    await expect(page.locator('#title')).toHaveText('Hotel linen run');
    await expect(page.locator('#mission')).toContainText('24 deliveries in 35 minutes');
    await expect(page.locator('#agent-title')).toContainText('Grace');
  }
});

test('Site Rehearsal passes only the selected route to Replay in this tab', async ({ page }) => {
  await page.goto('/world/site-rehearsal.html');
  await page.getByRole('button', { name: 'Add delivery pallet' }).click();
  await expect(page.locator('#route-state')).toHaveText('Reroute');
  // Inspect the transfer before Replay consumes it. No map or settings belong in the URL.
  const key = 'brainsnn.replay.site.v1';
  await page.addInitScript(key => {
    window['routeInput'] = JSON.parse(sessionStorage.getItem(key) || 'null');
  }, key);
  await page.getByRole('button', { name: 'Test this route with Grace' }).click();
  await expect(page.locator('#title')).toHaveText('Site replay');
  await expect(page).toHaveURL('/connect/replay/');
  await expect(page.locator('#provenance')).toContainText('East pump hall');
  await expect(page.locator('#sensor-trial')).toBeHidden();
  await expect(page.locator('#sensor-link')).toBeHidden();
  await expect(page.locator('#cart-lock-panel')).toBeHidden();
  await expect(page.locator('#multicam-trial')).toBeHidden();
  await expect(page.locator('#continuity-panel')).toBeHidden();
  await expect(page.locator('[data-cart="blocked"]')).toHaveAttribute('aria-pressed', 'true');
  const transfer = await page.evaluate(() => window['routeInput']);
  expect(Object.keys(transfer).sort()).toEqual(['additions', 'goal', 'robot', 'schema', 'world']);
  expect(transfer.additions).toHaveLength(1);
  expect(await page.evaluate(key => sessionStorage.getItem(key), key)).toBeNull();
});
