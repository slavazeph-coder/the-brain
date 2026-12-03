import hashlib
import importlib.util
import io
import json
from pathlib import Path
import struct
import zipfile

import numpy as np
import pytest

ROOT=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location("convert_4d",ROOT/"scripts/world-4danything/convert_preview.py")
mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)

def fixture(tmp):
    recon=tmp/"recon"
    for space in ("object","camera"):
        (recon/space).mkdir(parents=True)
    names=["0000.png","0001.png"]
    (recon/"meta.json").write_text(json.dumps({"num_frames":2,"frames":names}))
    (recon/"layout.json").write_text(json.dumps({"frames":names,"layout":[{},{}]}))
    tracks=np.array([[[0,0,0],[1,0,0],[2,0,0],[3,0,0]],
                     [[0,1,0],[1,1,0],[2,1,0],[3,1,0]]],dtype=np.float32)
    # Match the pinned SAM3D save_ply representation: activated XYZ, zero
    # normals, DC coefficients, logit opacity, log scales, biased wxyz rotation.
    # These are authored coordinates/attributes, not model inference output.
    camera=tracks*np.float32(2)+np.array([1,-3,4],dtype=np.float32)
    np.savez_compressed(recon/"tracks.npz",object=tracks,camera=camera,canonical=tracks[0])
    names=["x","y","z","nx","ny","nz","f_dc_0","f_dc_1","f_dc_2","opacity","scale_0","scale_1","scale_2","rot_0","rot_1","rot_2","rot_3"]
    header=("ply\nformat binary_little_endian 1.0\nelement vertex 4\n"+"".join("property float "+k+"\n" for k in names)+"end_header\n").encode()
    for space,positions in (("object",tracks),("camera",camera)):
        for i in range(2):
            (recon/space/f"{i:04d}.ply").write_bytes(header+b"".join(
                struct.pack("<17f",*xyz,0,0,0,.1+j,-.2,.3,float(np.log(.2/.8)),
                            *np.log([.02,.04,.06]),1,.1,-.2,.3)
                for j,xyz in enumerate(positions[i])))
    return tracks

def test_stable_correspondence_and_hashes(tmp_path):
    fixture(tmp_path)
    out=tmp_path/"preview"
    r=mod.convert(tmp_path,out,fps=12,max_points=2)
    assert r["retainedPointCount"]==2 and r["retainedCorrespondenceChecked"]
    assert not r["metricVerified"] and not r["inferenceExecuted"]
    assert r["retainedRowsSha256"]==hashlib.sha256(np.array([0,2],dtype="<u4").tobytes()).hexdigest()
    for row in r["frames"]:
        assert hashlib.sha256((out/row["name"]).read_bytes()).hexdigest()==row["sha256"]
    np.testing.assert_array_equal(mod.positions(out/"frame_000001.ply",2),[[0,1,0],[2,1,0]])
    assert json.loads((out/"export_meta.json").read_bytes())["per_frame_counts"]==[2,2]

def test_camera_space_and_all_retained_attributes_are_preserved(tmp_path):
    fixture(tmp_path)
    out=tmp_path/"preview"
    report=mod.convert(tmp_path,out,fps=30000/1001,space="camera",max_points=2)
    assert report["space"]=="camera"
    np.testing.assert_array_equal(mod.positions(out/"frame_000001.ply",2),[[1,-1,4],[5,-1,4]])
    with (tmp_path/"recon/camera/0001.ply").open("rb") as source:
        _,_,record,names=mod.preview.read_header(source,4)
        original=list(record.iter_unpack(source.read()))
    with (out/"frame_000001.ply").open("rb") as output:
        _,_,retained_record,retained_names=mod.preview.read_header(output,2)
        retained=list(retained_record.iter_unpack(output.read()))
    assert retained_names==names
    assert retained==[original[0],original[2]]
    assert "nx" in names and "rot_3" in names

def test_reject_track_mismatch_and_no_partial_publish(tmp_path):
    t=fixture(tmp_path);t[1,0,0]=99
    np.savez_compressed(tmp_path/"recon/tracks.npz",object=t,camera=t,canonical=t[0])
    with pytest.raises(ValueError,match="track positions"):
        mod.convert(tmp_path,tmp_path/"bad",fps=12,max_points=2)
    assert not (tmp_path/"bad").exists()

def test_large_coordinates_cannot_hide_correspondence_mismatch(tmp_path):
    fixture(tmp_path)
    with np.load(tmp_path/"recon/tracks.npz",allow_pickle=False) as archive:
        tracks=archive["object"].copy()
    tracks[0,0,0]=1_000_001
    np.savez_compressed(tmp_path/"recon/tracks.npz",object=tracks,camera=tracks,canonical=tracks[0])
    source=tmp_path/"recon/object/0000.ply"
    with source.open("r+b") as stream:
        mod.preview.read_header(stream,4)
        stream.write(struct.pack("<f",1_000_000))
    with pytest.raises(ValueError,match="track positions"):
        mod.convert(tmp_path,tmp_path/"bad",fps=12,max_points=2)
    assert not (tmp_path/"bad").exists()

