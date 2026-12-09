"""Integrated service-design UI and real authenticated HTTP service acceptance.

The model transport returns explicitly authored fixture responses. This exercises
the actual service, validators, routing tools and browser, not live model weights,
paid provider access, surveyed dimensions or engineering/code approval.
"""
from __future__ import annotations

import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import selectors
import subprocess
import time
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

from trade_coordination_browser_smoke import download


ROOT = Path(__file__).resolve().parents[2]
PASSCODE = 'authored-trade-design-fixture-20261202'
DESIGNERS = ['kitchen-exhaust', 'hvac', 'gas', 'water', 'drainage', 'power', 'fire']
REVIEWERS = ['geometry', 'systems', 'evidence']
INERT_TEXT = '<img src=x onerror="window.__tradeDesignXss=true">'

SERVER = r"""
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {createWorldWorkerProxy} from './brainsnn-r3f-app/src/server/worldWorkerProxy.js';
import {createTradeReviewService} from './brainsnn-r3f-app/src/server/tradeReview.js';
import {DESIGN_ROLES} from './brainsnn-r3f-app/public/world/trade-design.mjs';
const require=createRequire(new URL('./brainsnn-r3f-app/package.json',import.meta.url));
const express=require('express'),app=express(),calls=[];
let holdNext=false,invalidNext=false,release=null,abortedCalls=0;
const proxy=createWorldWorkerProxy({WORLD_WORKER_INTERNAL_URL:'http://127.0.0.1:1/',
  WORLD_SITE_PASSCODE:'authored-trade-design-fixture-20261202',WORLD_SITE_VISITORS:'1'});
const service=createTradeReviewService({authorize:req=>proxy.ownerSession(req),
  model:'authored-trade-design-fixture',provider:'authored-browser-fixture',
  perSessionRuns:20,hourlyRuns:100,
  generate:async({role,prompt,signal})=>{
    const payload=JSON.parse(prompt),input=payload.input;
    calls.push({role,inputSha256:input.inputSha256});
    if(holdNext){holdNext=false;await new Promise((resolve,reject)=>{
      const abort=()=>{abortedCalls++;signal.removeEventListener('abort',abort);release=null;reject(signal.reason);};
      release=()=>{signal.removeEventListener('abort',abort);release=null;resolve();};
      signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
    });}
    signal.throwIfAborted();
    if(invalidNext){invalidNext=false;return JSON.stringify({summary:'Invented fixture operation',operations:[{connectionId:'invented-connection',method:'reroute'}],requests:[],questions:[]});}
    if(Object.hasOwn(DESIGN_ROLES,role)){
      const ports=new Map(input.context.ports.map(port=>[port.id,port]));
      const operations=input.context.connections.filter(connection=>connection.role===role).map(connection=>
        role==='drainage'?{connectionId:connection.id,method:'route',points:[ports.get(connection.fromPortId).point,ports.get(connection.toPortId).point]}
          :{connectionId:connection.id,method:'reroute'});
      return JSON.stringify({summary:`Authored ${role} transport fixture: use the entered ports and bounded routing tools.`,operations,requests:[],questions:[]});
    }
    if(!['geometry','systems','evidence'].includes(role))throw Error('Unexpected fixture reviewer role.');
    const finding=payload.deterministic.semantics.findings[0];
    return JSON.stringify({summary:`Authored ${role} reviewer fixture. <img src=x onerror="window.__tradeDesignXss=true">`,
      findings:[{severity:'warning',message:'Inspect the entered requirement and its source evidence; no engineering approval is asserted.',
        connectionIds:finding?.connectionIds||[input.context.connections[0].id],ruleIds:finding?.ruleId?[finding.ruleId]:[]}],needsRevision:false});
  }});
app.use('/api/world/trade-review',service.handle);
app.use('/api/world',proxy.handle);
app.get('/__trade-fixture/state',(_req,res)=>res.json({calls,abortedCalls}));
app.post('/__trade-fixture/control',express.json({limit:'1kb'}),(req,res)=>{
  if(req.body?.hold===true)holdNext=true;
  if(req.body?.invalid===true)invalidNext=true;
  if(req.body?.release===true)release?.();
  res.json({ok:true});
});
app.use(express.static(fileURLToPath(new URL('./brainsnn-r3f-app/public',import.meta.url))));
const server=createServer(app);
server.listen(0,'127.0.0.1',()=>process.stdout.write(JSON.stringify({origin:`http://127.0.0.1:${server.address().port}`})+'\n'));
process.on('SIGTERM',()=>{release?.();server.closeAllConnections();server.close(()=>process.exit(0));});
"""


