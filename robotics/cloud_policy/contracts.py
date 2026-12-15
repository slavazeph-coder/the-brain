"""Finite, immutable cloud-policy contracts using the existing evidence codec."""
from __future__ import annotations

from dataclasses import asdict, dataclass
import re

from robotics.physical_intelligence.contracts import (
    digest, fields, ident, integer, json_bytes, number, require, sha,
)

MAX_TIME = 9_007_199_254_740_991  # Exact across Python and JSON/JavaScript.
MAX_AXES = 64
MAX_STEPS = 256
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_./:-]{0,239}\Z")


def name(value):
    require(isinstance(value, str) and NAME.fullmatch(value), "Invalid model or topic name")
    require(all(part not in ("", ".", "..") for part in value.split("/")), "Invalid name segment")
    return value


def time_us(value):
    return integer(value, 0, MAX_TIME)


def boolean(value):
    require(type(value) is bool, "Boolean required")
    return value


def vector(values):
    require(isinstance(values, (list, tuple)) and 1 <= len(values) <= MAX_AXES, "Invalid action dimensions")
    return tuple(number(x, -1e9, 1e9) for x in values)


class Contract:
    SCHEMA = ""

    def to_dict(self):
        return {"schema": self.SCHEMA, **asdict(self)}

    @classmethod
    def from_dict(cls, value):
        fields(value, {"schema", *cls.__dataclass_fields__})
        require(value["schema"] == cls.SCHEMA, "Unsupported contract schema")
        return cls(**{key: value[key] for key in cls.__dataclass_fields__})

    @property
    def digest(self):
        return digest(json_bytes(self.to_dict()))


@dataclass(frozen=True)
class Binding(Contract):
    """Exact operator-configured identities; a digest is not authentication."""

    SCHEMA = "brainsnn.cloud-policy-binding.v1"
    tenant_id: str
    robot_id: str
    scene_revision_sha256: str
    embodiment_sha256: str
    model_id: str
    model_revision_sha256: str
    policy_revision_sha256: str
    task_id: str
    task_sha256: str

    def __post_init__(self):
        ident(self.tenant_id); ident(self.robot_id); ident(self.task_id)
        name(self.model_id)
        for key in ("scene_revision_sha256", "embodiment_sha256", "model_revision_sha256", "policy_revision_sha256", "task_sha256"):
            sha(getattr(self, key))


@dataclass(frozen=True)
class Axis:
    name: str
    unit: str
    minimum: float
    maximum: float
    max_velocity: float
    tracking_tolerance: float

    def __post_init__(self):
        ident(self.name)
        require(self.unit in ("rad", "m", "normalized"), "Unsupported position unit")
        low, high = number(self.minimum, -1e6, 1e6), number(self.maximum, -1e6, 1e6)
        require(low < high, "Empty axis range")
        number(self.max_velocity, 1e-9, 1e6)
        number(self.tracking_tolerance, 0, high - low)
        if self.unit == "normalized":
            require(0 <= low < high <= 1, "Normalized axis must remain in [0,1]")

    @classmethod
    def from_dict(cls, value):
        fields(value, cls.__dataclass_fields__)
        return cls(**value)


@dataclass(frozen=True)
class Embodiment(Contract):
    SCHEMA = "brainsnn.cloud-policy-embodiment.v1"
    command_kind: str
    frame_rate_hz: int
    axes: tuple[Axis, ...]

    def __post_init__(self):
        require(self.command_kind == "joint_positions", "Only explicit joint-position candidates are supported")
        integer(self.frame_rate_hz, 1, 1000)
        require(isinstance(self.axes, (tuple, list)) and 1 <= len(self.axes) <= MAX_AXES, "Invalid embodiment dimensions")
        axes = tuple(x if isinstance(x, Axis) else Axis.from_dict(x) for x in self.axes)
        require(len({axis.name for axis in axes}) == len(axes), "Duplicate axis name")
        object.__setattr__(self, "axes", axes)


