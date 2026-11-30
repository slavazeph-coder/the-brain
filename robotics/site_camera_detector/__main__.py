"""Run with python -m robotics.site_camera_detector."""
import argparse
from pathlib import Path

from .capture import assemble, write_report
from .model import fetch_model, PROVIDERS


def main():
    parser = argparse.ArgumentParser(description="Collect source-bound fixed-camera box observations with WALDO 4.1-S.")
    commands = parser.add_subparsers(dest="command", required=True)
    fetch = commands.add_parser("fetch-model", help="Download and verify the pinned public ONNX model.")
    fetch.add_argument("--out", required=True, type=Path)
    detect = commands.add_parser("detect", help="Process a local still or video using the provisioned model.")
    detect.add_argument("media", type=Path)
    detect.add_argument("--model", required=True, type=Path)
    for name in ("camera-id", "view-id", "visit-id", "capture-start"):
        detect.add_argument("--" + name, required=True)
    detect.add_argument("--provider", choices=PROVIDERS, default="cpu")
    detect.add_argument("--min-score", type=float, default=0.05)
    detect.add_argument("--interval-s", type=float, default=2)
    detect.add_argument("--max-frames", type=int, default=50)
    detect.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    try:
        if args.command == "fetch-model":
            fetch_model(args.out)
            print(f"Verified pinned WALDO 4.1-S model at {args.out}")
        else:
            if args.out.exists():
                raise FileExistsError("Output exists. Choose a new evidence filename.")
            report = assemble(args.media, args.camera_id, args.view_id, args.visit_id, args.capture_start,
                              args.model, args.provider, args.min_score, args.interval_s, args.max_frames)
            write_report(report, args.out)
            print(f"Wrote {len(report['frames'])} observed frames to {args.out}")
    except (ValueError, OSError, ImportError, RuntimeError, OverflowError) as error:
        parser.exit(1, f"Observation job failed: {error}\n")


if __name__ == "__main__":
    main()
