#!/usr/bin/env python3
"""Verify and replay a mission offline by default."""
import argparse
import json
import os
import signal
import sys
import time
from control import Replay, execute, OperatorStop
from mission import Refusal
from mission import parse_mission, parse_review, read_file, require


def log(event, **fields):
    print(json.dumps(dict(epoch=time.time(), event=event, **fields), allow_nan=False), flush=True)


def main(argv=None, report=log, expected_digest=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("mission")
    parser.add_argument("--live", action="store_true", help="Use commissioned Nav2 hardware")
    parser.add_argument("--review", help="Local reviewed approval file")
    parser.add_argument("--robot", help="Physical unit ID")
    parser.add_argument("--site", help="Site ID")
    parser.add_argument("--stop-file", help="Absolute local path. Presence requests a stop")
    args = parser.parse_args(argv)
    stop = False

    def interrupt(*unused):
        nonlocal stop
        stop = True

    def stopped():
        if stop:
            return True
        if args.stop_file:
            if not os.path.isdir(os.path.dirname(os.path.abspath(args.stop_file))):
                return True
            try:
                os.lstat(args.stop_file)
            except FileNotFoundError:
                return False
            return True
        return False

    for event in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(event, interrupt)
    try:
        m = parse_mission(read_file(args.mission, 2*1024*1024))
        if expected_digest is not None:
            require(m.digest == expected_digest, "Staged file digest mismatch")
        if not args.live:
            require(not (args.review or args.robot or args.site), "Review options require explicit --live")
            replay = Replay(m)
            execute(m, replay.r, replay, report, stopped)
        else:
            require(m.observed, "Game missions are offline only")
            require(args.review and args.robot and args.site and args.stop_file,
                    "Live requires --review, --robot, --site and --stop-file")
            require(os.path.isabs(args.stop_file) and os.path.isdir(os.path.dirname(args.stop_file))
                    and not stopped(), "Missing stop directory or stop requested")
            review = parse_review(read_file(args.review, 16384, private=True),
                                  m, args.robot, args.site, time.time())
            require(os.environ.get("ROS_DISTRO") == "jazzy", "ROS 2 Jazzy required")
            from nav2_port import run_live
            # Consume the local review path once even on timeout or cancellation.
            with open(args.review+".consumed", "x", encoding="utf-8") as f:
                f.write(m.digest+"\n")
            run_live(m, review, report, stopped)
    except Exception as exc:
        if report is not log:
            report("runner_stop", operator=isinstance(exc, OperatorStop),
                   reason=str(exc)[:180] if isinstance(exc, Refusal) else "Runner fault. Inspect local operator logs.")
        print(json.dumps(dict(event="refused_or_stopped", reason=str(exc),
                              epoch=time.time())), file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