@pytest.mark.parametrize("payload,match",[(b"[]","JSON object"),(b'{"num_frames":2,"num_frames":2}',"Duplicate"),
                                          (b'{"value":NaN}',"Nonfinite"),(b'{"value":1e999}',"Nonfinite")])
def test_malformed_metadata_is_rejected_without_publishing(tmp_path,payload,match):
    fixture(tmp_path)
    (tmp_path/"recon/meta.json").write_bytes(payload)
    with pytest.raises(ValueError,match=match):
        mod.convert(tmp_path,tmp_path/"bad",fps=12)
    assert not (tmp_path/"bad").exists()

@pytest.mark.parametrize("kind",["objects","extra-entry","too-many-frames","false-shape","nonfinite"])
def test_invalid_archives_are_bounded_and_rejected(tmp_path,kind,monkeypatch):
    tracks=fixture(tmp_path)
    path=tmp_path/"recon/tracks.npz"
    if kind=="objects":
        np.savez_compressed(path,object=tracks.astype(object),camera=tracks,canonical=tracks[0])
    elif kind=="too-many-frames":
        tracks=np.zeros((33,4,3),dtype=np.float32)
        np.savez_compressed(path,object=tracks,camera=tracks,canonical=tracks[0])
    elif kind=="extra-entry":
        with zipfile.ZipFile(path,"a") as archive:
            archive.writestr("extra.npy",b"unrequested bytes")
    elif kind=="false-shape":
        payload=io.BytesIO()
        np.lib.format.write_array_header_1_0(payload,{"descr":"<f4","fortran_order":False,"shape":(2,200_000,3)})
        with zipfile.ZipFile(path,"r") as archive:
            camera=archive.read("camera.npy");canonical=archive.read("canonical.npy")
        with zipfile.ZipFile(path,"w") as archive:
            archive.writestr("object.npy",payload.getvalue())
            archive.writestr("camera.npy",camera)
            archive.writestr("canonical.npy",canonical)
    else:
        tracks[1,2,0]=np.nan
        np.savez_compressed(path,object=tracks,camera=tracks,canonical=tracks[0])
    if kind!="nonfinite":
        def must_not_load(*args,**kwargs):
            raise AssertionError("Unsafe archive reached array allocation")
        monkeypatch.setattr(np.lib.format,"read_array",must_not_load)
    with pytest.raises(ValueError):
        mod.convert(tmp_path,tmp_path/"bad",fps=12)
    assert not (tmp_path/"bad").exists()

def test_changed_source_during_conversion_is_not_published(tmp_path,monkeypatch):
    fixture(tmp_path)
    original=mod.preview.make_frame
    def mutate(*args,**kwargs):
        result=original(*args,**kwargs)
        meta=tmp_path/"recon/meta.json"
        obj=json.loads(meta.read_text());obj["changed"]=True
        meta.write_text(json.dumps(obj))
        return result
    monkeypatch.setattr(mod.preview,"make_frame",mutate)
    with pytest.raises(ValueError,match="ledger changed"):
        mod.convert(tmp_path,tmp_path/"bad",fps=12)
    assert not (tmp_path/"bad").exists()

def test_changed_ply_between_hash_and_copy_is_not_published(tmp_path,monkeypatch):
    fixture(tmp_path)
    original=mod.preview.make_frame
    def mutate(source,*args,**kwargs):
        with source.open("r+b") as stream:
            _,_,record,names=mod.preview.read_header(stream,4)
            stream.seek(record.size+names.index("f_dc_0")*4,1)
            stream.write(struct.pack("<f",7))
        return original(source,*args,**kwargs)
    monkeypatch.setattr(mod.preview,"make_frame",mutate)
    with pytest.raises(ValueError,match="PLY changed"):
        mod.convert(tmp_path,tmp_path/"bad",fps=12,max_points=2)
    assert not (tmp_path/"bad").exists()

def test_existing_destination_and_file_symlinks_are_rejected(tmp_path):
    fixture(tmp_path)
    out=tmp_path/"existing";out.mkdir();(out/"keep").write_text("retained")
    with pytest.raises(ValueError,match="new output"):
        mod.convert(tmp_path,out,fps=12)
    assert (out/"keep").read_text()=="retained"
    source=tmp_path/"recon/tracks.npz";moved=source.with_suffix(".saved")
    source.rename(moved);source.symlink_to(moved)
    with pytest.raises(ValueError,match="regular input"):
        mod.convert(tmp_path,tmp_path/"bad",fps=12)
    assert not (tmp_path/"bad").exists()

def test_archive_and_sequence_byte_limits_prevent_publish(tmp_path,monkeypatch):
    fixture(tmp_path)
    monkeypatch.setattr(mod,"MAX_TRACK_BYTES",16)
    with pytest.raises(ValueError,match="oversized"):
        mod.convert(tmp_path,tmp_path/"bad",fps=12)
    assert not (tmp_path/"bad").exists()
    monkeypatch.setattr(mod,"MAX_TRACK_BYTES",256*mod.MIB)
    monkeypatch.setattr(mod,"MAX_SEQUENCE_BYTES",2*mod.MIB+16)
    with pytest.raises(ValueError,match="budget"):
        mod.convert(tmp_path,tmp_path/"bad",fps=12)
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
