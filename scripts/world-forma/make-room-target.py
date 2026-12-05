"""Build the A4 room target or check its committed exports with --check.

Requires opencv-python-headless 4.14.0.94, reportlab 4.4.9 and
Poppler's pdftoppm. The page dimensions and drawing coordinates are millimetres.
"""
import argparse
import subprocess
from io import BytesIO
from pathlib import Path
from xml.etree import ElementTree as ET

import cv2
import numpy as np
from reportlab.graphics import renderPDF, renderSVG
from reportlab.graphics.shapes import Drawing, Line, Rect, String
from reportlab.lib import colors
from reportlab.lib.units import mm
from reportlab.pdfgen.canvas import Canvas

OUT = Path(__file__).resolve().parents[2] / 'brainsnn-r3f-app/public/world/forma'
WIDTH, HEIGHT = 210, 297
SIDE = 60
MARKERS = [(7, 20, 46), (19, 130, 46), (36, 20, 137), (42, 130, 137)]
BASELINE_X = (30, 180)
BASELINE_Y = 226
ARUCO = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)


def draw_target():
    page = Drawing(WIDTH, HEIGHT)

    def text(x, y, value, size, bold=False):
        font = 'Helvetica-Bold' if bold else 'Helvetica'
        page.add(String(x, HEIGHT - y, value, fontName=font, fontSize=size))

    def rect(x, y, width, height, color):
        page.add(Rect(x, HEIGHT - y - height, width, height, fillColor=color, strokeColor=None))

    def line(x1, y1, x2, y2):
        page.add(Line(x1, HEIGHT - y1, x2, HEIGHT - y2, strokeWidth=0.45))

    rect(0, 0, WIDTH, HEIGHT, colors.white)
    text(20, 19, 'BrainSNN  /  World Builder', 4)
    text(20, 31, 'Stationary room target', 8, bold=True)
    for marker_id, x, y in MARKERS:
        marker = cv2.aruco.generateImageMarker(ARUCO, marker_id, 6, borderBits=1)
        cell = SIDE / len(marker)
        rect(x, y, SIDE, SIDE, colors.black)
        for row, column in np.argwhere(marker == 255):
            rect(x + column * cell, y + row * cell, cell, cell, colors.white)
        text(x, y + SIDE + 7, f'ArUco 4x4_50  /  ID {marker_id}', 3.6)
    text(20, 216, '150 mm between tick centres', 4, bold=True)
    left, right = BASELINE_X
    line(left, BASELINE_Y, right, BASELINE_Y)
    for x in BASELINE_X:
        line(x, BASELINE_Y - 3.5, x, BASELINE_Y + 3.5)
    text(20, 245, 'Print at 100% on A4. Measure the tick spacing and a 60 mm marker side.', 4)
    text(20, 254, 'Fix the sheet to a flat surface in the room before filming.', 4)
    text(20, 263, 'Record one measured room span to set scale and three other distances', 4)
    text(20, 270, 'to check the reconstruction. Keep those checks out of the scale fit.', 4)
    return page


def export_target():
    page = draw_target()
    target = BytesIO()
    pdf = Canvas(target, pagesize=(WIDTH * mm, HEIGHT * mm), invariant=1, pageCompression=1)
    pdf.setTitle('BrainSNN stationary room target')
    pdf.setAuthor('BrainSNN')
    pdf.scale(mm, mm)
    renderPDF.draw(page, pdf, 0, 0)
    pdf.showPage()
    pdf.save()
    ns = 'http://www.w3.org/2000/svg'
    ET.register_namespace('', ns)
    svg = ET.fromstring(renderSVG.drawToString(page))
    svg.set('width', f'{WIDTH}mm')
    svg.set('height', f'{HEIGHT}mm')
    svg.find(f'{{{ns}}}title').text = 'BrainSNN stationary room target'
    svg.find(f'{{{ns}}}desc').text = 'Four encoded ArUco markers and a print-scale check on A4.'
    return target.getvalue(), ET.tostring(svg, encoding='utf-8', xml_declaration=True) + b'\n'


def verify_pdf(pdf):
    # At 254 dpi each millimetre occupies 10 pixels. Check actual rendered marks.
    raster = subprocess.run(['pdftoppm', '-r', '254', '-gray', '-singlefile', '-'],
                            input=pdf, capture_output=True, check=True).stdout
    image = cv2.imdecode(np.frombuffer(raster, np.uint8), cv2.IMREAD_GRAYSCALE)
    if image is None or max(abs(have - want * 10) for have, want in zip(image.shape, (HEIGHT, WIDTH))) > 1:
        raise ValueError('The rendered PDF must be a full A4 page.')
    corners, ids, _ = cv2.aruco.ArucoDetector(ARUCO).detectMarkers(image)
    if ids is None or sorted(ids.flatten()) != sorted(marker_id for marker_id, _, _ in MARKERS):
        raise ValueError(f'Unexpected marker IDs on the printed target: {ids}')
    by_id = dict(zip(ids.flatten(), corners))
    for marker_id, x, y in MARKERS:
        expected = np.array([[x, y], [x + SIDE, y], [x + SIDE, y + SIDE], [x, y + SIDE]])
        if np.max(np.abs(by_id[marker_id].reshape(4, 2) / 10 - expected)) > 0.2:
            raise ValueError(f'Marker {marker_id} corners differ from the expected size or position.')
    # Sample below the horizontal rule so only its two endpoint ticks intersect the row.
    ink = np.flatnonzero(image[(BASELINE_Y + 2) * 10] < 128)
    ticks = np.split(ink, np.flatnonzero(np.diff(ink) > 1) + 1)
    if len(ticks) != 2 or any(abs(pixels.mean() / 10 - x) > 0.15 for pixels, x in zip(ticks, BASELINE_X)):
        raise ValueError('Missing or displaced tick on the 150 mm print check.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='verify the committed PDF and SVG')
    options = parser.parse_args()
    pdf, svg = export_target()
    pdf_path, svg_path = OUT / 'room-target.pdf', OUT / 'room-target.svg'
    if options.check:
        if svg != svg_path.read_bytes() or pdf != pdf_path.read_bytes():
            raise ValueError('The target differs from the generated version. Regenerate and review it.')
        verify_pdf(pdf_path.read_bytes())
    else:
        verify_pdf(pdf)
        OUT.mkdir(exist_ok=True, parents=True)
        pdf_path.write_bytes(pdf)
        svg_path.write_bytes(svg)
    print('Verified A4 target, ArUco IDs 7/19/36/42, 60 mm sides and 150 mm tick spacing.')


if __name__ == '__main__':
    main()
