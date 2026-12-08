"""One space (docs/one-space.md), end to end in Chromium against the production build.

Game room -> Workspace -> the six floor-map tools on their own pages (autonomy, shelf inventory, factory line, fleet
learning, the platform planner toy, the Arena site test) -> an example-only tool -> back to the Workspace -> the
workbench frame -> own tab by handoff -> the game inside the Workspace -> a fresh tab with no space -> the React apps
(Agent Lab, Creative Engine, photo and video studio) open with the same bar, naming the app instead of the space.
WORLD_SITE_URL (default http://127.0.0.1:4180); screenshots in output/playwright/world/one-space.
"""
import os, re, sys
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

B = os.environ.get('WORLD_SITE_URL', 'http://127.0.0.1:4180').rstrip('/')
OUT = Path(os.environ.get('ONE_SPACE_OUT', 'output/playwright/world/one-space'))
OUT.mkdir(parents=True, exist_ok=True)
results = []


def check(name, ok, detail=''):
    results.append((name, bool(ok), detail))
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail else ''), flush=True)


def ws(page):
    return page.frame_locator('iframe[title^="BrainSNN World Builder"]')


def space(page):
    return page.evaluate("() => { const r = sessionStorage.getItem('brainsnn.space.v1'); return r ? JSON.parse(r) : null; }")


