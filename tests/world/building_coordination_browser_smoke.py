"""The building-scale coordination study in the built Workspace, on a desktop and a phone width.

Runs the real study in its module worker, then checks the page against an independent Node run of the same
engine: the counts shown, the instances the 3D view drew, the clash markers of each round, the downloads and the
AI section's honest "not configured" state. Every non-GET request is blocked, so the study cannot upload anything.
"""
from __future__ import annotations

import argparse
import csv
from functools import partial
import io
import json
import os
from pathlib import Path
import subprocess
from threading import Thread

from playwright.sync_api import expect, sync_playwright
from stereo_depth_browser_smoke import PUBLIC, QuietHandler, StaticServer
from trade_coordination_browser_smoke import download, no_overflow


ROOT = Path(__file__).resolve().parents[2]
ENGINE = PUBLIC / 'world/building-coordination.mjs'


def expected():
    script = f"""
      import {{ runBuildingCoordination }} from {json.dumps(ENGINE.as_uri())};
      const r = runBuildingCoordination();
      console.log(JSON.stringify({{ components: r.quantities.components, raised: r.conflicts.raised, open: r.conflicts.open,
        iterations: r.iterations, heads: r.quantities.terminals.heads, hangers: r.quantities.hangers,
        perRound: r.rounds.map(x => x.issues.length), byLevel3: r.rounds[0].issues.filter(i => i.level === 3).length }}));
    """
    out = subprocess.run(['node', '--input-type=module', '-e', script], check=True, capture_output=True, text=True, timeout=120)
    return json.loads(out.stdout)


def number(text):
    return int(text.replace(',', ''))


def painted(page, stage):
    """Distinct colours in the WebGL canvas (it keeps its drawing buffer), so a blank or black view fails."""
    return stage.evaluate("""el => { const c = el.querySelector('canvas'); if (!c) return 0;
      const probe = document.createElement('canvas'); probe.width = 96; probe.height = 64;
      const ctx = probe.getContext('2d'); ctx.drawImage(c, 0, 0, 96, 64);
      const d = ctx.getImageData(0, 0, 96, 64).data, seen = new Set();
      for (let i = 0; i < d.length; i += 4) seen.add((d[i] >> 3) << 10 | (d[i + 1] >> 3) << 5 | (d[i + 2] >> 3));
      return seen.size; }""")


