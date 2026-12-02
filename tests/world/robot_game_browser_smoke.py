"""Robot game browser smoke (docs/robot-game.md): plays every level the way a person does, on desktop and phone.

It clicks furniture on the canvas, checks that each arrow moves a thing the way it looks on screen, wins the levels
with the shortest moves the planner allows, opens a challenge link in a fresh page, checks progress survives a reload,
and opens the For companies page. WORLD_URL selects the game page; without it a local static server serves public/.
"""
from __future__ import annotations

import argparse
from functools import partial
import os
from pathlib import Path
import re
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
            check_practice(page, base, touch)
            play(page, url, touch)
            page.screenshot(path=str(output / f'robot-game-{engine.name}-{name}.png'))
            check_companies(page, base)
            assert not errors, errors
            context.close()
            print(f'{engine.name} {name}: four levels won, arrows follow the screen, challenge link, levels 5-6, progress, companies page')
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
