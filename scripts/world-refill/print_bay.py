#!/usr/bin/env python3
"""Print an AprilTag at the black-square size in the refill site's bay registry."""
import argparse
from pathlib import Path
import textwrap
from xml.etree import ElementTree as ET

from refill_capture import check_config, read_json, require

PAPER = {"a4": (210.0, 297.0), "letter": (215.9, 279.4)}
MARGIN = 12.0


def number(value):
    return f"{value:.8f}".rstrip("0").rstrip(".")


def element(parent, name, **attrs):
    return ET.SubElement(parent, name, {k: str(v) for k, v in attrs.items()})


def label(parent, x, y, size, content):
    element(parent, "text", x=number(x), y=number(y), **{
        "font-family": "sans-serif", "font-size": number(size)
    }).text = content


def target_svg(config, bay, paper="a4", show_mount=False):
    import cv2

    check_config(config)
    entry = config.get("map", {}).get("bays", {}).get(bay)
    require(entry is not None, f"bay {bay!r} is missing from the site's map")
    require(hasattr(getattr(cv2, "aruco", None), "generateImageMarker"),
            "OpenCV 4.7+ with the aruco module is required")
    dictionary = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_APRILTAG_36h11)
    modules = dictionary.markerSize + 2  # one black border module on each side
    cells = cv2.aruco.generateImageMarker(dictionary, entry["tagId"], modules, borderBits=1)
    side = entry["tagSizeM"] * 1000
    cell = side / modules
    quiet_span = side + 2 * cell
    name_lines = textwrap.wrap(bay, width=44)
    top = 33 + 6 * len(name_lines)
    required_width = max(125, quiet_span + 2 * MARGIN)
    required_height = top + quiet_span + (54 if show_mount else 22) + MARGIN
    if paper == "fit":
        width, height = required_width, required_height
    else:
        width, height = PAPER[paper]
        require(required_width <= width and required_height <= height,
                "requested marker exceeds available space; use --paper fit to keep the registered scale")
    size_error = "registered tag size is too small or large to reproduce on this sheet"
    require(cell >= .000001 and width <= 1e6 and height <= 1e6, size_error)
    svg = ET.Element("svg", xmlns="http://www.w3.org/2000/svg", width=f"{number(width)}mm",
                     height=f"{number(height)}mm", viewBox=f"0 0 {number(width)} {number(height)}")
    element(svg, "title").text = f"BrainSNN refill dock {bay}, AprilTag 36h11 ID {entry['tagId']}"
    element(svg, "rect", width=number(width), height=number(height), fill="white")
    for i, line in enumerate(name_lines):
        label(svg, MARGIN, 14 + 6 * i, 5, line)
    label(svg, MARGIN, top - 11, 3.5, f"AprilTag 36h11 / ID {entry['tagId']} / {number(side)} mm black square")
    label(svg, MARGIN, top - 5, 3, "Print at actual size. Measure the black square and ruler.")
    left = (width - side) / 2
    element(svg, "rect", id="quiet-border", x=number(left - cell), y=number(top),
            width=number(quiet_span), height=number(quiet_span), fill="white")
    group = element(svg, "g", id="marker", fill="black", **{"shape-rendering": "crispEdges",
                    "transform": f"translate({number(left)} {number(top + cell)}) scale({number(cell)})"})
    for y in range(modules):
        for x in range(modules):
            if cells[y, x] == 0:
                element(group, "rect", x=x, y=y, width=1, height=1)
    after = top + quiet_span
    if show_mount:
        x, y = (width - 48) / 2, after + 11
        label(svg, MARGIN, after + 6, 3.4, "Mount physical groove strip below. Swipe left to right.")
        element(svg, "rect", id="mount-guide", x=number(x), y=number(y), width=48, height=14,
                fill="none", stroke="gray", **{"stroke-width": ".25", "stroke-dasharray": "1.5 1"})
        after += 32
    line_y = after + 15
    ruler = element(svg, "g", id="ruler", stroke="black", **{"stroke-width": ".3"})
    element(ruler, "line", x1=MARGIN, x2=MARGIN + 50, y1=line_y, y2=line_y)
    for i in range(6):
        x = MARGIN + i * 10
        element(ruler, "line", x1=x, x2=x, y1=line_y - 2, y2=line_y + 2)
    label(svg, MARGIN, line_y + 7, 3, "50 mm between end ticks")
    return ET.tostring(svg, encoding="unicode") + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", required=True, type=Path, help="same site.json as the capture tool")
    parser.add_argument("--bay", required=True)
    parser.add_argument("--paper", choices=[*PAPER, "fit"], default="a4", help="A4, US Letter or custom-fit page")
    parser.add_argument("--mount-guide", action="store_true", help="show a 48 × 14 mm strip mounting outline")
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    try:
        svg = target_svg(read_json(args.config.read_bytes()), args.bay, args.paper, args.mount_guide)
        args.out.write_text(svg, encoding="utf-8")
    except (ImportError, OSError, ValueError) as exc:
        parser.exit(2, f"{parser.prog}: {exc}\n")


if __name__ == "__main__":
    main()
