import {test, expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';

// A deterministic, non-personal portrait QuickTime fixture with a central pause.
// Requires FFmpeg with libx264. No access to a camera or outside service.
function recording() {
  // Write a regular QuickTime index. Fragmented stdout files can report
  // a shorter duration in WebKit, cutting off the return leg.
  const dir = mkdtempSync(join(tmpdir(),'grace-mov-'));
  try {
    const file=join(dir,'private-test.MOV');
    execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i','testsrc2=s=180x320:r=12:d=3',
      '-filter_complex','[0:v]split=2[a][b];[a][b]freezeframes=first=12:last=26:replace=12',
      '-c:v','libx264','-pix_fmt','yuv420p','-bf','0','-g','12','-movflags','+faststart',file]);
    return {name:'private-test.MOV',mimeType:'video/quicktime',buffer:readFileSync(file)};
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
}

test('Grace compares a reviewed local clip, drops obsolete evidence and never sends the recording', async({page})=>{
  const errors:string[]=[], writes:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto('/connect/replay/#task-trial');
  await expect(page.locator('#task-answer')).toContainText('Both brands tie');
  expect(await page.locator('#task-record').getAttribute('capture')).toBe('environment');
  page.on('request',r=>{if (r.method()!=='GET' || r.url().includes('private-test')) writes.push(r.method()+' '+r.url());});
  const clip=recording();
  await page.locator('#task-record').setInputFiles(clip);
  await expect(page.locator('#task-review')).toBeVisible({timeout:20000});
  await expect(page.locator('#task-study')).toBeHidden();
  await expect(page.locator('#task-message')).toContainText('180 × 320');
  await expect(page.locator('#task-cue')).toContainText('possible pause');
  await expect(page.locator('#task-times [name=endSec]')).toHaveValue('3');
  await page.locator('#task-kind').selectOption('towels');
  await page.locator('#task-marks .primary').click();
  await expect(page.locator('#task-baseline')).toContainText('Towels');
  await expect(page.locator('#task-answer')).toContainText('no eligible');
  const pending=page.waitForEvent('download');
  await page.locator('#task-export').click();
  const file=await pending;
  const contents=await readFile(await file.path(),'utf8');
  const result=JSON.parse(contents);
  expect(result).toMatchObject({principal:'Grace',executionAllowed:false,hardwareCommands:false,
    evidence:{source:'video',reviewed:true,sha256:createHash('sha256').update(clip.buffer).digest('hex')}});
  expect(result.rows.map((r:{brand:string})=>r.brand)).toEqual(['Keenon','Pudu']);
  expect(contents).not.toMatch(/private-test|blob:|base64|data:video/);
  expect(writes).toEqual([]);
  await page.locator('#task-times [name=handoffSec]').fill('0');
  await expect(page.locator('#task-study')).toBeHidden();
  await page.locator('#task-marks .primary').click();
  await expect(page.locator('#task-message')).toContainText('in that order');
  await page.locator('#task-clear').click();
  await expect(page.locator('#task-preview')).not.toHaveAttribute('src',/./);
  await page.locator('#task-file').setInputFiles({name:'bad.mov',mimeType:'video/quicktime',buffer:Buffer.from('not a movie container')});
  await expect(page.locator('#task-message')).toContainText('Choose a local');
  await expect(page.locator('#task-results')).toBeHidden();
  await page.locator('#task-file').setInputFiles(clip);
  await page.locator('#reset').click();
  await expect(page.locator('#task-review')).toBeHidden();
  await expect(page.locator('#task-source')).toContainText('Illustrative');
  expect(errors).toEqual([]);
});

test('Grace recalculates costs and route eligibility on quote changes, holds, and narrower corridors',async({page})=>{
  const errors:string[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto('/connect/replay/#task-trial');
  const panel=page.locator('#task-trial'),answer=panel.locator('#task-answer');
  await expect(answer).toContainText('$611.72');
  await expect(panel.locator('[data-robot=Keenon]')).toContainText('57.6 h');
  await panel.locator('#task-brands [data-brand=Pudu]').click();
  await panel.locator('#task-play').click();
  await expect(panel.locator('#task-play')).toHaveText('Pause route');
  await panel.locator('#task-position').fill('1000');
  await expect(panel.locator('#task-leg')).toContainText('Pudu · Returned');
  await panel.locator('#task-playback summary').click();
  await panel.locator('#task-lookahead').selectOption('0.8');
  await panel.locator('#task-track').click();
  await expect(panel.locator('#task-track-result')).toContainText('Reached the handoff');
  await panel.locator('[name=scenario]').selectOption('tight-passage');
  await expect(answer).toContainText('reviewing Keenon');
  await expect(panel.locator('[data-robot=Pudu]')).toContainText('On hold');
  await expect(panel.locator('#task-brands [data-brand=Pudu]')).toHaveCount(0);
  await panel.locator('[name=scenario]').selectOption('standard');
  await panel.locator('#task-assumptions summary').click();
  await panel.locator('[name=keenonMonthlyUsd]').fill('500');
  await expect(answer).toContainText('reviewing Pudu');
  await panel.locator('[name=reclaimPercent]').fill('0');
  await expect(answer).toContainText('no eligible');
  await expect(panel.locator('[data-robot=Pudu]')).toContainText('extra cost');
  await panel.locator('[name=robots]').fill('');
  await expect(panel.locator('#task-results')).toBeHidden();
  await expect(panel.locator('#task-error')).toContainText('Complete');
  await panel.locator('[name=robots]').fill('2');
  await page.locator('[data-fault=stop]').click();
  await expect(answer).toContainText('on hold');
  await expect(panel.locator('#task-playback')).toBeHidden();
  await expect(panel.locator('[data-robot] strong')).toHaveCount(0);
  await page.locator('#reset').click();
  await expect(answer).toContainText('Both brands tie');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
  expect(errors).toEqual([]);
});
