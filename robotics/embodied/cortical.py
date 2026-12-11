"""Explicit Cortical Labs I/O adapter, with no import-time device access.

Primary API: https://docs.corticallabs.com/cl . This module implements transport,
an authored encoder and a fixed spike-count decoder. It does not claim a natural
neural code, biological learning, or qualified hardware timing. The SDK's random
and replay streams are controls; custom model sources remain digital evidence.
"""
from __future__ import annotations

import importlib
import importlib.metadata
import os
from pathlib import Path
import re
from .contracts import integer, number
from .controllers import clip, controller_metadata, sensory_features


def normalize_cortical_config(value):
    required = {"schema", "inputChannels", "increaseChannels", "decreaseChannels",
                "pulseWidthUs", "currentUa", "calibrationReference"}
    if not isinstance(value, dict) or set(value) != required or value.get("schema") != "brainsnn-cortical-config/v1":
        raise ValueError("Explicit brainsnn-cortical-config/v1 is required")
    result = dict(value)
    all_channels = []
    for key in ("inputChannels", "increaseChannels", "decreaseChannels"):
        channels = value[key]
        if not isinstance(channels, list) or not 1 <= len(channels) <= 16:
            raise ValueError("Each channel group needs 1–16 channels")
        if key == "inputChannels" and len(channels) != 2:
            raise ValueError("Two input channels encode increase/decrease drive")
        result[key] = [integer(x, 0, 1023, key) for x in channels]
        all_channels.extend(channels)
    if len(set(all_channels)) != len(all_channels):
        raise ValueError("Input and readout channel groups must be disjoint")
    result["pulseWidthUs"] = integer(value["pulseWidthUs"], 20, 1000, "pulseWidthUs")
    if result["pulseWidthUs"] % 20:
        raise ValueError("Pulse width must use whole 20 microsecond frames")
    result["currentUa"] = number(value["currentUa"], .01, 10, "currentUa")
    if not isinstance(value["calibrationReference"], str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}", value["calibrationReference"]):
        raise ValueError("A stimulation configuration reference is required")
    return result


