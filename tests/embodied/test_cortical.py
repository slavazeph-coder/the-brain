from contextlib import contextmanager
from types import SimpleNamespace
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import pytest

from robotics.embodied.cortical import CorticalController, normalize_cortical_config


def settings():
    return {"schema": "brainsnn-cortical-config/v1", "inputChannels": [8, 9],
            "increaseChannels": [32, 33], "decreaseChannels": [48, 49],
            "pulseWidthUs": 160, "currentUa": .1, "calibrationReference": "test-reviewed-config"}


def observation(t):
    return {"tS": t, "normalForceN": [.1, .1], "shearForceN": [0, 0], "slipMps": [0, 0],
            "jointPositionRad": [0, 0], "taxelPositionsM": [[-.02, 0, .1], [.02, 0, .1]],
            "objectPositionM": [0, 0, .1], "objectVelocityMps": [0, 0, 0],
            "objectVisible": False, "contactCount": 2}


class FakeCL:
    """Contract-only test double; never used as an execution fallback."""
    def __init__(self, simulator=True, channels=64):
        self.simulator, self.channels = simulator, channels
        self.opened = self.closed = self.stopped = self.interrupted = False
        self.stims, self.stream_rows = [], []
        self.record_options = None
        self.tick_skip = False
        self.reads = []
    def is_simulator(self): return self.simulator
    def get_system_attributes(self): return {"system_id": "test-system", "chip_id": "test-chip"}
    @contextmanager
    def open(self):
        self.opened = True
        try: yield self
        finally: self.closed = True
    @staticmethod
    def ChannelSet(*channels): return channels
    @staticmethod
    def StimDesign(*params): return params
    def get_channel_count(self): return self.channels
    def get_frames_per_second(self): return 25000
    def create_data_stream(self, name, attributes):
        return SimpleNamespace(append=lambda stamp, data: self.stream_rows.append((stamp, data)))
    def record(self, **kwargs):
        self.record_options = kwargs
        return SimpleNamespace(file={"path": "fake-recording.h5"}, stop=lambda: setattr(self, "stopped", True))
    def loop(self, *, ticks_per_second, stop_after_ticks, ignore_jitter):
        assert ignore_jitter is False and ticks_per_second == 50
        parent = self
        class Loop:
            def __iter__(self):
                for i in range(stop_after_ticks):
                    start = 1000 + i * 500 + (1 if parent.tick_skip and i else 0)
                    spikes = [] if not i else [
                        SimpleNamespace(channel=32, timestamp=start - 100),
                        SimpleNamespace(channel=33, timestamp=start - 90),
                        SimpleNamespace(channel=48, timestamp=start - 80),
                        SimpleNamespace(channel=32, timestamp=start + 100), # Future: must be ignored.
                        SimpleNamespace(channel=4, timestamp=start - 100), # Not a readout channel.
                    ]
                    yield SimpleNamespace(iteration_timestamp=start,
                        analysis=SimpleNamespace(spikes=spikes, stims=[]))
            def stop(self): pass
        return Loop()
    def stim(self, channels, design, lead_time_us): self.stims.append((channels, design, lead_time_us))
    def interrupt(self, channels): self.interrupted = True
    def read(self, frame_count, from_timestamp, *, analysis):
        self.reads.append((frame_count, from_timestamp, analysis))


def test_backend_mismatch_rejected_before_taking_device_control(tmp_path):
    cl = FakeCL(simulator=False)
    with pytest.raises(RuntimeError, match="backend"):
        with CorticalController({}, settings(), tmp_path, cl_module=cl): pass
    assert not cl.opened
    with pytest.raises(ValueError, match="explicit"):
        CorticalController({}, settings(), tmp_path, mode="hardware", cl_module=cl)


def test_sdk_records_neural_events_and_decodes_only_the_causal_readout_window(tmp_path):
    cl = FakeCL()
    with CorticalController({}, settings(), tmp_path, cl_module=cl) as controller:
        for i in range(10):
            result = controller.step(observation(i * .02), .02)
            assert result["neural"]["counts"] == {"increase": 2, "decrease": 1}
            assert len(result["neural"]["spikes"]) == 3
            assert i * 20 <= result["neural"]["spikes"][0]["tMs"] < (i + 1) * 20
            assert 0 <= result["gripN"] <= 8
        assert controller.metadata()["biological"] is False
        assert controller.metadata()["mode"] == "sdk"
    assert cl.opened and cl.closed and cl.stopped and cl.interrupted
    assert cl.record_options["include_raw_samples"] is True
    assert cl.stims and all(x[2] == 100 for x in cl.stims)
    assert len(cl.stream_rows) == 10
    assert cl.reads == [(1, 6000, False)]


