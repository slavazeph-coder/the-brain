"""Disjoint action spaces. A model name never changes a robot's coordinate frame."""

from __future__ import annotations

import time
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


class SceneWrite(Contract):
    expected_revision: int = Field(ge=0)
    scene: dict


class Query(Contract):
    site_id: str = Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$")
    revision: int = Field(ge=1)
    captured_at_ms: int | None = Field(default=None, ge=1)
    max_age_ms: int = Field(default=3000, ge=1, le=30000)

    def check_clock(self):
        if self.captured_at_ms is not None:
            age = time.time_ns() // 1_000_000 - self.captured_at_ms
            if age < 0 or age > self.max_age_ms:
                raise ValueError("Observation outside its clock window. Capture again.")


class Tabletop(Query):
    robot: Literal["tabletop"]
    task: Literal[
        "Move the print to the tray",
        "pick_and_place",
        "Move the finished print into the tray",
    ]
    start: list[float] = Field(min_length=3, max_length=3)
    model: Literal[
        "direct", "detour", "lift", "learned", "auto", "hybrid", "replay"
    ] = "auto"
    controller: Literal["adaptive", "feedback", "snn", "fixed"] = "adaptive"
    mass_kg: float = Field(default=0.12, ge=0.03, le=0.30)
    friction: float = Field(default=0.25, ge=0.05, le=1.5)
    frame: str | None = Field(default=None, max_length=1_400_000)
    share_geometry: bool = False
    reuse_grasp_from: str | None = Field(
        default=None,
        pattern=r"^p_[0-9a-f]{32}$",
        exclude_if=lambda value: value is None,
    )
    actions: list[Annotated[list[float], Field(min_length=4, max_length=4)]] | None = (
        Field(default=None, min_length=1, max_length=1024)
    )

    @model_validator(mode="after")
    def required_inputs(self):
        if (self.model == "replay") != (self.actions is not None):
            raise ValueError("Only replay accepts and requires actions")
        if self.share_geometry != (self.model == "hybrid"):
            raise ValueError(
                "Hybrid requires explicit permission to share scene geometry"
            )
        if self.frame is not None and self.captured_at_ms is None:
            raise ValueError("Frame needs a capture timestamp")
        return self


class Piper(Tabletop):
    """Simulated PiPER position screen with an explicitly placed base."""

    robot: Literal["piper"]
    base_m: list[float] = Field(min_length=3, max_length=3)


class Panda(Query):
    """Already-preprocessed LIBERO images. This is not a physical-arm profile."""

    robot: Literal["panda-libero"]
    model: Literal["pi05"]
    task: str = Field(min_length=1, max_length=400, pattern=r"\S")
    state: list[float] = Field(min_length=8, max_length=8)
    agentview: str = Field(max_length=600_000)
    wrist: str = Field(max_length=600_000)
    captured_at_ms: int = Field(ge=1)
    share_observation: bool

    @model_validator(mode="after")
    def consent(self):
        if not self.share_observation:
            raise ValueError("Policy inference requires explicit observation sharing")
        return self


class Mobile(Query):
    robot: Literal["mobile"]
    model: Literal["astar"] = "astar"
    task: Literal["navigate"]
    start: list[float] = Field(min_length=2, max_length=2)
    goal: list[float] = Field(min_length=2, max_length=2)
    radius_m: float = Field(gt=0, le=2)


class Outcome(Contract):
    status: Literal["success", "failed", "inconclusive", "intervened"]
    source: Literal["simulation", "operator", "field"]
    notes: str = Field(default="", max_length=1200)
    duration_s: float | None = Field(default=None, ge=0, le=86400)
    evidence_sha256: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")


class Proposal(Contract):
    scene: dict
    start: list[float] = Field(min_length=3, max_length=3)
    nonce: str = Field(pattern=r"^[0-9a-f]{32}$")
