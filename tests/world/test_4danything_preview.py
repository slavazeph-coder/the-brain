import hashlib
import importlib.util
import json
from pathlib import Path
import struct

import numpy as np
import pytest

ROOT=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location("convert_4d",ROOT/"scripts/world-4danything/convert_preview.py")
mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)

def fixture(tmp):
    recon=tmp/"recon";(recon/"object").mkdir(parents=True)
    names=["0000.png","0001.png"]
    (recon/"meta.json").write_text(json.dumps({"num_frames":2,"frames":names}))
    (recon/"layout.json").write_text(json.dumps({"frames":names,"layout":[{},{}]}))
    tracks=np.array([[[0,0,0],[1,0,0],[2,0,0],[3,0,0]],
                     [[0,1,0],[1,1,0],[2,1,0],[3,1,0]]],dtype=np.float32)
    np.savez_compressed(recon/"tracks.npz",object=tracks,camera=tracks,canonical=tracks[0])
    names=["x","y","z","f_dc_0","f_dc_1","f_dc_2","opacity","scale_0","scale_1","scale_2","rot_0","rot_1","rot_2","rot_3"]
    header=("ply\nformat binary_little_endian 1.0\nelement vertex 4\n"+"".join("property float "+k+"\n" for k in names)+"end_header\n").encode()
    for i in range(2):
        (recon/"object"/f"{i:04d}.ply").write_bytes(header+b"".join(struct.pack("<14f",*xyz,0,0,0,1,-3,-3,-3,1,0,0,0) for xyz in tracks[i]))
    return tracks

def test_stable_correspondence_and_hashes(tmp_path):
    fixture(tmp_path)
    out=tmp_path/"preview"
    r=mod.convert(tmp_path,out,fps=12,max_points=2)
    assert r["retainedPointCount"]==2 and r["retainedCorrespondenceChecked"]
    assert not r["metricVerified"] and not r["inferenceExecuted"]
    for row in r["frames"]:
        assert hashlib.sha256((out/row["name"]).read_bytes()).hexdigest()==row["sha256"]
    np.testing.assert_array_equal(mod.positions(out/"frame_000001.ply",2),[[0,1,0],[2,1,0]])
    assert json.loads((out/"export_meta.json").read_bytes())["per_frame_counts"]==[2,2]

def test_reject_track_mismatch_and_no_partial_publish(tmp_path):
    t=fixture(tmp_path);t[1,0,0]=99
    np.savez_compressed(tmp_path/"recon/tracks.npz",object=t,camera=t,canonical=t[0])
    with pytest.raises(ValueError,match="track positions"):
        mod.convert(tmp_path,tmp_path/"bad",fps=12,max_points=2)
    assert not (tmp_path/"bad").exists()


def test_research_runner_requires_explicit_consent_and_bounded_extraction(tmp_path,monkeypatch):
    import sys
    monkeypatch.syspath_prepend(str(ROOT/"scripts/world-4danything"))
    import run_research_clip as runner
    with pytest.raises(ValueError,match="research"):
        runner.run(tmp_path/"source.mp4",tmp_path,tmp_path/"python",tmp_path/"job")
    with pytest.raises(ValueError,match="32 frames"):
        runner.frame_command(tmp_path/"source.mp4",tmp_path,8,33)
    cmd=runner.frame_command(tmp_path/"source.mp4",tmp_path,8,16)
    assert cmd[cmd.index("-frames:v")+1]=="16"
    assert cmd[cmd.index("-vf")+1].startswith("fps=8,scale=")
