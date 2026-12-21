"""Robot game browser smoke (docs/robot-game.md): plays every level the way a person does, on desktop and phone.

It clicks furniture on the canvas, checks that each arrow moves a thing the way it looks on screen, wins the levels
with the shortest moves the planner allows, opens a challenge link in a fresh page, checks progress survives a reload,
and opens the For companies page. Against the real server it also checks the Hugging Face Space may frame the game and
nothing else may. WORLD_URL selects the game page; without it a local static server serves public/.
"""
from __future__ import annotations

import argparse
from functools import partial
import json
import os
from pathlib import Path
import re
from urllib.parse import parse_qs, quote, urlsplit
from tempfile import TemporaryDirectory
from threading import Thread

from playwright.sync_api import sync_playwright

from stereo_depth_browser_smoke import PUBLIC, QuietHandler, StaticServer

STEPS = {'+x': (0.5, 0), '-x': (-0.5, 0), '+z': (0, 0.5), '-z': (0, -0.5)}
OPPOSITE = {'left': 'right', 'right': 'left', 'up': 'down', 'down': 'up'}
WANT = {'left': (-1, 0), 'right': (1, 0), 'up': (0, -1), 'down': (0, 1)}


def wait_level(page, level):
    page.wait_for_function(f"window.brainsnnGame?.level === '{level}'")


def stars(page):
    return page.locator('#game-stars').get_attribute('aria-label')


def go(page):
    page.locator('#go').click()
    page.wait_for_function("!document.getElementById('go').disabled && document.getElementById('result').innerText.length > 0")


def pick(page, object_id, touch):
    page.locator('#game-canvas').scroll_into_view_if_needed()
    point = page.evaluate("id => window.brainsnnGame.screenOf(id)", object_id)
    assert point, f'{object_id} has a place on screen'
    if touch:
        page.touchscreen.tap(point['x'], point['y'])
    else:
        page.mouse.click(point['x'], point['y'])
    page.wait_for_function(f"window.brainsnnGame.picked === '{object_id}'")
    assert page.locator('#pad').is_visible()


def nudge(page, path):
    for step in path.split():
        dx, dz = STEPS[step]
        assert page.evaluate("([dx, dz]) => window.brainsnnGame.nudge(dx, dz)", [dx, dz]), f'{step} was refused'


def position(page, object_id):
    return page.evaluate("id => { const o = window.brainsnnGame.world.objects.find(x => x.id === id); return [o.x, o.z]; }", object_id)


def check_practice(page, base, touch):
    page.goto(base + '/world/game.html?practice=make-room', wait_until='domcontentloaded')
    wait_level(page, 'make-room')
    choice = page.get_by_role('group', name='Choose an object').get_by_role('button', name='Moving boxes')
    if touch:
        choice.tap()
    else:
        # Reach the object using the real tab order, starting at the top of the page.
        for _ in range(page.locator('a[href], button, [tabindex]').count() + 1):
            page.keyboard.press('Tab')
            if choice.evaluate("button => button === document.activeElement"):
                break
        assert choice.evaluate("button => button === document.activeElement"), 'Tab must reach the boxes'
        page.keyboard.press('Enter')
    assert choice.get_attribute('aria-pressed') == 'true'
    before = position(page, 'boxes')
    if touch:
        page.get_by_role('button', name='Move right').tap()
    else:
        page.keyboard.press('ArrowRight')
    assert position(page, 'boxes') != before, 'the selected boxes must move'
    if touch:
        page.get_by_role('button', name='Done', exact=True).tap()
    else:
        page.keyboard.press('Escape')
    assert choice.get_attribute('aria-pressed') == 'false'
    assert page.locator('#pad').is_hidden()
    go(page)
    assert page.locator('a[href="/world/?open=add-photos-or-a-walkthrough"]').first.is_visible()
    assert page.evaluate("localStorage.getItem('brainsnn-robot-game-v1')") is None, 'practice must leave a fresh campaign untouched'


