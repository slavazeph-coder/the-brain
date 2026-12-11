"""Persistent causal controllers with a shared, explicitly modeled sensory input.

The LIF circuit is a small task controller, not the separate Brunel network
exploration UI and not a biological model. Parameters stay fixed across trials;
only membrane state, target-force adaptation, and decoder state evolve.
"""
from __future__ import annotations

import math
from .contracts import ABLATIONS, number, validate_observation

ENCODER_VERSION = "force-slip-proprio/v1"
CONTROLLER_VERSION = "grip-feedback-lif/v1"
POPULATION = 8
INTEGRATION_S = 0.001


def clip(x, low, high):
    return min(high, max(low, x))


def controller_metadata(kind, ablation="none"):
    if kind not in ("feedback", "snn", "cl-sdk") or ablation not in ABLATIONS:
        raise ValueError("Unsupported controller or ablation")
    return {
        "kind": kind, "ablation": ablation, "version": CONTROLLER_VERSION,
        "encoder": ENCODER_VERSION,
        "decoder": "bounded-force-integrator/v1" if kind == "snn" else "bounded-feedback/v1",
        "learning": "none; fixed coefficients with persistent control state",
        "biological": False,
        "sensoryAccess": ["normal-force", "contact-slip", "hinge-position", "visible-object-velocity"],
        "hiddenTaskParametersUsed": [],
    }


def sensory_features(observation, ablation="none"):
    validate_observation(observation)
    if ablation not in ABLATIONS:
        raise ValueError("Unsupported ablation")
    touch = ablation != "no-touch"
    proprio = ablation != "no-proprioception"
    vision = observation["objectVisible"] and ablation != "no-vision"
    normal = sum(observation["normalForceN"]) / 2 if touch else 0.0
    tactile_slip = max(abs(x) for x in observation["slipMps"]) if touch else 0.0
    visual_slip = max(0.0, -observation["objectVelocityMps"][2]) if vision else 0.0
    bend = max(abs(x) for x in observation["jointPositionRad"]) if proprio else 0.0
    return {"normalN": normal, "slipMps": max(tactile_slip, visual_slip),
            "bendRad": bend, "forceAvailable": touch,
            "proprioceptionAvailable": proprio, "visionAvailable": vision}


class GripController:
    def __init__(self, kind, config=None, ablation="none"):
        self.kind, self.ablation = kind, ablation
        self._metadata = controller_metadata(kind, ablation)
        if kind == "cl-sdk":
            raise ValueError("Use the explicit CorticalController adapter for cl-sdk")
        config = config or {}
        # Only the actuator limit enters the controller. Mass, friction, seed,
        # disturbance timing, object truth and task-judge thresholds do not.
        self.max_grip = number(config.get("maxGripN", 8.0), 0.1, 12, "maxGripN")
        self.reset()

    def reset(self):
        self.grip = min(1.0, self.max_grip)
        self.target = min(1.0, self.max_grip)
        self.integral = 0.0
        self.contact_seen = False
        self.last_time = None
        self.voltage = [0.0] * (2 * POPULATION)
        self.refractory = [0] * (2 * POPULATION)

    def metadata(self):
        return {**self._metadata, "maxGripN": self.max_grip,
                "neurons": 2 * POPULATION if self.kind == "snn" else 0,
                "neuralDtS": INTEGRATION_S if self.kind == "snn" else None}

    def step(self, observation, dt_s):
        dt = number(dt_s, .005, .05, "control interval")
        steps = round(dt / INTEGRATION_S)
        if not math.isclose(steps * INTEGRATION_S, dt, abs_tol=1e-9):
            raise ValueError("Control interval must contain whole 1 ms neural steps")
        features = sensory_features(observation, self.ablation)
        t = observation["tS"]
        if self.last_time is not None and not math.isclose(t, self.last_time + dt, abs_tol=1e-7):
            raise ValueError("Controller observation clock is not contiguous")
        self.last_time = t
        slip = features["slipMps"]
        # Contact creep below 4 mm/s does not raise the target. The same
        # adaptation law is used in both controllers and every matched trial.
        if slip > .004:
            self.target += min(6.0, (slip - .004) * 80.0) * dt
        else:
            self.target -= .025 * dt
        self.target = clip(self.target, min(1.0, self.max_grip), self.max_grip)
        error = self.target - (features["normalN"] if features["forceAvailable"] else self.grip)
        self.contact_seen = self.contact_seen or (features["forceAvailable"] and features["normalN"] >= .01)
        # This body-relative limit is based only on sensed joint angle. The
        # independent actuator bound below remains in force in all ablations.
        strain_relief = max(0.0, features["bendRad"] - .25) * 30.0
        spikes = []
        increase = decrease = 0
        if self.kind == "feedback":
            self.integral = clip(self.integral + error * dt, -1.0, 1.0)
            delta = (8.0 * error + 3.0 * self.integral - strain_relief) * dt
        else:
            currents = (.8 + 2.8 * max(error, 0.0), .8 + 2.8 * max(-error, 0.0))
            decay = math.exp(-INTEGRATION_S / .020)
            for step in range(steps):
                for neuron in range(2 * POPULATION):
                    if self.refractory[neuron] > 0:
                        self.refractory[neuron] -= 1
                        self.voltage[neuron] = 0.0
                        continue
                    group, member = divmod(neuron, POPULATION)
                    current = clip(currents[group], 0.0, 12.0)
                    self.voltage[neuron] = self.voltage[neuron] * decay + current * (1 - decay)
                    threshold = .9 + .2 * member / (POPULATION - 1)
                    if self.voltage[neuron] >= threshold:
                        self.voltage[neuron] = 0.0
                        self.refractory[neuron] = 2
                        polarity = "increase" if group == 0 else "decrease"
                        increase += int(group == 0)
                        decrease += int(group == 1)
                        spikes.append({"channel": neuron, "tMs": (t + (step + 1) * INTEGRATION_S) * 1000,
                                       "polarity": polarity})
            delta = .06 * (increase - decrease) / POPULATION - strain_relief * dt
        self.grip = clip(self.grip + clip(delta, -20 * dt, 20 * dt), 0.0, self.max_grip)
        # Seek first contact gently; after contact has been observed, a brief
        # loss of contact must not reset the grasp to its approach effort.
        if features["forceAvailable"] and not self.contact_seen:
            self.grip = min(self.grip, .15)
            self.integral = 0.0
        return {"gripN": self.grip, "neural": {
            "kind": self.kind, "observedAtS": t, "features": features,
            "targetForceN": self.target, "spikes": spikes,
            "counts": {"increase": increase, "decrease": decrease},
        }}


def create_controller(kind, config=None, ablation="none"):
    return GripController(kind, config, ablation)
