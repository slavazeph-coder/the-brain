"""Generate the hand-drawn camera rehearsal. Use Pillow 13.0.0 for byte-for-byte output."""
import argparse
import base64
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


WIDTH, HEIGHT = 640, 360
CAMERA_ID, VIEW_ID = "dock-east-01", "overhead-v1"
START = datetime(2026, 12, 1, 9, tzinfo=timezone.utc)
ZONE = [(151, 113), (373, 113), (373, 303), (151, 303)]


def utc(instant):
    return instant.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def normalized(x, y):
    return [x / WIDTH, y / HEIGHT]


def draw_yard():
    """The marked bay and the through lane share one fixed orthographic view."""
    image = Image.new("RGB", (WIDTH, HEIGHT), "#737b7d")
    draw = ImageDraw.Draw(image)
    small = ImageFont.load_default(size=12)
    sign = ImageFont.load_default(size=17)
    dark = "#344047"
    # The warehouse roof, canopy, service doors and shadow establish orientation.
    draw.rectangle((0, 0, 639, 99), fill="#526068")
    for x in range(-6, WIDTH, 16):
        draw.line((x, 0, x, 67), fill="#68767c", width=2)
    draw.rectangle((0, 63, 639, 88), fill="#e0ddcc")
    draw.text((16, 66), "RECEIVING", font=small, fill=dark)
    for left, right in ((172, 352), (456, 534)):
        draw.rectangle((left, 85, right, 98), fill=dark)
        for y in (88, 91, 94):
            draw.line((left + 3, y, right - 3, y), fill="#758085")
    draw.rectangle((0, 99, 639, 104), fill="#a8aaa1")
    # Faint joints on the apron; brighter paint identifies its loading area.
    for x in (61, 143, 385):
        draw.line((x, 106, x, 334), fill="#667074")
    for y in (180, 254, 312):
        draw.line((0, y, 395, y), fill="#6a7476")
    draw.line([*ZONE, ZONE[0]], fill="#f3d384", width=3)
    draw.text((160, 278), "DELIVERY DOORWAY", font=sign, fill="#f7e8c5",
              stroke_width=1, stroke_fill="#64665f")
    for x in (162, 362):
        draw.ellipse((x-3, 104, x+3, 110), fill="#e8b74b", outline=dark)
    draw.rectangle((399, 105, 639, 335), fill="#626c73")
    for y in range(112, 334, 31):
        draw.rectangle((408, y, 410, y + 15), fill="#d1d4ca")
    draw.polygon([(574, 199), (587, 181), (600, 199), (591, 199),
                  (591, 218), (583, 218), (583, 199)], fill="#d1d4ca")
    draw.rectangle((0, 335, 639, 359), fill="#26333a")
    draw.text((12, 339), "AUTHORED EXAMPLE  /  FIXED OVERHEAD VIEW", font=small, fill="#f1f1e6")
    return image


def draw_truck(image, x):
    """Draw an overhead civilian box truck and return its tight image rectangle."""
    draw = ImageDraw.Draw(image)
    dark = "#26333a"
    draw.rounded_rectangle((x + 4, 144, x + 62, 257), radius=6, fill="#525d60")
    draw.rounded_rectangle((x, 141, x + 56, 221), radius=4, fill="#d8dcda", outline=dark, width=2)
    for y in range(149, 216, 7):
        draw.line((x + 4, y, x + 52, y), fill="#bdc3bf")
    draw.line((x + 3, 144, x + 53, 144), fill="#fff8de", width=2)
    draw.rectangle((x + 9, 218, x + 48, 226), fill=dark)
    draw.rounded_rectangle((x + 2, 221, x + 54, 252), radius=6,
                           fill="#298b8e", outline=dark, width=2)
    draw.rectangle((x + 8, 224, x + 48, 233), fill="#5babab")
    draw.polygon([(x+6, 235), (x+50, 235), (x+46, 241), (x+10, 241)], fill="#203e4d")
    for left in (x + 5, x + 43):
        draw.rectangle((left, 246, left + 7, 248), fill="#f5df9a")
    draw.line((x + 12, 251, x + 44, 251), fill="#d6d9d0")
    return [*normalized(x, 141), *normalized(x + 57, 253)]


def files():
    frames = []
    for number, x in enumerate((222, None, 477), start=1):
        image = draw_yard()
        detections = []
        if x is not None:
            box = draw_truck(image, x)
            detections.append({"classId": 7, "label": "Truck", "score": 1, "box": box})
        offset_ms = (number - 1) * 60000
        instant = utc(START + timedelta(milliseconds=offset_ms))
        ImageDraw.Draw(image).text((WIDTH - 10, 339), instant[11:19] + " UTC", anchor="ra",
                                   font=ImageFont.load_default(size=12), fill="#f1f1e6")
        output = BytesIO()
        image.save(output, format="JPEG", quality=85, subsampling=0, optimize=False, progressive=False)
        encoded = output.getvalue()
        frames.append({
            "id": f"frame-{number:04}", "offsetMs": offset_ms, "capturedAtUtc": instant,
            "image": {"mime": "image/jpeg", "width": WIDTH, "height": HEIGHT,
                      "sha256": sha256(encoded).hexdigest(), "base64": base64.b64encode(encoded).decode("ascii")},
            "detections": detections,
        })
    script = Path(__file__)
    bundle = {
        "schema": "brainsnn.site-camera-observations.v1", "cameraId": CAMERA_ID,
        "viewId": VIEW_ID, "visitId": "authored-delivery-visit",
        "source": {"kind": "authored", "name": script.name, "sha256": sha256(script.read_bytes()).hexdigest(),
                   "captureStartUtc": utc(START)},
        "sampling": {"intervalSeconds": 60, "maxFrames": 3},
        "model": {"id": "authored-fixture", "minScore": 0}, "frames": frames,
    }
    zone = {
        "schema": "brainsnn.site-camera-zone.v1", "zoneName": "Delivery doorway",
        "cameraId": CAMERA_ID, "viewId": VIEW_ID, "width": WIDTH, "height": HEIGHT,
        "referenceSourceKind": "authored", "referenceSourceSha256": bundle["source"]["sha256"],
        "referenceOffsetMs": 0, "referenceFrameSha256": frames[0]["image"]["sha256"],
        "polygon": [normalized(*p) for p in ZONE],
        "classes": ["Truck"], "threshold": 0.5,
    }
    return {"site-camera-example.json": bundle, "site-camera-zone.json": zone}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, required=True)
    output_dir = parser.parse_args().output_dir
    output_dir.mkdir(parents=True, exist_ok=True)
    for filename, data in files().items():
        (output_dir / filename).write_bytes((json.dumps(data, separators=(",", ":")) + "\n").encode("utf-8"))
