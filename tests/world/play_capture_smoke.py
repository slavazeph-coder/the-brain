"""Check that a moved practice room and a reviewed Builder map both reach Route review."""
import argparse
import os
from functools import partial
from threading import Thread
from playwright.sync_api import sync_playwright
from stereo_depth_browser_smoke import PUBLIC, QuietHandler, StaticServer


def project(page, kind, previous=None):
    page.wait_for_function("""prev => {
      const id=localStorage.getItem('brainsnn.worldgame.active')
      return !location.hash && !!id && id!==prev
    }""", arg=previous)
    p=page.evaluate("""async () => {
      const id=localStorage.getItem('brainsnn.worldgame.active')
      const {editor}=await import('/world/play/project.mjs')
      return editor().load(id)
    }""")
    assert p['source']['kind']==kind
    return p


def smoke(browser, base, **viewport):
    page=browser.new_page(reduced_motion='reduce', **viewport)
    page.goto(base+'/world/game.html?practice=make-room&view=map',wait_until='domcontentloaded')
    page.get_by_role('button',name='Moving boxes').click()
    page.get_by_role('button',name='Move right').click()
    moved=page.evaluate("window.brainsnnGame.world.objects.find(o=>o.id==='boxes')")
    assert moved['x']!=4.4 or moved['z']!=.9
    page.locator('#play-room').click()
    p=project(page,'practice')
    board=p['versions'][0]['board']
    boxes=next(o for o in board['world']['objects'] if o['id']=='boxes')
    assert (boxes['x'],boxes['z'])==(moved['x'],moved['z'])
    assert board['custom']['id']=='vacuum' and board['goal']==dict(x=8.4,z=1.4)
    assert next(o for o in board['world']['objects'] if o['id']=='wall-front')['locked']
    page.goto(base+'/world/index.html?nosw=1',wait_until='domcontentloaded')
    page.wait_for_function('!!window.brainsnnWorkspace')
    if page.locator('#play-this-map').is_hidden():
        page.locator('#workspace-command-title').click()
    with page.expect_popup() as opened:
        page.locator('#play-this-map').click()
    game=opened.value
    game.wait_for_load_state('domcontentloaded')
    captured=project(game,'builder',p['id'])
    assert captured['source']['needsGoal'] and p['id']!=captured['id']
    copy=captured['versions'][0]['board']
    assert copy['world']['name']=='Studio 01 / training floor' and not copy['survey']
    assert copy['custom']['id']=='cleaner'
    assert not page.is_closed()
    game.close()
    page.close()


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--url',default=os.environ.get('WORLD_URL'))
    args=parser.parse_args()
    with StaticServer(('127.0.0.1',0),partial(QuietHandler,directory=str(PUBLIC))) as server:
        Thread(target=server.serve_forever,daemon=True).start()
        base=args.url.rstrip('/').split('/world')[0] if args.url else f'http://127.0.0.1:{server.server_port}'
        with sync_playwright() as api:
            browser=api.chromium.launch(executable_path=os.getenv('CHROMIUM'),headless=True)
            try:
                smoke(browser,base)
                smoke(browser,base,viewport={'width':390,'height':844},is_mobile=True,has_touch=True)
                print('Practice move and reviewed World Builder map reached robot missions.')
            finally:
                browser.close()
                server.shutdown()


if __name__=='__main__':
    main()
