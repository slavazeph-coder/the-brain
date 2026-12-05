"""Exercise local survey imports and inspect the actual downloadable CAD and raster files."""
from hashlib import sha256
import io
import json
from math import floor, isclose, sqrt
import os
from pathlib import Path
import re
import struct
from zipfile import ZipFile

import ezdxf
from PIL import Image
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
ORIGIN = os.environ.get('WORLD_SITE_URL', 'http://127.0.0.1:4180').rstrip('/')
OUT = ROOT / 'output/playwright/world/survey-review'


def cloud():
    # A 3 x 5 metre tilted rectangle, followed by a floor of independent samples.
    points = [[1, 1, 2], [4, 1, 2], [4, 4, 6], [1, 4, 6]]
    points += [[3, 1, 4], [0, 1, 6], [5, 1, 1], [4, 1.09, 3]]
    points += [[x / 2, 0, z / 2] for x in range(11) for z in range(13)]
    points += [[x, 0, z] for x in (1.04, 1.19) for z in (2.78, 2.94)]
    # Two measured wall sections with a gap around x=2, at three different heights.
    points += [[.125 + col / 4, y, 5.25] for col in (*range(1, 7), *range(10, 17)) for y in (.6, 1, 1.4)]
    return {'units': 'm', 'coordinateFrame': 'right-handed-y-up', 'source': 'Authored sloping rectangle',
            'scale': {'source': 'authored-example', 'metresPerUnit': 1, 'selfReported': True, 'verified': False},
            'points': [p + [86, 160, 145] for p in points]}


def file_input(control, name, data):
    control.set_input_files({'name': name, 'mimeType': 'application/octet-stream', 'buffer': data})


def download(page, button):
    with page.expect_download() as pending:
        button.click()
    item = pending.value
    assert item.failure() is None
    return item.path().read_bytes()


def open_workbench(page):
    response = page.goto(f'{ORIGIN}/world/?open=survey-review', wait_until='domcontentloaded')
    assert response is not None and response.ok
    outer = 'iframe[title^="BrainSNN World Builder:"]'
    page.wait_for_selector(f'{outer}, #studio-workbench', state='attached')
    studio = page.frame_locator(outer) if page.locator(outer).count() else page
    tool = studio.frame_locator('#studio-workbench-frame')
    expect(tool.locator('#survey-file')).to_be_attached(timeout=30000)
    sizes = tool.locator('body').evaluate('b => [innerWidth, b.scrollWidth, document.documentElement.scrollWidth]')
    assert max(sizes[1:]) <= sizes[0] + 1, sizes
    return tool


def measurement(tool, kind, indices, expected_total=None):
    tool.locator('#survey-kind').select_option(kind)
    tool.locator('#survey-indices').fill(','.join(map(str, indices)))
    tool.locator('#survey-measure').click()
    if expected_total is not None:
        expect(tool.locator('#survey-measurements li')).to_have_count(expected_total)


def pick_rendered_point(tool, touch):
    canvas = tool.locator('#survey-canvas')
    canvas.scroll_into_view_if_needed()
    screenshot = Image.open(io.BytesIO(canvas.screenshot(scale='css'))).convert('RGB')
    pixels = screenshot.load()
    position = None
    for y in range(screenshot.height):
        for x in range(screenshot.width):
            red, green, blue = pixels[x, y]
            if green > 110 and green > 1.4 * red and green > blue:
                position = {'x': x, 'y': y}
                break
        if position:
            break
    assert position, 'No authored coloured point appeared in the live 3D view'
    (canvas.tap if touch else canvas.click)(position=position)
    expect(tool.locator('#survey-indices')).to_have_value(re.compile(r'^\d+$'))
    tool.locator('#survey-reset-picks').click()


def raster_export(data, digest):
    with ZipFile(io.BytesIO(data)) as archive:
        assert archive.testzip() is None
        files = archive.namelist()
        by_ext = {ext: next(name for name in files if name.lower().endswith(ext))
                  for ext in ('.json', '.png', '.pgw')}
        manifest = json.loads(archive.read(by_ext['.json']))
        assert digest in json.dumps(manifest)
        image = Image.open(io.BytesIO(archive.read(by_ext['.png']))).convert('RGBA')
        world = [float(s) for s in archive.read(by_ext['.pgw']).decode().splitlines()]
        resolution, skew_y, skew_x, step_y, first_u, first_v = world
        assert isclose(resolution, 0.25) and isclose(step_y, -resolution)
        assert skew_y == skew_x == 0
        alpha = image.getchannel('A')
        assert alpha.getextrema() == (0, 255)

        def pixel(x, z):
            # Y-up horizontal slice: CAD u=X, v=-Z. PGW locates pixel centres.
            left = first_u - resolution / 2
            bottom = first_v - (image.height - .5) * resolution
            return floor((x - left) / resolution), image.height - 1 - floor((-z - bottom) / resolution)

        assert alpha.getpixel(pixel(3, 4)) == 255
        assert alpha.getpixel(pixel(2.5, 4)) == 0
        return manifest


