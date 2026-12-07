"""Real-browser checks for the robot-first playground: choose a robot, build its world, let it try.

Covers the robot and world cards, Let it try, the camera buttons, tapping a box on the map, the
object buttons, undo/redo of map edits (an undone map still needs review), More contrast, and
large-target/readable-text layouts at phone widths. The planner is the real browser planner on
the authored sample; no model output is substituted. WORLD_URL, WORLD_BROWSERS and WORLD_SMOKE_OUT
follow the other World browser smoke scripts.
"""
import json
import os
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
URL = os.environ.get('WORLD_URL', 'http://127.0.0.1:4180/world/index.html?nosw=1')
BROWSERS = os.environ.get('WORLD_BROWSERS', 'chromium,webkit').split(',')
OUTPUT = Path(os.environ.get('WORLD_SMOKE_OUT', str(ROOT / 'output/playwright/world')))
ROBOTS = ['cleaner', 'vacuum', 'amr', 'humanoid', 'forklift']


SAMPLE_TITLE = 'Studio 01 / training floor'


def open_world(page, reopens=None):
    """Load the World page. A fresh tab opens the authored sample. With `reopens`, this tab already has a space
    (docs/one-space.md): a reload reopens that map by name, whatever it holds, instead of the sample."""
    response = page.goto(URL, wait_until='domcontentloaded')
    assert response and response.ok, f'World document failed: {response}'
    if reopens is None:
        expect(page.locator('#objects option').first).to_be_attached()
    else:
        expect(page.locator('#world-title')).to_have_text(reopens)
        if reopens != SAMPLE_TITLE:  # the sample is what a fresh tab opens anyway, so nothing is announced for it
            expect(page.locator('#status')).to_contain_text(f'Your space is open: {reopens}')
    expect(page.locator('#robot-setup [data-robot]')).to_have_count(len(ROBOTS))


def open_picker(page, kind):
    picker = page.locator(f'#robot-setup .setup-{kind}')
    if not picker.evaluate('el => el.open'):
        picker.locator('summary').click()


def pressed(page, selector):
    return page.locator(selector).get_attribute('aria-pressed') == 'true'


def object_count(page):
    return page.locator('#objects option').count()


def canvas_png(page):
    return page.locator('#world-canvas').screenshot()


def check_robots(page):
    assert pressed(page, '[data-robot=cleaner]'), 'The cleaning robot starts chosen'
    before = canvas_png(page)
    expect(page.locator('#setup-robots-label')).to_contain_text('Cleaning robot')
    expect(page.locator('[data-robot=forklift]')).to_be_hidden()
    open_picker(page, 'robots')
    page.locator('[data-robot=forklift]').click()
    expect(page.locator('#setup-robots-label')).to_be_focused()
    expect(page.locator('#setup-robots-label')).to_contain_text('Compact forklift')
    assert pressed(page, '[data-robot=forklift]') and not pressed(page, '[data-robot=cleaner]')
    assert canvas_png(page) != before, 'The chosen robot body is drawn on the map'
    # The card and the existing robot list are the same choice, both ways.
    page.locator('#tab-test').click()
    expect(page.locator('#robot')).to_have_value('forklift')
    page.locator('#robot').select_option('vacuum')
    expect(page.locator('[data-robot=vacuum]')).to_have_attribute('aria-pressed', 'true')
    page.locator('#tab-world').click()
    # Keyboard: a focused card is chosen with Space.
    open_picker(page, 'robots')
    page.locator('[data-robot=cleaner]').focus()
    page.keyboard.press('Space')
    expect(page.locator('[data-robot=cleaner]')).to_have_attribute('aria-pressed', 'true')


def check_let_it_try(page):
    run = page.locator('#robot-setup-run')
    expect(run).to_be_enabled()
    run.click()
    page.wait_for_function("document.querySelector('#metric-distance').textContent.includes('m')", timeout=30000)
    expect(page.locator('#status')).to_contain_text('Planning preview complete')
    expect(page.locator('#robot-setup-note')).to_contain_text('simulation')


