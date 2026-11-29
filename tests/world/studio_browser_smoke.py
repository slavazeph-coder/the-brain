"""Exercise the World Builder studio: one bar for every tool and a workbench for separate tool pages.

Real browser, real static site, no worker and no uploads. Checks that every chapter lists its tools,
that in-page tools and workbench pages open without losing a map edit, that focus returns where it
came from, and that the bar holds together at 1360, 390 and 320 px with standard and larger text.
"""
from __future__ import annotations

import argparse
from functools import partial
import json
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.parse import urldefrag

from playwright.sync_api import expect, sync_playwright

from stereo_depth_browser_smoke import PUBLIC, QuietHandler, StaticServer

# The workspace bar's areas (docs/product-structure.md): Renovation, Robotics, Capture, World, Save & share,
# Developers, Labs. Ids stay those of the showcase chapters each area starts from.
CHAPTERS = ('building', 'robot', 'capture', 'scan', 'share', 'developers', 'labs')
WORKBENCH_SAMPLES = ('/world/autonomy.html#view', '/world/sense-trial.html', '/arena/index.html')


def chapter_sizes(page):
    """Each bar area's (core, total) tool counts, composed exactly as the page composes them."""
    return page.evaluate("""async () => {
      const [{chapters: showcase}, {workspaceChapters}] = await Promise.all([import('./showcase-features.mjs'), import('./playground-catalog.mjs')]);
      const chapters = workspaceChapters(showcase);
      return Object.fromEntries(chapters.map(chapter => [chapter.id,
        [chapter.features.filter(feature => feature.core).length, chapter.features.length]]));
    }""")


def make_map_edit(page):
    page.locator('#tab-world').click()
    name = page.locator('#object-name')
    draft = 'Studio keeps this authored edit'
    name.fill(draft)
    name.press('Tab')
    return {'name': draft, 'object': page.locator('#objects').input_value()}


def verify_map_edit(page, draft):
    page.locator('#tab-world').click()
    expect(page.locator('#objects')).to_have_value(draft['object'])
    expect(page.locator('#object-name')).to_have_value(draft['name'])


def open_chapter(page, key):
    button = page.locator(f'#studio-chapter-{key}')
    if not button.is_visible():
        page.locator('#studio-search-open').click()
    button.click()
    expect(button).to_have_attribute('aria-expanded', 'true')
    expect(page.locator('#studio-panel')).to_be_visible()
    return button


def verify_chapters(page, sizes):
    for key in CHAPTERS:
        button = open_chapter(page, key)
        core, total = sizes[key]
        tools = page.locator('#studio-panel .studio-tool')
        # A chapter opens on its core tools; More tools lists the rest in place, focused on the first new one.
        expect(tools).to_have_count(core)
        expect(page.locator('#studio-panel .studio-panel-count')).to_have_text(f'{core} of {total} tools')
        expect(tools.first).to_be_focused()
        page.locator('#studio-more-tools').click()
        expect(tools).to_have_count(total)
        expect(page.locator('#studio-more-tools')).to_have_count(0)
        expect(tools.nth(core)).to_be_focused()
        for card in tools.all():
            assert card.locator('strong').inner_text().strip()
            assert card.locator('.studio-access').inner_text().strip()
        page.keyboard.press('Escape')
        expect(page.locator('#studio-panel')).to_be_hidden()
        expect(button).to_have_attribute('aria-expanded', 'false')
        expect(button if button.is_visible() else page.locator('#studio-search-open')).to_be_focused()
    expect(page.locator('[data-studio-chapter][aria-expanded="true"]')).to_have_count(0)


def verify_search(page):
    page.locator('#studio-search-open').click()
    search = page.locator('#studio-search')
    expect(search).to_be_focused()
    search.fill('drawings')
    expect(page.locator('#studio-panel .studio-tool').first).to_be_visible()
    hits = page.locator('#studio-panel .studio-tool').count()
    search.fill('route zzzznothing')
    expect(page.locator('#studio-panel .studio-tool')).to_have_count(0)
    expect(page.locator('#studio-panel .studio-panel-count')).to_contain_text('No tool matches')
    page.keyboard.press('Escape')
    expect(page.locator('#studio-panel')).to_be_hidden()
    expect(page.locator('#studio-search-open')).to_be_focused()
    return hits


