import { expect, test, type Page, type Locator } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function downloadJson(page: Page, button: Locator) {
  const download = page.waitForEvent('download');
  await button.click();
  return JSON.parse(await readFile(await (await download).path(), 'utf8'));
}

test('Grace links a successful camera traversal and holds a missing handoff without carrying approval', async ({ page }) => {
  await page.goto('/connect/replay/');
  const panel=page.locator('#multicam-trial');
  const run=panel.locator('[data-multicam-run]');
  const review=panel.locator('[data-multicam-review]');
  const fileButton=panel.locator('[data-multicam-download]');
  const transfer=page.locator('#receipt');
  const feedback=page.locator('#tracking-review');
  await panel.getByText('Public warehouse validation · hold').click();
  await expect(panel.locator('[data-multicam-benchmark]')).toContainText('69.8%');
  await expect(panel.locator('[data-multicam-benchmark]')).toContainText('HOLD');
  const before=await downloadJson(page,transfer);

  await run.click();
  await expect(review).toBeEnabled();
  const supported=await downloadJson(page,fileButton);
  expect(supported).toMatchObject({planId:before.id,receiptId:before.receiptId,source:'simulation',cameraCount:3,
    metrics:{idf1:1,idSwitches:0},outcome:{status:'complete',delivery:{confirmedTraversals:1}}});
  await review.click();
  await expect(feedback).toContainText('One simulated traversal confirmed');
  const first=await downloadJson(page,transfer);
  expect(first).toMatchObject({id:before.id,decision:'pending',outcome:null,trackingFeedback:{fromPlanId:before.id,reportId:supported.reportId,outcome:'complete'}});
  await page.locator('#approve').click();
  await expect(page.locator('#decision')).toContainText('approved');

  await panel.locator('[data-multicam-scenario]').selectOption('dropout');
  await run.click();
  await expect(review).toBeEnabled();
  const lost=await downloadJson(page,fileButton);
  expect(lost.outcome).toMatchObject({status:'hold',delivery:{confirmedTraversals:0,elapsedSeconds:null}});
  await review.click();
  await expect(page.locator('#state')).toHaveText('On hold');
  await expect(page.locator('#approve')).toBeHidden();
  await expect(feedback).toContainText('could not confirm a complete traversal');
  const held=await downloadJson(page,transfer);
  expect(held.id).not.toBe(before.id);
  expect(held).toMatchObject({decision:'held',outcome:null,config:{trips:24,targetMinutes:35,budget:10,withoutHelp:true,cart:'unknown'},
    trackingFeedback:{fromPlanId:before.id,fromReceiptId:before.receiptId,reportId:lost.reportId,outcome:'hold'}});
  const retained=await downloadJson(page,feedback.getByRole('button',{name:'Download reviewed camera evidence'}));
  expect(retained.reportId).toBe(lost.reportId);

  const continuity=page.locator('#continuity-panel');
  await continuity.locator('[data-continuity-run]').click();
  const handoff=await downloadJson(page,continuity.locator('[data-continuity-download]'));
  expect(handoff).toMatchObject({planId:held.id,receiptId:held.receiptId,reviewedDecision:'held',modelQualification:'camera-dropout',
    mission:{trips:24,targetMinutes:35,budget:10,withoutHelp:true},
    trackingReference:{planId:before.id,receiptId:before.receiptId,reportId:lost.reportId,outcome:'hold'}});
  expect(handoff.robotRuns.every((row:{status:string})=>row.status==='hold')).toBe(true);
  expect(handoff.modelRuns.every((row:{action:string;contextSha256:string;accepted:boolean;mutationRejected:boolean})=>
    row.action==='hold-and-review' && row.contextSha256===handoff.contextSha256 && row.accepted && row.mutationRejected)).toBe(true);

  const crumb=page.locator('#continuity');
  await expect(crumb.getByRole('button',{name:'Test handoff'})).toBeHidden();
  await page.locator('[data-cart=blocked]').click();
  await expect(page.locator('#state')).toHaveText('Meets target');
  await expect(crumb.getByRole('button',{name:'Test handoff'})).toBeHidden();
  await expect(crumb.getByRole('button',{name:'Save handoff file'})).toBeHidden();
  await page.locator('[data-cart=clear]').click();
  await expect(page.locator('#decision')).toContainText('pending');
  expect(await downloadJson(page,transfer)).toMatchObject({decision:'pending',outcome:null,trackingFeedback:{reportId:lost.reportId}});
  await page.locator('[data-goal="45 minutes"]').click();
  expect(await downloadJson(page,transfer)).not.toHaveProperty('trackingFeedback');
  await page.locator('#reset').click();
  await expect(crumb.getByRole('button',{name:'Test handoff'})).toBeVisible();
  await expect(crumb.getByRole('button',{name:'Save handoff file'})).toBeHidden();
});

test('camera history survives a same-tab refresh as prior evidence, never as a fresh approval', async ({ page }) => {
  await page.goto('/connect/replay/');
  const panel=page.locator('#multicam-trial');
  await panel.locator('[data-multicam-run]').click();
  await panel.locator('[data-multicam-review]').click();
  await expect(page.locator('#tracking-review')).toContainText('Camera evidence reviewed');
  await page.reload();
  await expect(page.locator('#tracking-review')).toContainText('Previous camera review');
  await expect(page.locator('#decision')).toContainText('pending');
  expect(await downloadJson(page,page.locator('#receipt'))).not.toHaveProperty('trackingFeedback');
});