# Delay a completed, genuine worker result to exercise competing user intent.
# Every request still runs the production worker and its full receipt replay.
DELAY_VALIDATION = r"""() => {
  const NativeWorker=window.Worker;
  window.__tradeHeldMessages=[];window.__tradeHoldNextValidation=false;window.__tradeActiveWorkers=0;
  window.Worker=class {
    constructor(url,options){
      if(!String(url).includes('trade-design-worker.mjs'))return new NativeWorker(url,options);
      this.native=new NativeWorker(url,options);this.held=false;this.terminated=false;
      window.__tradeActiveWorkers++;
      this.native.onmessage=event=>{
        const deliver=()=>{if(!this.terminated)this.onmessage?.(event);};
        if(this.held)window.__tradeHeldMessages.push(deliver);else deliver();
      };
      this.native.onerror=event=>this.onerror?.(event);
    }
    postMessage(message){
      if(message.task==='validate'&&window.__tradeHoldNextValidation){this.held=true;window.__tradeHoldNextValidation=false;}
      this.native.postMessage(message);
    }
    terminate(){if(!this.terminated){this.terminated=true;window.__tradeActiveWorkers--;this.native.terminate();}}
  };
  window.__tradeReleaseValidation=()=>{for(const deliver of window.__tradeHeldMessages.splice(0))deliver();};
}"""


@contextmanager
def fixture_server():
    process = subprocess.Popen(['node', '--input-type=module', '-e', SERVER], cwd=ROOT,
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    selector = selectors.DefaultSelector()
    try:
        selector.register(process.stdout, selectors.EVENT_READ)
        assert selector.select(20), 'The authored service fixture did not start within 20 seconds.'
        line = process.stdout.readline()
        if not line:
            raise AssertionError('Service fixture failed: ' + process.stderr.read())
        yield json.loads(line)['origin']
    finally:
        selector.close()
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)


def fixture_state(context, origin):
    result = context.request.get(origin + '/__trade-fixture/state')
    assert result.ok
    return result.json()


def await_fixture(context, origin, predicate, message):
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        state = fixture_state(context, origin)
        if predicate(state):
            return state
        time.sleep(.05)
    raise AssertionError(f'{message}: {state}')


def digest(page, value, canonical=False):
    return page.evaluate("""async ({value, canonical}) => {
      const replacer = canonical ? (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
        ? Object.fromEntries(Object.keys(item).sort().map(key => [key,item[key]])) : item : undefined;
      const bytes = new TextEncoder().encode(JSON.stringify(value,replacer));
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)), n=>n.toString(16).padStart(2,'0')).join('');
    }""", {'value': value, 'canonical': canonical})


