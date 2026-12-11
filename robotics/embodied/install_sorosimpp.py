#!/usr/bin/env python3
"""Build the optional pinned SoRoSim++ backend in the active Python 3.12 venv.

Usage: python robotics/embodied/install_sorosimpp.py --build-dir /tmp/brainsnn-sorosimpp
Linux x86-64 only; no sudo or system-package mutation. The build directory must
be empty or contain this installer’s checkout of the exact pinned revision.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys

SOURCE = "https://github.com/GVSRobotics/sorosimpp.git"
REVISION = "33be4e9ffa6e0feaaa5c3eb191f9210da0425125"
COAL_REVISION = "8d7e838b2fd36e1119920d15600e0cf2b57ac216"
DEPENDENCIES = {
    "numpy": "2.5.5", "cmake": "4.5.1", "ninja": "1.13.2",
    "cmeel": "0.62.0", "cmeel-eigen": "3.4.1", "cmeel-boost": "1.90.0",
    "cmeel-qhull": "8.0.2.1", "cmeel-assimp": "6.0.5", "cmeel-zlib": "1.3.2",
    "scikit-build-core": "0.11.6", "nanobind": "3.1.0",
    "packaging": "26.4", "pathspec": "1.1.1",
}


def output(args, **kwargs):
    return subprocess.check_output(args, text=True, **kwargs).strip()


def digest(path):
    hasher = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--build-dir", type=Path, required=True)
    parser.add_argument("--jobs", type=int, default=2, choices=range(1, 9))
    args = parser.parse_args(argv)
    if sys.prefix == sys.base_prefix:
        parser.error("Activate a dedicated virtual environment before installation")
    if sys.version_info[:2] != (3, 12) or platform.system() != "Linux" or platform.machine() not in ("x86_64", "AMD64"):
        parser.error("Qualified installer requires Python 3.12 on Linux x86-64")
    flags = Path("/proc/cpuinfo").read_text().lower()
    if "avx2" not in flags or "fma" not in flags:
        parser.error("SoRoSim++ portable x86-64 build requires AVX2 and FMA")
    compiler = shutil.which("g++")
    c_compiler = shutil.which("gcc")
    if not compiler or not c_compiler or not shutil.which("git"):
        parser.error("A C++20 compiler (g++), gcc and git must already be installed")
    folder = args.build_dir.expanduser().resolve()
    source = folder / "sorosimpp"
    if folder.exists() and any(folder.iterdir()) and not (source / ".git").is_dir():
        parser.error("Build directory is nonempty and is not this installer’s source checkout")
    folder.mkdir(parents=True, exist_ok=True)
    if not source.exists():
        subprocess.run(["git", "clone", "--no-checkout", SOURCE, str(source)], check=True)
        subprocess.run(["git", "-C", str(source), "checkout", "--detach", REVISION], check=True)
    if output(["git", "-C", str(source), "rev-parse", "HEAD"]) != REVISION:
        parser.error("Existing source checkout is not the pinned revision")
    if output(["git", "-C", str(source), "status", "--porcelain", "--untracked-files=normal"]):
        parser.error("Existing source checkout has edits; use a new empty build directory")
    if COAL_REVISION not in (source / "cmake/Dependencies.cmake").read_text():
        parser.error("Pinned source does not declare the expected Coal dependency")
    subprocess.run([sys.executable, "-m", "pip", "install", *[f"{k}=={v}" for k, v in DEPENDENCIES.items()]], check=True)
    prefix = Path(importlib.metadata.distribution("cmeel-eigen").locate_file("cmeel.prefix"))
    env = os.environ.copy()
    env.update(PATH=str(Path(sys.executable).parent) + os.pathsep + env.get("PATH", ""),
               CXX=compiler, CC=c_compiler, CMAKE_PREFIX_PATH=str(prefix),
               CMAKE_BUILD_PARALLEL_LEVEL=str(args.jobs))
    settings = ["SOROSIMPP_BUILD_VIEWER=OFF", "SOROSIMPP_BUILD_VISUALS=OFF",
                "SOROSIMPP_PORTABLE=ON", "CMAKE_INSTALL_RPATH_USE_LINK_PATH=ON"]
    subprocess.run([sys.executable, "-m", "pip", "install", "--no-build-isolation", "--no-deps", ".",
                    *["--config-settings=cmake.define." + item for item in settings]], cwd=source, env=env, check=True)
    # A fresh interpreter proves that import works without an ad hoc LD path.
    probe_env = {name: value for name, value in os.environ.items()
                 if name not in ("LD_LIBRARY_PATH", "LD_PRELOAD", "PYTHONPATH")}
    probe = json.loads(output([sys.executable, "-c", "import json,sorosimpp,sorosimpp._sorosimpp as m; print(json.dumps({'version':sorosimpp.__version__,'extension':m.__file__}))"], env=probe_env))
    if probe["version"] != "0.1.0":
        raise RuntimeError("Installed engine version differs from the pinned source")
    extension = Path(probe["extension"])
    coal_sources = list((source / "build").glob("wheel/*/_deps/coal-src"))
    if len(coal_sources) != 1 or output(["git", "-C", str(coal_sources[0]), "rev-parse", "HEAD"]) != COAL_REVISION:
        raise RuntimeError("Built Coal source differs from the pinned dependency")
    receipt = {
        "schema": "brainsnn-native-build/v1", "engine": "sorosimpp", "version": probe["version"],
        "source": SOURCE, "sourceRevision": REVISION, "coalRevision": COAL_REVISION,
        "dependencies": {name: importlib.metadata.version(name) for name in DEPENDENCIES},
        "python": platform.python_version(), "compiler": output([compiler, "-dumpfullversion"]),
        "settings": settings, "extensionSha256": digest(extension),
        "libraries": {p.name: digest(p) for p in extension.parent.glob("libcoal*") if p.is_file()},
        "importVerified": True, "importRequiresLibraryPathOverride": False,
    }
    receipt_path = folder / "installation-receipt.json"
    receipt_path.write_text(json.dumps(receipt, sort_keys=True, indent=2) + "\n")
    print(json.dumps({"installed": probe["version"], "receipt": str(receipt_path)}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
