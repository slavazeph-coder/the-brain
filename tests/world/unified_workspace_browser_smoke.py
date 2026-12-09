"""Real browser + loopback worker proof for the shared capture/model/drawing workspace.

The worker adapters below deliberately author a tiny scene and clouds. They do
not reconstruct the two test photos or execute a model. Real HTTP uploads,
private artifact downloads, SHA checks, component binding, drawing export and
the observed-point handoff to survey review are exercised. Project Review uses
its local calculations only. No production service or original demo footage is
used.

Run with tests/world/requirements-ci.txt and Playwright Chromium/WebKit installed:
  python tests/world/unified_workspace_browser_smoke.py
WORLD_BROWSERS defaults to chromium,webkit; WORLD_SERVER_PYTHON optionally selects
the Python used for the real local worker. Screenshots and receipts go to
output/playwright/world. The adapter is used only by the temporary test worker.
"""
from __future__ import annotations

import hashlib
import json
from math import isclose, sqrt
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile

from PIL import Image
from playwright.sync_api import Error as PlaywrightError, expect, sync_playwright

from observations_browser_smoke import port, processing_options, ready
from realtosim_browser_smoke import VISIBLE_POINT_TARGETS

ROOT = Path(__file__).resolve().parents[2]
OUTPUT = ROOT / 'output/playwright/world'

# This explicitly authored adapter uses the production point hash and drawing
# writer. The published preview must bind the exact scene bytes, cloud and PDF.
ADAPTER = r'''
import argparse, copy, json, sys, time
from pathlib import Path
p = argparse.ArgumentParser()
p.add_argument('--root', required=True)
p.add_argument('--release', required=True)
p.add_argument('--input-manifest', required=True)
a = p.parse_args()
root, release = Path(a.root), Path(a.release)
sys.path[:0] = [str(root/'tests/world'), str(root/'robotics/scene_compiler'), str(root/'robotics/world_worker')]
from scene_fixture_adapter import SCENE, glb
from component_graph import ensure_component_ids
from measurement_check import points_sha256
from drawing_set import write_drawing_set
request = json.loads(Path(a.input_manifest).read_text())
out = Path(request['output_dir']); out.mkdir(parents=True, exist_ok=True)
release.with_suffix('.started').write_text(str(out))
deadline = time.monotonic() + 45
while not release.exists():
    if time.monotonic() >= deadline: raise RuntimeError('Fixture release was not granted by the test')
    time.sleep(.05)
title = 'Authored transport fixture / ' + str(len(request['inputs'])) + ' source photo(s)'
points = [[x/10, 0, z/10, 85, 110, 130] for x in range(41) for z in range(31)]
points += [[x/10, y/10, .05, 180, 180, 185] for x in range(41) for y in range(25)]
cloud = {'schema':'brainsnn.point-cloud.v1', 'source':title, 'units':'m',
    'coordinateFrame':'right-handed-y-up', 'points':points,
    'scale':{'source':'user-measured','metresPerUnit':1,'selfReported':True,'verified':False},
    'fromSource':[1,0,0,0,0,1,0,0,0,0,1,0],
    'provenance':{'totalPoints':len(points),'keptPoints':len(points),'outliersDropped':0,'thinned':False}}
scene = copy.deepcopy(SCENE)
scene.update(units='m', scale=cloud['scale'], source=title, cloudPointsSha256=points_sha256(cloud))
scene['counts']['points'] = len(points)
scene = ensure_component_ids(scene)
(out/'scene.json').write_text(json.dumps(scene))
(out/'scene.glb').write_bytes(glb())
(out/'arena-cloud.json').write_text(json.dumps(cloud))
reconstruction = {'schema':'brainsnn.reconstruction.v1','pipeline':'authored-transport-fixture',
    'coordinate_frame':'right-handed-y-up','metric_verified':False,
    'scale_estimate':{'status':'estimated','metres_per_unit':1,'frames_used':20,
                      'model':{'repo':'authored-fixture-no-model-executed'}},
    'cameras':[{'image':f'authored_{i:03}.png','camera_to_world_y_up':
        [[1,0,0,.5+i*.15],[0,1,0,1.35],[0,0,1,1.5],[0,0,0,1]]} for i in range(20)]}
(out/'reconstruction.json').write_text(json.dumps(reconstruction))
ply = 'ply\nformat ascii 1.0\nelement vertex '+str(len(points))+'\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n'
(out/'authored-points.ply').write_text(ply+'\n'.join(' '.join(map(str,row)) for row in points)+'\n')
drawings = write_drawing_set(scene,out,name=title,scene_path=out/'scene.json')
assert drawings['written'] and drawings['preview']['written'], drawings
(out/'scene-usd.json').write_text(json.dumps({'fixture':True,'drawing_set':drawings}))
artifacts = [
    {'name':'scene.glb','kind':'visual','representation':'triangle-mesh','coordinate_frame':'right-handed-y-up','units':'m'},
    {'name':'authored-points.ply','kind':'visual','representation':'point-cloud','coordinate_frame':'right-handed-y-up','units':'m'},
    {'name':'scene.json','kind':'evidence'}, {'name':'arena-cloud.json','kind':'evidence'},
    {'name':'scene-usd.json','kind':'evidence'}, {'name':'reconstruction.json','kind':'evidence'}, *drawings['artifacts']]
(out/'manifest.json').write_text(json.dumps({'artifacts':artifacts}))
'''

# Write a production-format observed PLY from invented samples. This checks the
# signed, source-bound transport and exact survey coordinates without inference.
SURVEY_ADAPTER = r'''
import argparse, json, sys
from pathlib import Path
import numpy as np
p = argparse.ArgumentParser()
p.add_argument('--root', type=Path, required=True)
p.add_argument('--input-manifest', type=Path, required=True)
a = p.parse_args()
sys.path[:0] = [str(a.root/'scripts/world-mesh-fusion'), str(a.root/'robotics/world_worker')]
from geometry import load_arena_cloud
from surface_detail import observed_cloud
request = json.loads(a.input_manifest.read_text())
assert request['source']['engine'] == 'scene-usd' and len(request['inputs']) == 1
cloud = load_arena_cloud(Path(request['inputs'][0]['path']))
assert cloud['units'] == 'm' and cloud['multiView'] and cloud['scale']['verified'] is False
out = Path(request['output_dir'])
xyz = np.array([[.25,1.125,.5], [2.25,1.625,.75], [3.5,.75,4.25]], dtype=np.float32)
colors = np.array([[80,130,200], [90,140,190], [100,150,180]], dtype=np.uint8)
pixels = np.array([[0,20,10], [1,40,30], [1,60,50]], dtype=np.uint8)
detail = observed_cloud(out/'observed-points.ply', [(xyz,colors,pixels)], .02,
    ['authored_000.png','authored_001.png'], 'reconstruction-anchored-model-estimated')
quality = {'schema':'brainsnn.visual-quality.v1','fixture':'authored; no depth model',
    'surfaceDetail':{'pointCloud':detail}}
(out/'mesh-quality.json').write_text(json.dumps(quality))
artifacts = [{'name':'mesh-quality.json','kind':'evidence'},
    {'name':'observed-points.ply','kind':'visual','representation':'point-cloud',
     'coordinate_frame':'right-handed-y-up','units':'m','point_count':detail['points']}]
(out/'manifest.json').write_text(json.dumps({'artifacts':artifacts}))
'''