def assert_receipts(page, packet):
    assert packet['modelSha256'] == digest(page, packet['model'])
    assert packet['codeCompliance'] == 'not-assessed'
    state = packet['design']
    assert state['schema'] == 'brainsnn.trade-design-state.v1'
    assert state['context']['sourceSha256'] == packet['model']['source']['sha256']
    assert len(state['receipts']) <= 4
    for receipt in state['receipts']:
        prepared, report = receipt['input'], receipt['report']
        assert prepared['model']['source'] == packet['model']['source']
        assert prepared['modelSha256'] == digest(page, prepared['model'])
        assert prepared['contextSha256'] == digest(page, prepared['context'], canonical=True)
        assert prepared['inputSha256'] == digest(page, {key: prepared[key] for key in
            ['schema', 'modelSha256', 'contextSha256', 'brief', 'roles']}, canonical=True)
        assert report['inputSha256'] == prepared['inputSha256']
        assert report['contextSha256'] == prepared['contextSha256']
        assert report['candidateModelSha256'] == digest(page, report['model'])
        assert report['codeCompliance'] == report['geometry']['codeCompliance'] == report['semantics']['codeCompliance'] == 'not-assessed'
        previous = prepared['modelSha256']
        for stage in report['stages']:
            assert stage['inputModelSha256'] == previous
            previous = stage['outputModelSha256']
        assert previous == report['candidateModelSha256']


def session(page, panel, target=None):
    raw, name = download(page, panel.locator('[data-trade-action="json"]'), target)
    assert name == 'coordination-review.json'
    saved = json.loads(raw)
    assert saved['schema'] == 'brainsnn.trade-session.v2'
    assert_receipts(page, saved)
    return saved


def no_overflow(page):
    size = page.evaluate('({page:document.documentElement.scrollWidth,body:document.body.scrollWidth})')
    assert max(size.values()) <= page.viewport_size['width'] + 1, size
    panel = page.locator('[data-trade-design]').evaluate('el => ({width:Math.ceil(el.getBoundingClientRect().width),content:el.scrollWidth})')
    assert panel['content'] <= panel['width'] + 1, panel


def rendered_design(panel):
    view = panel.locator('[data-trade-stage] canvas, [data-trade-stage] svg').first
    expect(view).to_be_visible()
    return view.evaluate("el => el.tagName.toLowerCase() === 'canvas' ? el.toDataURL() : el.outerHTML")