def check_camera(page):
    before = canvas_png(page)
    page.locator('#cam-left').click()
    turned = canvas_png(page)
    assert turned != before, 'Turn left changes the view'
    page.locator('#cam-in').click()
    assert canvas_png(page) != turned, 'Zoom in changes the view'
    page.locator('#cam-names').click()
    assert pressed(page, '#cam-names')
    page.locator('#cam-names').click()
    page.locator('#reset-view').click()


def check_preview_camera(page):
    # Observe the actual rendered camera matrix. A panning regression also changes pixels,
    # but cannot pass the rotation-basis assertion below. No camera implementation is mocked.
    page.evaluate("""() => {
      const gl = WebGL2RenderingContext.prototype, names = new WeakMap();
      const locate = gl.getUniformLocation, upload = gl.uniformMatrix4fv;
      window.__robotPreviewView = null;
      gl.getUniformLocation = function(program, name) {
        const location = locate.call(this, program, name);
        if (location) names.set(location, name);
        return location;
      };
      gl.uniformMatrix4fv = function(location, transpose, value) {
        if (this.canvas.id === 'visual-canvas' && names.get(location) === 'view')
          window.__robotPreviewView = Array.from(value);
        return upload.call(this, location, transpose, value);
      };
    }""")
    rows = [f'{x / 4} {y / 4} {(x * x + y) / 20} 70 200 230'
            for x in range(-4, 5) for y in range(-3, 4)]
    ply = ('ply\nformat ascii 1.0\ncomment authored camera-control fixture\n'
           f'element vertex {len(rows)}\nproperty float x\nproperty float y\nproperty float z\n'
           'property uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n'
           + '\n'.join(rows) + '\n')
    page.locator('#files').set_input_files({'name': 'authored-camera-controls.ply',
                                          'mimeType': 'application/octet-stream', 'buffer': ply.encode()})
    canvas = page.locator('#visual-canvas')
    expect(canvas).to_be_visible()
    canvas.scroll_into_view_if_needed()
    page.wait_for_function('window.__robotPreviewView?.length === 16')
    page.locator('#reset-view').click()
    page.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    before = page.evaluate('window.__robotPreviewView')
    page.locator('#cam-left').click()
    page.wait_for_function('before => [0,1,2,4,5,6,8,9,10].some(i => Math.abs(window.__robotPreviewView[i] - before[i]) > .01)', arg=before)
    page.locator('#cam-right').click()
    page.wait_for_function('before => window.__robotPreviewView.every((value, i) => Math.abs(value - before[i]) < .00001)', arg=before)
    canvas.press('ArrowRight')
    page.wait_for_function('before => [12,13,14].some(i => Math.abs(window.__robotPreviewView[i] - before[i]) > .001)', arg=before)
    panned = page.evaluate('window.__robotPreviewView')
    assert all(abs(panned[i] - before[i]) < .00001 for i in (0, 1, 2, 4, 5, 6, 8, 9, 10)), 'Preview arrows still pan without rotating'
    page.locator('#reset-view').click()
    page.wait_for_function('before => window.__robotPreviewView.every((value, i) => Math.abs(value - before[i]) < .00001)', arg=before)


def check_tap_to_choose(page):
    canvas = page.locator('#world-canvas')
    box = canvas.bounding_box()
    start = page.locator('#objects').input_value()
    for row in range(2, 9):
        for col in range(2, 12):
            page.mouse.click(box['x'] + box['width'] * col / 13, box['y'] + box['height'] * row / 10)
            if page.locator('#objects').input_value() != start:
                chosen = page.locator('#objects').input_value()
                chip = page.locator(f'[data-object-chip="{chosen}"]')
                expect(chip).to_have_attribute('aria-pressed', 'true')
                return
    raise AssertionError('Tapping the map never chose an object')


def check_chips(page):
    chips = page.locator('[data-object-chip]')
    assert chips.count() == object_count(page), 'One button per object'
    last = chips.nth(chips.count() - 1)
    target = last.get_attribute('data-object-chip')
    last.click()
    expect(page.locator('#objects')).to_have_value(target)
    expect(page.locator(f'[data-object-chip="{target}"]')).to_have_attribute('aria-pressed', 'true')