@dataclass(frozen=True)
class Clock(Contract):
    """Trusted local synchronized time plus a monotonic clock and its error bound."""

    SCHEMA = "brainsnn.edge-clock.v1"
    wall_time_us: int
    monotonic_time_us: int
    uncertainty_us: int

    def __post_init__(self):
        time_us(self.wall_time_us); time_us(self.monotonic_time_us)
        integer(self.uncertainty_us, 0, 10_000_000)


@dataclass(frozen=True)
class Lease(Contract):
    SCHEMA = "brainsnn.cloud-policy-lease.v1"
    binding_sha256: str
    lease_id: str
    epoch: int
    controller_kind: str
    issued_at_us: int
    expires_at_us: int

    def __post_init__(self):
        sha(self.binding_sha256); ident(self.lease_id)
        integer(self.epoch, 1, MAX_TIME)
        require(self.controller_kind in ("grace", "human"), "Unknown controller kind")
        time_us(self.issued_at_us); time_us(self.expires_at_us)
        require(self.issued_at_us < self.expires_at_us, "Empty lease interval")


@dataclass(frozen=True)
class Heartbeat(Contract):
    SCHEMA = "brainsnn.cloud-policy-heartbeat.v1"
    binding_sha256: str
    lease_id: str
    lease_epoch: int
    sequence: int
    sent_at_us: int
    permit: bool
    drive_guard_ok: bool
    scene_current: bool

    def __post_init__(self):
        sha(self.binding_sha256); ident(self.lease_id)
        integer(self.lease_epoch, 1, MAX_TIME); integer(self.sequence, 0, MAX_TIME)
        time_us(self.sent_at_us)
        boolean(self.permit); boolean(self.drive_guard_ok); boolean(self.scene_current)


@dataclass(frozen=True)
class Observation(Contract):
    SCHEMA = "brainsnn.cloud-policy-observation.v1"
    binding_sha256: str
    sequence: int
    captured_at_us: int
    source_sha256: str
    positions: tuple[float, ...]

    def __post_init__(self):
        sha(self.binding_sha256); sha(self.source_sha256)
        integer(self.sequence, 0, MAX_TIME); time_us(self.captured_at_us)
        object.__setattr__(self, "positions", vector(self.positions))


@dataclass(frozen=True)
class ActionChunk(Contract):
    SCHEMA = "brainsnn.cloud-policy-actions.v1"
    binding_sha256: str
    lease_id: str
    lease_epoch: int
    sequence: int
    observation_sequence: int
    observation_sha256: str
    capture_time_us: int
    generated_at_us: int
    start_time_us: int
    frame_rate_hz: int
    actions: tuple[tuple[float, ...], ...]

    def __post_init__(self):
        sha(self.binding_sha256); sha(self.observation_sha256); ident(self.lease_id)
        integer(self.lease_epoch, 1, MAX_TIME)
        integer(self.sequence, 0, MAX_TIME); integer(self.observation_sequence, 0, MAX_TIME)
        for key in ("capture_time_us", "generated_at_us", "start_time_us"):
            time_us(getattr(self, key))
        integer(self.frame_rate_hz, 1, 1000)
        require(self.generated_at_us >= self.capture_time_us and self.start_time_us >= self.capture_time_us,
                "Actions precede their observation")
        require(isinstance(self.actions, (tuple, list)) and 1 <= len(self.actions) <= MAX_STEPS, "Invalid action horizon")
        actions = tuple(vector(row) for row in self.actions)
        require(len({len(row) for row in actions}) == 1, "Inconsistent action dimensions")
        object.__setattr__(self, "actions", actions)
        time_us(self.due_at_us(len(actions)))

    def due_at_us(self, index):
        integer(index, 0, len(self.actions))
        return self.start_time_us + (index * 1_000_000 + self.frame_rate_hz - 1) // self.frame_rate_hz
