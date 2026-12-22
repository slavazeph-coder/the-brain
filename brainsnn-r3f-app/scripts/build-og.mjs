// Makes public/og-image.png (1200x630), the picture people see when a BrainSNN link is shared.
//
//   node scripts/build-og.mjs
//
// It draws with the Chromium the end-to-end tests use and the two fonts already in this project, so it needs no network
// and nothing extra installed. Set CHROMIUM_PATH to use another Chromium. The committed PNG is what ships; the build and
// CI never run this. The words come from src/lib/northStar.js: when they change, run this again.
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { NORTH_STAR } from '../src/lib/northStar.js';

const file = (path) => readFileSync(new URL(path, import.meta.url));
const font = (path) => `url(data:font/woff2;base64,${file(path).toString('base64')}) format('woff2')`;
const [ask, answer] = NORTH_STAR.line.split(/(?<=\.)\s+/);

// The hotel plan from the homepage (HotelPlan in src/app/FrontDoor.jsx): a cart blocks the hall, the route goes round it.
const plan = `<svg viewBox="-1 0 422 284" width="446">
  <g fill="#162c3a" stroke="#315264" stroke-width="1.5">
    <rect y="12" width="110" height="102" rx="5"/><rect y="166" width="110" height="102" rx="5"/>
    <rect x="310" y="12" width="110" height="102" rx="5"/><rect x="310" y="166" width="110" height="102" rx="5"/>
    <rect x="162" y="48" width="96" height="66" rx="5"/><rect x="162" y="166" width="96" height="66" rx="5"/>
  </g>
  <g fill="none" stroke-linecap="round" stroke-width="6">
    <path stroke="#ffbd77" stroke-dasharray="4 12" d="M123 140H302"/>
    <path stroke="#68eaff" d="M32 140H104Q139 140 139 105V48Q139 24 163 24H257Q281 24 281 48V105Q281 140 316 140H387"/>
  </g>
  <circle cx="32" cy="140" r="14" fill="#113643" stroke="#68eaff" stroke-width="3"/><circle cx="32" cy="140" r="6" fill="#68eaff"/>
  <circle cx="387" cy="140" r="9" fill="#071a26" stroke="#68eaff" stroke-width="5"/>
  <rect x="198" y="120" width="24" height="40" rx="4" fill="#ffbd77"/>
</svg>`;

const html = `<!doctype html><meta charset="utf-8"><style>
@font-face { font-family: Newsreader; font-weight: 300; src: ${font('../node_modules/@fontsource/newsreader/files/newsreader-latin-300-normal.woff2')}; }
@font-face { font-family: Inter; font-weight: 100 900; src: ${font('../public/brand/fonts/inter-latin-wght-normal.woff2')}; }
* { box-sizing: border-box; margin: 0; }
body { width: 1200px; height: 630px; padding: 58px 64px; background: #06060a; color: #e9eef5; font-family: Inter; display: flex; flex-direction: column; }
header { display: flex; align-items: center; gap: 16px; font-size: 32px; font-weight: 700; }
header i { display: grid; place-items: center; width: 56px; height: 56px; border-radius: 16px; background: linear-gradient(145deg, #68eaff, #947cff); color: #041016; font-style: normal; font-weight: 800; }
main { flex: 1; display: grid; grid-template-columns: 1fr 446px; gap: 40px; align-items: center; }
h1 { font: 300 84px/1 Newsreader; letter-spacing: -.012em; text-wrap: balance; }
h1 span { display: block; }
p { margin-top: 28px; color: #a9b4c2; font-size: 27px; line-height: 1.4; }
</style>
<header><i>B</i>BrainSNN</header>
<main><div><h1>${ask} <span>${answer}</span></h1><p>What is there. How we know.<br>What is still missing.</p></div>${plan}</main>`;

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await page.setContent(html);
await page.evaluate(() => document.fonts.ready);
const png = await page.screenshot();
await browser.close();
writeFileSync(new URL('../public/og-image.png', import.meta.url), png);
console.log('Wrote public/og-image.png', png.length, 'bytes');
