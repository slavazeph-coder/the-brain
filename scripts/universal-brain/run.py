#!/usr/bin/env python3
"""Run BrainSNN's optional, offline Universal Brain Model adapter."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from robotics.neural.universal_brain import main

if __name__ == "__main__":
    raise SystemExit(main())