def check_undo(page):
    count = object_count(page)
    expect(page.locator('#undo-edit')).to_be_disabled()
    page.locator('[data-action=remove-object]').click()
    expect(page.locator('#objects option')).to_have_count(count - 1)
    expect(page.locator('#undo-edit')).to_be_enabled()
    page.locator('#undo-edit').click()
    expect(page.locator('#objects option')).to_have_count(count)
    expect(page.locator('#status')).to_contain_text('Change undone')
    # The restored geometry is not trusted until a person reviews it again.
    page.locator('#tab-world').click()
    expect(page.locator('#map-reviewed')).not_to_be_checked()
    expect(page.locator('#robot-setup-note')).to_contain_text('Before it can try')
    page.locator('#redo-edit').click()
    expect(page.locator('#objects option')).to_have_count(count - 1)
    page.locator('body').click(position={'x': 5, 'y': 5})
    page.keyboard.press('Control+z')
    expect(page.locator('#objects option')).to_have_count(count)


def check_worlds(page):
    page.on('dialog', lambda dialog: dialog.accept())
    open_picker(page, 'worlds')
    page.locator('[data-world=empty]').click()
    expect(page.locator('[data-world=empty]')).to_have_attribute('aria-pressed', 'true')
    expect(page.locator('#world-title')).to_have_text('My measured space')
    expect(page.locator('#object-chooser')).to_be_hidden()
    open_picker(page, 'worlds')
    page.locator('[data-world=sample]').click()
    expect(page.locator('[data-world=sample]')).to_have_attribute('aria-pressed', 'true')
    expect(page.locator('#world-title')).to_have_text(SAMPLE_TITLE)
    open_picker(page, 'worlds')
    page.locator('[data-world=street]').click()
    expect(page.locator('#street-workspace')).to_be_visible(timeout=45000)
    expect(page.locator('[data-world=street]')).to_have_attribute('aria-pressed', 'true')
    expect(page.locator('#robot-setup-run')).to_contain_text('Open street routes')
    expect(page.locator('#undo-edit')).to_be_hidden()
    open_picker(page, 'worlds')
    page.locator('[data-world=sample]').click()
    expect(page.locator('#map-workspace')).to_be_visible()
    expect(page.locator('[data-world=sample]')).to_have_attribute('aria-pressed', 'true')


def check_contrast(page):
    button = page.locator('#playground-contrast')
    button.click()
    assert page.evaluate("document.documentElement.dataset.contrast") == 'more'
    expect(button).to_have_attribute('aria-pressed', 'true')
    # The tab's space is the last map, not the PLY preview the title shows now (docs/one-space.md).
    space = page.evaluate("JSON.parse(sessionStorage.getItem('brainsnn.space.v1') || 'null')?.world?.name")
    assert space, 'the Workspace published its map as this tab\'s space'
    open_world(page, reopens=space)  # the reload keeps this tab's map as well as the contrast setting
    assert page.evaluate("document.documentElement.dataset.contrast") == 'more', 'More contrast is remembered'
    page.locator('#playground-contrast').click()
    assert page.evaluate("document.documentElement.dataset.contrast || ''") == ''
    open_picker(page, 'worlds')  # back to the sample for the checks that follow
    page.locator('[data-world=sample]').click()
    expect(page.locator('#world-title')).to_have_text(SAMPLE_TITLE)


def check_big_robot(page):
    # The forklift does not fit the sample's corner start. The setup says so, offers the planner's nearest
    # fitting spot, and then sends the person to the map check that the moved start requires.
    open_picker(page, 'robots')
    page.locator('[data-robot=forklift]').click()
    page.locator('#robot-setup-run').click()
    expect(page.locator('#robot-setup-note')).to_contain_text('too big for its starting spot', timeout=30000)
    fix = page.locator('#robot-setup-fix')
    expect(fix).to_have_text('Move the start to where it fits')
    fix.click()
    expect(page.locator('#status')).to_contain_text('Start moved to where the compact forklift fits')
    expect(page.locator('#robot-setup-note')).to_contain_text('Before it can try')
    expect(fix).to_have_text('Show me what to check')
    fix.click()
    expect(page.locator('#map-reviewed')).to_be_focused()
    page.locator('#map-reviewed').check()
    expect(fix).to_be_hidden()
    page.locator('#robot-setup-run').click()
    page.wait_for_function("document.querySelector('#metric-distance').textContent.includes('m')", timeout=30000)