def check_arrows_follow_the_screen(page, object_id):
    """Each arrow moves the picked thing the way it looks on screen; the opposite arrow puts it back."""
    checked = 0
    for direction in ('left', 'right', 'up', 'down'):
        before_world, before_screen = position(page, object_id), page.evaluate("id => window.brainsnnGame.screenOf(id)", object_id)
        page.locator(f'[data-move="{direction}"]').click()
        after_world = position(page, object_id)
        if after_world == before_world:
            continue  # against a wall or another thing: the game says why and nothing moves
        after_screen = page.evaluate("id => window.brainsnnGame.screenOf(id)", object_id)
        vx, vy = after_screen['x'] - before_screen['x'], after_screen['y'] - before_screen['y']
        wx, wy = WANT[direction]
        assert vx * wx + vy * wy > 0, f'{direction} moved it ({vx:.0f}, {vy:.0f}) on screen'
        page.locator(f'[data-move="{OPPOSITE[direction]}"]').click()
        assert position(page, object_id) == before_world, f'{OPPOSITE[direction]} undid {direction}'
        checked += 1
    assert checked >= 3, f'at least three arrows moved {object_id}'


def play(page, url, touch):
    page.goto(url, wait_until='domcontentloaded')
    wait_level(page, 'first')
    assert page.title() == 'Can the robot get through? | BrainSNN'
    assert stars(page) == '0 of 3 stars'

    # Level 1: one press wins.
    go(page)
    assert stars(page) == '3 of 3 stars', stars(page)
    assert 'It reached the kitchen.' in page.locator('#result').inner_text()
    page.locator('#next').click()

    # Level 2: the boxes force the long way; four steps clear the doorway.
    wait_level(page, 'make-room')
    go(page)
    assert 'not shorter yet' in page.locator('#result').inner_text()
    pick(page, 'boxes', touch)
    assert page.locator('#picked-name').inner_text() == 'Moving boxes'
    page.keyboard.press('Escape')
    assert page.locator('#pad').is_hidden()
    pick(page, 'boxes', touch)
    nudge(page, '+x +x +z +z')
    go(page)
    assert stars(page) == '3 of 3 stars', page.locator('#result').inner_text()
    assert 'Before: 17.1 m. Now: 7.8 m.' in page.locator('#result').inner_text()

    # A challenge link carries the level, the moves and the route, and opens fresh for a friend.
    page.get_by_role('button', name='Challenge a friend').click()
    link = page.locator('input[aria-label="Challenge link"]')
    if link.count():
        challenge = link.input_value()
    else:  # a share sheet took it: rebuild the same link from the page's own encoder
        challenge = page.evaluate("""async () => { const g = await import('./game-core.mjs');
          const l = g.levelById('make-room'); return location.origin + location.pathname + '#c=' + g.encodeChallenge(l, window.brainsnnGame.world, 7.75); }""")
    assert '#c=' in challenge
    friend = page.context.new_page()
    friend.goto(challenge, wait_until='domcontentloaded')
    wait_level(friend, 'make-room')
    assert re.search(r'A friend got the robot to the kitchen in 7\.\d m', friend.locator('#challenge').inner_text())
    friend.get_by_role('button', name='See their room').click()
    friend.wait_for_function("(() => { const o = window.brainsnnGame.world.objects.find(x => x.id === 'boxes'); return o.x === 5.4 && o.z === 1.9; })()")
    friend.close()

    # Level 3: too wide at first; moving the rolling shelf lets it through.
    page.locator('#next').click()
    wait_level(page, 'fit')
    go(page)
    assert 'too wide' in page.locator('#result').inner_text()
    pick(page, 'rolling', touch)
    nudge(page, '+x +x +z +z')
    go(page)
    assert stars(page) == '3 of 3 stars', page.locator('#result').inner_text()

    # Level 4: arrows follow the screen; the keyboard works; three steps earn two stars and the comparison.
    page.locator('#next').click()
    wait_level(page, 'before-after')
    pick(page, 'island', touch)
    check_arrows_follow_the_screen(page, 'island')
    start = position(page, 'island')
    page.keyboard.press('ArrowLeft')
    assert position(page, 'island') != start, 'arrow keys move the picked thing'
    page.keyboard.press('ArrowRight')
    assert position(page, 'island') == start
    nudge(page, '-x -x -x')
    go(page)
    assert stars(page) in ('2 of 3 stars', '3 of 3 stars'), page.locator('#result').inner_text()
    compare = page.locator('.game-compare').inner_text()
    assert 'Before' in compare and 'After' in compare and 'm²' in compare

    # Levels 5 and 6 open the real product.
    page.locator('#next').click()
    wait_level(page, 'own-room')
    assert page.locator('#go').is_hidden()
    assert page.locator('#extra a[href="/world/?open=walk"]').count() == 1
    page.locator('#next').click()
    wait_level(page, 'for-real')
    assert page.locator('#extra a[href="/companies/"]').count() == 1
    page.get_by_text('For developers: send this room to BrainSNN').click()
    assert '/api/world/v1/projects' in page.locator('#extra pre').first.inner_text()
    total = page.locator('#game-total').inner_text()
    assert re.fullmatch(r'1[12] of 12 stars', total), total

    # Progress stays in this browser across a reload.
    page.reload(wait_until='domcontentloaded')
    page.wait_for_function("window.brainsnnGame?.level")
    assert page.locator('#game-total').inner_text() == total
    assert page.locator('#game-levels button.is-done').count() == 6

    width = page.evaluate('document.scrollingElement.scrollWidth - innerWidth')
    assert width <= 1, f'no sideways scrolling ({width}px)'


