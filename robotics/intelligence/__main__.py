"""Operator CLI. Run from the repository root."""

import argparse
import os
from pathlib import Path

from .ledger import Ledger, LedgerError


def main():
    parser = argparse.ArgumentParser(prog="python -m robotics.intelligence")
    parser.add_argument(
        "--db",
        type=Path,
        default=Path.home() / ".local/share/brainsnn-intelligence/private.sqlite",
    )
    subs = parser.add_subparsers(dest="cmd", required=True)
    for name in ("provision", "rotate", "revoke"):
        cmd = subs.add_parser(name)
        cmd.add_argument("tenant")
        if name == "provision":
            cmd.add_argument("--cap-microusd", type=int, default=0)
    cap = subs.add_parser("set-cap")
    cap.add_argument("tenant")
    cap.add_argument("--expected", type=int, required=True)
    cap.add_argument("--cap-microusd", type=int, required=True)
    trial = subs.add_parser(
        "trial", help="Run five simulations in a disposable local service"
    )
    trial.add_argument("--output", type=Path, default=Path("output/robot-lab"))
    serve = subs.add_parser("serve")
    serve.add_argument("--port", type=int, default=8765)
    serve.add_argument("--price-microusd", type=int, default=0)
    args = parser.parse_args()
    if args.cmd == "trial":
        from .trial import run_trial

        print(run_trial(args.output).resolve().as_uri())
        return
    args.db.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    db = Ledger(args.db)
    try:
        if args.cmd == "provision":
            print(db.provision(args.tenant, args.cap_microusd))
        elif args.cmd == "set-cap":
            print(db.set_cap(args.tenant, args.expected, args.cap_microusd))
        elif args.cmd == "rotate":
            print(db.rotate(args.tenant))
        elif args.cmd == "revoke":
            db.revoke(args.tenant)
        else:
            import uvicorn

            from .engine import Engine
            from .billing import Billing
            from .signup import Signup
            from .providers import OpenPI, Peer
            from .service import create_app

            remote = os.getenv("BRAINSNN_PEER_URL")
            peer = (
                Peer(remote, os.getenv("BRAINSNN_PEER_TOKEN", "")) if remote else None
            )
            engine = Engine(peer, OpenPI.configured())
            signup, billing = Signup.from_env(), Billing.from_env()
            origin = os.getenv("BRAINSNN_LAB_ORIGIN") or None
            if billing is not None:
                if args.price_microusd <= 0:
                    parser.error(
                        "Set an explicit positive plan price for prepaid usage"
                    )
                if not billing.livemode and origin in (
                    f"http://127.0.0.1:{args.port}",
                    f"http://localhost:{args.port}",
                ):
                    origin = None
            app = create_app(
                db,
                engine,
                price_microusd=args.price_microusd,
                worker_secret=os.getenv("BRAINSNN_WORKER_TOKEN"),
                signup=signup,
                billing=billing,
                public_origin=origin,
            )
            uvicorn.run(
                app,
                host="127.0.0.1",
                port=args.port,
                proxy_headers=origin is not None,
                forwarded_allow_ips="127.0.0.1",
                access_log=False,
                limit_concurrency=32,
                timeout_keep_alive=5,
            )
    except LedgerError as exc:
        parser.error(exc.code)
    finally:
        db.close()


if __name__ == "__main__":
    main()