def verify_in_page(page):
    open_chapter(page, 'robot')
    page.locator('#studio-panel [data-studio-target="tab:world"]').click()
    expect(page.locator('#tab-world')).to_have_attribute('aria-selected', 'true')
    expect(page.locator('#map-name')).to_be_focused()
    expect(page.locator('#map-name')).to_be_in_viewport()
    open_chapter(page, 'scan')
    page.locator('#studio-panel [data-studio-target="layer:repair"]').click()
    expect(page.locator('#layer-tab-repair')).to_have_attribute('aria-selected', 'true')
    expect(page.locator('#layer-panel-repair')).to_be_visible()
    expect(page.locator('#studio-chapter-scan')).to_have_class(re.compile(r'\bcurrent\b'))


def verify_workbench(page, target):
    path, fragment = urldefrag(target)
    chapter = 'robot'
    open_chapter(page, chapter)
    page.locator(f'#studio-panel [data-studio-target="{target}"]').click()
    workbench = page.locator('#studio-workbench')
    expect(workbench).to_be_visible()
    expect(page.locator('#studio-workbench-title')).to_be_focused()
    page.wait_for_function("""path => { try {
      const frame = document.getElementById('studio-workbench-frame');
      return frame.contentWindow.location.pathname === path && frame.contentDocument.readyState === 'complete';
    } catch { return false; } }""", arg=path)
    frame = page.frame_locator('#studio-workbench-frame')
    expect(frame.locator('#page-title' if path.startswith('/arena/') else 'h1').first).to_be_visible()
    state = page.locator('#studio-workbench-frame').evaluate("""frame => {
      const header = frame.contentDocument.querySelector('[data-studio-hidden=site-header]');
      return {hash: frame.contentWindow.location.hash.slice(1), header: header ? header.hidden : null,
              embedded: frame.contentDocument.documentElement.dataset.embedded || null};
    }""")
    assert state['embedded'] == 'studio', state
    # World pages lose their duplicate site header; the Arena keeps its own section navigation.
    assert state['header'] == (True if path.startswith('/world/') else None), (target, state)
    if fragment:
        assert state['hash'] == fragment, (target, state)
    # The workbench header stays readable below the bar after the page settles.
    page.wait_for_timeout(1800)
    bar = page.locator('#studio-bar').bounding_box()
    title = page.locator('#studio-workbench-title').bounding_box()
    assert title['y'] >= bar['y'] + bar['height'] - 1, (bar, title)
    expect(page.locator('#studio-workbench-tab')).to_have_attribute('target', '_blank')
    page.locator('#studio-workbench-close').click()
    expect(workbench).to_be_hidden()
    topic = page.locator(f'#studio-chapter-{chapter}')
    expect(topic if topic.is_visible() else page.locator('#studio-search-open')).to_be_focused()
    assert page.locator('#studio-workbench-frame').get_attribute('src') == 'about:blank'


def verify_home(page):
    open_chapter(page, 'robot')
    page.locator('#studio-panel [data-studio-target="/world/autonomy.html#view"]').click()
    expect(page.locator('#studio-workbench')).to_be_visible()
    page.locator('#studio-home').click()
    expect(page.locator('#studio-workbench')).to_be_hidden()
    expect(page.locator('#workspace')).to_be_in_viewport()
    expect(page.locator('#studio-world-name')).to_have_text(page.locator('#workspace-project-name').inner_text().strip())