class CorticalController:
    """Device-clocked, recorded CL session.

    The default is SDK-only. ``mode='hardware'`` plus ``allow_hardware=True``
    explicitly selects a provisioned device. A backend mismatch is rejected
    before ``cl.open`` can take device control. Device loop deadlines propagate.
    Caller supplies reviewed stimulation parameters; no hardware settings are
    silently inferred from a robot task or from a digital spike threshold.
    """

    def __init__(self, task, settings, recording_dir, *, mode="sdk", allow_hardware=False,
                 ablation="none", cl_module=None):
        if mode not in ("sdk", "hardware"):
            raise ValueError("Select sdk or hardware explicitly")
        if mode == "hardware" and allow_hardware is not True:
            raise ValueError("Hardware mode requires explicit allow_hardware=True")
        self.settings = normalize_cortical_config(settings)
        self.max_grip = number(task.get("maxGripN", 8), .1, 12, "maxGripN")
        self.dt = number(task.get("controlDtS", .02), .005, .05, "controlDtS")
        self.duration = number(task.get("durationS", 4), .5, 10, "durationS")
        self.ablation = ablation
        controller_metadata("cl-sdk", ablation)
        self.recording_dir = Path(recording_dir).resolve()
        if not self.recording_dir.is_dir():
            raise ValueError("Recording directory must already exist")
        self.mode, self._provided_module = mode, cl_module
        self._context = self.neurons = self.recording = self.loop = None
        self._closed = True
        self._entered = False
        self._used = False
        self._channels_validated = False
        self.grip = min(1., self.max_grip)
        self.target = min(1., self.max_grip)
        self._rates = [0., 0.]
        self._steps = 0
        self._system = {}
        self.api_version = None

    def __enter__(self):
        if not self._closed:
            raise RuntimeError("CL session is already open")
        if self._used:
            raise RuntimeError("Create a fresh CorticalController for each session")
        self.cl = self._provided_module or importlib.import_module("cl")
        if self._provided_module is None:
            try:
                self.api_version = importlib.metadata.version("cl-sdk") if self.mode == "sdk" else getattr(self.cl, "__version__", None)
            except importlib.metadata.PackageNotFoundError:
                self.api_version = None
        simulated = self.cl.is_simulator()
        if not isinstance(simulated, bool) or simulated != (self.mode == "sdk"):
            raise RuntimeError("Cortical backend does not match the explicitly selected mode")
        self._context = self.cl.open()
        try:
            self.neurons = self._context.__enter__()
            self._entered = True
            self._used = True
            self._closed = False
            channel_count = self.neurons.get_channel_count()
            fps = self.neurons.get_frames_per_second()
            integer(channel_count, 1, 1024, "channel count")
            self.fps = integer(fps, 1, 1000000, "sample rate")
            if any(c >= channel_count for k in ("inputChannels", "increaseChannels", "decreaseChannels") for c in self.settings[k]):
                raise ValueError("Configured channel does not exist on the selected backend")
            self._channels_validated = True
            frames_per_tick = self.fps * self.dt
            if abs(frames_per_tick - round(frames_per_tick)) > 1e-8:
                raise ValueError("Control interval does not align with the neural sample clock")
            self.frames_per_tick = round(frames_per_tick)
            self._system = {k: str(v) for k, v in self.cl.get_system_attributes().items()
                            if k in ("system_id", "chip_id", "cell_batch_id", "project_id")}
            self.stream = self.neurons.create_data_stream("brainsnn-embodied", attributes={
                "schema": "brainsnn-cortical-stream/v1", "mode": self.mode,
                "encoder": "bounded-drive-rate/v1", "decoder": "spike-count-force/v1",
                "settings": self.settings,
            })
            self.recording = self.neurons.record(file_location=str(self.recording_dir),
                file_suffix="brainsnn-embodied", include_spikes=True, include_stims=True,
                include_raw_samples=True, include_data_streams=True,
                attributes={"mode": self.mode, "biological": self.mode == "hardware", "settings": self.settings})
            self.loop = self.neurons.loop(ticks_per_second=1 / self.dt,
                stop_after_ticks=round(self.duration / self.dt) + 1, ignore_jitter=False)
            self._iterator = iter(self.loop)
            self._tick = next(self._iterator)
            self.start_timestamp = int(self._tick.iteration_timestamp)
            self._pulse = self.cl.StimDesign(self.settings["pulseWidthUs"], -self.settings["currentUa"],
                                             self.settings["pulseWidthUs"], self.settings["currentUa"])
            return self
        except BaseException:
            self.close()
            raise

    def metadata(self):
        result = controller_metadata("cl-sdk", self.ablation)
        result.update({"kind": "cl-sdk" if self.mode == "sdk" else "cl1",
                       "decoder": "spike-count-force/v1", "encoder": "bounded-drive-rate/v1",
                       "biological": self.mode == "hardware", "mode": self.mode,
                       "sdkSource": "SDK data source; no biological learning claim" if self.mode == "sdk" else None,
                       "system": self._system, "settings": self.settings,
                       "maxGripN": self.max_grip, "recording": dict(self.recording.file) if self.recording else None,
                       "apiVersion": self.api_version,
                       "declaredSdkRandomSeed": os.environ.get("CL_SDK_RANDOM_SEED") if self.mode == "sdk" else None,
                       "hardwareTimingQualified": False})
        return result

    def step(self, observation, dt_s):
        if self._closed:
            raise RuntimeError("CL session is not open")
        dt = number(dt_s, .005, .05, "control interval")
        if abs(dt - self.dt) > 1e-9 or abs(observation["tS"] - self._steps * dt) > 1e-7:
            raise ValueError("Cortical and simulation clocks diverged")
        if self._steps >= round(self.duration / self.dt):
            raise ValueError("Cortical episode limit reached")
        features = sensory_features(observation, self.ablation)
        self.target = clip(self.target + (min(6., (features["slipMps"] - .004) * 80) if features["slipMps"] > .004 else -.025) * dt,
                           min(1., self.max_grip), self.max_grip)
        error = self.target - features["normalN"] if features["forceAvailable"] else 0.
        # At most one finite pulse per channel per control interval. Encoder
        # demand determines pulse frequency through a retained phase accumulator.
        requested = []
        for group, drive in enumerate((max(0., error), max(0., -error))):
            self._rates[group] += min(40., 1 / dt, 10. * drive) * dt
            if self._rates[group] >= 1:
                self._rates[group] -= 1
                channel = self.settings["inputChannels"][group]
                self.neurons.stim(self.cl.ChannelSet(channel), self._pulse, lead_time_us=100)
                requested.append(channel)
        start = int(self._tick.iteration_timestamp)
        tick = next(self._iterator)  # Device-detected deadline errors propagate.
        stop = int(tick.iteration_timestamp)
        if stop - start != self.frames_per_tick:
            raise RuntimeError("Neural sample clock skipped or repeated a control interval")
        spikes, raw = [], []
        increase = decrease = 0
        for spike in tick.analysis.spikes:
            channel, timestamp = int(spike.channel), int(spike.timestamp)
            if not start <= timestamp < stop:
                continue
            if channel in self.settings["increaseChannels"]:
                increase += 1
            elif channel in self.settings["decreaseChannels"]:
                decrease += 1
            else:
                continue
            relative_ms = (timestamp - self.start_timestamp) / self.fps * 1000
            spikes.append({"channel": channel, "tMs": relative_ms, "polarity": "recorded"})
            raw.append({"channel": channel, "timestamp": str(timestamp)})
            if len(spikes) > 2048:
                raise RuntimeError("Neural event count exceeds the recorded control-window bound")
        # Normalize by each selected readout group's size; a larger group does
        # not receive a larger motor weight merely by having more electrodes.
        delta = .02 * (increase / len(self.settings["increaseChannels"]) - decrease / len(self.settings["decreaseChannels"]))
        self.grip = clip(self.grip + clip(delta, -20 * dt, 20 * dt), 0., self.max_grip)
        delivered = [{"channel": int(s.channel), "timestamp": str(s.timestamp)} for s in tick.analysis.stims]
        neural = {"kind": "cl-sdk" if self.mode == "sdk" else "cl1", "observedAtS": observation["tS"],
                  "features": features, "targetForceN": self.target, "spikes": spikes,
                  "counts": {"increase": increase, "decrease": decrease},
                  "deviceInterval": {"start": str(start), "stop": str(stop), "sampleRateHz": self.fps},
                  "requestedStimChannels": requested, "deliveredStims": delivered}
        self.stream.append(stop, {"observation": observation, "neural": neural, "action": {"gripN": self.grip}, "rawSpikes": raw})
        self._tick = tick
        self._steps += 1
        return {"gripN": self.grip, "neural": neural}

    def close(self):
        error = None
        if self.neurons is not None and self._channels_validated:
            try:
                self.neurons.interrupt(self.cl.ChannelSet(*self.settings["inputChannels"]))
            except Exception as caught:
                error = caught
        if self.loop is not None:
            try:
                self.loop.stop()
                close_iterator = getattr(self._iterator, "close", None)
                if close_iterator is not None:
                    close_iterator()
            except Exception as caught:
                error = error or caught
        if self.neurons is not None and self.recording is not None and self._steps:
            try:
                # SDK recordings use a half-open [start, stop) interval. The
                # final application row is timestamped at the last tick stop;
                # advance one sample so it is retained rather than truncated.
                # This read adds no policy update or stimulation request.
                self.neurons.read(1, int(self._tick.iteration_timestamp), analysis=False)
            except Exception as caught:
                error = error or caught
        if self.recording is not None:
            try:
                self.recording.stop()
            except Exception as caught:
                error = error or caught
        if self._context is not None and self._entered:
            try:
                self._context.__exit__(None, None, None)
            except Exception as caught:
                error = error or caught
        self._context = self.neurons = self.loop = None
        self._entered = False
        self._closed = True
        if error is not None:
            raise RuntimeError("Cortical session did not close cleanly") from error

    def __exit__(self, exc_type, exc, traceback):
        self.close()
        return False
