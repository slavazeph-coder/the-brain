"""Small explicitly authored position traces, not recordings or learned policies."""
from __future__ import annotations

from dataclasses import asdict

from robotics.physical_intelligence.contracts import digest, json_bytes
from .contracts import ActionChunk, Axis, Binding, Clock, Embodiment, Heartbeat, Lease, Observation
from .guard import GuardLimits

EPOCH_US = 1_800_000_000_000_000
TASK = "Move the authored two-axis fixture through the listed positions."


def example_configuration():
    embodiment = Embodiment("joint_positions", 20, (
        Axis("shoulder", "rad", -1.0, 1.0, 1.0, .05),
        Axis("gripper", "normalized", 0.0, 1.0, 1.0, .05),
    ))
    binding = Binding("authored-tenant", "authored-arm", "1" * 64, embodiment.digest,
                      "brainsnn/authored-position-fixture", "2" * 64, "3" * 64,
                      "authored-recovery-task", digest(TASK.encode("utf-8")))
    return binding, embodiment, GuardLimits()


def clock(at_us, uncertainty_us=0):
    return Clock(EPOCH_US + at_us, at_us, uncertainty_us)


def lease(binding, epoch=1, at_us=0, controller="grace"):
    return Lease(binding.digest, f"authored-lease-{epoch}", epoch, controller,
                 EPOCH_US + at_us, EPOCH_US + at_us + 1_000_000)


def heartbeat(binding, current_lease, sequence=0, at_us=0):
    return Heartbeat(binding.digest, current_lease.lease_id, current_lease.epoch,
                     sequence, EPOCH_US + at_us, True, True, True)


def observation(binding, sequence=0, at_us=0, positions=(0.0, 0.0)):
    source = {"origin": "authored", "sequence": sequence, "at_us": at_us, "positions": list(positions)}
    return Observation(binding.digest, sequence, EPOCH_US + at_us, digest(json_bytes(source)), positions)


def chunk(binding, current_lease, obs, actions=((.01, .01), (.02, .02)), sequence=0, at_us=None):
    start = obs.captured_at_us if at_us is None else EPOCH_US + at_us
    return ActionChunk(binding.digest, current_lease.lease_id, current_lease.epoch,
                       sequence, obs.sequence, obs.source_sha256, obs.captured_at_us,
                       start, start, 20, actions)


def recovery_fixture():
    binding, embodiment, limits = example_configuration()
    first, second, third, fourth = [lease(binding, index + 1, at) for index, at in enumerate((0, 200_000, 350_000, 450_000))]
    o0 = observation(binding)
    o1 = observation(binding, 1, 50_000, (.01, .01))
    o2 = observation(binding, 2, 100_000, (.02, .02))
    o3 = observation(binding, 3, 200_000, (.03, .03))
    o4 = observation(binding, 4, 250_000, (.04, .04))
    o5 = observation(binding, 5, 350_000, (.05, .05))
    o6 = observation(binding, 6, 450_000, (.06, .06))

    def event(at, operation, payload=None, **expected):
        return {"at_us": at, "operation": operation, "payload": {} if payload is None else payload,
                **expected}

    def recovery(at, current, obs, **expected):
        return event(at, "recover", {"lease": current.to_dict(), "observation": obs.to_dict(),
                                     "heartbeat": heartbeat(binding, current, at_us=at).to_dict()}, **expected)

    return {
        "schema": "brainsnn.cloud-policy-replay-input.v1", "origin": "authored",
        "binding": binding.to_dict(), "embodiment": embodiment.to_dict(), "limits": asdict(limits),
        "wall_epoch_us": EPOCH_US,
        "events": [
            event(0, "acquire", first.to_dict()), event(0, "observe", o0.to_dict()),
            event(0, "heartbeat", heartbeat(binding, first).to_dict()),
            event(0, "chunk", chunk(binding, first, o0, ((.01, .01), (.02, .02), (.03, .03))).to_dict()),
            event(0, "tick", expected_kind="candidate"),
            event(50_000, "observe", o1.to_dict()), event(50_000, "tick", expected_kind="candidate"),
            event(100_000, "heartbeat", heartbeat(binding, first, 1, 100_000).to_dict()),
            event(100_000, "observe", o2.to_dict()), event(100_000, "tick", expected_kind="candidate"),
            event(150_000, "tick", expected_kind="stop", expected_state="halted"),
            recovery(200_000, second, o3),
            event(200_000, "chunk", chunk(binding, second, o3, ((.04, .04), (.05, .05))).to_dict()),
            event(200_000, "tick", expected_kind="candidate"),
            event(250_000, "observe", o4.to_dict()), event(250_000, "tick", expected_kind="candidate"),
            event(300_000, "tick", expected_kind="stop", expected_state="halted"),
            recovery(350_000, third, o5),
            event(350_000, "chunk", chunk(binding, third, o5, ((.06, .06),)).to_dict()),
            event(350_000, "tick", expected_kind="candidate"),
            event(400_000, "tick", expected_kind="stop", expected_state="halted"),
            recovery(450_000, fourth, o6, expected_error="automatic-recovery-exhausted", expected_state="human_required"),
            event(450_000, "tick", expected_kind="stop", expected_state="human_required"),
        ],
    }
