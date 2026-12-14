"""One-command trial backed by a short-lived private HTTP service."""

from contextlib import contextmanager
import json
from pathlib import Path
import socket
from tempfile import TemporaryDirectory, mkdtemp
from threading import Event, Thread

import uvicorn
from brainsnn import Brain

from .examples import REQUEST, RUNS, SCENE
from .ledger import Ledger
from .portable import portable_html
from .service import create_app


@contextmanager
def local_trial():
    """Yield a connected SDK with a fresh key and a disposable database."""
    with TemporaryDirectory() as directory, socket.socket() as sock:
        db = Ledger(Path(directory) / "trial.sqlite")
        key = db.provision("trial", 0)
        sock.bind(("127.0.0.1", 0))
        url = f"http://127.0.0.1:{sock.getsockname()[1]}"
        config = uvicorn.Config(
            create_app(db), access_log=False, proxy_headers=False, log_level="error"
        )
        server = uvicorn.Server(config)
        thread = Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            for _ in range(500):
                if server.started:
                    break
                if not thread.is_alive():
                    break
                Event().wait(0.01)
            if not server.started:
                raise RuntimeError("Local server could not start")
            yield Brain(api_key=key, base_url=url)
        finally:
            server.should_exit = True
            thread.join(timeout=10)
            if thread.is_alive():
                raise RuntimeError("Local trial did not stop")
            db.close()


def run_trial(output: Path) -> Path:
    """Record only fresh trial evidence. Never import customer data or credentials."""
    records = []
    with local_trial() as brain:
        robot = brain.connect(robot="tabletop", environment="workshop")
        scene = robot.save_scene(SCENE, expected_revision=0)["scene"]
        for label, model, controller in RUNS:
            request = dict(REQUEST, model=model, controller=controller)
            receipt = robot.plan(
                **{k: v for k, v in request.items() if k not in ("robot", "site_id")}
            )
            checked = robot.simulate(receipt)
            if checked["passed"] != receipt["result"]["passed"]:
                raise RuntimeError("Trial replay changed the verdict")
            robot.record(
                receipt,
                source="simulation",
                status="success" if checked["passed"] else "failed",
                notes=checked["reason"],
            )
            records.append(
                {"label": label, "scene": scene, "request": request, "receipt": receipt}
            )
        usage = brain.usage_csv()
        fleet = brain.fleet()
    page = portable_html(records)
    output.mkdir(parents=True, exist_ok=True)
    folder = Path(mkdtemp(prefix="trial-", dir=output))
    (folder / "usage.csv").write_text(usage, encoding="utf-8", newline="")
    (folder / "fleet.json").write_text(
        json.dumps(fleet, indent=2) + "\n", encoding="utf-8"
    )
    viewer = folder / "BrainSNN-Robot-Lab.html"
    viewer.write_text(page, encoding="utf-8")
    return viewer
