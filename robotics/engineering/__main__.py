"""Operator CLI: python -m robotics.engineering {catalog,run,verify}."""
import argparse
import json
from pathlib import Path
import sys

from . import MAX_INPUT, bounded_read, catalog, run, verify


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("catalog")
    execute = sub.add_parser("run")
    execute.add_argument("request", type=Path)
    execute.add_argument("--out", required=True, type=Path)
    check = sub.add_parser("verify")
    check.add_argument("directory", type=Path)
    check.add_argument("--expected-receipt-sha256")
    args = parser.parse_args()
    try:
        if args.command == "catalog":
            result = catalog()
        elif args.command == "run":
            result = run(bounded_read(args.request, MAX_INPUT), args.out)
        else:
            result = verify(args.directory, args.expected_receipt_sha256)
        print(json.dumps(result, indent=2, allow_nan=False))
        return 0
    except Exception as exc:
        print(f"Engineering job refused: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