# Minimal authored two-view labels on the *uploaded* cloud, for the private HTTP
# publication/handoff contract. No reconstruction or mask model runs here.
SEMANTIC_ADAPTER = r'''
import argparse, hashlib, json, sys
from pathlib import Path
p = argparse.ArgumentParser()
p.add_argument('--root',type=Path,required=True)
p.add_argument('--image',type=Path,action='append',required=True)
p.add_argument('--input-manifest',type=Path,required=True)
a = p.parse_args()
sys.path.insert(0,str(a.root/'robotics/world_worker'))
from measurement_check import points_sha256
request = json.loads(a.input_manifest.read_bytes())
assert request['source']['engine'] == 'scene-usd' and len(request['inputs']) == 1
raw = Path(request['inputs'][0]['path']).read_bytes()
cloud = json.loads(raw)
assert cloud['scale']['source']=='user-measured'
out = Path(request['output_dir'])
(out/'arena-cloud.json').write_bytes(raw)
sha = lambda b: hashlib.sha256(b).hexdigest()
ledger = sha(b'authored test ledger')
producer = 'authored two-view masks'
views = [{'frameId':f'authored-view-{i}', 'imageSha256':sha(image.read_bytes()), 'maskId':'1','pointCount':3}
         for i,image in enumerate(a.image)]
frames = [{'frameId':v['frameId'],'imageSha256':v['imageSha256'],'width':320,'height':240,
           'instances':[{'id':'1','label':'Test marker','runs':[[1,3]]}]} for v in views]
masks = json.dumps({'schema':'brainsnn.frame-masks.v1','ledgerSha256':ledger,'producer':producer,'frames':frames}).encode()
(out/'frame-masks.json').write_bytes(masks)
indices = [0,1,2]
axes = list(zip(*(cloud['points'][i][:3] for i in indices)))
source = {'sourceSha256':sha(raw),'pointsSha256':points_sha256(cloud),'pointCount':len(cloud['points']),
          'sourceArtifactSha256':sha(b'authored fixture points'),'ledgerSha256':ledger,
          'units':'m','coordinateFrame':'right-handed-y-up'}
report = {'schema':'brainsnn.semantic-instances.v1','metricVerified':False,'source':source,
          'maskInput':{'sha256':sha(masks),'producer':producer},'unassignedCount':source['pointCount']-3,
          'instances':[{'id':'marker-1','label':'Test marker','views':views,'pointIndices':indices,
                        'bounds':{'min':list(map(min,axes)),'max':list(map(max,axes))}}]}
(out/'semantic-instances.json').write_text(json.dumps(report))
entries = [{'name':f,'kind':'evidence'} for f in ('arena-cloud.json','frame-masks.json','semantic-instances.json')]
(out/'manifest.json').write_text(json.dumps({'artifacts':entries}))
'''


def option_value(page, selector, text):
    options = page.locator(selector + ' option').evaluate_all(
        '(els) => els.map(el => ({value:el.value, text:el.textContent}))')
    matches = [row['value'] for row in options if text in row['text']]
    assert len(matches) == 1, (text, options)
    return matches[0]


def no_overflow(page, label):
    size = page.evaluate('''() => ({viewport:innerWidth,
      page:document.documentElement.scrollWidth, body:document.body.scrollWidth})''')
    assert max(size['page'], size['body']) <= size['viewport'] + 1, (label, size)
    return size


def wait_for_adapter(page, release):
    for _ in range(200):
        if release.with_suffix('.started').exists():
            return
        page.wait_for_timeout(50)
    raise AssertionError('Job never reached the real fixture adapter')


def preview_race(page, worker_url, first_source):
    """Delay real PLY bytes, never replace them, while the user opens a model."""
    held = []

    def delay_ply(route):
        response = route.fetch()
        if not held and 'authored-points.ply' in response.headers.get('content-disposition',''):
            held.append((route,response))
        else:
            route.fulfill(response=response)

    pattern = worker_url+'/v1/download/**'
    page.route(pattern,delay_ply)
    try:
        page.locator('#workspace-source-view').click()
        expect(page.locator('#workspace-source-select')).to_have_value(first_source)
        expect(page.locator('#scene-bim-files')).to_be_empty()
        page.locator('#workspace-points-view').click()
        for _ in range(200):
            if held:
                break
            page.wait_for_timeout(25)
        assert held, 'Expected the real worker PLY download to be held'
        page.locator('#workspace-model-view').click()
        expect(page.locator('#drawing-review')).to_have_attribute('data-state','ready', timeout=60000)
        route,response = held[0]
        try:
            route.fulfill(response=response)
        except PlaywrightError:
            # Cancelling the prior browser fetch may close its route. It must
            # be an actual request failure, not a substituted test response.
            assert route.request.failure, 'PLY route failed without browser cancellation'
        page.wait_for_timeout(300)
        expect(page.locator('#workspace')).to_have_attribute('data-primary-view','model')
        expect(page.locator('#drawing-review')).to_have_attribute('data-state','ready')
        expect(page.locator('#workspace-source-select')).to_have_value(first_source)
    finally:
        page.unroute(pattern,delay_ply)


