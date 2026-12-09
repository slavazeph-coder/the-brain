"""Actual integrated plan edits, review checkpoints and local worker route search.

The authored fixture has one service connection and a bounded rectangular source.
No model, planner, receipt or rendered geometry response is mocked.
"""
from functools import partial
import argparse
import json
import os
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright, expect
from stereo_depth_browser_smoke import PUBLIC, QuietHandler, StaticServer
from trade_coordination_browser_smoke import no_overflow, download

ROOT = Path(__file__).resolve().parents[2]


def smoke(browser, origin, output, width, name):
    context = browser.new_context(viewport={'width': width, 'height': 900 if width > 600 else 844},
                                  has_touch=width < 600, reduced_motion='reduce', accept_downloads=True)
    page = context.new_page()
    errors, writes = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))

    def readonly(route):
        if route.request.method not in ('GET', 'HEAD', 'OPTIONS'):
            writes.append(route.request.url)
            route.abort()
        else:
            route.continue_()

    page.route('**/*', readonly)
    page.goto(origin + '/world/index.html?nosw=1&open=trade-coordination', wait_until='domcontentloaded')
    panel = page.locator('#layer-panel-coordination')
    design = panel.locator('[data-trade-design]')
    plan = design.locator('[data-plan-review]')
    action = lambda key: plan.locator(f'[data-plan-action="{key}"]')
    field = lambda key: plan.locator(f'[data-plan-field="{key}"]')
    status = plan.locator('[data-plan-status]')
    run = design.locator('[data-design-action="local"]')
    try:
        expect(panel).to_be_visible(timeout=25000)
        fixture = page.evaluate("""async () => {
          const {normalizeCoordination}=await import('/world/trade-coordination.mjs');
          const {blankTradeContext,tradeModelSha256}=await import('/world/trade-design.mjs');
          const model=normalizeCoordination({schema:'brainsnn.trade-coordination.v1',name:'Authored plan acceptance',
            source:{kind:'authored',name:'Browser-authored floor plan',sha256:'a'.repeat(64),revision:3,units:'m',coordinateFrame:'right-handed-y-up',scaleStatus:'Authored regression fixture'},
            bounds:{min:[0,0,0],max:[10,4,10]},obstacles:[],routes:[],currency:'CAD',review:{}});
          const context=blankTradeContext(model),evidence={label:'Authored schedule',locator:'Test A-01',sha256:'b'.repeat(64)};
          context.equipment=[{id:'plant',name:'Plant',kind:'equipment',componentId:null,evidence},{id:'terminal',name:'Terminal',kind:'equipment',componentId:null,evidence}];
          context.ports=[{id:'start',name:'Outlet',equipmentId:'plant',trade:'hvac',service:'supply-air',point:[1,2,5]},
            {id:'end',name:'Inlet',equipmentId:'terminal',trade:'hvac',service:'supply-air',point:[9,2,5]}];
          context.connections=[{id:'air',name:'Supply connection',role:'hvac',fromPortId:'start',toPortId:'end',routeId:'air-route',width:.2,height:.2,clearance:.1,unitCost:null}];
          return {schema:'brainsnn.trade-design-package.v1',model,modelSha256:tradeModelSha256(model),codeCompliance:'not-assessed',
            design:{schema:'brainsnn.trade-design-state.v1',context,brief:'Authored service route',roles:['hvac'],receipts:[],historyTruncated:false}};
        }""")
        plan_only = json.loads(json.dumps(fixture))
        for key in ('connections', 'equipment', 'ports'):
            plan_only['design']['context'][key] = []
        plan_only['design']['context']['rules'] = [{'id': 'room', 'type': 'plan-dimension', 'name': 'Room width', 'discipline': 'architecture', 'from': [0, 0, 0], 'to': [10, 0, 0], 'expectedLengthM': 10, 'toleranceM': .02, 'evidence': {'label': 'Authored drawing', 'locator': 'A-01', 'sha256': None}}]
        panel.locator('[data-trade-file]').set_input_files({'name': 'plan-only.json', 'mimeType': 'application/json', 'buffer': json.dumps(plan_only).encode()})
        expect(panel.locator('[data-trade-status]')).to_contain_text('Opened plan-only.json')
        plan.locator(':scope > summary').click()
        field('reviewer').fill('Browser QA reviewer')
        field('note').fill('Review the source drawing before service connections are entered.')
        action('read').click()
        expect(plan.locator('[data-plan-stage="read"]')).to_contain_text('approved')
        action('check-input').click()
        expect(plan.locator('[data-plan-stage="check-input"]')).to_contain_text('approved')
        expect(run).to_be_disabled()
        panel.locator('[data-trade-file]').set_input_files({'name': 'authored-plan.json', 'mimeType': 'application/json', 'buffer': json.dumps(fixture).encode()})
        expect(panel.locator('[data-trade-status]')).to_contain_text('Opened authored-plan.json')
        if plan.get_attribute('open') is None:
            plan.locator(':scope > summary').click()
        design.locator('details > summary').filter(has_text='Equipment, connections and project requirements').click()
        equipment_width = design.locator('[data-design-field="width"]')
        equipment_width.fill('0.3')
        field('name').fill('Retain this plan draft')
        field('from').fill('0, 0, 0')
        field('to').fill('10, 0, 0')
        action('save').click()
        expect(status).to_contain_text('Apply or discard the equipment and rule edits')
        expect(equipment_width).to_have_value('0.3')
        expect(field('name')).to_have_value('Retain this plan draft')
        design.locator('[data-design-action="save-connection"]').click()
        expect(design.locator('[data-design-status]')).to_contain_text('Save or discard plan edits')
        expect(equipment_width).to_have_value('0.3')
        expect(field('name')).to_have_value('Retain this plan draft')
        action('discard').click()
        expect(design.locator('[data-design-dirty]')).to_be_visible()
        expect(equipment_width).to_have_value('0.3')
        design.locator('[data-design-action="discard-inputs"]').click()
        expect(equipment_width).to_have_value('0.2')
        field('name').fill('Room width')
        field('from').fill('0, 0, 0')
        field('to').fill('10, 0, 0')
        field('tolerance').fill('0.02')
        field('evidence').fill('Authored drawing')
        field('locator').fill('A-01 width dimension')
        action('save').click()
        expect(plan.locator('[data-plan-preflight]')).to_contain_text('1 input blockers')
        expect(run).to_be_disabled()
        field('reviewer').fill('Browser QA reviewer')
        field('note').fill('Reading the authored drawing and its missing dimension.')
        action('read').click()
        expect(plan.locator('[data-plan-stage="read"]')).to_contain_text('approved')
        action('check-input').click()
        expect(status).to_contain_text('Resolve missing')
        field('length').fill('9')
        action('save').click()
        expect(plan.locator('[data-plan-preflight]')).to_contain_text('source dimension 9 m')
        field('length').fill('10')
        field('correction').check()
        field('note').fill('Corrected the transcribed room width against A-01.')
        action('save').click()
        expect(plan.locator('[data-plan-preflight]')).to_contain_text('0 input blockers')
        expect(plan.locator('[data-plan-history]')).to_contain_text('Corrected plan-1')
        action('new').click()
        field('type').select_option('plan-reservation')
        field('discipline').select_option('structure')
        field('name').fill('Reserved service bay')
        field('min').fill('4, 0, 4')
        field('max').fill('6, 4, 6')
        field('evidence').fill('Authored service bay drawing')
        field('locator').fill('S-01 reserved volume')
        action('save').click()
        expect(plan.locator('[data-plan-view] [data-plan-select="plan-2"]')).to_have_count(1)
        expect(run).to_be_disabled()
        field('note').fill('Read and checked the complete authored source requirements.')
        action('read').click()
        expect(plan.locator('[data-plan-stage="read"]')).to_contain_text('approved')
        action('check-input').click()
        expect(plan.locator('[data-plan-stage="check-input"]')).to_contain_text('approved')
        expect(run).to_be_enabled()
        run.click()
        expect(design.locator('[data-design-status]')).to_contain_text('Local route proposal ready', timeout=25000)
        expect(plan.locator('[data-plan-stage="build"]')).to_contain_text('recorded')
        expect(plan.locator('[data-plan-view] polyline')).to_have_count(1)
        field('note').fill('Inspected candidate service path around the entered bay; authored study only.')
        action('check-model').click()
        expect(plan.locator('[data-plan-stage="check-model"]')).to_contain_text('approved')
        action('approve').click()
        expect(plan.locator('[data-plan-stage="approve"]')).to_contain_text('approved')
        design.locator('[data-design-action="accept"]').click()
        expect(design.locator('[data-design-status]')).to_contain_text('Proposed routes accepted')
        raw, filename = download(page, design.locator('[data-design-action="export"]'), output / f'{name}-{width}-plan-review.json')
        packet = json.loads(raw)
        assert filename == 'service-design-review.json'
        assert packet['design']['schema'] == 'brainsnn.trade-design-state.v2'
        assert len(packet['design']['context']['rules']) == 2
        ledger = packet['design']['planReview']
        assert any(entry['kind'] == 'correction' for entry in ledger['entries'])
        assert ledger['entries'][-1]['stage'] == 'approve'
        assert packet['design']['receipts'][-1]['report']['execution']['callCount'] == 0
        assert len(packet['model']['routes'][0]['points']) > 2
        assert packet['codeCompliance'] == 'not-assessed'
        panel.locator('[data-trade-file]').set_input_files({'name': 'reviewed-plan.json', 'mimeType': 'application/json', 'buffer': raw})
        expect(panel.locator('[data-trade-status]')).to_contain_text('Opened reviewed-plan.json')
        if plan.get_attribute('open') is None:
            plan.locator(':scope > summary').click()
        expect(plan.locator('[data-plan-stage="approve"]')).to_contain_text('approved')
        plan.locator('[data-plan-rule]').select_option('plan-1')
        field('length').fill('8')
        expect(design.locator('[data-design-action="export"]')).to_be_disabled()
        action('save').click()
        expect(plan.locator('[data-plan-stage="approve"]')).to_contain_text('pending for current inputs')
        expect(run).to_be_disabled()
        no_overflow(page, panel)
        plan.screenshot(path=str(output / f'{name}-{width}-plan-review.png'))
        replacement = json.loads(json.dumps(fixture))
        replacement['model']['source']['revision'] += 1
        replacement['design']['context']['sourceRevision'] += 1
        replacement['modelSha256'] = page.evaluate("""async model => {
          const {tradeModelSha256}=await import('/world/trade-design.mjs');return tradeModelSha256(model);
        }""", replacement['model'])
        panel.locator('[data-trade-file]').set_input_files({'name': 'next-source-revision.json', 'mimeType': 'application/json', 'buffer': json.dumps(replacement).encode()})
        expect(panel.locator('[data-trade-status]')).to_contain_text('Opened next-source-revision.json')
        expect(plan.locator('[data-plan-preflight]')).to_contain_text('0 plan requirements')
        expect(plan.locator('[data-plan-history]')).to_contain_text('No review records yet')
        assert not errors, errors
        assert not writes, writes
        print(f'{name} {width}px: missing input, dimension correction, reserved-volume routing, five review stages, v2 reopen and stale approvals passed.', flush=True)
    except Exception:
        page.screenshot(path=str(output / f'{name}-{width}-plan-review-failure.png'), full_page=True)
        print(json.dumps({'errors': errors, 'writes': writes, 'planStatus': status.all_text_contents(), 'designStatus': design.locator('[data-design-status]').all_text_contents()}), flush=True)
        raise
    finally:
        context.close()


def main():
    expect.set_options(timeout=15000)
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, default=ROOT / 'output/playwright/world')
    output = parser.parse_args().output
    output.mkdir(parents=True, exist_ok=True)
    server = StaticServer(('127.0.0.1', 0), partial(QuietHandler, directory=str(PUBLIC)))
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            names = [name.strip() for name in os.environ.get('WORLD_BROWSERS', 'chromium').split(',') if name.strip()]
            assert names and all(name in ('chromium', 'webkit') for name in names)
            for name in names:
                launch = {'headless': True}
                if name == 'chromium':
                    launch['args'] = ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
                    executable = os.environ.get('BROWSER_EXECUTABLE') or os.environ.get('PLAYWRIGHT_CHROMIUM_PATH')
                    if executable:
                        launch['executable_path'] = executable
                browser = getattr(pw, name).launch(**launch)
                try:
                    for width in [1360, 390]:
                        smoke(browser, f'http://127.0.0.1:{server.server_port}', output, width, name)
                finally:
                    browser.close()
    finally:
        server.shutdown()
        server.server_close()


if __name__ == '__main__':
    main()