def check_companies(page, base):
    page.goto(base + '/companies/', wait_until='domcontentloaded')
    assert re.fullmatch(r'Real spaces\.\s+One spatial intelligence API\.', page.locator('h1').inner_text())
    header = page.locator('header.nav').inner_text()
    assert 'For companies' in header and 'Play the robot game' in header and 'Labs' not in header
    assert page.locator('table tbody tr').count() == 5
    assert not re.search(r'US\$|\$\s?\d', page.locator('main').inner_text()), 'no prices on the public page'


# The Space's own page (huggingface/space/index.html) is served from a host like this one; any other site is a stranger.
SPACE = 'https://slavazeph-brainsnn-robot-game.static.hf.space/'
STRANGER = 'https://framing-check.example/'


def frame_from(page, top, src):
    page.goto(f'{top}?src={quote(src, safe="")}', wait_until='load')
    return page.main_frame.child_frames[0]


def shows(frame, script):
    try:
        return frame.evaluate(script)
    except Exception:  # a refused frame holds the browser's error page, which may not be scriptable
        return False


def check_hugging_face_frame(chromium, url, base):
    """The Hugging Face Space shows this page in a frame (docs/huggingface.md). The server lets Hugging Face frame the
    game and nothing else; this checks the browser agrees, that links out of the framed game open a new tab, and that
    its events say where it was played. It needs the real server's headers, so the static server skips it.

    The pretend Space is an https page and the test server is plain http on a loopback address. Chromium's Local
    Network Access check would refuse that frame before it ever reads the server's policy (production is public https,
    so the check does not apply there), so this browser runs without it. The refusals below still come from
    frame-ancestors."""
    browser = chromium.launch(headless=True, args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader',
                                                   '--disable-features=LocalNetworkAccessChecks'])
    context = browser.new_context(viewport={'width': 1280, 'height': 900}, reduced_motion='reduce', service_workers='block')
    events = []

    def record(route):
        try:
            events.append(json.loads(route.request.post_data or '{}'))
        except ValueError:
            pass
        route.fulfill(status=204)

    def host(route):
        src = parse_qs(urlsplit(route.request.url).query).get('src', [''])[0]
        body = f'<!doctype html><title>Frame check</title><iframe src="{src}" style="width:1200px;height:820px;border:0"></iframe>'
        route.fulfill(status=200, content_type='text/html', body=body)

    try:
        context.route('**/api/events*', record)
        context.route(SPACE + '**', host)
        context.route(STRANGER + '**', host)
        page = context.new_page()
        policy = page.request.get(url).headers.get('content-security-policy', '')
        if 'frame-ancestors' not in policy:
            print(f'{browser.browser_type.name} framing: skipped, this server sends no frame-ancestors policy')
            return
        game = frame_from(page, SPACE, f'{url}?from=huggingface')
        game.wait_for_function("window.brainsnnGame?.level !== undefined", timeout=20000)
        with page.expect_popup() as opened:
            game.locator('a.game-work').click()
        popup = opened.value
        assert urlsplit(popup.url).path == '/companies/', popup.url
        popup.close()
        assert urlsplit(game.url).path == urlsplit(url).path, 'the framed game stays on the game'
        tagged = lambda: any(e.get('event') == 'robot_game_viewed' and e.get('properties', {}).get('embed') == 'huggingface' for e in events)
        for _ in range(50):  # the beacon is sent without waiting for an answer
            if tagged():
                break
            page.wait_for_timeout(100)
        assert tagged(), events
        stranger = frame_from(page, STRANGER, url)
        assert not shows(stranger, 'Boolean(window.brainsnnGame)'), 'another site must not frame the game'
        companies = frame_from(page, SPACE, base + '/companies/')
        assert not shows(companies, "Boolean(document.querySelector('header.nav'))"), 'Hugging Face may frame the game only'
        print(f'{browser.browser_type.name} framing: the Space shows the game, links open a new tab, other framers are refused')
    finally:
        context.close()
        browser.close()