def opening_draft_retention(page, first_job, second_job):
    """Explicit authored review drafts survive navigation, never another job."""
    page.set_viewport_size({'width':1360,'height':1000})
    page.locator('#tab-world').click()
    edited = 'Map edit retained through same-tab model navigation'
    page.locator('#object-name').fill(edited)
    page.locator('#object-name').press('Tab')
    selected_object = page.locator('#objects').input_value()
    expect(page.locator('#map-reviewed')).not_to_be_checked()
    page.locator('#workspace-job-select').select_option(first_job)
    page.locator('#workspace-model-view').click()
    expect(page.locator('#drawing-review')).to_have_attribute('data-state','ready', timeout=60000)
    page.locator('#bim-offset').fill('0.4')
    page.locator('#bim-width').fill('0.8')
    page.locator('#bim-height').fill('2.0')
    page.locator('#bim-reviewed').check()
    page.locator('[data-bim-action=add]').click()
    expect(page.locator('.bim-opening-list li')).to_have_count(1)
    expect(page.locator('.bim-opening-list')).to_contain_text('0.80 × 2.00 m')
    expect(page.locator('#drawing-review')).to_have_attribute('data-state','stale')
    page.locator('#scene-workspace-heading').focus()
    page.keyboard.press('Escape')
    expect(page.locator('#scene-bim-files')).to_be_empty()
    page.locator('#workspace-model-view').click()
    expect(page.locator('.bim-opening-list li')).to_have_count(1, timeout=60000)
    expect(page.locator('.bim-opening-list')).to_contain_text('0.80 × 2.00 m')
    expect(page.locator('#drawing-review')).to_have_attribute('data-state','stale')
    expect(page.locator('#drawing-download-pdf')).to_be_disabled()

    page.locator('#workspace-job-select').select_option(second_job)
    page.locator('#workspace-model-view').click()
    expect(page.locator('#drawing-review')).to_have_attribute('data-state','ready', timeout=60000)
    expect(page.locator('.bim-opening-list li')).to_have_count(0)
    page.locator('#workspace-job-select').select_option(first_job)
    page.locator('#workspace-model-view').click()
    expect(page.locator('.bim-opening-list li')).to_have_count(1, timeout=60000)
    expect(page.locator('#drawing-review')).to_have_attribute('data-state','stale')

    # The original toolbar handlers must leave an inline model even when the
    # requested tab is the already-active panel underneath it. Merely closing
    # the model when setTab changes would miss both of these real user paths.
    for tool in ('capture','evidence'):
        page.locator('#tab-'+tool).click()
        expect(page.locator('#tab-'+tool)).to_have_attribute('aria-selected','true')
        page.locator('#workspace-model-view').click()
        expect(page.locator('.bim-opening-list li')).to_have_count(1, timeout=60000)
        expect(page.locator('#panel')).to_have_attribute('aria-labelledby','tab-'+tool)
        expect(page.locator('#scene-dialog')).to_be_visible()
        page.locator('#tab-'+tool).click()
        expect(page.locator('#scene-dialog')).not_to_be_visible()
        expect(page.locator('#scene-bim-files')).to_be_empty()
        expect(page.locator('#tab-'+tool)).to_have_attribute('aria-selected','true')
        expect(page.locator('#object-name')).to_have_value(edited)
        expect(page.locator('#objects')).to_have_value(selected_object)
        page.locator('#workspace-model-view').click()
        expect(page.locator('.bim-opening-list li')).to_have_count(1, timeout=60000)
        expect(page.locator('.bim-opening-list')).to_contain_text('0.80 × 2.00 m')
        expect(page.locator('#drawing-review')).to_have_attribute('data-state','stale')
        expect(page.locator('#drawing-download-pdf')).to_be_disabled()
    page.locator('#workspace-map-view').click()
    expect(page.locator('#object-name')).to_have_value(edited)
    expect(page.locator('#map-reviewed')).not_to_be_checked()

    page.locator('#workspace-step-save').click()
    page.locator('[data-action=clear]').click()
    expect(page.locator('#workspace-job-select option')).to_have_count(1)
    expect(page.locator('#workspace-source-select option')).to_have_count(1)
    expect(page.locator('#scene-dialog')).not_to_be_visible()
    expect(page.locator('#scene-bim-files')).to_be_empty()