def smoke(browser, origin, output, width, browser_name, want):
    page = browser.new_page(viewport={'width': width, 'height': 900 if width > 700 else 844}, accept_downloads=True)
    errors, writes = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))

    def read_only(route):
        if route.request.method not in ('GET', 'HEAD', 'OPTIONS'):
            writes.append(route.request.url)
            route.abort()
        else:
            route.continue_()

    page.route('**/*', read_only)
    page.goto(origin + '/world/index.html?nosw=1&open=trade-coordination', wait_until='domcontentloaded')
    study = page.locator('[data-building-study]')
    action = lambda key: study.locator(f'[data-building-action="{key}"]')
    stage = study.locator('[data-building-stage]')
    label = study.locator('[data-building-round-label]')
    try:
        expect(study).to_be_visible(timeout=20000)
        for chip in ['Synthetic building', 'Rule-based specialists', 'Every count from the geometry']:
            expect(study.locator('.building-honesty')).to_contain_text(chip)
        action('run').click()
        expect(study.locator('[data-building-status]')).to_contain_text('found and resolved', timeout=90000)
        expect(study.locator('[data-building-results]')).to_be_visible()

        tiles = {t.locator('b').inner_text(): t.inner_text() for t in study.locator('[data-building-stats] span').all()}
        shown = {text.split('\n', 1)[1].strip(): number(value) for value, text in tiles.items() if value.replace(',', '').isdigit()}
        assert shown['components drawn and counted'] == want['components'], shown
        assert shown['sprinkler heads'] == want['heads'], shown
        assert shown['hangers and riser clamps'] == want['hangers'], shown
        assert any(k.startswith('clashes found') and v == want['raised'] for k, v in shown.items()), shown

        # The final model: every counted component is an instance in the view, and no clash marker is left.
        expect(stage).to_have_attribute('data-drawn', str(want['components']), timeout=20000)
        expect(stage).to_have_attribute('data-clashes', '0')
        expect(label).to_contain_text('no clashes')
        stage.scroll_into_view_if_needed()
        page.wait_for_timeout(400)
        assert painted(page, stage) > 40, 'the 3D view drew the building'
        stage.screenshot(path=str(output / f'building-{browser_name}-{width}-final.png'))

        # Round 1 replays the specialists' first designs with every clash marked.
        study.locator('[data-building-round]').fill('1')
        expect(label).to_contain_text("first designs")
        expect(stage).to_have_attribute('data-clashes', str(want['perRound'][0]))
        stage.screenshot(path=str(output / f'building-{browser_name}-{width}-round1.png'))
        study.locator('[data-building-level]').select_option('3')
        expect(stage).to_have_attribute('data-clashes', str(want['byLevel3']))
        action('plan').click()
        drawn_level = int(stage.get_attribute('data-drawn'))
        assert 0 < drawn_level < want['components'] / 4, drawn_level
        study.locator('[data-building-system="sprinkler"]').uncheck()
        assert int(stage.get_attribute('data-drawn')) < drawn_level
        study.locator('[data-building-system="sprinkler"]').check()
        study.locator('[data-building-level]').select_option('')
        study.locator('[data-building-round]').fill(str(len(want['perRound'])))
        expect(stage).to_have_attribute('data-drawn', str(want['components']))

        log = study.locator('[data-building-log] li')
        expect(log).to_have_count(len(want['perRound']))
        expect(log.first).to_contain_text('Specialists:')
        expect(log.last).to_contain_text('ceiling voids are clear')
        expect(study.locator('[data-building-checks] li.pass')).to_have_count(5)

        summary, name = download(page, action('summary'))
        data = json.loads(summary)
        assert name == 'building-study-summary.json' and data['synthetic'] is True and data['agents'] == 'rule-based', name
        assert data['quantities']['components'] == want['components']
        clashes, _ = download(page, action('issues'))
        rows = list(csv.reader(io.StringIO(clashes.decode())))
        assert len(rows) - 1 == sum(want['perRound']), len(rows)
        quantities, _ = download(page, action('quantities'))
        assert f"components,{want['components']}" in quantities.decode()

        expect(study.locator('[data-building-ai-availability]')).to_contain_text('No AI reviewer is configured')
        study.locator('[data-building-consent]').check()
        expect(action('ai')).to_be_disabled()

        no_overflow(page, study)
        study.screenshot(path=str(output / f'building-{browser_name}-{width}-study.png'))
        assert not writes, writes
        assert not errors, errors
    finally:
        page.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, default=ROOT / 'output/playwright/world')
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    assert (PUBLIC / 'world/twin-renderer.js').exists(), 'Build the app first (npm run build) so the 3D bundle exists.'
    want = expected()
    assert want['open'] == 0 and want['iterations'] >= 1, want
    server = StaticServer(('127.0.0.1', 0), partial(QuietHandler, directory=str(PUBLIC)))
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser_names = [name.strip() for name in os.environ.get('WORLD_BROWSERS', 'chromium').split(',') if name.strip()]
            assert browser_names and all(name in ('chromium', 'webkit') for name in browser_names), 'WORLD_BROWSERS accepts chromium,webkit.'
            for browser_name in browser_names:
                launch = dict(headless=True)
                if browser_name == 'chromium':
                    launch['args'] = ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
                    executable = os.environ.get('BROWSER_EXECUTABLE') or os.environ.get('PLAYWRIGHT_CHROMIUM_PATH')
                    if executable:
                        launch['executable_path'] = executable
                browser = getattr(pw, browser_name).launch(**launch)
                try:
                    for width in [1360, 390]:
                        smoke(browser, f'http://127.0.0.1:{server.server_port}', args.output, width, browser_name, want)
                        print(f'building study: {browser_name} {width}px ok')
                finally:
                    browser.close()
    finally:
        server.shutdown()
        server.server_close()


if __name__ == '__main__':
    main()
