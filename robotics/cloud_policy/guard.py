"""Clocked validation; emits candidates, never actuator commands.

Leases, heartbeats, measurements and limits must arrive from authenticated,
independently trusted systems. Model output can only enter accept_chunk().
"""
from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass

from .contracts import (
    ActionChunk, Binding, Clock, Embodiment, Heartbeat, Lease, Observation,
    integer, require,
)


class GuardError(ValueError):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


@dataclass(frozen=True)
class GuardLimits:
    max_observation_age_us: int = 250_000
    heartbeat_timeout_us: int = 300_000
    max_clock_uncertainty_us: int = 10_000
    max_clock_jump_us: int = 20_000
    max_start_ahead_us: int = 100_000
    max_action_lateness_us: int = 50_000
    max_horizon_us: int = 1_000_000
    max_lease_us: int = 60_000_000
    policy_wait_timeout_us: int = 500_000
    max_automatic_recoveries: int = 2

    def __post_init__(self):
        for key in self.__dataclass_fields__:
            value = getattr(self, key)
            if key == "max_automatic_recoveries":
                integer(value, 0, 5)
            else:
                integer(value, 1, 3_600_000_000)


@dataclass(frozen=True)
class Decision:
    kind: str  # candidate, wait, stop
    state: str
    reason: str
    binding_sha256: str
    recovery_attempts: int
    human_required: bool
    values: tuple[float, ...] | None = None
    chunk_sequence: int | None = None
    step_index: int | None = None
    valid_until_us: int | None = None