def check_no_fitting_start(page):
    room = {'schema': 'brainsnn.world.v1', 'name': 'Authored two-metre room',
            'width': 2, 'depth': 2, 'objects': [], 'provenance': 'authored', 'start': {'x': 1, 'z': 1}}
    page.locator('#files').set_input_files({'name': 'authored-small-room.json',
                                          'mimeType': 'application/json', 'buffer': json.dumps(room).encode()})
    expect(page.locator('#world-title')).to_have_text(room['name'])
    page.locator('#scale-reviewed').check()
    page.locator('#map-reviewed').check()
    open_picker(page, 'robots')
    page.locator('[data-robot=forklift]').click()
    page.locator('#robot-setup-run').click()
    expect(page.locator('#robot-setup-note')).to_contain_text('No starting spot fits', timeout=30000)
    fix = page.locator('#robot-setup-fix')
    expect(fix).to_have_text('Change robot size or clearance')
    fix.click()
    expect(page.locator('#robot-width')).to_be_focused()
    expect(page.locator('#robot-width')).to_have_value('1.1')
    expect(page.locator('#robot-depth')).to_have_value('2.4')
    expect(page.locator('#robot-margin')).to_have_value('0.1')
    page.locator('#tab-world').click()
    expect(page.locator('#start-x')).to_have_value('1')
    expect(page.locator('#start-z')).to_have_value('1')
    expect(page.locator('#map-reviewed')).to_be_checked()
    # Another authored map (as every robot game room is) is not the example room: choosing it opens the sample.
    expect(page.locator('[data-world=sample]')).to_have_attribute('aria-pressed', 'false')
    open_picker(page, 'worlds')
    page.locator('[data-world=sample]').click()
    expect(page.locator('#world-title')).to_have_text(SAMPLE_TITLE)


def check_mobile_map_options(page):
    options = page.locator('#workspace-command-bar')
    summary = options.locator('summary')
    assert not options.evaluate('el => el.open'), 'Map options should start closed on a phone.'
    expect(page.locator('#fork')).to_be_hidden()
    page.locator('a[href="#workspace-command-bar"]').click()
    expect(summary).to_be_focused()
    expect(page.locator('#fork')).to_be_visible()
    # A real object edit enables Undo. Open settings, undo the change and close settings again.
    field = page.locator('#object-x')
    before = field.input_value()
    field.fill(str(float(before) + 0.25))
    field.press('Tab')
    page.locator('#undo-edit').click()
    expect(field).to_have_value(before)
    summary.press('Space')
    expect(page.locator('#fork')).to_be_hidden()
    assert not options.evaluate('el => el.open'), 'Refresh must respect a closed disclosure.'


def check_mobile_map_first(page):
    def map_precedes_controls():
        return page.evaluate("""() => Boolean(document.getElementById('viewport').compareDocumentPosition(
          document.getElementById('unified-workspace')) & Node.DOCUMENT_POSITION_FOLLOWING)""")
    assert map_precedes_controls(), 'The initial map must come before the robot and editing controls on phones.'
    offset = page.locator('#viewport').evaluate("el => el.getBoundingClientRect().top - el.closest('#workspace').getBoundingClientRect().top")
    assert 0 <= offset < 220, f'The map starts {offset}px into the phone workspace.'
    page.locator('#tab-capture').click()
    expect(page.locator('#panel')).to_have_attribute('aria-labelledby', 'tab-capture')
    assert not map_precedes_controls(), 'File tools must come first when adding a capture.'
    page.locator('#tab-world').click()
    expect(page.locator('#panel')).to_have_attribute('aria-labelledby', 'tab-world')
    assert map_precedes_controls()


