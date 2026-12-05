"""Check physical SVG dimensions and read the rasterized page with OpenCV."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parents[2]
TOOLS = ROOT / "scripts/world-refill"
sys.path.insert(0, str(TOOLS))
import print_bay

try:
    import cv2
except ImportError:
    cv2 = None

SITE = {
    "site": "bench", "referenceId": "version 1",
    "references": {"vocMaxDelta": 10, "fillMin": 20, "fillMax": 80, "referenceTempC": 19, "tempToleranceC": 1},
    "map": {"frame": "room", "survey": "v1", "bays": {
        "bay-1 & service": {"tagId": 586, "tagSizeM": .08,
                            "worldFromTag": [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]}
    }}
}
BAY = "bay-1 & service"
NS = {"s": "http://www.w3.org/2000/svg"}


def rasterize(svg_path, png_path):
    # 127 DPI = 5 pixels per physical mm on this A4 page.
    if shutil.which("inkscape"):
        subprocess.run(["inkscape", str(svg_path), "--export-type=png", "--export-dpi=127",
                        f"--export-filename={png_path}"], check=True, capture_output=True)
        return
    from playwright.sync_api import sync_playwright
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(args=["--no-sandbox"])
        page = browser.new_page(viewport={"width": 1052, "height": 1487})
        page.set_content('<style>body{margin:0}svg{display:block;width:1050px;height:1485px}</style>'
                         + svg_path.read_text())
        page.locator("svg").screenshot(path=png_path)
        browser.close()


@unittest.skipUnless(cv2 is not None and hasattr(getattr(cv2, "aruco", None), "generateImageMarker"),
                     "OpenCV ArUco is required for printable AprilTags")
class TestRefillPrint(unittest.TestCase):
    def test_registered_geometry_raster_decodes_from_print_page(self):
        with tempfile.TemporaryDirectory() as d:
            base = Path(d)
            site, svg, png = base / "site.json", base / "page.svg", base / "page.png"
            site.write_text(json.dumps(SITE))
            subprocess.run([sys.executable, str(TOOLS / "print_bay.py"), "--config", str(site),
                            "--bay", BAY, "--mount-guide", "--out", str(svg)], check=True)
            page = ET.parse(svg).getroot()
            self.assertEqual((page.get("width"), page.get("height"), page.get("viewBox")),
                             ("210mm", "297mm", "0 0 210 297"))
            self.assertIn(BAY, page.find("s:title", NS).text)
            quiet = page.find(".//*[@id='quiet-border']")
            self.assertEqual(float(quiet.get("width")), 100)  # 80 mm plus a 10 mm quiet module per edge
            guide = page.find(".//*[@id='mount-guide']")
            self.assertEqual((guide.get("width"), guide.get("height")), ("48", "14"))
            line = page.find(".//*[@id='ruler']/s:line", NS)
            self.assertEqual(float(line.get("x2")) - float(line.get("x1")), 50)
            rasterize(svg, png)
            pixels = cv2.imread(str(png), cv2.IMREAD_GRAYSCALE)
            self.assertEqual(pixels.shape, (1485, 1050))
            detector = cv2.aruco.ArucoDetector(cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_APRILTAG_36h11))
            corners, ids, _ = detector.detectMarkers(pixels)
            self.assertEqual(ids.ravel().tolist(), [586])
            xs = corners[0][0][:, 0]
            ys = corners[0][0][:, 1]
            for span in (max(xs) - min(xs), max(ys) - min(ys)):
                self.assertAlmostEqual(span / 5, 80, delta=.5)
            x0, y0 = round(min(xs)), round(min(ys))
            self.assertTrue((pixels[y0-45:y0-3, x0:x0+400] == 255).all())

    def test_unknown_bay_custom_size_and_optional_guide(self):
        with self.assertRaisesRegex(ValueError, "missing"):
            print_bay.target_svg(SITE, "unregistered")
        site = json.loads(json.dumps(SITE))
        site["map"]["bays"][BAY]["tagSizeM"] = .2
        with self.assertRaisesRegex(ValueError, "exceeds available"):
            print_bay.target_svg(site, BAY, "letter")
        doc = ET.fromstring(print_bay.target_svg(site, BAY, "fit"))
        self.assertGreater(float(doc.get("width")[:-2]), 250)
        self.assertIsNone(doc.find(".//*[@id='mount-guide']"))
        self.assertEqual(doc.find(".//*[@id='quiet-border']").get("width"), "250")


if __name__ == "__main__":
    unittest.main()