def check_dxf(raw):
    drawing = ezdxf.read(io.StringIO(raw.decode()))
    assert drawing.header['$INSUNITS'] == 6
    entities = drawing.modelspace()
    for layer in ('SECTION_COVERAGE', 'PICKED_LENGTH', 'PICKED_AREA'):
        assert list(entities.query(f'*[layer=="{layer}"]')), layer
    line, = entities.query('LINE[layer=="PICKED_LENGTH"]')
    assert tuple(line.dxf.start) == (1, -2, 0) and tuple(line.dxf.end) == (4, -6, 3)
    assert len(entities.query('LINE[layer=="PICKED_AREA"]')) == 4
    walls = entities.query('LINE[layer=="WALL_CANDIDATES"]')
    bounds = sorted((min(w.dxf.start.x, w.dxf.end.x), max(w.dxf.start.x, w.dxf.end.x)) for w in walls)
    assert len(bounds) == 2 and bounds[0][1] < 2 < bounds[1][0], bounds
    assert all(isclose(w.dxf.start.y, -5.25) and isclose(w.dxf.end.y, -5.25) for w in walls)


def check_grid_placement(page, tool, section, digest):
    tool.locator('#survey-control summary').click()
    tool.locator('[data-grid-name]').fill('Authored local grid, metres')
    # E = 1000 + Z and N = 2000 + X. A 90° rotation preserves this sample's scale.
    for i, row, easting, northing in ((0, 0, 1002, 2001), (1, 1, 1002, 2004)):
        tool.locator(f'[data-control-row="{i}"]').fill(str(row))
        tool.locator(f'[data-easting="{i}"]').fill(str(easting))
        tool.locator(f'[data-northing="{i}"]').fill(str(northing))
    button = tool.locator('[data-grid-export]')
    with ZipFile(io.BytesIO(download(page, button))) as bundle:
        placed = json.loads(bundle.read('placement.json'))
        coefficients = [float(n) for n in bundle.read('site-plan.pgw').split()]
        assert sha256(bundle.read('site-plan.png')).hexdigest() == placed['raster']['sha256']
    a, d, b, e, c, f = [float(n) for n in section['section']['worldFile'].split()]
    assert coefficients == [-d, a, -e, b, 1000 - f, 2000 + c]
    assert placed['source']['sourceSha256'] == digest and placed['metricVerified'] is False
    assert placed['residualsM'] == [0, 0] and placed['gridName'] == 'Authored local grid, metres'
    assert [p['sourceIndex'] for p in placed['controls']] == [0, 1]
    tool.locator('[data-northing="1"]').fill('2007')
    button.click()
    expect(tool.locator('[data-grid-status]')).to_contain_text('exceeds tolerance')


def check_floor_zip(data, digest):
    with ZipFile(io.BytesIO(data)) as archive:
        receipt = json.loads(archive.read('floor-support.json'))
        assert receipt['source']['sourceSha256'] == digest and receipt['metricVerified'] is False
        report = receipt['floorSupport']
        image = Image.open(io.BytesIO(archive.read('floor-support.png'))).convert('RGBA')
        assert image.size == (report['width'], report['height'])
        colors = {tuple(color): count for count, color in image.getcolors()}
        for label, color in zip(report['classes'], report['colorsRGBA']):
            assert colors.get(tuple(color), 0) == report['summary'][label]
        assert all(report['summary'][kind] > 0 for kind in ('unseen', 'limited', 'supported'))