def project_review_flow(page, worker_url, first_job, second_job,
                        first_source, second_source, name, layouts):
    """The integrated studio reads the chosen job's exact original scene bytes."""
    page.set_viewport_size({'width':1360,'height':1000})
    page.locator('#workspace-step-save').click()
    scene_bytes = {}
    for key in (first_job, second_job):
        with page.expect_download() as original:
            page.locator(f'[data-result-download="{key}"][aria-label="Download scene.json"]').click()
        scene_bytes[key] = Path(original.value.path()).read_bytes()
    scene_hashes = {key:hashlib.sha256(value).hexdigest() for key,value in scene_bytes.items()}
    assert scene_hashes[first_job] != scene_hashes[second_job]
    assert scene_bytes[first_job] != json.dumps(json.loads(scene_bytes[first_job]),separators=(',',':')).encode(), 'Fixture must exercise original bytes, not compact reserialization'

    # The chosen result controls this review even when another photo is active.
    page.locator('#workspace-source-select').select_option(second_source)
    page.locator('#workspace-job-select').select_option(first_job)
    page.locator('#workspace-project-review').click()
    expect(page.locator('#project-review-dialog')).to_be_visible()
    expect(page.locator('#pr-origin')).to_contain_text(scene_hashes[first_job])
    expect(page.locator('#pr-run-local')).to_be_enabled()
    expect(page.locator('#workspace-source-select')).to_have_value(second_source)
    page.locator('#pr-run-local').click()
    expect(page.locator('#pr-mode')).to_have_text('LOCAL COMPARISON')
    expect(page.locator('.pr-option')).to_have_count(2)
    expect(page.locator('.pr-quantity-table tbody tr')).to_have_count(1)
    expect(page.locator('.pr-quantity-table')).to_contain_text('9.6 m²')
    with page.expect_download() as draft_file:
        page.locator('#pr-export-json').click()
    draft = json.loads(Path(draft_file.value.path()).read_text())
    assert draft['input']['source']['sceneSha256'] == scene_hashes[first_job]
    assert draft['report']['inputSha256'] == draft['input']['inputSha256']
    assert draft['approval'] is None
    assert 'execution' not in draft['report'], 'Local workspace comparison must not claim model execution'
    assert draft['report']['options'][0]['subtotal'] is None
    assert draft['report']['options'][0]['items'][0]['quantity'] == 9.6
    assert all(flag is False for flag in draft['report']['validation'].values())

    page.locator('#pr-reviewer').fill('Authored integration fixture reviewer')
    page.locator('#pr-decision-note').fill('Preliminary local scope only; rates and physical dimensions remain unverified.')
    page.locator('#pr-approval-check').check()
    page.locator('#pr-approve').click()
    expect(page.locator('#pr-mode')).to_have_text('PRELIMINARY APPROVAL')
    page.set_viewport_size({'width':390,'height':900})
    page.locator('.pr-results-heading').scroll_into_view_if_needed()
    layouts.append({'width':390,'view':'project-review',**no_overflow(page,f'{name} project review')})
    bounds = page.locator('#project-review-dialog').evaluate('(el)=>({width:el.clientWidth,scroll:el.scrollWidth})')
    assert bounds['scroll'] <= bounds['width'] + 1, bounds
    page.screenshot(path=str(OUTPUT/f'unified-project-review-{name}-390.png'))
    page.locator('#project-review-close').click()
    expect(page.locator('#project-review-dialog')).not_to_be_visible()
    expect(page.locator('#workspace-source-select')).to_have_value(second_source)
    expect(page.locator('#workspace-job-select')).to_have_value(first_job)

    # Closing and reopening the same context keeps its explicit human decision.
    page.set_viewport_size({'width':1360,'height':1000})
    page.locator('#workspace-project-review').click()
    expect(page.locator('#pr-mode')).to_have_text('PRELIMINARY APPROVAL')
    page.locator('#project-review-close').click()

    # A source change clears output and approval before another review opens.
    page.locator('#workspace-source-select').select_option(first_source)
    expect(page.locator('#pr-mode')).to_have_text('DRAFT WORKSPACE')
    expect(page.locator('#pr-export-json')).to_have_count(0)
    page.locator('#workspace-source-select').select_option(second_source)
    page.locator('#workspace-job-select').select_option(second_job)
    page.locator('#workspace-project-review').click()
    expect(page.locator('#pr-origin')).to_contain_text(scene_hashes[second_job])
    expect(page.locator('#pr-export-json')).to_have_count(0)
    page.locator('#pr-run-local').click()
    expect(page.locator('#pr-mode')).to_have_text('LOCAL COMPARISON')
    with page.expect_download() as replacement_file:
        page.locator('#pr-export-json').click()
    replacement = json.loads(Path(replacement_file.value.path()).read_text())
    assert replacement['input']['source']['sceneSha256'] == scene_hashes[second_job]
    assert replacement['input']['inputSha256'] != draft['input']['inputSha256']
    assert replacement['approval'] is None

    # Delay real original bytes while the user explicitly chooses the example.
    # The older workspace fetch must not overwrite that new source.
    page.locator('#pr-clear-source').click()
    page.locator('#project-review-close').click()
    held = []

    def delay_scene(route):
        response = route.fetch()
        if not held and 'scene.json' in response.headers.get('content-disposition',''):
            held.append((route,response))
        else:
            route.fulfill(response=response)

    pattern = worker_url+'/v1/download/**'
    page.route(pattern,delay_scene)
    try:
        page.locator('#workspace-project-review').click()
        for _ in range(200):
            if held:
                break
            page.wait_for_timeout(25)
        assert held, 'Expected an original scene download to be held'
        page.locator('#pr-example').click()
        expect(page.locator('#pr-mode')).to_have_text('AUTHORED EXAMPLE')
        route,response = held[0]
        try:
            route.fulfill(response=response)
        except PlaywrightError:
            assert route.request.failure, 'Scene request failed without browser cancellation'
        page.wait_for_timeout(300)
        expect(page.locator('#pr-mode')).to_have_text('AUTHORED EXAMPLE')
        expect(page.locator('#pr-source-name')).to_contain_text('authored practice model')
    finally:
        page.unroute(pattern,delay_scene)
    page.locator('#project-review-close').click()
    page.locator('#workspace-source-select').select_option(first_source)
    page.locator('#workspace-job-select').select_option(first_job)
    return {'sourceSha256':scene_hashes[first_job], 'replacementSha256':scene_hashes[second_job],
        'selectedResultUsesExactSceneBytes':True,'localComparisonOnly':True,
        'closePreservesWorkspaceAndDecision':True,'sourceChangeClearsApproval':True,
        'manualSourceCancelsPendingArtifact':True}


def hosted_semantic_flow(page, worker_url, first_job_id, photo):
    """Enter from measured capture, verify three signed files and reopen the reviewed source pixels."""
    button = page.locator('[data-action=metric-semantic-room]')
    consent = page.locator('#semantic-consent')
    expect(consent).not_to_be_checked()
    posts = []
    def track(req):
        if req.method=='POST' and req.url in (worker_url+'/v1/uploads',worker_url+'/v1/jobs'):
            posts.append(req.url)
    page.on('request',track)
    try:
        button.click()
        expect(page.locator('#status')).to_contain_text('Approve the cloud upload')
        assert not posts
    finally:
        page.remove_listener('request',track)
    consent.check()
    with page.expect_response(lambda res: res.request.method=='POST' and res.url==worker_url+'/v1/jobs') as prepared, \
            page.expect_request(lambda req: req.method=='POST' and req.url.startswith(worker_url+'/v1/jobs/') and
                                req.url.endswith('/start')) as started:
        button.click()
    response = prepared.value
    assert response.status==201 and response.request.post_data_json['source_job']==first_job_id
    assert response.request.post_data_json['engine']=='registered-semantic-room'
    # The id from the start request, as for the first job: Chromium can drop a response body it no longer buffers.
    # The review below still checks it against the result the Workspace recorded.
    job_id = started.value.url.split('/')[-2]
    expect(page.locator('#status')).to_contain_text('ready in Your files and results',timeout=60000)
    page.locator('#workspace-step-save').click()
    library = page.locator('#workspace-library')
    if library.get_attribute('open') is None:
        library.locator('summary').click()
    row = page.locator('.workspace-result-file').filter(has=page.get_by_text('semantic-instances.json',exact=True))
    names = ['arena-cloud.json','frame-masks.json','semantic-instances.json']
    def signed(name):
        return lambda res: res.url.startswith(worker_url+'/v1/download/') and name in res.headers.get('content-disposition','')
    from contextlib import ExitStack
    with ExitStack() as stack:
        transfers = [stack.enter_context(page.expect_response(signed(name))) for name in names]
        row.locator('[data-result-open]').click()
    hashes = {}
    for name,transfer in zip(names,transfers):
        downloaded = transfer.value
        assert downloaded.ok and downloaded.request.header_value('authorization') is None
        original = page.request.get(downloaded.url)
        assert original.ok
        hashes[name]=hashlib.sha256(original.body()).hexdigest()
        if name=='semantic-instances.json':
            receipt=json.loads(original.body())
    assert receipt['source']['sourceSha256']==hashes['arena-cloud.json']
    assert receipt['maskInput']['sha256']==hashes['frame-masks.json']
    frame=page.locator('#studio-workbench-frame')
    expect(frame).to_be_visible()
    page.wait_for_function("""() => {
        const child = document.querySelector('#studio-workbench-frame')?.contentWindow;
        return child?.location.origin === location.origin && child.location.pathname === '/world/survey-review.html';
    }""")
    tool=page.frame_locator('#studio-workbench-frame')
    tool.locator('#survey-open').click()
    marker=tool.get_by_role('button',name='Test marker',exact=True)
    marker.click()
    expect(marker).to_have_attribute('aria-pressed','true')
    tool.locator('#semantic-frame').select_option('0')
    view=json.loads(tool.locator('#semantic-evidence').text_content())
    assert view['instance']=='marker-1' and view['sourceRows']==[0,1,2]
    assert view['imageSha256']==hashlib.sha256(photo.read_bytes()).hexdigest()
    tool.locator('#semantic-photo-file').set_input_files(str(photo))
    expect(tool.locator('#semantic-mask')).to_be_visible()
    assert tool.locator('#semantic-mask').evaluate("""c => {
        const bytes=c.getContext('2d').getImageData(0,0,5,1).data;
        return [0,1,2,3,4].map(i=>bytes[4*i+3]);
    }""")==[0,135,135,135,0]
    tool.locator('#semantic-decision').select_option('accepted')
    with page.expect_download() as download:
        tool.locator('#survey-json').click()
    review=json.loads(Path(download.value.path()).read_bytes())
    assert review['workerResult']['jobId']==job_id and review['workerResult']['sha256']==hashes['arena-cloud.json']
    assert review['semanticReview']['receiptSha256']==hashes['semantic-instances.json']
    assert review['semanticReview']['decisions']==[{'id':'marker-1','status':'accepted'}]
    assert review['metricVerified'] is False
    page.locator('#studio-workbench-close').click()
    page.locator('#tab-capture').click()
    processing_options(page)
    return {'jobId':job_id,'parentJob':first_job_id,'hashes':hashes,'checkedMaskPixels':True}


