"""Execute authored event traces through the real guard, with explicit outcomes."""
from __future__ import annotations

from dataclasses import asdict

from robotics.physical_intelligence.contracts import digest, fields, integer, json_bytes, require
from .contracts import Binding, Clock, Embodiment, MAX_TIME
from .guard import EdgeGuard, GuardError, GuardLimits


def replay(value):
    fields(value, {"schema", "origin", "binding", "embodiment", "limits", "wall_epoch_us", "events"})
    require(value["schema"] == "brainsnn.cloud-policy-replay-input.v1" and value["origin"] == "authored",
            "This replay accepts explicitly authored fixtures only")
    binding, embodiment = Binding.from_dict(value["binding"]), Embodiment.from_dict(value["embodiment"])
    fields(value["limits"], GuardLimits.__dataclass_fields__)
    guard = EdgeGuard(binding, embodiment, GuardLimits(**value["limits"]))
    epoch = integer(value["wall_epoch_us"], 0, MAX_TIME)
    events = value["events"]
    require(isinstance(events, list) and 1 <= len(events) <= 10_000, "Bounded nonempty trace required")
    trace, decisions, outcomes_match = [], [], True
    previous_time = -1
    for index, event in enumerate(events):
        fields(event, {"at_us", "operation", "payload"},
               {"uncertainty_us", "expected_error", "expected_kind", "expected_state"})
        at_us = integer(event["at_us"], 0, 3_600_000_000)
        require(at_us >= previous_time, "Replay times must be nondecreasing")
        previous_time = at_us
        current = Clock(epoch + at_us, at_us, event.get("uncertainty_us", 0))
        operation, payload = event["operation"], event["payload"]
        record = {"index": index, "at_us": at_us, "operation": operation}
        error, decision = None, None
        try:
            if operation in ("acquire", "observe", "heartbeat", "chunk"):
                method = "accept_chunk" if operation == "chunk" else operation
                getattr(guard, method)(payload, current)
            elif operation in ("recover", "human_takeover"):
                fields(payload, {"lease", "observation", "heartbeat"})
                getattr(guard, operation)(payload["lease"], payload["observation"], payload["heartbeat"], current)
            elif operation == "tick":
                fields(payload, set())
                decision = guard.tick(current)
                record["decision"] = asdict(decision)
                decisions.append(record["decision"])
            elif operation in ("revoke", "emergency_stop", "link_lost"):
                fields(payload, set())
                getattr(guard, operation)()
            elif operation == "release":
                fields(payload, {"lease_id", "epoch"})
                guard.release(payload["lease_id"], payload["epoch"])
            else:
                raise ValueError("Unsupported replay operation")
        except GuardError as exc:
            error = exc.code
            record["rejected"] = error
        matched = error == event.get("expected_error")
        if "expected_kind" in event:
            matched = matched and decision is not None and decision.kind == event["expected_kind"]
        if "expected_state" in event:
            matched = matched and guard.state == event["expected_state"]
        outcomes_match = outcomes_match and matched
        record["expectation_matched"] = matched
        record["state"] = guard.state
        trace.append(record)
    return {
        "schema": "brainsnn.cloud-policy-replay.v1", "origin": "authored-replay",
        "request_sha256": digest(json_bytes(value)), "binding_sha256": binding.digest,
        "runtime": {"engine": "brainsnn-cloud-policy-edge", "clock": "authored-explicit-microseconds",
                    "modelInferenceExecuted": False, "networkCalls": False, "physicalRobot": False,
                    "hardwareCommandsAllowed": False},
        "expected_outcomes_matched": outcomes_match, "final_state": guard.state, "final_reason": guard.reason,
        "automatic_recoveries": guard.recoveries_completed, "automatic_recovery_attempts": guard.recovery_attempts,
        "human_required": guard.state == "human_required",
        "candidate_count": sum(item["kind"] == "candidate" for item in decisions),
        "trace": trace, "guard_events": guard.events,
    }
