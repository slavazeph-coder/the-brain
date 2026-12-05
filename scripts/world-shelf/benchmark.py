"""Measure the shipped browser barcode reader on local ZXing black-box photo directories."""
import argparse
from base64 import b64encode
from functools import partial
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys
from threading import Thread

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tests/world'))
from stereo_depth_browser_smoke import PUBLIC, QuietHandler, StaticServer


def revision(directory):
    result = subprocess.run(['git', '-C', str(directory), 'rev-parse', 'HEAD'],
                            capture_output=True, text=True, check=False)
    return result.stdout.strip() if result.returncode == 0 else None


def measure(directory, page):
    media_types = {'.png': 'image/png', '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg'}
    photos = sorted(p for p in directory.iterdir() if p.suffix.lower() in media_types and p.is_file())
    if not photos:
        raise ValueError(f'No PNG or JPEG files found in {directory}.')
    found = missed = unexpected = exact = 0
    mismatches = []
    references = set()
    corpus_hash = sha256()
    for photo in photos:
        truth = photo.with_suffix('.txt').read_text().strip()
        if len(truth) != 13 or not truth.isascii() or not truth.isdigit():
            raise ValueError(f'{photo.name} requires an EAN-13 reference in its matching .txt file.')
        references.add(truth)
        data = photo.read_bytes()
        # Include both the original pixels' source bytes and their labels in the corpus fingerprint.
        corpus_hash.update(f'{photo.name}\0{truth}\0{sha256(data).hexdigest()}\n'.encode())
        uri = 'data:' + media_types[photo.suffix.lower()] + ';base64,' + b64encode(data).decode('ascii')
        candidates = set(page.evaluate("""async uri => {
          const img = new Image();
          img.src = uri;
          await img.decode();
          const {detectShelfBarcodes} = await import('/world/shelf-barcode.mjs');
          return (await detectShelfBarcodes(img)).map(hit => hit.sku);
        }""", uri))
        found += truth in candidates
        missed += truth not in candidates
        unexpected += len(candidates - {truth})
        exact += candidates == {truth}
        if candidates != {truth}:
            mismatches.append({'file': photo.name, 'expected': truth, 'observed': sorted(candidates)})
    return {'directory': directory.name, 'gitRevision': revision(directory), 'corpusSha256': corpus_hash.hexdigest(),
            'images': len(photos), 'distinctReferenceCodes': len(references), 'expectedFound': found,
            'missed': missed, 'unexpectedCodes': unexpected,
            'imagesWithOnlyExpectedCode': exact, 'mismatches': mismatches}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directories', nargs='+', type=Path, help='Local ean13-1 and/or ean13-2 directories')
    parser.add_argument('--chromium', help='An existing Chromium executable (uses Playwright Chromium by default)')
    parser.add_argument('--fallback', action='store_true', help='Exercise the local pixel decoder on every image')
    args = parser.parse_args()
    with StaticServer(('127.0.0.1', 0), partial(QuietHandler, directory=PUBLIC)) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(executable_path=args.chromium, headless=True)
        try:
            page = browser.new_page()
            if args.fallback:
                page.add_init_script("Object.defineProperty(window, 'BarcodeDetector', {value: undefined});")
            page.goto(f'http://127.0.0.1:{server.server_port}/world/shelf-barcode.mjs')
            native = page.evaluate("typeof BarcodeDetector === 'function'")
            results = [measure(directory.absolute(), page) for directory in args.directories]
            decoder = PUBLIC / 'world/shelf-barcode.mjs'
            print(json.dumps({'chromium': browser.version, 'nativeBarcodeDetectorAvailable': native,
                              'decoderSha256': sha256(decoder.read_bytes()).hexdigest(), 'results': results}, indent=2))
        finally:
            browser.close()
            server.shutdown()


if __name__ == '__main__':
    main()
