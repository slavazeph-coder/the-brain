"""Cloud policy candidates, independent edge checks and offline replay.

This package has no actuator driver. A language model is a supervisor, not a
source of trusted leases, robot measurements or hardware authority.
"""

from .contracts import (
    ActionChunk, Axis, Binding, Clock, Embodiment, Heartbeat, Lease, Observation,
)
from .guard import Decision, EdgeGuard, GuardError, GuardLimits

__all__ = [
    "ActionChunk", "Axis", "Binding", "Clock", "Decision", "EdgeGuard",
    "Embodiment", "GuardError", "GuardLimits", "Heartbeat", "Lease", "Observation",
]
