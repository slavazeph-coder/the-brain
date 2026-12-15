"""Offline cloud-policy replay. There is deliberately no live start subcommand."""
from __future__ import annotations

import argparse
from pathlib import Path
import sys

from robotics.physical_intelligence.contracts import json_bytes, output_dir, parse, read_file, write_json
from .examples import recovery_fixture
from .replay import replay


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    command = sub.add_parser("replay", help="Replay an authored trace; omitted input uses the bounded recovery example")
    command.add_argument("--input", type=Path)
    command.add_argument("--output", type=Path, help="New directory for exact input and receipt; never overwritten")
    options = parser.parse_args(argv)
    try:
        fixture = parse(read_file(options.input, 8 * 1024**2), 8 * 1024**2) if options.input else recovery_fixture()
        report = replay(fixture)
        if options.output:
            with output_dir(options.output) as destination:
                write_json(destination / "input.json", fixture)
                write_json(destination / "receipt.json", report)
        sys.stdout.buffer.write(json_bytes(report))
        return 0 if report["expected_outcomes_matched"] else 1
    except (ValueError, OSError, TypeError) as exc:
        print(f"Replay refused: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
