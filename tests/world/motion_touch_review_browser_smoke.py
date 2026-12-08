import argparse,json
from playwright.sync_api import sync_playwright

def touch_bundle_smoke(page):
    fixture=page.evaluate("""async () => {
      const core=await import('/world/touch-core.mjs');
      const evidence=await import('/world/touch-evidence.mjs');
      return evidence.makeBundle(core.demo(),100);
    }""")
    page.locator("#touch-bundle").set_input_files({"name":"touch.json","mimeType":"application/json","buffer":json.dumps(fixture).encode()})
    page.wait_for_function("document.querySelector('#touch-status').textContent.includes('evidence reproduced')")
    assert "evidence reproduced" in page.locator("#touch-status").inner_text(timeout=10000)
    assert "2 contact group(s)" in page.locator("#touch-status").inner_text()
    data=json.loads(page.locator("#touch-details").inner_text())
    assert data["worldRegistrationVerified"] is False and data["dispatchAllowed"] is False
    page.locator("#touch-bundle").set_input_files({"name":"forged.json","mimeType":"application/json","buffer":json.dumps(dict(fixture,mode="dispatch")).encode()})
    page.wait_for_function("document.querySelector('#touch-status').textContent.includes('Rejected:')")
    assert not page.locator("#touch-details").inner_text()
    page.locator("#touch-clear").click()

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--url",required=True)
    parser.add_argument("--browser",choices=["chromium","webkit"],required=True)
    args=parser.parse_args()
    with sync_playwright() as playwright:
        browser=getattr(playwright,args.browser).launch()
        try:
            for width in (1280,390):
                page=browser.new_page(viewport={"width":width,"height":900})
                page.goto(args.url,wait_until="domcontentloaded")
                page.wait_for_function("document.querySelector('#touch-bundle').onchange !== null")
                touch_bundle_smoke(page)
                page.close()
        finally:
            browser.close()
