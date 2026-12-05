#!/usr/bin/env python3
"""Generate notched docking strips and decode one contact-microphone swipe per WAV."""
import argparse
import array
import json
import math
from pathlib import Path
from statistics import median
import sys
import wave

# Equal travel length, distinct pulse spacings, no reverse matches.
CODES = {"A": "11101000", "B": "11010100", "C": "10110010"}
DEFAULT_MAP = {"A": "bay-1", "B": "bay-2", "C": "bay-3"}
WIDTH_MM, HEIGHT_MM, THICKNESS_MM = 48, 14, 3
GROOVE_WIDTH_MM, GROOVE_DEPTH_MM = 0.45, 0.6
WINDOW_MS = 2
MIN_SPEED, MAX_SPEED = 30, 120


def gaps_for(code):
    return [6 if bit == "1" else 3 for bit in CODES[code]]


def notch_centers(code):
    if code == "blank":
        return []
    centers = [6]
    for gap in gaps_for(code):
        centers.append(centers[-1] + gap)
    return centers


def layout(code, fmt):
    """The pattern runs left to right from x=6 to x=42 on the upper face."""
    centers = notch_centers(code)
    if fmt == "scad":
        cuts = [
            f"  translate([{x - GROOVE_WIDTH_MM / 2:.3f}, 1, "
            f"{THICKNESS_MM - GROOVE_DEPTH_MM}]) cube([{GROOVE_WIDTH_MM}, 12, "
            f"{GROOVE_DEPTH_MM + 0.1}]);"
            for x in centers
        ]
        return "\n".join(["// Dimensions in mm. Swipe in +X at y=7.", "difference() {",
                          f"  cube([{WIDTH_MM}, {HEIGHT_MM}, {THICKNESS_MM}]);",
                          *cuts, "}", ""])
    grooves = [
        f'<rect x="{x - GROOVE_WIDTH_MM / 2:.3f}" y="1" width="{GROOVE_WIDTH_MM}" height="12"/>'
        for x in centers
    ]
    return "\n".join([
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{WIDTH_MM}mm" height="{HEIGHT_MM}mm" '
        f'viewBox="0 0 {WIDTH_MM} {HEIGHT_MM}">',
        f'<title>Strip {code}, left to right, mill black grooves {GROOVE_DEPTH_MM} mm deep</title>',
        f'<rect x="0.125" y="0.125" width="{WIDTH_MM - 0.25}" height="{HEIGHT_MM - 0.25}" '
        'fill="none" stroke="gray" stroke-width="0.25"/>', *grooves, '</svg>', ''
    ])


def read_samples(path):
    with wave.open(str(path), 'rb') as wav:
        rate, count = wav.getframerate(), wav.getnframes()
        if wav.getnchannels() != 1 or wav.getsampwidth() != 2 or wav.getcomptype() != 'NONE':
            raise ValueError("use uncompressed 16-bit mono PCM WAV")
        if not 8000 <= rate <= 96000 or not 0.1 * rate <= count <= 8 * rate:
            raise ValueError("use 8–96 kHz and a single 0.1–8 s recording")
        samples = array.array('h')
        data = wav.readframes(count)
        if len(data) != count * 2:
            raise ValueError("truncated PCM recording")
        samples.frombytes(data)
        if sys.byteorder == "big":
            samples.byteswap()
        return rate, samples


def pulse_times(rate, samples, min_edge):
    """Find short transients in 2 ms RMS first differences, relative to clip noise."""
    size = round(rate * WINDOW_MS / 1000)
    if sum(abs(s) >= 32760 for s in samples) > len(samples) * .002:
        return [], "recording clipped"
    envelope = []
    prev = samples[0]
    for i in range(0, len(samples), size):
        block = samples[i:i + size]
        energy = 0
        for sample in block:
            energy += (sample - prev) ** 2
            prev = sample
        envelope.append(math.sqrt(energy / len(block)) / 32768)
    floor = median(envelope)
    deviation = median(abs(v - floor) for v in envelope)
    threshold = max(min_edge, floor * 3, floor + 8 * deviation, max(envelope) * .12)
    active = [i for i, v in enumerate(envelope) if v >= threshold]
    if not active:
        return [], "no distinct transients"
    groups = [[active[0]]]
    for i in active[1:]:
        if (i - groups[-1][-1]) * size / rate > .010:
            groups.append([])
        groups[-1].append(i)
    if any((g[-1] - g[0] + 1) * size / rate > .024 for g in groups):
        return [], "continuous noise or unresolved transients"
    # Use the leading edge, so impact strength does not shift a peak to its trailing ring.
    times = [g[0] * size / rate for g in groups]
    if times[0] < .04 or times[-1] > len(samples) / rate - .04:
        return [], "swipe too close to recording boundary"
    return times, ""