def check_motion(page, base, touch):
    """Exercise both motion renderers without relying on a frame arriving before a click."""
    page.emulate_media(reduced_motion='no-preference')
    view = 'map' if touch else 'iso'
    page.goto(f'{base}/world/game.html?practice=make-room&camera=follow&view={view}', wait_until='domcontentloaded')
    wait_level(page, 'make-room')
    if touch:
        assert page.locator('html').get_attribute('data-renderer') == 'map'
    assert page.locator('#follow').get_attribute('aria-pressed') == 'true'
    page.evaluate("() => { document.getElementById('go').click(); document.getElementById('route-pause').click(); }")
    assert page.locator('#motion-lines').is_visible()
    assert page.locator('#route-pause').inner_text() == 'Resume'
    assert page.locator('#go').is_disabled()
    initial = page.locator('#route-distance').inner_text()
    assert '17.1 m' in initial
    page.wait_for_timeout(80)
    assert initial == page.locator('#route-distance').inner_text()
    page.locator('#above').click()
    assert page.locator('#motion-lines').is_hidden()
    assert page.locator('#above').get_attribute('aria-pressed') == 'true'
    page.locator('#follow').click()
    assert page.locator('#above').get_attribute('aria-pressed') == 'false'
    page.locator('#route-pause').click()
    page.wait_for_function("text => document.getElementById('route-distance').innerText !== text", arg=initial)
    page.evaluate("document.getElementById('route-end').click()")
    assert page.locator('#route-playback').is_hidden()
    assert page.locator('#motion-lines').is_hidden()
    assert 'not shorter yet' in page.locator('#result').inner_text()
    assert not page.locator('#go').is_disabled()
    page.evaluate("() => { document.getElementById('go').click(); document.getElementById('route-pause').click(); }")
    page.locator('#reset').click()
    assert page.locator('#route-playback').is_hidden() and page.locator('#result').inner_text() == ''
    page.emulate_media(reduced_motion='reduce')
    page.locator('#follow').wait_for(state='hidden')
    go(page)
    assert page.locator('#route-playback').is_hidden()
    assert 'not shorter yet' in page.locator('#result').inner_text()


def verify_browser(engine, url, output):
    flags = {'args': ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']} if engine.name == 'chromium' else {}
    browser = engine.launch(headless=True, **flags)
    base = url.split('/world/')[0]
    try:
        for name, options, touch in (
            ('desktop', {'viewport': {'width': 1360, 'height': 900}}, False),
            ('phone', {'viewport': {'width': 390, 'height': 844}, 'is_mobile': engine.name != 'firefox', 'has_touch': True}, True),
        ):
            context = browser.new_context(reduced_motion='reduce', service_workers='block', **options)
            errors = []
            page = context.new_page()
            page.on('pageerror', lambda error: errors.append(str(error)))
            check_motion(page, base, touch)
            check_practice(page, base, touch)
            play(page, url, touch)
            page.screenshot(path=str(output / f'robot-game-{engine.name}-{name}.png'))
            check_companies(page, base)
            assert not errors, errors
            context.close()
            print(f'{engine.name} {name}: four levels won, arrows follow the screen, challenge link, levels 5-6, progress, companies page')
        # Chromium only: the check needs an https page framing the plain-http test server, and Chromium can be told
        # to allow that for a loopback address (see check_hugging_face_frame).
        if engine.name == 'chromium':
            check_hugging_face_frame(engine, url, base)
    finally:
        browser.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--url', default=os.environ.get('WORLD_URL'))
    parser.add_argument('--out', type=Path)
    args = parser.parse_args()
    server = None
    try:
        if args.url and 'game.html' in args.url:
            url = args.url
        elif args.url:
            url = args.url.rstrip('/').split('/world')[0] + '/world/game.html'
        else:
            server = StaticServer(('127.0.0.1', 0), partial(QuietHandler, directory=str(PUBLIC)))
            Thread(target=server.serve_forever, daemon=True).start()
            url = f'http://127.0.0.1:{server.server_port}/world/game.html'
        with TemporaryDirectory() as scratch, sync_playwright() as playwright:
            output = args.out or Path(scratch)
            output.mkdir(parents=True, exist_ok=True)
            for name in os.environ.get('WORLD_BROWSERS', 'chromium,webkit').split(','):
                verify_browser(getattr(playwright, name), url, output)
    finally:
        if server:
            server.shutdown()
            server.server_close()


if __name__ == '__main__':
    main()