def test_hardware_mode_has_actual_backend_identity_without_claiming_qualification(tmp_path):
    cl = FakeCL(simulator=False)
    with CorticalController({}, settings(), tmp_path, mode="hardware", allow_hardware=True, cl_module=cl) as controller:
        assert controller.metadata()["kind"] == "cl1"
        assert controller.metadata()["biological"] is True
        assert controller.metadata()["hardwareTimingQualified"] is False
        assert controller.metadata()["system"]["chip_id"] == "test-chip"
    # This verifies branch behavior with a test double, not physical hardware.


def test_skipped_neural_tick_is_an_execution_failure(tmp_path):
    cl = FakeCL(); cl.tick_skip = True
    with CorticalController({}, settings(), tmp_path, cl_module=cl) as controller:
        with pytest.raises(RuntimeError, match="sample clock"):
            controller.step(observation(0), .02)
    assert cl.closed and cl.stopped


@pytest.mark.parametrize("field,value", [
    ("inputChannels", [8, 8]), ("increaseChannels", [9]), ("currentUa", float("nan")),
    ("pulseWidthUs", 21), ("calibrationReference", ""),
])
def test_invalid_stimulation_configuration_rejected(field, value):
    config = settings(); config[field] = value
    with pytest.raises(ValueError): normalize_cortical_config(config)


def test_channel_bounds_are_checked_on_the_opened_backend(tmp_path):
    cl = FakeCL(channels=16)
    with pytest.raises(ValueError, match="channel"):
        with CorticalController({}, settings(), tmp_path, cl_module=cl): pass
    assert cl.closed and not cl.stims


def test_session_reuse_requires_a_fresh_controller(tmp_path):
    cl = FakeCL()
    controller = CorticalController({}, settings(), tmp_path, cl_module=cl)
    with controller:
        controller.step(observation(0), .02)
    with pytest.raises(RuntimeError, match="fresh"):
        with controller: pass


@pytest.mark.skipif((importlib.util.find_spec("cl") is None or importlib.util.find_spec("mujoco") is None) and os.environ.get("BRAINSNN_REQUIRE_CL_SDK") != "1",
                    reason="optional installed CL SDK and MuJoCo runtime")
def test_installed_sdk_stimulation_recording_and_native_episode(tmp_path):
    # Explicit SDK mode checks cl.is_simulator() before opening any connection.
    # This subprocess is an actual package/API integration check, not a fake
    # neuron source presented as biological or task-learning evidence.
    root = Path(__file__).resolve().parents[2]
    assert importlib.util.find_spec("cl") is not None and importlib.util.find_spec("mujoco") is not None, "BRAINSNN_REQUIRE_CL_SDK requires the installed CL SDK and MuJoCo"
    config, stim, output = (tmp_path / name for name in ("task.json", "stim.json", "episode.json"))
    config.write_text(json.dumps({"durationS": 2., "disturbanceAtS": 1., "massKg": .3,
                                  "frictionBefore": .15, "frictionAfter": .05}))
    stim.write_text(json.dumps(settings()))
    env = dict(os.environ, CL_SDK_RANDOM_SEED="7", CL_SDK_ACCELERATED_TIME="1")
    for key in ("CL_SDK_REPLAY_PATH", "CL_SDK_DATA_SOURCE", "CL_SDK_DATA_SOURCE_CONFIG", "CL_SDK_DATA_SOURCE_METADATA"):
        env.pop(key, None)
    result = subprocess.run([sys.executable, "-m", "robotics.embodied", "--controller", "cl-sdk",
        "--config", str(config), "--cl-config", str(stim), "--recording-dir", str(tmp_path),
        "--output", str(output)], cwd=root, env=env, capture_output=True, text=True, timeout=30)
    assert result.returncode == 0, result.stdout + result.stderr
    episode = json.loads(output.read_text())
    assert episode["status"] == "completed" and len(episode["frames"]) == 101
    assert not episode["evidence"]["biological"]
    assert not episode["controller"]["hardwareTimingQualified"]
    assert episode["controller"]["apiVersion"]
    requested = sum(len(f["neural"].get("requestedStimChannels", [])) for f in episode["frames"])
    delivered = sum(len(f["neural"].get("deliveredStims", [])) for f in episode["frames"])
    assert requested > 0 and delivered > 0
    recording = Path(episode["controller"]["recording"]["path"])
    assert recording.is_file() and recording.stat().st_size > 1000
    import tables
    with tables.open_file(recording) as h5:
        assert h5.get_node("/samples").nrows > 0
        assert h5.get_node("/spikes").nrows > 0
        assert h5.get_node("/stims").nrows >= delivered
        assert h5.get_node("/data_stream/brainsnn-embodied/index").nrows == episode["metrics"]["controlUpdates"]
