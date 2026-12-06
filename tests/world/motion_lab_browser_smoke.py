"""Run against a served World Builder checkout. Uses Playwright and local authored examples only."""
import argparse
import json
from pathlib import Path
from playwright.sync_api import sync_playwright


def main():
    p=argparse.ArgumentParser();p.add_argument('--url',default='http://127.0.0.1:8765/world/motion-lab.html');p.add_argument('--chromium-executable',default=None);p.add_argument('--browser',choices=['chromium','webkit'],default='chromium');args=p.parse_args()
    with sync_playwright() as playwright:
        options={'headless':True};
        if args.browser=='chromium':options.update(executable_path=args.chromium_executable,args=['--no-sandbox'])
        browser=getattr(playwright,args.browser).launch(**options)
        for width in (1360,390):
            page=browser.new_page(viewport={'width':width,'height':900},has_touch=width==390,accept_downloads=True)
            errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
            page.goto(args.url);page.locator('#plan').click();page.get_by_text('Comparison complete.',exact=True).wait_for(timeout=20000)
            assert page.locator('#result').is_visible();assert 'Found' in page.locator('#metrics').inner_text();assert 'Not run' in page.locator('#metrics').inner_text()
            page.locator('#replay-kind').select_option('baseline');baseline_max=float(page.locator('#time').get_attribute('max'))
            page.locator('#replay-kind').select_option('schedule');schedule_max=float(page.locator('#time').get_attribute('max'));assert schedule_max>baseline_max
            with page.expect_download() as info:page.locator('#export').click()
            bundle=json.loads(Path(info.value.path()).read_text());assert bundle['graceHandoff']['executionAuthorized'] is False;assert bundle['report']['baseline']['makespanS']==baseline_max;assert bundle['report']['schedule']['makespanS']==schedule_max
            page.locator('#scene').fill('{bad json');assert not page.locator('#result').is_visible();page.locator('#plan').click();page.wait_for_function("document.querySelector('#plan').disabled === false");assert not page.locator('#result').is_visible()
            page.locator('#example').click();page.locator('#campaign').click();page.get_by_text('Campaign complete.',exact=True).wait_for(timeout=20000);assert page.locator('#campaign-table tr').count()==12
            assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth+1')
            with page.expect_download() as info:page.locator('#campaign-export').click()
            assert len(json.loads(Path(info.value.path()).read_text())['rows'])==12
            assert not errors,errors;print(f'{args.browser} {width}px: comparison, replay, downloads, stale-state clearing, bad JSON, campaign and layout passed');page.close()
        browser.close()

if __name__=='__main__':main()