with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1440, 'height': 900})
    errors = []
    ctx.on('page', lambda pg: pg.on('pageerror', lambda e: errors.append(f'{pg.url}: {e}')))
    page = ctx.new_page()
    page.on('pageerror', lambda e: errors.append(f'{page.url}: {e}'))
    page.on('dialog', lambda d: d.accept())

    # 1. Game: play level 1, open its room in the Workspace.
    page.goto(f'{B}/world/game.html', wait_until='domcontentloaded')
    page.locator('#go').click()
    page.locator('#result details summary', has_text='For work').click()
    link = page.get_by_role('link', name='Open this room in the Workspace')
    expect(link).to_be_visible()
    href = link.get_attribute('href')
    check('game offers its room to the Workspace', href.startswith('/world/?room='), href[:40])
    link.click()
    page.wait_for_url('**/world/**')
    expect(ws(page).locator('#status')).to_contain_text('from the robot game is open', timeout=15000)
    page.wait_for_timeout(400)
    sp = space(page)
    check('Workspace opened the game room and made it the space', sp and sp['world']['name'].startswith('Home'), sp and sp['world']['name'])
    page.wait_for_timeout(200)
    check('room code removed from the address', 'room=' not in page.url, page.url)
    room_name = sp['world']['name']

    # 2. Standalone tools in the same tab see it.
    page.goto(f'{B}/world/autonomy.html', wait_until='domcontentloaded')
    bar = page.locator('.space-bar')
    expect(bar).to_be_visible()
    check('space bar names the space on a tool page', room_name in bar.inner_text(), bar.inner_text()[:120])
    page.screenshot(path=str(OUT / 'autonomy-bar.png'))
    bar.get_by_role('button', name='Use it here').click()
    expect(page.locator('#world-name')).to_have_text(room_name)
    check('autonomy loads the space from the bar, review steps shown', page.locator('#review').is_visible())
    lit = page.locator('#canvas, canvas').first.evaluate("""c => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 90) n++; return n / (c.width * c.height); }""")
    hud = page.locator('#hud').inner_text()
    check('autonomy shows the map it asks the person to review, and says it is not running yet', lit > 0.05 and 'Not running' in hud, f'{lit:.2f} lit · {hud}')

    page.goto(f'{B}/world/shelf-inventory.html', wait_until='domcontentloaded')
    page.locator('.space-bar').get_by_role('button', name='Use it here').click()
    expect(page.get_by_role('button', name='Use my space')).to_be_visible()
    page.wait_for_timeout(300)
    check('shelf inventory opens the space standalone', room_name in page.locator('body').inner_text())

    page.goto(f'{B}/world/factory-line.html', wait_until='domcontentloaded')
    expect(page.get_by_role('button', name='Use my space')).to_be_visible()
    page.get_by_role('button', name='Use my space').click()
    expect(page.locator('#map-status')).to_have_text('Layout and source receipt ready.')
    check('factory line exports the space standalone', True)

    # Fleet learning: the teacher/follower grid becomes the space.
    page.goto(f'{B}/world/fleet-learning.html', wait_until='domcontentloaded')
    page.locator('.space-bar').get_by_role('button', name='Use it here').click()
    expect(page.locator('#grid-note')).to_contain_text(room_name)
    page.locator('#record').click()
    expect(page.locator('#transfer')).to_be_enabled(timeout=20000)
    page.locator('#transfer').click()
    page.wait_for_timeout(1500)
    st = page.locator('#status').inner_text()
    check('fleet learning records and transfers on the space', 'could not' not in st and room_name in page.locator('#grid-note').inner_text(), st[:120])
    page.screenshot(path=str(OUT / 'fleet-space.png'))
    page.locator('#use-example').click()
    expect(page.locator('#grid-note')).to_contain_text('26 × 18 authored cells')
    check('fleet learning goes back to its example', True)

    # Developer platform: the bar's button on another view opens Home, where the planner toy loads the space.
    page.goto(f'{B}/platform/#/docs', wait_until='domcontentloaded')
    page.wait_for_timeout(800)
    page.locator('.space-bar').get_by_role('button', name='Use it here').click()
    canvas = page.locator('#pf-toy-canvas')
    expect(canvas).to_have_attribute('aria-label', re.compile(re.escape(room_name)), timeout=15000)
    before = page.locator('#pf-toy-results').inner_text()
    page.get_by_role('button', name='Drop a crate on the route').click()
    page.wait_for_timeout(300)
    after = page.locator('#pf-toy-results').inner_text()
    check('platform toy plans both robots on the space, and a crate changes the plan', 'Robot A' in after and before != after, f'{before!r} -> {after!r}'[:200])
    canvas.screenshot(path=str(OUT / 'platform-space.png'))
    page.get_by_role('button', name='Example aisle').click()
    expect(canvas).to_have_attribute('aria-label', re.compile('^Warehouse aisle'))
    check('platform toy goes back to the example aisle', page.get_by_role('button', name='Drop a crate in the aisle').is_visible())

    # Arena: from the arcade, "Use it here" opens the site test with the space, unconfirmed.
    page.goto(f'{B}/arena/', wait_until='domcontentloaded')
    page.wait_for_timeout(800)
    page.locator('.space-bar').get_by_role('button', name='Use it here').click()
    expect(page.locator('#site-scene-name')).to_have_text(room_name, timeout=20000)
    src = page.locator('#site-scene-source').inner_text()
    check('Arena site test opens the space as your space, scale unconfirmed', 'YOUR SPACE' in src and not page.locator('#site-scale-confirmed').is_checked(), src)
    page.locator('#site-scale-confirmed').check()
    page.locator('#site-run').click()
    expect(page.locator('#site-distance')).not_to_have_text('—', timeout=30000)
    dist = page.locator('#site-distance').inner_text()
    metres = float(re.match(r'[\d.]+', dist).group()) if re.match(r'[\d.]+', dist) else 0
    check('Arena plans a real route on the space once scale is confirmed', metres > 1, dist + ' · ' + page.locator('#site-status').inner_text()[:100])
    page.screenshot(path=str(OUT / 'arena-space.png'))

    page.goto(f'{B}/world/robot-handshake.html', wait_until='domcontentloaded')
    t = page.locator('.space-bar').inner_text()
    check('example-only tool says it uses its own example', 'own example' in t and 'Use it here' not in t, t[:140])

    # 3. Back to the Workspace: the same space is open.
    page.goto(f'{B}/world/', wait_until='domcontentloaded')
    expect(ws(page).locator('#status')).to_contain_text('Your space is open', timeout=15000)
    check('Workspace reopens the tab space on return', True, ws(page).locator('#status').inner_text()[:90])

    # 4. In the workbench frame: no second bar, "Use my space" uses the live map.
    page.goto(f'{B}/world/?open=factory-line', wait_until='domcontentloaded')
    frame = ws(page).frame_locator('#studio-workbench-frame')
    expect(frame.get_by_role('heading', name='Factory line handoff')).to_be_visible(timeout=20000)
    page.wait_for_timeout(500)
    check('no space bar inside the Workspace frame', frame.locator('.space-bar').count() == 0)
    check('Workspace kept the space after a deep link', (space(page) or {}).get('world', {}).get('name') == room_name)

    # 5. Own tab: the new tab gets the space by handoff.
    with ctx.expect_page() as newp:
        ws(page).locator('#studio-workbench-tab').click()
    tab = newp.value
    tab.wait_for_load_state('domcontentloaded')
    expect(tab.locator('.space-bar')).to_be_visible()
    check('tool opened in its own tab has the same space', room_name in tab.locator('.space-bar').inner_text(), tab.locator('.space-bar').inner_text()[:100])
    check('handoff removed after use', tab.evaluate("localStorage.getItem('brainsnn.space.handoff.v1')") is None)
    tab.close()

    # 6. The game inside the workbench sends its room to this Workspace, not a new tab.
    page.goto(f'{B}/world/?open=robot-game', wait_until='domcontentloaded')
    g = ws(page).frame_locator('#studio-workbench-frame')
    g.locator('#go').click()
    g.locator('#result details summary', has_text='For work').click()
    pages_before = len(ctx.pages)
    g.get_by_role('link', name='Open this room in the Workspace').click()
    expect(ws(page).locator('#status')).to_contain_text('from the robot game is open', timeout=15000)
    check('game in the workbench opens its room in place', len(ctx.pages) == pages_before and ws(page).locator('#studio-workbench').is_hidden())

    # 7. A fresh tab with nothing open.
    fresh = b.new_context().new_page()
    fresh.goto(f'{B}/world/autonomy.html', wait_until='domcontentloaded')
    t = fresh.locator('.space-bar').inner_text()
    check('no space yet: bar says so and links to the Workspace', 'No space open yet' in t, t[:100])
    check('My space option disabled with no space', fresh.locator('#world-source option[value=saved]').is_disabled())

    # 8. The React apps open with the same bar, naming the app; their own controls stay in the row below.
    apps = fresh.context.new_page()
    apps.on('pageerror', lambda e: errors.append(f'{apps.url}: {e}'))
    for path, app in [('/agent-lab', 'Agent Lab'), ('/app', 'Creative Engine'), ('/scan', 'Photo and video studio')]:
        apps.goto(f'{B}{path}', wait_until='domcontentloaded')
        bar = apps.locator('.space-bar')
        expect(bar).to_be_visible(timeout=15000)
        t = bar.inner_text()
        check(f'{app}: one bar, naming the app, leading back to the Workspace',
              apps.locator('.space-bar').count() == 1 and bar.get_attribute('data-mode') == 'app' and app in t
              and 'Back to the Workspace' in t and 'space' not in t.lower().replace('workspace', ''), t[:100])
        check(f'{app}: the bar comes first on the page', apps.evaluate("document.body.firstElementChild.classList.contains('space-bar')"))
        apps.screenshot(path=str(OUT / f'app-bar{path.replace("/", "-")}.png'))
    apps.goto(f'{B}/agent-lab', wait_until='domcontentloaded')
    expect(apps.locator('.space-bar')).to_be_visible(timeout=15000)
    check('Agent Lab: its own row keeps its links, not a second brand',
          apps.locator('.al-header .al-brand').is_hidden() and apps.get_by_role('link', name='Open the Creative Engine').is_visible())
    apps.goto(f'{B}/app', wait_until='domcontentloaded')
    expect(apps.locator('.space-bar')).to_be_visible(timeout=15000)
    side = apps.locator('.desktop-sidebar').bounding_box()
    height = apps.viewport_size['height']
    check('Creative Engine: the sidebar ends at the bottom of the screen under the bar',
          side and side['y'] >= 37 and abs(side['y'] + side['height'] - height) <= 1, f"{side} in {height}")
    apps.evaluate("history.pushState({}, '', '/lab'); dispatchEvent(new PopStateEvent('popstate'))")
    expect(apps.locator('.lab-index')).to_be_visible(timeout=15000)
    check('leaving the app in the same page removes its bar', apps.locator('.space-bar').count() == 0)
    page.goto(f'{B}/world/?open=agent-lab', wait_until='domcontentloaded')
    framed = ws(page).frame_locator('#studio-workbench-frame')
    expect(framed.locator('#al-main')).to_be_visible(timeout=20000)
    page.wait_for_timeout(800)
    check('Agent Lab inside the Workspace: no second bar', framed.locator('.space-bar').count() == 0)

    check('no page errors', not errors, '; '.join(errors)[:400])
    b.close()

fails = [r for r in results if not r[1]]
print(f'\n{len(results) - len(fails)}/{len(results)} passed')
sys.exit(1 if fails else 0)
