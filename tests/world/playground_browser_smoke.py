"""The one playground: every BrainSNN tool opens in World Builder's workbench, beside the world, without the
tool's own site header or footer. Deep links (/world/?open=<tool>) open a tool straight away.

Run against the production build (the React routes need it): WORLD_SITE_URL (default http://127.0.0.1:4180),
WORLD_BROWSERS, PLAYWRIGHT_CHROMIUM_PATH.
"""
import os
import re

from playwright.sync_api import expect, sync_playwright

BASE = os.environ.get('WORLD_SITE_URL', 'http://127.0.0.1:4180').rstrip('/')


def open_playground(page, query=''):
    page.goto(f'{BASE}/world/index.html?nosw=1{query}', wait_until='load')
    page.locator('#studio-chapter-labs').wait_for(state='attached')


def ready(page, title):
    expect(page.locator('#studio-workbench')).to_have_attribute('data-state', 'ready', timeout=30000)
    expect(page.locator('#studio-workbench-title')).to_have_text(title)


def any_visible(locator):
    return any(locator.nth(i).is_visible() for i in range(locator.count()))


def check(browser, viewport):
    phone = viewport['width'] < 500
    context = browser.new_context(viewport=viewport, service_workers='block', reduced_motion='reduce',
                                  **({'is_mobile': True, 'has_touch': True} if phone else {}))
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    tool = page.frame_locator('#studio-workbench-frame')

    # A deep link opens the tool straight away (doorway.mjs starts it before the 3D workspace boots, and the
    # workspace adopts that load: the tool loads once); inside the playground it drops its own site chrome.
    tool_loads = []
    page.on('framenavigated', lambda frame: tool_loads.append(frame.url) if frame.parent_frame and '/agent-lab' in frame.url else None)
    open_playground(page, '&open=agent-lab')
    ready(page, 'Agent Lab')
    tool.locator('h1').first.wait_for()
    assert not any_visible(tool.locator('.al-header')), 'Agent Lab header hidden in the playground'
    expect(tool.locator('html')).to_have_attribute('data-embedded', 'studio')
    page.wait_for_timeout(600)
    assert len(tool_loads) == 1, f'the deep-linked tool loaded {len(tool_loads)} times: {tool_loads}'

    # A site link inside a tool (the API guide's "Open the developer platform") opens that tool here, not a
    # second workspace inside the frame.
    open_playground(page, '&open=read-the-processing-api-guide')
    ready(page, 'Read the processing API guide')
    tool.get_by_role('link', name='Open the developer platform').click()
    ready(page, 'Developer platform')
    tool.get_by_role('button', name='Start in the sandbox').wait_for()
    assert page.locator('#studio-workbench-frame').evaluate('f => f.contentWindow.location.pathname') == '/platform/'

    # Outside the workspace, a link to another tool (Agent Lab's evidence link) opens that tool in the workspace
    # (src/app/workspaceLinks.js). The link keeps its real href for new tabs and crawlers.
    standalone = context.new_page()
    standalone.on('pageerror', lambda error: errors.append(str(error)))
    standalone.goto(f'{BASE}/agent-lab', wait_until='load')
    # The server-rendered page (for crawlers) is replaced when the app mounts; use the live app's link.
    standalone.locator('.al-hero').first.wait_for()
    standalone.locator('a[href="/evidence"]:visible').first.click()
    standalone.wait_for_url(re.compile(r'/world/\?open=held-out-evidence$'), timeout=15000)
    standalone.close()

    # The guided tour (tour.mjs): the whole loop in six real tools, opened from /world/?tour=1, with a finish screen.
    open_playground(page, '&tour=1')
    dock = page.locator('#workspace-tour')
    expect(dock).to_be_visible()
    expect(dock.locator('.tour-count')).to_have_text('Step 1 of 6')
    dock.get_by_role('button', name='Show me').click()
    expect(dock.get_by_role('button', name='Show it again')).to_be_visible()
    for _ in range(5):
        dock.get_by_role('button', name='Next').click()
    expect(dock.locator('.tour-count')).to_have_text('Step 6 of 6')
    dock.get_by_role('button', name='Show me').click()
    ready(page, 'Developer platform')
    dock.get_by_role('button', name='Finish').click()
    expect(dock.get_by_role('heading', name='You have seen the whole loop.')).to_be_visible()
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), 'the tour dock fits the screen'
    dock.get_by_role('button', name='Close the tour').click()
    expect(dock).to_be_hidden()

    # Labs holds the content engine, brain models and toys, apart from the commercial areas; phones have no
    # chapter row and search instead.
    tools = page.locator('#studio-panel .studio-tool')
    if phone:
        page.locator('#studio-search-open').click()
        page.locator('#studio-search').fill('draft before publishing')
    else:
        expect(page.locator('#studio-chapters [data-studio-chapter]')).to_have_text(
            ['Renovation', 'Robotics', 'Capture', 'World', 'Save & share', 'Developers', 'Labs'], use_inner_text=True)
        page.locator('#studio-chapter-labs').click()
        assert tools.count() >= 3, 'Labs opens on its core tools'
        page.locator('#studio-more-tools').click()
        assert tools.count() >= 15, 'and expands to every lab tool'
    tools.filter(has_text='Check a draft before publishing').first.click()
    ready(page, 'Check a draft before publishing')
    tool.locator('textarea').first.wait_for(timeout=30000)
    assert not any_visible(tool.locator('.public-nav')), 'no second site header inside the playground'
    assert not any_visible(tool.locator('.sidebar-site-link')), 'no link that would load the homepage inside the frame'

    # Find a tool searches the whole catalogue; Walk opens with its controls but without its site bar.
    page.locator('#studio-search-open').click()
    page.locator('#studio-search').fill('walk a space')
    tools.filter(has_text='Walk a space with your phone').first.click()
    ready(page, 'Walk a space with your phone')
    tool.get_by_role('button', name='Start a walk').wait_for()

    # The developer platform keeps its header: its sandbox, key and theme controls live there.
    open_playground(page, '&open=developer-platform')
    ready(page, 'Developer platform')
    tool.get_by_role('button', name='Start in the sandbox').wait_for()

    # Back to my world closes the tool and unloads it.
    page.locator('#studio-workbench-close').click()
    expect(page.locator('#studio-workbench')).to_be_hidden()
    assert page.locator('#studio-workbench-frame').get_attribute('src') == 'about:blank'

    # The site nav's Renovation and Robotics links open their area's tools, phones included.
    for area, chapter, tool_name in (('renovation', 'building', 'Compare a model with its source'), ('robotics', 'robot', 'Run a practice route')):
        open_playground(page, f'&area={area}')
        expect(page.locator('#studio-panel')).to_be_visible()
        expect(page.locator(f'#studio-chapter-{chapter}')).to_have_attribute('aria-expanded', 'true')
        expect(tools.filter(has_text=tool_name).first).to_be_visible()
    open_playground(page, '&area=admin')
    page.wait_for_timeout(300)
    expect(page.locator('#studio-panel')).to_be_hidden()

    # Unknown deep links open nothing.
    open_playground(page, '&open=not-a-tool')
    page.wait_for_timeout(500)
    expect(page.locator('#studio-workbench')).to_be_hidden()

    # No sideways page scroll; on desktop all seven chapters fit the bar's row.
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')
    # 1440px is the desktop the bar is designed for; narrower laptops may scroll the row sideways as before.
    if viewport['width'] >= 1440:
        row = page.evaluate("() => { const r = document.getElementById('studio-chapters'); return [r.clientWidth, r.scrollWidth]; }")
        assert row[1] <= row[0] + 1, f'all seven chapters fit at {viewport["width"]}px: {row}'
    assert not errors, errors
    context.close()


if __name__ == '__main__':
    with sync_playwright() as playwright:
        for name in os.environ.get('WORLD_BROWSERS', 'chromium').split(','):
            executable = os.environ.get('PLAYWRIGHT_CHROMIUM_PATH')
            browser = getattr(playwright, name).launch(headless=True, **({'executable_path': executable} if name == 'chromium' and executable else {}))
            for viewport in ({'width': 1440, 'height': 1000}, {'width': 1280, 'height': 900}, {'width': 390, 'height': 844}):
                check(browser, viewport)
            browser.close()
            print(f'{name}: the playground opens every BrainSNN tool in its workbench (desktop, laptop and phone)')
