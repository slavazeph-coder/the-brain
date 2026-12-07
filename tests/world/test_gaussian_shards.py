import numpy as np
import pytest
from robotics.world_worker.gaussian_shards import pack,extract,header,ply_header,REQUIRED

def fixture(path,n=1500):
    props=["x","y","z"]+sorted(REQUIRED-{"x","y","z"})+["f_rest_0","f_rest_1"]
    rng=np.random.default_rng(19);rows=rng.normal(size=(n,len(props))).astype("<f4")
    rows[:,0]*=2;rows[:,1]=np.arange(n)%7
    path.write_bytes(ply_header(n,props)+rows.tobytes())
    return rows,props

def records(path):
    with path.open("rb") as f:
        n,p,_=header(f);return np.frombuffer(f.read(),dtype="<f4").reshape(n,len(p)),p

def test_lossless_attributes_and_cutaway(tmp_path):
    source=tmp_path/"source.ply";rows,props=fixture(source)
    m=pack(source,tmp_path/"pack",2.)
    assert m["count"]==len(rows) and len(m["tiles"])>1
    assert m["losslessAttributes"] and not m["sourceOrderPreserved"]
    assert sum(t["count"] for t in m["tiles"])==len(rows)
    out=tmp_path/"all.ply";r=extract(tmp_path/"pack",out)
    decoded,p=records(out);assert p==props
    assert sorted(map(bytes,decoded))==sorted(map(bytes,rows))
    assert r["points"]==len(rows)
    cut=tmp_path/"cut.ply";extract(tmp_path/"pack",cut,max_y=2.)
    decoded,_=records(cut)
    assert sorted(map(bytes,decoded))==sorted(map(bytes,rows[rows[:,1]<=2]))
    assert len(decoded)<len(rows)
    with pytest.raises(ValueError,match="budget"):extract(tmp_path/"pack",tmp_path/"too-big.ply",max_points=5)
    assert not (tmp_path/"too-big.ply").exists()

def test_tampered_shard_and_invalid_source_fail_closed(tmp_path):
    source=tmp_path/"source.ply";fixture(source)
    m=pack(source,tmp_path/"pack",2.)
    tile=tmp_path/"pack"/m["tiles"][0]["name"];tile.write_bytes(tile.read_bytes()+b"x")
    with pytest.raises(ValueError,match="digest"):extract(tmp_path/"pack",tmp_path/"bad.ply")
    assert not (tmp_path/"bad.ply").exists()
    source.write_bytes(source.read_bytes()[:-1])
    with pytest.raises(ValueError,match="byte count"):pack(source,tmp_path/"bad-pack",2.)
    assert not (tmp_path/"bad-pack").exists()
