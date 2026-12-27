import {expect, test} from '@playwright/test';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Two distinct synthetic takes. A stripe travels on the left and then right,
// with the order reversed and background brightness changed on the next take.
function fixture(second=false) {
  const dir=mkdtempSync(join(tmpdir(),'room-101-'));
  try {
    const path=join(dir,'private.MOV'), frames=Buffer.alloc(128*128*72,second?45:25);
    for(let i=0;i<72;i++) {
      const x=((i>=36)!==second?96:0)+Math.floor(19*(i%36)/35);
      for(let y=40;y<80;y++) {
        const at=(i*128+y)*128+x;
        frames.fill(second?195:175,at,at+12);
      }
    }
    execFileSync('ffmpeg',['-loglevel','error','-f','rawvideo','-s','128x128','-pix_fmt','gray','-r','12',
      '-i','pipe:0','-c:v','libx264','-threads','1','-g','12','-bf','0','-pix_fmt','yuv420p','-movflags','+faststart',path],{input:frames});
    return {name:'private.MOV',mimeType:'video/quicktime',buffer:readFileSync(path)};
  } finally {rmSync(dir,{recursive:true,force:true});}
}

test('Grace teaches motion from a local take and recognizes the reversed actions with review',async({page})=>{
  test.setTimeout(120000);
  const errors:string[]=[],writes:string[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(r.method()!=='GET'||r.url().includes('private.MOV'))writes.push(r.url());});
  await page.goto('/connect/replay/#room-101');
  await expect(page.locator('#room-camera')).toHaveAttribute('capture','environment');
  await page.locator('#room-camera').setInputFiles(fixture());
  await expect(page.locator('#room-lab')).toBeVisible({timeout:30000});
  await page.locator('#room-count').selectOption('2');
  const rows=page.locator('#room-marks select');
  await rows.nth(0).selectOption('wipe');
  await rows.nth(1).selectOption('pillow');
  await page.locator('#room-learn').click();
  await expect(page.locator('#room-mark-error')).toContainText('permission');
  await page.locator('#room-confirm').check();
  await page.locator('#room-learn').click();
  await expect(page.locator('#room-status')).toContainText('2 simulated');
  await page.locator('#room-profile').selectOption('limited');
  await expect(page.locator('#room-status')).toContainText('2 held');
  const pending=page.waitForEvent('download');
  await page.locator('#room-export').click();
  const file=await pending, content=readFileSync(await file.path(),'utf8');
  expect(content).not.toMatch(/private\.MOV|sha256|blob:|base64|motionGrid/);
  expect(JSON.parse(content)).toMatchObject({source:'local-video',principal:'Grace',hardwareAuthorized:false,
    summary:{held:2,simulationMs:0},steps:[{skill:'wipe'},{skill:'pillow'}]});
  await page.locator('#room-next').setInputFiles(fixture(true));
  await expect(page.locator('#room-rematch')).toContainText('2 of 2',{timeout:30000});
  await expect(rows.nth(0)).toHaveValue('pillow');
  await expect(rows.nth(1)).toHaveValue('wipe');
  await expect(page.locator('#room-confirm')).not.toBeChecked();
  await expect(page.locator('#room-export')).toBeDisabled();
  await page.locator('#room-confirm').check();
  await page.locator('#room-learn').click();
  await page.locator('#room-edit').click();
  await page.locator('#room-marks input').first().fill('5.9');
  await page.locator('#room-confirm').check();
  await page.locator('#room-learn').click();
  await expect(page.locator('#room-mark-error')).not.toBeEmpty();
  await expect(page.locator('#room-ready')).toBeHidden();
  await page.locator('#room-reset').click();
  await expect(page.locator('#room-replay')).not.toHaveAttribute('src',/.+/);
  await expect(page.locator('#room-video')).not.toHaveAttribute('src',/.+/);
  await expect(page.locator('#room-status')).toHaveText('5 simulated · 1 held');
  expect(writes).toEqual([]);expect(errors).toEqual([]);
});

test('Room 101 holds personal items and respects site isolation and hand changes',async({page})=>{
  const errors:string[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto('/connect/replay/');
  await page.locator('#room-link').click();
  await expect(page.locator('#room-skills button')).toHaveCount(6);
  await page.locator('#room-view').click();
  await page.locator('#room-play').click();
  await expect(page.locator('#room-play')).toHaveText('Pause lesson');
  await page.locator('#room-scrub').fill('32000');
  await expect(page.locator('#room-focus')).toContainText('untouched');
  await page.locator('#room-condition').selectOption('occupied');
  await expect(page.locator('#room-status')).toHaveText('0 simulated · 6 held');
  await page.locator('#room-condition').selectOption('clear');
  await page.locator('#room-profile').selectOption('limited');
  await expect(page.locator('#room-status')).toHaveText('2 simulated · 4 held');
  await page.locator('#worksite-lesson summary').click();
  await page.locator('#worksite-lesson select').first().selectOption('blocked');
  await expect(page.locator('.ws-result')).toContainText('Held for staff');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  await page.locator('a[href="#linen-demo"]').click();
  await expect(page.locator('#title')).toBeVisible();
  await expect(page.locator('#room-101')).toBeEmpty();
  await page.locator('#goal').fill('Teach the humanoid to clean Room 101');
  await page.locator('#ask [type=submit]').click();
  await expect(page.locator('#room-status')).toHaveText('5 simulated · 1 held');
  expect(errors).toEqual([]);
});
