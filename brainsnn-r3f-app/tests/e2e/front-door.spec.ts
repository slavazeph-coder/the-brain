import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { readFileSync } from 'node:fs';

test('compare a hall, run the hotel, move the cart and reset without navigating', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.goto('/');
  const slider = page.getByRole('slider', { name: 'Compare physical and digital views' });
  await expect(slider).toHaveValue('50');
  await expect(page.getByRole('heading', {level:1})).toHaveText('From physical to digital.');
  await expect(page.locator('.fd-compare img')).toHaveCount(2);
  await expect.poll(() => page.locator('.fd-compare img').evaluateAll(images =>
    images.every(el => (el as HTMLImageElement).naturalWidth > 0))).toBe(true);
  await slider.press('Home');
  await expect(slider).toHaveValue('0');
  await slider.press('End');
  await expect(slider).toHaveValue('100');
  const start = page.getByRole('button', { name: 'Run demo' });
  await expect(start).toBeInViewport();
  await start.click();
  const result = page.getByRole('status');
  await expect(result).toContainText('29.0 m');
  await page.getByRole('button', {name:'Pause route'}).click();
  await page.getByRole('button', {name:'Top view'}).click();
  await page.getByRole('button', {name:'Play route'}).click();
  await page.getByRole('button', {name:'Replay route'}).click();
  await page.getByRole('button', {name:'Move the cart'}).click();
  await expect(result).toContainText('17.8 m');
  await expect(result).toContainText('11.2 m');
  await expect(page.locator('.fd-cart')).toHaveCount(0);
  await page.getByRole('button', {name:'Put the cart back'}).click();
  await expect(page.locator('.fd-cart')).toHaveCount(1);
  await page.getByRole('button', {name:'Start over'}).click();
  await expect(slider).toHaveValue('50');
  await expect(start).toBeFocused();
  await expect(page).toHaveURL('/');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test('the hotel also works with reduced motion and a keyboard', async ({ page }) => {
  await page.emulateMedia({ reducedMotion:'reduce' });
  await page.goto('/');
  await page.getByRole('button', {name:'Open menu'}).click();
  await expect(page.getByRole('link', {name:'Open workspace'})).toHaveAttribute('href','/world/');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const run = page.getByRole('button', {name:'Run demo'});
  await run.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', {name:'Play route'})).toBeVisible();
  await expect(page.getByRole('status')).toContainText('29.0 m');
  const audit = await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa']).analyze();
  expect(audit.violations).toEqual([]);
});

test('a sample photo transfers locally only after the visitor continues', async ({page}) => {
  const uploads: string[] = [];
  page.on('request', req => {
    if (/\/v1\/(uploads|jobs)/.test(req.url()) || req.postData()?.includes('private-room.png')) uploads.push(req.url());
  });
  await page.goto('/');
  await page.getByRole('button', {name:'Use my space'}).click();
  const picker = page.locator('input[type=file]');
  const photo = { name:'private-room.png', mimeType:'image/png', buffer:readFileSync('public/world/examples/stereo/left.png') };
  await picker.setInputFiles(Array(9).fill(photo));
  await expect(page.getByRole('alert')).toContainText('up to eight');
  await picker.setInputFiles(photo);
  await expect(page.getByRole('img', {name:'Photo 1'})).toBeVisible();
  await expect(page).toHaveURL('/');
  await page.getByRole('button', {name:'Open in workspace'}).click();
  await expect(page.locator('#workspace-project-basis')).toHaveText('YOUR SOURCE', {timeout:25000});
  await expect(page.locator('.source-row [data-source]').filter({hasText:photo.name})).toHaveCount(1);
  expect(page.url()).not.toContain(photo.name);
  expect(uploads).toEqual([]);
});
