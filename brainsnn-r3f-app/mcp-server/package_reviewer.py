"""Package only the Python standard-library reviewer for the app-root container."""
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
PACKAGE = HERE / "robot-review.pyz"
SOURCES = (
    "robotics/embodied/__init__.py",
    "robotics/embodied/contracts.py",
    "robotics/embodied/controllers.py",
    "robotics/embodied/physics.py",
    "robotics/intelligence/__init__.py",
    "robotics/intelligence/grasp.py",
    "robotics/intelligence/learned.weights.json",
    "robotics/intelligence/planner.py",
    "robotics/intelligence/review.py",
)


def files():
    yield "__main__.py", (
        b"import sys\n"
        b"from robotics.intelligence.review import main\n"
        b"raise SystemExit(main() if len(sys.argv) == 1 else 2)\n"
    )
    yield "robotics/__init__.py", b""
    for path in SOURCES:
        yield path, (ROOT / path).read_bytes()


if __name__ == "__main__":
    with ZipFile(PACKAGE, "w") as archive:
        for name, data in files():
            entry = ZipInfo(name)  # fixed timestamp and regular file permissions
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, data, compress_type=ZIP_DEFLATED, compresslevel=9)