def hosted_survey_flow(page, worker_url, first_job, first_job_id, first_source, photo):
    """Follow the adopted worker's job and signed point-cloud artifact into survey review."""
    page.set_viewport_size({'width':1360,'height':1000})
    page.locator('#workspace-source-select').select_option(first_source)
    page.locator('#workspace-job-select').select_option(first_job)
    page.locator('#workspace-points-view').click()
    page.wait_for_function("document.querySelector('#workspace-source-select').selectedOptions[0].textContent.includes('authored-points.ply')")
    processing_options(page)
    automatic = page.get_by_role('checkbox',name='Open completed worker results automatically in this tab')
    expect(automatic).to_be_checked()
    automatic.uncheck()
    page.locator('[data-action=pick-scale]').click()
    page.locator('#visual-canvas').scroll_into_view_if_needed()
    for side, selector in (('left', '#status'), ('right', '#picked-span')):
        target = page.locator(selector)
        for x, y in page.evaluate(VISIBLE_POINT_TARGETS)[side]:
            page.mouse.click(x, y)
            if (side == 'left' and 'other end' in target.inner_text()) or (side == 'right' and target.count()):
                break
        else:
            raise AssertionError('Could not tap a visible fixture point on the ' + side)
    span = float(page.locator('#picked-span').inner_text().split(':')[1].split()[0])
    page.locator('#measured-distance').fill(str(span))
    semantic = hosted_semantic_flow(page,worker_url,first_job_id,photo)
    page.locator('#mesh-consent').check()
    with page.expect_response(lambda res: res.request.method == 'POST' and res.url == worker_url+'/v1/jobs') as created, \
            page.expect_request(lambda req: req.method == 'POST' and req.url.startswith(worker_url+'/v1/jobs/') and
                                req.url.endswith('/start')) as started:
        page.locator('[data-action=metric-textured-mesh]').click()
    response = created.value
    assert response.status == 201, response.status
    assert response.request.post_data_json['source_job'] == first_job_id
    assert response.request.post_data_json['engine'] == 'registered-visual-mesh'
    mesh_job = started.value.url.split('/')[-2]
    # Stay on the same source and capture view throughout completion. The
    # operator's preference is the only reason the model must not open.
    expect(page.locator('#status')).to_contain_text('ready in Your files and results',timeout=60000)
    expect(page.locator('#tab-capture')).to_have_attribute('aria-selected','true')
    expect(page.locator('#scene-dialog')).not_to_be_visible()
    expect(page.locator('#workspace-source-select option:checked')).to_contain_text('authored-points.ply')
    processing_options(page)
    expect(automatic).not_to_be_checked()
    automatic.check()
    page.locator('#workspace-step-save').click()
    library = page.locator('#workspace-library')
    if library.get_attribute('open') is None:
        library.locator('summary').click()
    row = page.locator('.workspace-result-file').filter(has=page.get_by_text('observed-points.ply',exact=True))
    button = row.get_by_role('button',name='Survey review',exact=True)
    expect(button).to_be_visible(timeout=60000)
    before = page.url

    def signed(name):
        return lambda res: (res.url.startswith(worker_url+'/v1/download/') and
            name in res.headers.get('content-disposition','') and res.request.method == 'GET')

    with page.expect_response(signed('observed-points.ply')) as raw_download, \
            page.expect_response(signed('mesh-quality.json')) as quality_download:
        button.click()
    raw_response, quality_response = raw_download.value, quality_download.value
    assert raw_response.ok and quality_response.ok
    assert raw_response.request.header_value('authorization') is None
    assert quality_response.request.header_value('authorization') is None
    # Read the same short-lived signed URLs independently. Loading the nested
    # workbench can detach the browser's buffered response on some Chromium builds.
    raw_original, quality_original = page.request.get(raw_response.url), page.request.get(quality_response.url)
    assert raw_original.ok and quality_original.ok
    raw_bytes, quality_bytes = raw_original.body(), quality_original.body()
    point_hash = hashlib.sha256(raw_bytes).hexdigest()
    quality_hash = hashlib.sha256(quality_bytes).hexdigest()
    detail = json.loads(quality_bytes)['surfaceDetail']['pointCloud']
    assert detail['sha256'] == point_hash and detail['bytes'] == len(raw_bytes)

    tool = page.frame_locator('#studio-workbench-frame')
    expect(tool.locator('#survey-open')).to_be_enabled(timeout=30000)
    expect(tool.locator('#survey-units')).to_have_value('1')
    expect(tool.locator('#survey-up')).to_have_value('y')
    expect(tool.locator('#survey-units')).to_be_disabled()
    expect(tool.locator('#survey-up')).to_be_disabled()
    tool.locator('#survey-open').click()
    expect(tool.locator('#survey-basis')).to_contain_text('metres, Y up')
    expect(tool.locator('#survey-basis')).to_contain_text('Physical accuracy unverified')
    tool.locator('#survey-indices').fill('0, 1')
    tool.locator('#survey-measure').click()
    expect(tool.locator('#survey-measurements li')).to_have_count(1)
    with page.expect_download() as review_download:
        tool.locator('#survey-json').click()
    record = json.loads(Path(review_download.value.path()).read_text())
    assert record['schema'] == 'brainsnn.survey-review.v1'
    assert record['units'] == 'm' and record['coordinateFrame'] == 'right-handed-y-up' and record['metricVerified'] is False
    assert record['source']['sourceSha256'] == point_hash
    assert record['workerResult'] == {'engine':'registered-visual-mesh','jobId':mesh_job,
        'sha256':point_hash,'qualitySha256':quality_hash,'depthBasis':detail['depthBasis'],
        'scaleBasis':detail['scaleBasis'],'sourceFrameIds':detail['sourceFrameIds'],'metricVerified':False}
    assert record['preparation']['inputUpAxis'] == 'y' and record['preparation']['declaredMetresPerUnit'] == 1
    measurement = record['measurements'][0]
    assert measurement['points'] == [[.25,1.125,.5], [2.25,1.625,.75]], measurement['points']
    assert isclose(measurement['distanceM'], sqrt(4.3125)) and measurement['sourceIndices'] == [0,1]
    assert measurement['source']['sourceSha256'] == point_hash
    assert page.url == before
    page.locator('#studio-workbench-close').click()
    expect(page.locator('#studio-workbench')).to_be_hidden()
    return {'sourceJob':first_job_id,'meshJob':mesh_job,'semantic':semantic,'pointCloudSha256':point_hash,
        'qualitySha256':quality_hash,'pointCloudBytes':len(raw_bytes),'verifiedSignedHandoff':True,
        'fixtureMeasurementM':measurement['distanceM'],'metricVerified':False}