def smoke(browser, origin, output, width, browser_name):
    label = f'trade-design-{browser_name}-{width}'
    context = browser.new_context(viewport={'width': width, 'height': 900 if width > 600 else 844},
                                  has_touch=width < 600, reduced_motion='reduce', accept_downloads=True)
    page = context.new_page()
    page.set_default_timeout(15000)
    errors, unexpected_writes, writes = [], [], []
    stage = 'open integrated designer'
    page.on('pageerror', lambda error: errors.append(str(error)))

    def check_request(route):
        request = route.request
        if request.method not in ('GET', 'HEAD', 'OPTIONS'):
            parsed = urlparse(request.url)
            if request.method != 'POST' or not request.url.startswith(origin + '/') or parsed.path not in ('/api/world/session', '/api/world/trade-review/run'):
                unexpected_writes.append({'method': request.method, 'url': request.url})
                route.abort()
                return
            writes.append(parsed.path)
        route.continue_()

    page.route('**/*', check_request)
    panel = page.locator('#layer-panel-coordination')
    design = panel.locator('[data-trade-design]')
    equipment_inputs = design.locator('.trade-design-inputs:not([data-plan-review])')
    action = lambda key: design.locator(f'[data-design-action="{key}"]')
    field = lambda key: design.locator(f'[data-design-field="{key}"]')
    status = design.locator('[data-design-status]')
    try:
        page.goto(origin + '/world/index.html?nosw=1&open=trade-coordination', wait_until='domcontentloaded')
        expect(design).to_be_visible(timeout=20000)
        action('example').click()
        expect(design.locator('[data-design-work]')).to_be_visible()
        expect(design.locator('[data-design-checks] [data-status="fail"]')).to_have_count(3)
        expect(design.locator('[data-design-input-count]')).to_contain_text('7 connections')
        initial = session(page, panel)
        assert initial['model']['source']['kind'] == 'authored'
        assert len(initial['model']['routes']) == 7
        assert {rule['id'] for rule in initial['design']['context']['rules']} == {'hot-water-limit', 'drain-fall', 'drain-freeze', 'sprinkler-volume'}
        assert initial['design']['receipts'] == []
        no_overflow(page)
        before_calls = len(fixture_state(context, origin)['calls'])

        stage = 'local routes and source-bound findings'
        action('local').click()
        expect(status).to_contain_text('Local route proposal ready')
        local = session(page, panel)
        pending = local['design']['receipts'][-1]
        report = pending['report']
        assert pending['decision'] == 'pending'
        assert local['model'] == initial['model'], 'A proposal must not change the current model before acceptance.'
        assert report['execution']['mode'] == 'local-planner'
        assert report['execution']['callCount'] == 0 and report['execution']['provider'] is None
        assert [item['role'] for item in report['stages']] == DESIGNERS
        assert report['geometry']['totals']['openIssues'] == 0
        rules = {item['ruleId']: item for item in report['semantics']['checks'] if item['ruleId']}
        assert rules['hot-water-limit']['status'] == rules['drain-freeze']['status'] == rules['drain-fall']['status'] == 'pass'
        assert rules['sprinkler-volume']['status'] == 'fail'
        assert rules['sprinkler-volume']['obstacleIds'] == ['beam-source']
        assert all(rules[key]['evidence']['label'] and rules[key]['evidence']['locator'] for key in rules)
        assert len(fixture_state(context, origin)['calls']) == before_calls and writes == []

        stage = 'preview and reject'
        current_view = rendered_design(panel)
        action('preview').click()
        expect(status).to_contain_text('Current design is unchanged')
        assert rendered_design(panel) != current_view, 'Preview must actually draw the different proposed routes in the shared viewer.'
        assert session(page, panel)['model'] == initial['model']
        action('reject').click()
        expect(status).to_contain_text('Proposal rejected')
        assert rendered_design(panel) == current_view, 'Reject must restore the actual current geometry in the shared viewer.'
        rejected_file = output / f'{label}-rejected.json'
        rejected = session(page, panel, rejected_file)
        assert rejected['design']['receipts'][-1]['decision'] == 'rejected'
        assert rejected['model'] == initial['model']
        panel.locator('[data-trade-file]').set_input_files(rejected_file)
        expect(panel.locator('[data-trade-status]')).to_contain_text('Opened ' + rejected_file.name, timeout=30000)
        expect(status).to_contain_text('validated run receipts restored')
        reopened = session(page, panel)
        assert reopened['design'] == rejected['design'] and reopened['model'] == rejected['model']

        stage = 'reject invented or changed receipts atomically'
        for name, mutate in [('changed-input', lambda value: value['design']['receipts'][-1]['input'].__setitem__('inputSha256', 'f' * 64)),
                             ('invented-model-call', lambda value: value['design']['receipts'][-1]['report']['execution'].__setitem__('callCount', 1))]:
            altered = json.loads(json.dumps(reopened)); mutate(altered)
            panel.locator('[data-trade-file]').set_input_files({'name': name + '.json', 'mimeType': 'application/json', 'buffer': json.dumps(altered).encode()})
            expect(panel.locator('[data-trade-status]')).to_have_class(re.compile('error'))
            retained = session(page, panel)
            assert retained['model'] == reopened['model'] and retained['design'] == reopened['design']

        stage = 'stale brief and project context'
        action('local').click()
        expect(status).to_contain_text('Local route proposal ready')
        field('brief').fill('Authored browser design review. ' + INERT_TEXT)
        expect(action('accept')).to_be_disabled()
        expect(action('preview')).to_be_disabled()
        action('local').click()
        expect(status).to_contain_text('Local route proposal ready')
        before_context = session(page, panel)
        equipment_inputs.locator(':scope > summary').click()
        design.locator('.trade-design-advanced > summary').click()
        changed_context = json.loads(field('context').input_value())
        next(rule for rule in changed_context['rules'] if rule['id'] == 'hot-water-limit')['maxLengthM'] = 8.5
        field('context').fill(json.dumps(changed_context))
        expect(action('accept')).to_be_disabled()
        expect(action('local')).to_be_disabled()
        action('apply-context').click()
        expect(status).to_contain_text('Equipment and project requirements applied')
        expect(action('accept')).to_be_disabled()
        action('local').click()
        expect(status).to_contain_text('Local route proposal ready')
        current = session(page, panel)
        assert current['design']['receipts'][-1]['input']['contextSha256'] != before_context['design']['receipts'][-1]['input']['contextSha256']
        candidate = current['design']['receipts'][-1]['report']['model']
        action('accept').click()
        expect(status).to_contain_text('Proposed routes accepted')
        expect(design.locator('[data-design-checks] [data-status="fail"]')).to_have_count(1)
        accepted_file = output / f'{label}-accepted.json'
        accepted = session(page, panel, accepted_file)
        assert accepted['model'] == candidate
        assert accepted['model']['source'] == initial['model']['source']
        assert accepted['model']['obstacles'] == initial['model']['obstacles']
        assert accepted['design']['receipts'][-1]['decision'] == 'accepted'
        assert accepted['journal'][-1]['action'] == 'Accepted service design proposal'
        assert accepted['journal'][-1]['model'] == accepted['model']
        assert accepted['journal'][-2]['model'] == initial['model']
        action('example').click()
        expect(design.locator('[data-design-checks] [data-status="fail"]')).to_have_count(3)
        panel.locator('[data-trade-file]').set_input_files(accepted_file)
        expect(panel.locator('[data-trade-status]')).to_contain_text('Opened ' + accepted_file.name, timeout=30000)
        expect(status).to_contain_text('validated run receipts restored')
        assert session(page, panel)['design'] == accepted['design']

        stage = 'base route editor guard'
        panel.locator('[data-trade-field="unitCost"]').fill('10')
        action('local').click()
        expect(status).to_contain_text('pending route')
        expect(status).to_have_class(re.compile('error'))
        panel.locator('[data-trade-action="discard"]').click()
        assert session(page, panel)['model'] == accepted['model']
        assert len(fixture_state(context, origin)['calls']) == before_calls
        print(f'{browser_name} {width}px: local seven-trade proposal, cited constraints, decisions, stale inputs and v2 receipt roundtrip passed.', flush=True)

        stage = 'consent, visitor denial and owner connection'
        request_input = accepted['design']['receipts'][-1]['input']
        request_body = {key: request_input[key] for key in ['model', 'context', 'brief', 'roles', 'inputSha256']}
        request_body['consent'] = True
        unauthorized = context.request.post(origin + '/api/world/trade-review/run', data=request_body)
        assert unauthorized.status == 401
        visitor = context.request.post(origin + '/api/world/session', data={})
        assert visitor.ok and visitor.json()['kind'] == 'visitor'
        denied = context.request.post(origin + '/api/world/trade-review/run', data=request_body,
                                      headers={'Authorization': 'Bearer ' + visitor.json()['token']})
        assert denied.status == 401
        expect(action('ai')).to_be_enabled()
        action('ai').click()
        expect(status).to_contain_text('Approve sending')
        design.locator('[data-design-consent]').check()
        action('ai').click()
        expect(status).to_contain_text('Connect an owner session')
        expect(page.locator('#connection')).not_to_be_visible()
        owner_details = design.locator('details').filter(has=page.locator('[data-design-passcode]'))
        owner_details.locator('summary').click()
        design.locator('[data-design-passcode]').fill('incorrect-authored-passcode')
        action('connect').click()
        expect(status).to_contain_text('Wrong passcode')
        design.locator('[data-design-passcode]').fill(PASSCODE)
        action('connect').click()
        expect(status).to_contain_text('Owner session connected')
        assert len(fixture_state(context, origin)['calls']) == before_calls

        stage = 'actual invalid provider output preserves the design and reports its error'
        before_invalid = session(page, panel)
        assert context.request.post(origin + '/__trade-fixture/control', data={'invalid': True}).ok
        action('ai').click()
        expect(status).to_contain_text('The AI team returned an invalid design or review', timeout=30000)
        expect(status).to_have_class(re.compile('error'))
        expect(action('ai')).to_be_enabled()
        invalid_retained = session(page, panel)
        assert invalid_retained['model'] == before_invalid['model']
        assert invalid_retained['design']['receipts'] == before_invalid['design']['receipts']
        assert len(fixture_state(context, origin)['calls']) == before_calls + 1

        stage = 'actual service with authored designer and reviewer transports'
        ai_start_calls = len(fixture_state(context, origin)['calls'])
        action('ai').click()
        expect(status).to_contain_text('AI design review complete', timeout=30000)
        ai_file = output / f'{label}-authored-provider.json'
        ai = session(page, panel, ai_file)
        receipt = ai['design']['receipts'][-1]
        report = receipt['report']
        assert ai['model'] == accepted['model'] and receipt['decision'] == 'pending'
        assert report['execution']['mode'] == 'ai-team'
        assert report['execution']['provider'] == 'authored-browser-fixture'
        assert report['execution']['model'] == 'authored-trade-design-fixture'
        assert report['execution']['identityStatus'] == 'configured-provider-declaration'
        assert report['execution']['callCount'] == 10
        calls = fixture_state(context, origin)['calls'][ai_start_calls:]
        assert [call['role'] for call in calls] == DESIGNERS + REVIEWERS
        assert all(call['inputSha256'] == receipt['input']['inputSha256'] for call in calls)
        assert [review['role'] for review in report['reviews']] == REVIEWERS
        assert all(review['modelSha256'] == report['candidateModelSha256'] for review in report['reviews'])
        known_connections = {row['id'] for row in receipt['input']['context']['connections']}
        known_rules = {row['id'] for row in receipt['input']['context']['rules']}
        for review in report['reviews']:
            assert review['output']['findings']
            for finding in review['output']['findings']:
                assert finding['connectionIds'] or finding['ruleIds']
                assert set(finding['connectionIds']) <= known_connections
                assert set(finding['ruleIds']) <= known_rules
        assert page.evaluate('window.__tradeDesignXss') is None
        expect(design.locator('[data-design-results] img')).to_have_count(0)
        if equipment_inputs.get_attribute('open') is not None:
            equipment_inputs.locator(':scope > summary').click()
        if owner_details.get_attribute('open') is not None:
            owner_details.locator('summary').click()
        design.screenshot(path=str(output / f'{label}.png'))
        design.locator('[data-design-results]').screenshot(path=str(output / f'{label}-proposal.png'))
        panel.locator('[data-trade-stage]').screenshot(path=str(output / f'{label}-shared-view.png'))

        stage = 'safe design report and package'
        package_bytes, package_name = download(page, action('export'), output / f'{label}-package.json')
        package = json.loads(package_bytes)
        assert package_name == 'service-design-review.json'
        assert package['schema'] == 'brainsnn.trade-design-package.v1'
        assert_receipts(page, package)
        assert package['model'] == ai['model'] and package['design'] == ai['design']
        report_path = output / f'{label}.html'
        html_bytes, name = download(page, action('report'), report_path)
        assert name == 'service-design-review.html'
        html = html_bytes.decode()
        assert '&lt;img src=x onerror=' in html and '<img src=x onerror=' not in html
        assert '<script' not in html.lower() and 'Content-Security-Policy' in html
        assert ai['model']['source']['sha256'] in html and ai['modelSha256'] in html
        preview = context.new_page()
        preview.goto(report_path.as_uri(), wait_until='domcontentloaded')
        assert preview.evaluate('window.__tradeDesignXss') is None
        expect(preview.locator('h1')).to_contain_text('Restaurant services')
        preview.close()

        stage = 'cancel actual in-flight provider work'
        state = fixture_state(context, origin)
        assert context.request.post(origin + '/__trade-fixture/control', data={'hold': True}).ok
        action('ai').click()
        await_fixture(context, origin, lambda value: len(value['calls']) == len(state['calls']) + 1, 'First held provider call did not start')
        expect(action('cancel')).to_be_visible()
        action('cancel').click()
        expect(status).to_contain_text('Design run cancelled')
        await_fixture(context, origin, lambda value: value['abortedCalls'] == state['abortedCalls'] + 1, 'The real service did not observe cancellation')
        assert context.request.post(origin + '/__trade-fixture/control', data={'release': True}).ok
        after_cancel = session(page, panel)
        assert after_cancel['model'] == ai['model'] and after_cancel['design']['receipts'] == ai['design']['receipts']
        assert len(fixture_state(context, origin)['calls']) == len(state['calls']) + 1, 'Cancellation must stop subsequent designers and reviewers.'
        no_overflow(page)

        stage = 'superseded actual receipt import cannot overwrite a newer route edit'
        page.evaluate(DELAY_VALIDATION)
        panel.locator('[data-trade-action="example"]').click()
        expect(panel.locator('[data-trade-status]')).to_contain_text('Opened authored example')
        before_import = panel.locator('[data-trade-source]').inner_text()
        page.evaluate('window.__tradeHoldNextValidation=true')
        panel.locator('[data-trade-file]').set_input_files(ai_file)
        page.wait_for_function('window.__tradeHeldMessages.length === 1')
        panel.locator('[data-trade-field="name"]').fill('Newer route edit while receipt import is pending')
        panel.locator('[data-trade-action="apply"]').click()
        expect(panel.locator('[data-trade-status]')).to_contain_text('Route saved')
        page.evaluate('window.__tradeReleaseValidation()')
        page.wait_for_function('window.__tradeHeldMessages.length === 0 && window.__tradeActiveWorkers === 0')
        expect(panel.locator('[data-trade-source]')).to_have_text(before_import)
        expect(panel.locator('[data-trade-field="name"]')).to_have_value('Newer route edit while receipt import is pending')
        newest_bytes, _ = download(page, panel.locator('[data-trade-action="json"]'))
        newest = json.loads(newest_bytes)
        assert newest['schema'] == 'brainsnn.trade-session.v1'
        assert newest['model']['source'] != ai['model']['source']
        assert newest['model']['routes'][0]['name'] == 'Newer route edit while receipt import is pending'
        assert not errors, errors
        assert not unexpected_writes, unexpected_writes
        print(f'{browser_name} {width}px: actual owner/visitor gates, authored seven-designer/three-reviewer transport, safe exports, server cancellation and superseded receipt import passed. No live model was used.', flush=True)
    except Exception:
        page.screenshot(path=str(output / f'{label}-failure.png'), full_page=True)
        failure = {'browser': browser_name, 'width': width, 'stage': stage, 'errors': errors,
                   'unexpectedWrites': unexpected_writes, 'status': status.all_text_contents()}
        (output / f'{label}-failure.json').write_text(json.dumps(failure, indent=2))
        print(json.dumps(failure), flush=True)
        raise
    finally:
        context.close()


def main():
    expect.set_options(timeout=15000)
    started = time.monotonic()
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, default=ROOT / 'output/playwright/world')
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    with fixture_server() as origin, sync_playwright() as pw:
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
                    smoke(browser, origin, args.output, width, name)
            finally:
                browser.close()
    print(f'Trade design browser acceptance completed in {time.monotonic() - started:.1f}s.', flush=True)


if __name__ == '__main__':
    main()