class EdgeGuard:
    """Single mission, trusted local profile, bounded AI recovery, hard stop latches."""

    def __init__(self, binding: Binding, embodiment: Embodiment, limits: GuardLimits | None = None):
        require(isinstance(binding, Binding) and isinstance(embodiment, Embodiment), "Typed configuration required")
        require(binding.embodiment_sha256 == embodiment.digest, "Embodiment digest mismatch")
        self.binding, self.embodiment = binding, embodiment
        self.limits = limits or GuardLimits()
        require(isinstance(self.limits, GuardLimits), "Typed limits required")
        self.state, self.reason = "idle", "not-acquired"
        self.lease = None
        self.clock = None
        self.last_epoch = 0
        self.last_heartbeat = None
        self.last_chunk_sequence = -1
        self.last_chunk_capture = -1
        self.last_observation_sequence = -1
        self.observations = OrderedDict()
        self.chunk = None
        self.last_index = -1
        self.last_emitted = None
        self.last_emit_mono = None
        self.acquired_mono = None
        self.recovery_attempts = 0
        self.recoveries_completed = 0
        self.events = []

    def _record(self, event, **details):
        # Bounded diagnostics. Production hosts should persist receipts separately.
        self.events.append({"event": event, "state": self.state, **details})
        del self.events[:-256]

    def _decision(self, kind="stop", **kwargs):
        return Decision(kind, self.state, self.reason, self.binding.digest,
                        self.recovery_attempts, self.state == "human_required", **kwargs)

    def _halt(self, code, *, hard=False):
        if self.state not in ("emergency_stopped", "revoked", "finished", "human_required"):
            self.state = "human_required" if hard else "halted"
            self.reason = code
        self.chunk = None
        self._record("halt", reason=code)

    def _fail(self, code, *, hard=True):
        self._halt(code, hard=hard)
        raise GuardError(code)

    def _require(self, condition, code, *, hard=True):
        if not condition:
            self._fail(code, hard=hard)

    def _parse(self, cls, value, code):
        try:
            return value if isinstance(value, cls) else cls.from_dict(value)
        except (ValueError, TypeError, KeyError, AttributeError):
            self._fail(code)

    def _time(self, value):
        clock = self._parse(Clock, value, "invalid-clock")
        self._require(clock.uncertainty_us <= self.limits.max_clock_uncertainty_us,
                      "clock-uncertain", hard=False)
        if self.clock is not None:
            delta_mono = clock.monotonic_time_us - self.clock.monotonic_time_us
            delta_wall = clock.wall_time_us - self.clock.wall_time_us
            self._require(delta_mono >= 0 and delta_wall >= 0, "clock-reversed")
            self._require(abs(delta_wall - delta_mono) <= self.limits.max_clock_jump_us, "clock-jump")
        self.clock = clock
        return clock

    def _fresh(self, stamp, clock, max_age, what):
        self._require(stamp <= clock.wall_time_us + clock.uncertainty_us, f"future-{what}")
        self._require(clock.wall_time_us - stamp + clock.uncertainty_us <= max_age,
                      f"stale-{what}", hard=False)

    def _binding(self, item):
        self._require(item.binding_sha256 == self.binding.digest, "binding-mismatch")

    def _lease_valid(self, lease, clock):
        self._binding(lease)
        self._require(lease.epoch > self.last_epoch, "lease-replay")
        self._require(lease.expires_at_us - lease.issued_at_us <= self.limits.max_lease_us, "lease-too-long")
        self._fresh(lease.issued_at_us, clock, self.limits.max_lease_us, "lease")
        self._require(clock.wall_time_us + clock.uncertainty_us < lease.expires_at_us,
                      "lease-expired", hard=False)

    def _install_lease(self, lease, clock):
        self.lease, self.last_epoch = lease, lease.epoch
        self.chunk, self.last_heartbeat = None, None
        self.last_chunk_sequence, self.last_chunk_capture, self.last_index = -1, -1, -1
        self.last_emitted, self.last_emit_mono = None, None
        self.acquired_mono = clock.monotonic_time_us
        self.state, self.reason = "active", "awaiting-policy"
        self._record("acquired", lease_id=lease.lease_id, epoch=lease.epoch, controller=lease.controller_kind)

    def acquire(self, lease, clock):
        if self.state not in ("idle", "active"):
            raise GuardError("recovery-or-human-takeover-required")
        clock = self._time(clock)
        lease = self._parse(Lease, lease, "invalid-lease")
        self._lease_valid(lease, clock)
        self._install_lease(lease, clock)

    def _positions(self, positions):
        self._require(len(positions) == len(self.embodiment.axes), "action-dimensions")
        for axis, position in zip(self.embodiment.axes, positions):
            self._require(axis.minimum <= position <= axis.maximum, "position-limit")

    def observe(self, observation, clock):
        clock = self._time(clock)
        obs = self._parse(Observation, observation, "invalid-observation")
        self._binding(obs)
        self._fresh(obs.captured_at_us, clock, self.limits.max_observation_age_us, "observation")
        self._positions(obs.positions)
        self._require(obs.sequence > self.last_observation_sequence, "observation-replay")
        if self.observations:
            previous = next(reversed(self.observations.values()))
            self._require(obs.captured_at_us > previous.captured_at_us, "observation-time-replay")
        self.observations[obs.sequence] = obs
        self.last_observation_sequence = obs.sequence
        while len(self.observations) > 64:
            self.observations.popitem(last=False)

    def _heartbeat_valid(self, beat, lease, clock):
        self._binding(beat)
        self._require(beat.lease_id == lease.lease_id and beat.lease_epoch == lease.epoch, "heartbeat-lease-mismatch")
        self._fresh(beat.sent_at_us, clock, self.limits.heartbeat_timeout_us, "heartbeat")
        if not beat.permit:
            self.revoke()
            raise GuardError("authority-revoked")
        self._require(beat.drive_guard_ok and beat.scene_current, "local-guard-denied")

    def heartbeat(self, heartbeat, clock):
        if self.state != "active":
            # In-flight traffic after a halt cannot resume the mission or consume
            # its remaining recovery allowance.
            raise GuardError("lease-not-active")
        clock = self._time(clock)
        self._require(self.state == "active" and self.lease is not None, "lease-not-active")
        beat = self._parse(Heartbeat, heartbeat, "invalid-heartbeat")
        self._heartbeat_valid(beat, self.lease, clock)
        if self.last_heartbeat:
            self._require(beat.sequence > self.last_heartbeat.sequence and beat.sent_at_us > self.last_heartbeat.sent_at_us,
                          "heartbeat-replay")
        self.last_heartbeat = beat

    def _health(self, clock):
        self._require(self.state == "active" and self.lease is not None, "lease-not-active")
        self._require(clock.wall_time_us + clock.uncertainty_us < self.lease.expires_at_us,
                      "lease-expired", hard=False)
        self._require(self.last_heartbeat is not None, "heartbeat-missing", hard=False)
        self._fresh(self.last_heartbeat.sent_at_us, clock, self.limits.heartbeat_timeout_us, "heartbeat")
        self._require(bool(self.observations), "observation-missing", hard=False)
        obs = next(reversed(self.observations.values()))
        self._fresh(obs.captured_at_us, clock, self.limits.max_observation_age_us, "observation")
        return obs

    def accept_chunk(self, chunk, clock):
        if self.state != "active":
            raise GuardError("lease-not-active")
        clock = self._time(clock)
        self._health(clock)
        chunk = self._parse(ActionChunk, chunk, "invalid-chunk")
        self._binding(chunk)
        self._require(chunk.lease_id == self.lease.lease_id and chunk.lease_epoch == self.lease.epoch, "chunk-lease-mismatch")
        self._require(chunk.sequence > self.last_chunk_sequence, "chunk-replay")
        self._require(chunk.capture_time_us > self.last_chunk_capture, "chunk-observation-replay")
        self._fresh(chunk.capture_time_us, clock, self.limits.max_observation_age_us, "policy-input")
        self._fresh(chunk.generated_at_us, clock, self.limits.max_observation_age_us, "generation")
        known = self.observations.get(chunk.observation_sequence)
        self._require(known is not None and known.source_sha256 == chunk.observation_sha256
                      and known.captured_at_us == chunk.capture_time_us, "unknown-policy-input")
        self._require(chunk.frame_rate_hz == self.embodiment.frame_rate_hz, "frame-rate-mismatch")
        self._require(chunk.due_at_us(len(chunk.actions)) - chunk.start_time_us <= self.limits.max_horizon_us, "horizon-too-long")
        self._require(chunk.start_time_us <= clock.wall_time_us + self.limits.max_start_ahead_us, "start-too-far-ahead")
        self._require(chunk.due_at_us(len(chunk.actions)) > clock.wall_time_us + clock.uncertainty_us,
                      "chunk-already-exhausted", hard=False)
        previous = None
        for row in chunk.actions:
            self._positions(row)
            if previous is not None:
                for axis, old, new in zip(self.embodiment.axes, previous, row):
                    self._require(abs(new - old) <= axis.max_velocity / chunk.frame_rate_hz + 1e-12,
                                  "chunk-velocity-limit")
            previous = row
        self.chunk, self.last_index = chunk, -1
        self.last_chunk_sequence, self.last_chunk_capture = chunk.sequence, chunk.capture_time_us
        self.reason = "policy-ready"
        self._record("chunk-replaced", sequence=chunk.sequence, observation_sequence=chunk.observation_sequence)

    def tick(self, clock):
        if self.state != "active":
            return self._decision()
        try:
            clock = self._time(clock)
            current = self._health(clock)
            chunk = self.chunk
            if chunk is None:
                self._require(clock.monotonic_time_us - self.acquired_mono <= self.limits.policy_wait_timeout_us,
                              "policy-timeout", hard=False)
                return self._decision("wait")
            self._fresh(chunk.capture_time_us, clock, self.limits.max_observation_age_us, "policy-input")
            if clock.wall_time_us < chunk.start_time_us:
                return self._decision("wait")
            index = (clock.wall_time_us - chunk.start_time_us) * chunk.frame_rate_hz // 1_000_000
            self._require(index < len(chunk.actions), "chunk-exhausted", hard=False)
            if index <= self.last_index:
                return self._decision("wait")
            due = chunk.due_at_us(index)
            if clock.wall_time_us - clock.uncertainty_us < due:
                return self._decision("wait")
            self._require(clock.wall_time_us - due + clock.uncertainty_us <= self.limits.max_action_lateness_us,
                          "late-action", hard=False)
            # A candidate cannot outlive the authority or source data that made
            # it valid, even if the next frame deadline is later.
            valid_until = min(chunk.due_at_us(index + 1), self.lease.expires_at_us,
                              self.last_heartbeat.sent_at_us + self.limits.heartbeat_timeout_us,
                              current.captured_at_us + self.limits.max_observation_age_us,
                              chunk.capture_time_us + self.limits.max_observation_age_us,
                              due + self.limits.max_action_lateness_us + 1)
            self._require(clock.wall_time_us + clock.uncertainty_us < valid_until,
                          "action-window-uncertain", hard=False)
            row = chunk.actions[index]
            period_s = 1 / chunk.frame_rate_hz
            elapsed_s = period_s if self.last_emit_mono is None else (clock.monotonic_time_us - self.last_emit_mono) / 1e6
            previous = current.positions if self.last_emitted is None else self.last_emitted
            for axis, measured, old, new in zip(self.embodiment.axes, current.positions, previous, row):
                self._require(abs(new - old) <= axis.max_velocity * elapsed_s + 1e-12, "dispatch-velocity-limit")
                self._require(abs(new - measured) <= axis.tracking_tolerance + axis.max_velocity * period_s + 1e-12,
                              "tracking-error")
            self.last_index, self.last_emitted, self.last_emit_mono = index, row, clock.monotonic_time_us
            self.reason = "validated-candidate"
            return self._decision("candidate", values=row, chunk_sequence=chunk.sequence, step_index=index,
                                  valid_until_us=valid_until)
        except GuardError:
            return self._decision()

    def recover(self, lease, observation, heartbeat, clock):
        """Grace can request a fresh, fully checked lease after a recoverable halt.

        The budget is mission-wide and never resets when a lease is renewed.
        Recovery only restores readiness; a fresh policy chunk is still required.
        """
        if self.state != "halted":
            raise GuardError("automatic-recovery-not-allowed")
        if self.recovery_attempts >= self.limits.max_automatic_recoveries:
            self._fail("automatic-recovery-exhausted")
        self.recovery_attempts += 1
        clock = self._time(clock)
        lease = self._parse(Lease, lease, "invalid-recovery-lease")
        self._require(lease.controller_kind == "grace", "recovery-controller-mismatch")
        self._lease_valid(lease, clock)
        obs = self._parse(Observation, observation, "invalid-recovery-observation")
        beat = self._parse(Heartbeat, heartbeat, "invalid-recovery-heartbeat")
        self._heartbeat_valid(beat, lease, clock)
        self.observe(obs, clock)
        self._install_lease(lease, clock)
        self.last_heartbeat = beat
        self.recoveries_completed += 1
        self._record("automatic-recovery", attempt=self.recovery_attempts)

    def human_takeover(self, lease, observation, heartbeat, clock):
        """An authenticated human grant can handle an escalated mission; no e-stop reset."""
        if self.state in ("emergency_stopped", "revoked", "finished"):
            raise GuardError("terminal-stop-latched")
        clock = self._time(clock)
        lease = self._parse(Lease, lease, "invalid-takeover-lease")
        self._require(lease.controller_kind == "human", "human-grant-required")
        self._lease_valid(lease, clock)
        beat = self._parse(Heartbeat, heartbeat, "invalid-takeover-heartbeat")
        self._heartbeat_valid(beat, lease, clock)
        self.observe(observation, clock)
        self._install_lease(lease, clock)
        self.last_heartbeat = beat
        self._record("human-takeover")

    def release(self, lease_id, epoch):
        """A delayed release from an older controller cannot stop the new holder."""
        if self.lease and (lease_id, epoch) == (self.lease.lease_id, self.lease.epoch):
            self.state, self.reason, self.chunk = "finished", "released", None
            self._record("released")

    def revoke(self):
        self.state, self.reason, self.chunk = "revoked", "authority-revoked", None
        self._record("revoked")

    def emergency_stop(self):
        self.state, self.reason, self.chunk = "emergency_stopped", "emergency-stop", None
        self._record("emergency-stop")

    def link_lost(self):
        self._halt("link-lost")
