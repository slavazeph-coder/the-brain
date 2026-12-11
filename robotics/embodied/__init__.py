"""Bounded native body–sensor–controller experiments.

Physics execution, software control, and biological execution are independent
claims. Importing this package neither loads a physics engine nor opens a device.
"""

from .contracts import DEFAULT_CONFIG, EPISODE_SCHEMA, STUDY_SCHEMA

__all__ = ["DEFAULT_CONFIG", "EPISODE_SCHEMA", "STUDY_SCHEMA"]