def check_browser(pw, name, origin, worker_url, token, photos, release):
    executable = os.environ.get('PLAYWRIGHT_' + name.upper() + '_PATH')
    browser = getattr(pw, name).launch(headless=True,
        **({'executable_path': executable} if executable else {}))
    context = browser.new_context(viewport={'width':1360,'height':1000}, reduced_motion='reduce')
    page = context.new_page()
    page.set_default_timeout(20000)
    errors, layouts = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('dialog', lambda dialog: dialog.accept())
    try:
        response = page.goto(origin+'/world/index.html?nosw=1', wait_until='domcontentloaded')
        assert response and response.ok
        expect(page.locator('#workspace-source-select')).to_be_attached()
        expect(page.locator('#objects option').first).to_be_attached()

        # An actual edited map stays with the work while captures are added.
        page.locator('#tab-world').click()
        edit = 'Workspace continuity ' + name
        page.locator('#object-name').fill(edit)
        page.locator('#object-name').press('Tab')
        page.locator('#scale-reviewed').uncheck()
        expect(page.locator('#map-reviewed')).not_to_be_checked()
        page.locator('#files').set_input_files(str(photos[0]))
        library = page.locator('#workspace-library')
        if library.get_attribute('open') is None:
            library.locator('summary').click()
        first_source = option_value(page, '#workspace-source-select', photos[0].name)
        processing_options(page)
        page.locator('[data-action=connection]').click()
        page.locator('#worker-url').fill(worker_url)
        page.locator('#worker-token').fill(token)
        page.locator('#connect').click()
        page.wait_for_function("document.querySelector('#connection-status').textContent.startsWith('Connected.')")
        page.locator('#connection [aria-label=Close]').click()
        processing_options(page)
        page.locator('#engine').select_option('scene-usd')
        page.locator('#consent').check()
        with page.expect_request(lambda req: req.method == 'POST' and req.url.startswith(worker_url+'/v1/jobs/') and
                                req.url.endswith('/start')) as first_start:
            page.locator('[data-action=process]').click()
        first_job_id = first_start.value.url.split('/')[-2]
        wait_for_adapter(page,release)

        # Switch the active source while the real job is still in its adapter.
        page.locator('#files').set_input_files(str(photos[1]))
        second_source = option_value(page, '#workspace-source-select', photos[1].name)
        expect(page.locator('#workspace-source-select')).to_have_value(second_source)
        release.write_text('The browser has selected source B; A may now finish.\n')
        page.wait_for_function("document.querySelectorAll('#workspace-job-select option').length === 2", timeout=60000)
        first_job = page.locator('#workspace-job-select option').nth(1).get_attribute('value')
        expect(page.locator('#workspace-source-select')).to_have_value(second_source)
        assert not page.locator('#scene-dialog').evaluate('el => el.open'), 'Late A result stole the current B view'
        expect(page.locator('#object-name')).to_have_value(edit)

        # Explicit selection opens the retained A result in the same workspace.
        page.locator('#workspace-source-select').select_option(first_source)
        page.locator('#workspace-job-select').select_option(first_job)
        page.locator('#workspace-model-view').click()
        expect(page.locator('#drawing-review')).to_have_attribute('data-state','ready', timeout=60000)
        expect(page.locator('#workspace')).to_have_attribute('data-primary-view','model')
        assert not page.locator('#scene-dialog').evaluate("el => el.matches(':modal')")
        assert page.locator('#scene-workspace-slot #scene-dialog').count() == 1
        assert 'SHA-256 checked' in page.locator('#scene-status').inner_text()
        assert page.locator('#drawing-sheet-select option').count() == 12
        assert 'A-101' in page.locator('#drawing-sheet-select option:checked').inner_text()
        page.locator('#drawing-sheet-select').select_option(option_value(page,'#drawing-sheet-select','A-201'))
        assert page.locator('#drawing-sheet-preview').locator('path,line,rect,polyline,text').count() > 0
        with page.expect_download() as first_pdf:
            page.locator('#drawing-download-pdf').click()
        original_pdf = Path(first_pdf.value.path()).read_bytes()
        assert original_pdf.startswith(b'%PDF-1.4') and b'/Count 12' in original_pdf
        assert 'review' in page.locator('#drawing-review').inner_text().lower()

        preview_race(page,worker_url,first_source)

        # The shared view controls are usable while model review is open.
        page.locator('#workspace-source-view').click()
        expect(page.locator('#scene-dialog')).not_to_be_visible()
        expect(page.locator('#workspace-source-select')).to_have_value(first_source)
        page.locator('#workspace-points-view').click()
        page.wait_for_function("document.querySelector('#workspace-source-select').selectedOptions[0].textContent.includes('authored-points.ply')")
        page.locator('#workspace-source-view').click()
        expect(page.locator('#workspace-source-select')).to_have_value(first_source)
        page.locator('#workspace-drawings-view').click()
        expect(page.locator('#drawing-review')).to_have_attribute('data-state','ready', timeout=60000)
        expect(page.locator('#panel')).to_have_attribute('aria-labelledby','tab-capture')
        # A library PLY open must close the inline model even when the existing
        # tab is already Capture; a tab-change-only cleanup misses this path.
        point_row = page.locator('.workspace-result-file').filter(has=page.get_by_text('authored-points.ply',exact=True))
        point_row.locator(f'[data-result-open="{first_job}"]').click()
        expect(page.locator('#scene-dialog')).not_to_be_visible()
        expect(page.locator('#scene-bim-files')).to_be_empty()
        page.wait_for_function("document.querySelector('#workspace-source-select').selectedOptions[0].textContent.includes('authored-points.ply')")
        page.locator('#workspace-map-view').click()
        expect(page.locator('#object-name')).to_have_value(edit)
        expect(page.locator('#map-reviewed')).not_to_be_checked()
        expect(page.locator('#scale-reviewed')).not_to_be_checked()
        for step, tab in [('robots','test'),('save','evidence'),('capture','capture')]:
            page.locator('#workspace-step-'+step).click()
            expect(page.locator('#tab-'+tab)).to_have_attribute('aria-selected','true')
            expect(page.locator('#object-name')).to_have_value(edit)

        # Second real job includes both original capture files (existing API
        # behavior), and must not replace the retained first job's authority.
        page.locator('#workspace-source-select').select_option(second_source)
        release.unlink()
        release.with_suffix('.started').unlink()
        processing_options(page)
        page.locator('#engine').select_option('scene-usd')
        page.locator('#consent').check()
        page.locator('[data-action=process]').click()
        wait_for_adapter(page,release)
        page.locator('#workspace-job-select').select_option(first_job)
        page.locator('#workspace-model-view').click()
        expect(page.locator('#drawing-review')).to_have_attribute('data-state','ready', timeout=60000)
        release.write_text('An explicit model view may not be replaced by job completion.\n')
        page.wait_for_function("document.querySelectorAll('#workspace-job-select option').length === 3", timeout=60000)
        expect(page.locator('#workspace')).to_have_attribute('data-primary-view','model')
        expect(page.locator('#workspace-job-select')).to_have_value(first_job)
        jobs = page.locator('#workspace-job-select option').evaluate_all('(els)=>els.map(el=>el.value).filter(Boolean)')
        second_job = next(key for key in jobs if key != first_job)
        page.locator('#workspace-job-select').select_option(second_job)
        page.locator('#workspace-model-view').click()
        expect(page.locator('#drawing-review')).to_have_attribute('data-state','ready', timeout=60000)
        with page.expect_download() as second_pdf:
            page.locator('#drawing-download-pdf').click()
        new_pdf = Path(second_pdf.value.path()).read_bytes()
        assert new_pdf != original_pdf, 'Distinct authored fixture inputs must produce distinguishable drawings'

        page.locator('#workspace-job-select').select_option(first_job)
        page.locator('#workspace-step-save').click()
        old_pdf_button = page.locator(f'[data-result-download="{first_job}"][aria-label="Download drawing-set.pdf"]')
        with page.expect_download() as retained_pdf:
            old_pdf_button.click()
        retained = Path(retained_pdf.value.path()).read_bytes()
        assert retained == original_pdf, 'Old result downloaded the latest job PDF instead of its retained original'
        groups = page.locator('.workspace-result-group').all_inner_texts()
        assert len(groups) == 2
        assert any(photos[0].name in group and photos[1].name not in group for group in groups), groups
        assert any(photos[0].name in group and photos[1].name in group for group in groups), groups

        # The explicitly chosen result takes precedence over a different active
        # source. Job1 belongs only to A; job2 intentionally contains A+B.
        page.locator('#workspace-source-select').select_option(second_source)
        page.locator('#workspace-job-select').select_option(first_job)
        page.locator('#workspace-source-view').click()
        expect(page.locator('#workspace-source-select')).to_have_value(first_source)
        page.locator('#workspace-source-select').select_option(second_source)
        page.locator('#workspace-job-select').select_option(first_job)
        page.locator('#workspace-points-view').click()
        page.wait_for_function("document.querySelector('#workspace-source-select').selectedOptions[0].textContent.includes('authored-points.ply')")
        page.locator('#workspace-source-view').click()
        expect(page.locator('#workspace-source-select')).to_have_value(first_source)

        project_review = project_review_flow(page,worker_url,first_job,second_job,
            first_source,second_source,name,layouts)

        # Native inline close, readable drawings and all workflow controls at
        # both narrow widths; no checkbox or route qualification is invented.
        page.locator('#workspace-model-view').click()
        expect(page.locator('#drawing-review')).to_have_attribute('data-state','ready', timeout=60000)
        page.locator('#scene-workspace-heading').focus()
        page.keyboard.press('Escape')
        expect(page.locator('#scene-dialog')).not_to_be_visible()
        page.locator('#playground-text-size').click()
        expect(page.locator('html')).to_have_attribute('data-reading-size','large')
        for width in (390,320):
            page.set_viewport_size({'width':width,'height':900})
            page.locator('#workspace-map-view').click()
            expect(page.locator('#object-name')).to_have_value(edit)
            assert page.locator('#object-name').evaluate('el=>parseFloat(getComputedStyle(el).fontSize)') >= 18
            expect(page.locator('#map-reviewed')).not_to_be_checked()
            layouts.append({'width':width,'view':'map',**no_overflow(page,f'{name} {width} map')})
            page.locator('#workspace-drawings-view').click()
            expect(page.locator('#drawing-review')).to_have_attribute('data-state','ready', timeout=60000)
            layouts.append({'width':width,'view':'drawings',**no_overflow(page,f'{name} {width} drawings')})
            for target in ('capture','explore','drawings','robots','save'):
                button = page.locator('#workspace-step-'+target)
                button.scroll_into_view_if_needed()
                box = button.bounding_box()
                assert box and box['x'] >= -1 and box['x'] + box['width'] <= width + 1, (target,box)
            page.locator('#drawing-review').scroll_into_view_if_needed()
            page.screenshot(path=str(OUTPUT/f'unified-workspace-{name}-{width}.png'))
            page.locator('#drawing-page-size').select_option('large')
            assert page.locator('.drawing-stage').evaluate('el=>el.scrollWidth > el.clientWidth'), 'Large page should scroll inside the drawing, not widen the workspace'
            layouts.append({'width':width,'view':'drawing-detail',**no_overflow(page,f'{name} {width} drawing detail')})
            page.locator('#drawing-page-size').select_option('fit')

        # Explicitly browsing an estimated-scale reconstruction must not create
        # a robot map as a side effect, even for an untouched authored example.
        # Job2's points have never been opened, so this exercises its first load.
        if not page.locator('#world-examples').evaluate('el => el.open'):
            page.locator('#world-examples > summary').click()
        page.locator('#hero-sample').click()
        untouched_name = page.locator('#map-name').input_value()
        untouched_objects = page.locator('#objects option').count()
        page.locator('#workspace-job-select').select_option(second_job)
        page.locator('#workspace-points-view').click()
        page.wait_for_function("Array.from(document.querySelectorAll('#workspace-source-select option')).filter(el=>el.textContent.includes('authored-points.ply')).length === 2")
        page.wait_for_function("document.querySelector('#status').textContent.includes('estimated scale')")
        page.locator('#workspace-map-view').click()
        expect(page.locator('#map-name')).to_have_value(untouched_name)
        expect(page.locator('#objects option')).to_have_count(untouched_objects)

        survey_review = hosted_survey_flow(page,worker_url,first_job,first_job_id,first_source,photos[0])
        opening_draft_retention(page,first_job,second_job)
        assert not errors, errors
        receipt = {'browser':name, 'fixture':'authored geometry; no reconstruction or inference',
            'pendingSourcePreserved':True, 'retainedJobDownload':True,
            'pendingPreviewDoesNotReplaceModel':True, 'pendingJobDoesNotReplaceModel':True,
            'selectedResultControlsSource':True, 'derivedPointsReturnToOriginal':True,
            'explicitEstimatedPreviewPreservesUntouchedMap':True,
            'openingDraftRetainedForExactJob':True, 'otherJobDoesNotBorrowOpeningDraft':True,
            'sameCaptureTabClosesModel':True, 'sameEvidenceTabClosesModel':True,
            'sameTabNavigationPreservesEditAndOpeningDraft':True,
            'localSessionCleared':True,
            'originalPdfSha256':hashlib.sha256(original_pdf).hexdigest(),
            'secondPdfSha256':hashlib.sha256(new_pdf).hexdigest(),
            'drawingSheets':12, 'sourceGroups':2, 'mapEditPreserved':True,
            'reviewNotGranted':True, 'projectReview':project_review, 'surveyReview':survey_review, 'layouts':layouts}
        (OUTPUT/f'unified-workspace-{name}.json').write_text(json.dumps(receipt,indent=2)+'\n')
        print(name+': unified workspace source retention, bound drawings, original downloads and mobile layouts PASS',flush=True)
    except Exception:
        print('Browser errors: '+json.dumps(errors),file=sys.stderr)
        try:
            page.screenshot(path=str(OUTPUT/f'unified-workspace-{name}-failure.png'),timeout=5000)
            print(page.locator('body').inner_text()[-14000:],file=sys.stderr)
        except Exception as capture_error:
            print('Failure snapshot unavailable:',capture_error,file=sys.stderr)
        raise
    finally:
        context.close(); browser.close()