def verify_flow(page):
    """The current room, pickers and editing tools come before its map; file commands follow it."""
    flow = page.evaluate("""() => {
      const host = document.getElementById('unified-workspace');
      const workspace = document.getElementById('workspace');
      const selectors = ['.unified-heading', '#robot-setup', '.workspace-journey',
        '#map-workspace', '#workspace-command-bar'];
      const parts = selectors.map(s => workspace.querySelector(s));
      const journey = parts[2].getBoundingClientRect(), editor = parts[3].getBoundingClientRect();
      const command = parts[4];
      return {
        ordered: parts.every((el, i) => el && (i === 0 || (parts[i - 1].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING))),
        tabsInJourney: !!parts[2].querySelector('#tab-world') && !!parts[2].querySelector('#workspace-step-drawings'),
        gapToEditor: Math.round(editor.top - journey.bottom),
        mapOffset: Math.round(document.getElementById('viewport').getBoundingClientRect().top - workspace.getBoundingClientRect().top),
        command: ['world-title', 'provenance', 'undo-edit', 'redo-edit', 'fork', 'save-map-to-project', 'export', 'sandbox-scene', 'sandbox-share', 'sandbox-context']
          .every(id => command.contains(document.getElementById(id))),
        moreAfterStatus: !!(document.getElementById('status').compareDocumentPosition(document.getElementById('world-layer-tools')) & Node.DOCUMENT_POSITION_FOLLOWING),
        flow: host.dataset.flow,
      };
    }""")
    assert flow['ordered'] and flow['tabsInJourney'] and flow['command'] and flow['moreAfterStatus'], flow
    assert 0 <= flow['gapToEditor'] <= 2, flow
    assert 0 < flow['mapOffset'] <= 700, flow
    assert flow['flow'] == 'editor-first', flow
    # A tool tab switches the editor directly below it.
    page.locator('#tab-test').click()
    expect(page.locator('#tab-test')).to_have_attribute('aria-selected', 'true')
    expect(page.locator('#panel')).to_have_attribute('aria-labelledby', 'tab-test')
    page.locator('#tab-world').click()
    return flow


WHAT_IF_WORLD = {'schema': 'brainsnn.world.v1', 'name': 'Mission fixture', 'width': 10, 'depth': 6, 'provenance': 'observed',
                 'scaleReviewed': True, 'mapReviewed': True, 'start': {'x': 1.0, 'z': 3.0},
                 'objects': [{'id': 'cart', 'name': 'golf cart', 'kind': 'obstacle', 'x': 4.0, 'z': 2.0, 'w': 1.2, 'd': 2.0, 'h': 1.8}]}


def stars(page):
    return page.locator('[data-mission-stars]').inner_text()