def verify_filtered_preview(page, tool, fixture, digest):
    consent = tool.get_by_role('checkbox', name='Allow local processing of this copy')
    tool.locator('input[name="radius"]').fill('0.51')
    tool.locator('input[name="neighbors"]').fill('1')
    consent.check()
    tool.get_by_role('button', name='Denoise a copy', exact=True).click()
    filtered = json.loads(download(page, tool.get_by_role('button', name='Download filtered cloud')))
    audit = filtered['denoise']
    assert audit['sourceSha256'] == digest and audit['status'] == 'preview'
    assert audit['removedPoints'] > 0 and audit['pointsAdded'] == 0
    assert filtered['points'] == [fixture['points'][i] for i in filtered['originalIndices']]
    toggle = tool.locator('[data-preview]')
    toggle.click()
    expect(toggle).to_have_attribute('aria-pressed', 'true')
    toggle.click()
    expect(toggle).to_have_attribute('aria-pressed', 'false')


def check_registered_ply(page, tool):
    count = 50_001
    header = (f'ply\nformat binary_little_endian 1.0\nelement vertex {count}\n'
              'property float x\nproperty float y\nproperty float z\nend_header\n').encode()
    data = header + b''.join(struct.pack('<3f', i % 251, i // 251, 20) for i in range(count))
    file_input(tool.locator('#survey-file'), 'registered-mm.ply', data)
    tool.locator('#survey-up').select_option('z')
    tool.locator('#survey-units').select_option('.001')
    tool.locator('#survey-open').click()
    measurement(tool, 'distance', [0, 13], 1)
    report = json.loads(download(page, tool.locator('#survey-json')))
    assert report['source']['sourceSha256'] == sha256(data).hexdigest()
    assert len(report['measurements']) == 1
    reading = report['measurements'][0]
    for point, source_index in zip(reading['points'], reading['sourceIndices']):
        expected = [source_index % 251 * 0.001, 0.02, -(source_index // 251) * 0.001]
        assert all(isclose(a, b, abs_tol=1e-9) for a, b in zip(point, expected))


def check_semantic_review(page, tool):
    folder = ROOT / 'brainsnn-r3f-app/public/world/examples/semantic-room'
    receipt_bytes = (folder/'instances.json').read_bytes()
    report = json.loads(receipt_bytes)
    masks = json.loads((folder/'frame-masks.json').read_bytes())
    instance = report['instances'][0]
    tool.locator('#survey-semantic-example').click()
    expect(tool.locator('#semantic-objects button')).to_have_count(len(report['instances']))
    tool.locator('#semantic-objects button').first.click()
    expect(tool.locator('#semantic-label')).to_have_text(instance['label'])
    tool.locator('#semantic-sample-photo').click()
    expect(tool.locator('#semantic-mask')).to_be_visible()
    expected = instance['views'][0]
    frame = next(row for row in masks['frames'] if row['frameId'] == expected['frameId'])
    mask = next(row for row in frame['instances'] if row['id'] == expected['maskId'])
    actual = tool.locator('#semantic-mask').evaluate("""c => {
      const px=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
      let n=0;for(let i=3;i<px.length;i+=4)if(px[i])n++;return n;
    }""")
    assert actual == sum(run[1] for run in mask['runs'])
    tool.locator('#semantic-mask-toggle').uncheck()
    expect(tool.locator('#semantic-mask')).to_be_hidden()
    tool.locator('#semantic-decision').select_option('accepted')
    archive = download(page, tool.locator('#semantic-export'))
    with ZipFile(io.BytesIO(archive)) as saved:
        assert saved.read('instances.json') == receipt_bytes
        decision = json.loads(saved.read('review.json'))
        assert decision['decisions'] == [{'id':instance['id'],'status':'accepted'}]
        assert decision['receiptSha256'] == sha256(receipt_bytes).hexdigest()
    file_input(tool.locator('#semantic-file'), 'semantic-review.zip', archive)
    expect(tool.locator('#semantic-decision')).to_have_value('accepted')
    tool.locator('#survey-example').click()
    expect(tool.locator('#survey-name')).to_have_text('authored-room.json')
    expect(tool.locator('#semantic-objects button')).to_have_count(0)
    file_input(tool.locator('#semantic-file'), 'wrong-cloud.json', receipt_bytes)
    expect(tool.locator('#semantic-state')).to_contain_text('different source')
    expect(tool.locator('#semantic-export')).to_be_hidden()


def run_survey(page, touch):
    tool = open_workbench(page)
    check_semantic_review(page, tool)
    file = tool.locator('#survey-file')
    fixture = cloud()
    raw = json.dumps(fixture, separators=(',', ':')).encode()
    file_input(file, 'independent.cloud.json', raw)
    tool.locator('#survey-open').click()
    expect(tool.locator('#survey-name')).to_have_text('independent.cloud.json')
    pick_rendered_point(tool, touch)
    measurement(tool, 'distance', [0, 2], 1)
    measurement(tool, 'area', [0, 1, 2, 3], 2)
    report = json.loads(download(page, tool.locator('#survey-json')))
    digest = sha256(raw).hexdigest()
    assert report['source']['sourceSha256'] == digest
    point_hash = sha256(b'brainsnn.dimension-points.v1\0right-handed-y-up\0m\0')
    for point in fixture['points']:
        point_hash.update(struct.pack('<6d', *point))
    assert report['source']['pointsSha256'] == point_hash.hexdigest()
    length, area = report['measurements']
    assert isclose(length['distanceM'], sqrt(34)) and length['indices'] == [0, 2]
    assert isclose(area['areaM2'], 15) and isclose(area['perimeterM'], 16)
    assert area['indices'] == [0, 1, 2, 3]
    assert all(m['source'] == report['source'] for m in (length, area))
    assert area['points'] == [point[:3] for point in fixture['points'][:4]]
    measurement(tool, 'area', [0, 1, 1, 2])
    expect(tool.locator('#survey-status')).to_contain_text('distinct')
    unchanged = json.loads(download(page, tool.locator('#survey-json')))
    assert unchanged['measurements'] == report['measurements']

    verify_filtered_preview(page, tool, fixture, digest)
    tool.locator('#survey-axis').select_option('y')
    tool.locator('#survey-offset').fill('1')
    tool.locator('#survey-thickness').fill('0.1')
    tool.locator('#survey-resolution').fill('0.25')
    tool.locator('#survey-section').click()
    check_dxf(download(page, tool.locator('#survey-dxf')))
    section = raster_export(download(page, tool.locator('#survey-png')), digest)
    check_grid_placement(page, tool, section, digest)
    tool.locator('#survey-floor').fill('0')
    tool.locator('#survey-band').fill('0.1')
    tool.locator('#survey-cell').fill('0.25')
    tool.locator('#survey-support').click()
    expect(tool.locator('#survey-support-figure')).to_be_visible()
    check_floor_zip(download(page, tool.locator('#survey-support-export')), digest)

    file_input(file, 'independent.cloud.json', b'{')
    tool.locator('#survey-open').click()
    expect(tool.locator('#survey-review')).to_be_hidden()
    expect(tool.locator('#survey-json')).to_be_hidden()
    check_registered_ply(page, tool)


def check_offline(browser):
    with browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True) as context:
        page = context.new_page()
        page.goto(f'{ORIGIN}/world/index.html', wait_until='domcontentloaded')
        page.wait_for_function('navigator.serviceWorker.controller !== null', timeout=60000)
        context.set_offline(True)
        response = page.goto(f'{ORIGIN}/world/survey-review.html', wait_until='domcontentloaded')
        assert response and response.from_service_worker
        page.locator('#survey-example').click()
        expect(page.locator('#survey-name')).to_have_text('authored-room.json')
        measurement(page, 'distance', [0, 1], 1)
        report = json.loads(download(page, page.locator('#survey-json')))
        assert isclose(report['measurements'][0]['distanceM'], .0225)
        print('PASS offline authored-room measurement and export', flush=True)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        for name in os.environ.get('WORLD_BROWSERS', 'chromium,webkit').split(','):
            engine = getattr(p, name)
            args = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] if name == 'chromium' else []
            with engine.launch(executable_path=os.getenv(f'PLAYWRIGHT_{name.upper()}_PATH'), args=args) as browser:
                for width in (1360, 390):
                    with browser.new_context(viewport={'width': width, 'height': 844}, is_mobile=width == 390,
                                             has_touch=width == 390, service_workers='block') as context:
                        page = context.new_page()
                        errors = []
                        page.on('pageerror', lambda error: errors.append(str(error)))
                        try:
                            run_survey(page, width == 390)
                            assert not errors, errors
                            print(f'PASS survey review {name} {width}px', flush=True)
                        except Exception as error:
                            print(f'Failed {name} {width}px: {error}', flush=True)
                            try:
                                page.screenshot(path=OUT / f'{name}-{width}-failure.png', timeout=5000)
                            except Exception as capture_error:
                                print(f'Unable to capture failed page: {capture_error}', flush=True)
                            raise
                if name == 'chromium':
                    check_offline(browser)


if __name__ == '__main__':
    main()