def main():
    OUTPUT.mkdir(parents=True,exist_ok=True)
    server_python = os.environ.get('WORLD_SERVER_PYTHON',sys.executable)
    processes, logs = [], []
    with tempfile.TemporaryDirectory(prefix='brainsnn-unified-workspace-') as directory:
        tmp = Path(directory)
        photos = [tmp/'source-A-authored.png',tmp/'source-B-authored.png']
        for photo, colour in zip(photos,('#315566','#89564a')):
            Image.new('RGB',(320,240),colour).save(photo,format='PNG')
        adapter, mesh_adapter, release = tmp/'authored_adapter.py', tmp/'authored_survey_adapter.py', tmp/'release'
        adapter.write_text(ADAPTER)
        mesh_adapter.write_text(SURVEY_ADAPTER)
        semantic_adapter = tmp/'authored_semantic_adapter.py'
        semantic_adapter.write_text(SEMANTIC_ADAPTER)
        frontend, backend = port(), port()
        while frontend == backend:
            backend = port()
        origin, worker_url = f'http://127.0.0.1:{frontend}', f'http://127.0.0.1:{backend}'
        token = secrets.token_urlsafe(48)
        config = tmp/'adapters.json'
        config.write_text(json.dumps([{'id':'scene-usd','label':'Authored workspace transport fixture; no reconstruction',
            'enabled':True,'license_reviewed':True,'input_kinds':['image','cloud'],'max_inputs':8,'timeout_seconds':60,
            'dimension_checks':True,'bim_review':True,
            'command':[server_python,str(adapter),'--root',str(ROOT),'--release',str(release),
                       '--input-manifest','{input_manifest}']},
            {'id':'registered-visual-mesh','label':'Authored survey transport fixture; no model inference',
             'enabled':True,'license_reviewed':True,'input_kinds':['cloud'],'max_inputs':1,'timeout_seconds':60,
             'source_job':True,'command':[server_python,str(mesh_adapter),'--root',str(ROOT),
                                          '--input-manifest','{input_manifest}']},
            {'id':'registered-semantic-room','label':'Authored object evidence transport',
             'enabled':True,'license_reviewed':True,'input_kinds':['cloud'],'max_inputs':1,'timeout_seconds':60,
             'source_job':True,'command':[server_python,str(semantic_adapter),'--root',str(ROOT),
                                          '--image',str(photos[0]),'--image',str(photos[1]),
                                          '--input-manifest','{input_manifest}']}]))
        environment = {**os.environ,'WORLD_WORKER_TOKEN':token,'WORLD_WORKER_DIR':str(tmp/'data'),
            'WORLD_ADAPTERS_FILE':str(config),'WORLD_ALLOWED_ORIGINS':origin}
        try:
            for label, command, env in [
                ('frontend',[server_python, '-c', 'import socketserver, runpy; socketserver.TCPServer.request_queue_size=128; runpy.run_module("http.server", run_name="__main__")',str(frontend),'--bind','127.0.0.1',
                    '--directory',str(ROOT/'brainsnn-r3f-app/public')],os.environ),
                ('worker',[server_python,'-m','uvicorn','robotics.world_worker.app:create_app','--factory',
                    '--host','127.0.0.1','--port',str(backend),'--no-access-log'],environment)]:
                log = (tmp/(label+'.log')).open('wb'); logs.append(log)
                processes.append(subprocess.Popen(command,cwd=ROOT,env=env,stdout=log,stderr=log))
            ready(origin+'/world/index.html',processes[0]); ready(worker_url+'/healthz',processes[1])
            with sync_playwright() as pw:
                for name in os.environ.get('WORLD_BROWSERS','chromium,webkit').split(','):
                    release.unlink(missing_ok=True)
                    release.with_suffix('.started').unlink(missing_ok=True)
                    check_browser(pw,name.strip(),origin,worker_url,token,photos,release)
        except Exception:
            for path in [tmp/'worker.log',*sorted((tmp/'data/jobs').glob('*/operator.log'))]:
                if path.exists():
                    print(path.name+':\n'+path.read_text(errors='replace')[-8000:],file=sys.stderr,flush=True)
            raise
        finally:
            for process in processes:
                process.terminate()
            for process in processes:
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill(); process.wait(timeout=5)
            for log in logs:
                log.close()


if __name__ == '__main__':
    main()