def verify_missions(page):
    """Play the mission loop on real planner output: cover the floor, route to a spot, then a reviewed shortcut."""
    expect(page.locator('[data-mission-stars]')).to_have_text('0/11')
    page.locator('#files').set_input_files({'name': 'mission.json', 'mimeType': 'application/json',
                                            'buffer': json.dumps(WHAT_IF_WORLD).encode()})
    page.wait_for_function("document.querySelector('#world-title').textContent==='Mission fixture'")
    page.locator('#scale-reviewed').check()
    page.locator('#map-reviewed').check()
    # 1. Let it try: a coverage run earns First run, and the map card reports floor covered, not a fake score.
    page.locator('#robot-setup-run').click()
    expect(page.locator('[data-mission-stars]')).to_have_text('1/11', timeout=15_000)
    toast = page.locator('.mission-toast')
    expect(toast).to_contain_text('First run')
    expect(toast).to_contain_text('Next: Find a route with different robots.')
    # This context asks for reduced motion, so Let it try does not start the replay by itself.
    expect(page.locator('#replay')).to_have_text('Replay')
    card = page.locator('#viewport .mission-run-card')
    expect(card).to_contain_text('Floor covered!')
    expect(card).to_contain_text('Simulated route')
    for layer in ('.mission-toast', '.mission-run-card'):
        assert page.locator(layer).first.evaluate("el => getComputedStyle(el).pointerEvents") == 'none', layer
    # 2. Route to a spot: Pick the spot.
    page.locator('[data-tab=test]').click()
    page.locator('.goal-spot summary').click()
    page.locator('#goal-x').fill('8.5'); page.locator('#goal-x').dispatch_event('change')
    page.locator('#goal-z').fill('3'); page.locator('#goal-z').dispatch_event('change')
    page.locator('[data-action=route-spot]').click()
    expect(page.locator('[data-mission-stars]')).to_have_text('2/11')
    expect(card).to_contain_text('Route found!')
    # 3. Remove the cart, review again and route again: the what-if comparison scores the shortcut and levels up.
    page.locator('[data-tab=world]').click()
    page.select_option('#objects', 'cart')
    page.locator('[data-action=remove-object]').click()
    page.locator('#map-reviewed').check()
    page.locator('[data-tab=test]').click()
    page.locator('[data-action=what-if-route]').click()
    # The fixture's detour around the cart is about 3 m, so the cut earns two Shortcut stars (2 m tier).
    expect(page.locator('[data-mission-stars]')).to_have_text('4/11')
    expect(toast).to_contain_text('Shortcut')
    expect(toast).to_contain_text('Level 2: Explorer')
    expect(card).to_contain_text('m shorter!')
    expect(page.locator('[data-mission-level]')).to_have_text('Level 2')
    # 4. The board shows each mission, its stars and a working Show me.
    page.locator('#studio-missions-open').click()
    expect(page.locator('#studio-missions-open')).to_have_attribute('aria-expanded', 'true')
    expect(page.locator('.mission-card')).to_have_count(7)
    expect(page.locator('.mission-card[data-mission="shortcut"] .mission-stars')).to_have_attribute('aria-label', '2 of 3 stars')
    expect(page.locator('.mission-card[data-mission="spot"]')).to_have_attribute('data-done', 'true')
    expect(page.locator('.mission-card[data-next="true"]')).to_have_attribute('data-mission', 'garage')
    page.keyboard.press('Escape')
    expect(page.locator('#studio-missions-open')).to_be_focused()
    page.locator('#studio-missions-open').click()
    page.locator('.mission-card[data-mission="street"] .mission-go').click()
    expect(page.locator('#robot-setup [data-world="street"]')).to_be_focused()
    # 5. Stars stay in this browser.
    page.reload(wait_until='domcontentloaded')
    expect(page.locator('[data-mission-stars]')).to_have_text('4/11')
    return {'stars': stars(page)}


def verify_layout(page, width):
    page.set_viewport_size({'width': width, 'height': 850})
    size = page.evaluate("""() => {
      const visible = [...document.querySelectorAll('#studio-bar > a, #studio-bar > button, #studio-chapters > button')]
        .filter(el => el.getClientRects().length).map(el => el.getBoundingClientRect());
      let overlaps = 0;
      for (let i = 0; i < visible.length; i++) for (let j = i + 1; j < visible.length; j++) {
        const a = visible[i], b = visible[j];
        if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) overlaps++;
      }
      const small = [...document.querySelectorAll('#studio-sticky button, #studio-sticky a')]
        .filter(el => el.getClientRects().length && el.getBoundingClientRect().height < 44).length;
      return {viewport: innerWidth, page: document.documentElement.scrollWidth, overlaps, small};
    }""")
    assert size['page'] <= size['viewport'] + 1, size
    assert size['overlaps'] == 0 and size['small'] == 0, size
    open_chapter(page, 'capture')
    panel = page.locator('#studio-panel').bounding_box()
    bar = page.locator('#studio-bar').bounding_box()
    assert panel['y'] >= bar['y'] + bar['height'] - 1, (bar, panel)
    assert panel['x'] >= -1 and panel['x'] + panel['width'] <= width + 1, (panel, width)
    page.keyboard.press('Escape')
    return size