def match_times(times):
    if len(times) != 9:
        return None, f"expected 9 transients, found {len(times)}"
    gaps = [b - a for a, b in zip(times, times[1:])]
    speed = 36 / (times[-1] - times[0])
    if not MIN_SPEED <= speed <= MAX_SPEED:
        return None, f"swipe outside {MIN_SPEED}–{MAX_SPEED} mm/s"
    fits = []
    for code in CODES:
        errors = [abs(t * speed / d - 1) for t, d in zip(gaps, gaps_for(code))]
        rms = math.sqrt(sum(v * v for v in errors) / len(errors))
        fits.append((rms, max(errors), code))
    fits.sort()
    rms, worst, code = fits[0]
    if rms > .16 or worst > .28 or fits[1][0] - rms < .12:
        return None, "timing pattern ambiguous or outside template tolerance"
    return code, f"code {code}, estimated swipe speed {speed:.1f} mm/s"


def decode(path, min_edge=.012):
    if not math.isfinite(min_edge) or not .001 <= min_edge <= .3:
        raise ValueError("min-edge must be between 0.001 and 0.3 full scale")
    rate, samples = read_samples(path)
    times, reason = pulse_times(rate, samples, min_edge)
    return (None, reason) if reason else match_times(times)


def emit_evidence(args):
    mapping = DEFAULT_MAP
    if args.tag_map:
        mapping = json.loads(args.tag_map.read_text(encoding='utf-8'))
        if not isinstance(mapping, dict) or set(mapping) != set(CODES):
            raise ValueError("tag map must contain exactly A, B and C")
        if any(not isinstance(s, str) or not s.strip() or len(s) > 80 for s in mapping.values()):
            raise ValueError("tag map labels must be nonempty strings up to 80 characters")
        if len(set(mapping.values())) != len(CODES):
            raise ValueError("each code must map to a distinct tag")
    if not 0 < args.at_ms <= 9007199254740991:
        raise ValueError("at-ms must be the positive acquisition-end timestamp in epoch milliseconds")
    for label in [args.id, args.bay, args.instrument, args.calibration]:
        if not label.strip() or len(label) > 80:
            raise ValueError("evidence labels must be nonempty and at most 80 characters")
    code, reason = decode(args.wav, args.min_edge)
    print(reason, file=sys.stderr)
    row = {"id": args.id, "source": "dock", "sense": "hearing", "bay": args.bay,
           "atMs": args.at_ms, "value": {"tag": mapping[code] if code else ""},
           "instrument": args.instrument, "calibration": args.calibration}
    print(json.dumps(row, allow_nan=False))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    design = commands.add_parser("layout", help="write a 1:1 strip template or printable OpenSCAD source")
    design.add_argument("code", choices=[*CODES, "blank"])
    design.add_argument("--format", choices=["scad", "svg"], default="scad")
    design.add_argument("--out", type=Path, required=True)
    swipe = commands.add_parser("decode", help="emit one timestamped observation to stdout")
    swipe.add_argument("wav", type=Path)
    swipe.add_argument("--id", required=True)
    swipe.add_argument("--bay", required=True, help="physical observation location")
    swipe.add_argument("--at-ms", type=int, required=True, help="acquisition end time on shared clock")
    swipe.add_argument("--instrument", default="dock-contact-mic")
    swipe.add_argument("--calibration", default="notch-config-v1")
    swipe.add_argument("--tag-map", type=Path)
    swipe.add_argument("--min-edge", type=float, default=.012,
                       help="minimum transient RMS first difference in normalized PCM units")
    args = parser.parse_args(argv)
    try:
        if args.command == "layout":
            args.out.write_text(layout(args.code, args.format), encoding="utf-8")
        else:
            emit_evidence(args)
    except (OSError, ValueError, EOFError, wave.Error) as exc:
        parser.exit(2, f"{parser.prog}: {exc}\n")


if __name__ == "__main__":
    main()