def check_readable(page, label):
    size = page.evaluate("""() => ({viewport: innerWidth,
      page: document.documentElement.scrollWidth, body: document.body.scrollWidth})""")
    assert max(size['page'], size['body']) <= size['viewport'] + 1, f'{label}: overflow {size}'
    small = page.evaluate("""() => [...document.querySelectorAll('#robot-setup button, .camera-dock button, #object-chips button, .edit-step')]
      .filter(b => b.offsetParent).map(b => b.getBoundingClientRect()).filter(r => r.width < 44 || r.height < 44).length""")
    assert small == 0, f'{label}: {small} setup or camera buttons are smaller than 44 px'
    tiny = page.evaluate("""() => [...document.querySelectorAll('#robot-setup *, .camera-dock *, #object-chooser *')]
      .filter(e => e.offsetParent && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()))
      .filter(e => parseFloat(getComputedStyle(e).fontSize) < 13).map(e => e.textContent.trim().slice(0, 30))""")
    assert not tiny, f'{label}: text under 13 px: {tiny}'
    # The workspace clips overflow, so document width alone misses cards that
    # expand beyond the setup panel. Inspect actual text fragments as well:
    # a title's glyphs can overlap the badge beyond the title element's box.
    clipped = page.locator('#robot-setup').evaluate("""setup => {
      const box = setup.getBoundingClientRect(), style = getComputedStyle(setup);
      const left = box.left + parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth);
      const right = box.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth);
      const issues = [];
      const fragments = element => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return [...range.getClientRects()];
      };
      for (const card of setup.querySelectorAll('.robot-card, .world-card')) {
        if (!card.getClientRects().length) continue;
        const rect = card.getBoundingClientRect();
        const name = card.dataset.robot || card.dataset.world;
        if (rect.left < left - 1 || rect.right > right + 1) issues.push(`${name}: card outside setup`);
        for (const text of card.querySelectorAll('strong, .robot-plain, .robot-facts > span, .world-words > span')) {
          if (fragments(text).some(r => r.left < rect.left - 1 || r.right > rect.right + 1)) {
            issues.push(`${name}: text outside card: ${text.textContent}`);
          }
        }
        const badge = card.querySelector('.world-chosen');
        if (badge && getComputedStyle(badge).display !== 'none') {
          const badgeRect = badge.getBoundingClientRect();
          for (const text of card.querySelectorAll('.world-words > *')) {
            if (fragments(text).some(r => Math.min(r.right, badgeRect.right) - Math.max(r.left, badgeRect.left) > 1
              && Math.min(r.bottom, badgeRect.bottom) - Math.max(r.top, badgeRect.top) > 1)) {
              issues.push(`${name}: badge overlaps ${text.textContent}`);
            }
          }
        }
      }
      return issues;
    }""")
    assert not clipped, f'{label}: clipped or overlapping setup content: {clipped}'


def run_browser(playwright, name):
    browser = getattr(playwright, name).launch()
    try:
        context = browser.new_context(viewport={'width': 1280, 'height': 900}, reduced_motion='reduce')
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        open_world(page)
        check_robots(page)
        check_let_it_try(page)
        check_camera(page)
        check_tap_to_choose(page)
        check_chips(page)
        check_undo(page)
        check_worlds(page)
        check_no_fitting_start(page)
        check_preview_camera(page)
        check_contrast(page)
        check_big_robot(page)
        page.screenshot(path=str(OUTPUT / f'robot-setup-{name}-desktop.png'))
        context.close()
        for width in (320, 390):
            for large in (False, True):
                context = browser.new_context(viewport={'width': width, 'height': 844}, has_touch=True, reduced_motion='reduce')
                page = context.new_page()
                page.on('pageerror', lambda error: errors.append(str(error)))
                if large:
                    page.add_init_script("localStorage.setItem('brainsnn-world-reading-size','large')")
                open_world(page)
                check_mobile_map_options(page)
                check_mobile_map_first(page)
                page.locator('#robot-setup').scroll_into_view_if_needed()
                open_picker(page, 'robots')
                check_readable(page, f'{name} {width}px robot choices')
                open_picker(page, 'worlds')
                check_readable(page, f'{name} {width}px {"large" if large else "standard"}')
                page.screenshot(path=str(OUTPUT / f'robot-setup-{name}-{width}{"-large" if large else ""}.png'), full_page=False)
                context.close()
        assert not errors, f'{name} page errors: {errors}'
    finally:
        browser.close()


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as playwright:
        for name in BROWSERS:
            run_browser(playwright, name.strip())
            print(f'robot setup browser smoke passed in {name}')


if __name__ == '__main__':
    main()