def verify_browser(engine, url, output, axe_script):
    flags = {'args': ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']} if engine.name == 'chromium' else {}
    browser = engine.launch(headless=True, **flags)
    try:
        context = browser.new_context(viewport={'width': 1360, 'height': 1000}, reduced_motion='reduce',
                                      has_touch=True, service_workers='block')
        errors, writes = [], []
        page = context.new_page()
        page.on('pageerror', lambda error: errors.append(str(error)))

        def safe_route(route):
            if route.request.method in ('GET', 'HEAD', 'OPTIONS'):
                route.continue_()
            else:
                writes.append(route.request.url)
                route.abort()

        context.route('**/*', safe_route)
        response = page.goto(url, wait_until='domcontentloaded')
        assert response and response.ok, url
        expect(page.locator('#objects option').first).to_be_attached()
        expect(page.locator('#studio-chapters [data-studio-chapter]')).to_have_count(len(CHAPTERS))
        expect(page.locator('#studio-chapter-building')).to_have_text(re.compile('Renovation'))
        expect(page.locator('#studio-chapter-labs')).to_be_visible()
        sizes = chapter_sizes(page)
        flow = verify_flow(page)
        draft = make_map_edit(page)
        verify_chapters(page, sizes)
        hits = verify_search(page)
        verify_in_page(page)
        for target in WORKBENCH_SAMPLES:
            verify_workbench(page, target)
        verify_home(page)
        verify_map_edit(page, draft)
        missions = verify_missions(page)
        page.locator('#studio-sticky').screenshot(path=output/f'{engine.name}-bar.png')
        layouts = {}
        for width in (390, 320):
            layouts[width] = verify_layout(page, width)
        page.locator('#playground-text-size').tap()
        expect(page.locator('html')).to_have_attribute('data-reading-size', 'large')
        layouts['320-large'] = verify_layout(page, 320)
        violations = None
        if axe_script:
            page.set_viewport_size({'width': 1360, 'height': 1000})
            open_chapter(page, 'robot')
            page.add_script_tag(path=str(axe_script))
            violations = page.locator('#studio-sticky').evaluate("""async el => {
              const options = {runOnly:{type:'tag', values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}};
              const {violations} = await axe.run(el, options);
              return violations.map(issue => ({id: issue.id, targets: issue.nodes.map(node => node.target)}));
            }""")
            assert not violations, violations
        assert not errors and not writes, (errors, writes)
        report = {'engine': engine.name, 'flow': flow, 'missions': missions, 'chapters': sizes, 'searchHits': hits, 'workbench': list(WORKBENCH_SAMPLES),
                  'layouts': layouts, 'axeViolations': violations, 'pageErrors': errors, 'writes': writes}
        (output/f'{engine.name}-studio.json').write_text(json.dumps(report, indent=2) + '\n')
        print(f'{engine.name}: {sum(total for _, total in sizes.values())} tools ({sum(core for core, _ in sizes.values())} core) in {len(sizes)} chapters, missions {missions["stars"]}, search, in-page tools, '
              f'{len(WORKBENCH_SAMPLES)} workbench pages, retained map edit, 390/320 px and larger text.', flush=True)
    finally:
        browser.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--url', default=os.environ.get('WORLD_URL'))
    parser.add_argument('--out', type=Path)
    parser.add_argument('--axe', type=Path, help='Optional local axe-core browser bundle')
    args = parser.parse_args()
    server = None
    try:
        if args.url:
            url = args.url
        else:
            server = StaticServer(('127.0.0.1', 0), partial(QuietHandler, directory=str(PUBLIC)))
            Thread(target=server.serve_forever, daemon=True).start()
            url = f'http://127.0.0.1:{server.server_port}/world/index.html?nosw=1'
        with TemporaryDirectory() as scratch, sync_playwright() as playwright:
            output = args.out or Path(scratch)
            output.mkdir(parents=True, exist_ok=True)
            for name in os.environ.get('WORLD_BROWSERS', 'chromium,webkit').split(','):
                verify_browser(getattr(playwright, name), url, output, args.axe)
    finally:
        if server:
            server.shutdown()
            server.server_close()


if __name__ == '__main__':
    main()
