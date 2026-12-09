import numpy as np
import pytest
cv2 = pytest.importorskip('cv2')
from robotics.world_worker.phone_vo import PhoneMapper

def authored_walk():
    rng=np.random.default_rng(19); K=np.array([[540.,0,320],[0,540,240],[0,0,1]])
    pts=np.column_stack((rng.uniform(-2.5,2.5,290),rng.uniform(-1.8,1.8,290),rng.uniform(4.0,8.5,290)))
    patches=[cv2.resize(rng.integers(0,2,(9,9),dtype=np.uint8)*220+20,(27,27),interpolation=cv2.INTER_NEAREST) for p in pts]
    images=[]
    for i in range(10):
        camera=np.array([i*.14,.03*np.sin(i*.4),0.]); uv=(pts-camera)@K.T; uv=uv[:,:2]/uv[:,2:]
        image=np.full((480,640),28,np.uint8)
        for j in np.argsort(-pts[:,2]):
            x,y=np.rint(uv[j]).astype(int)
            if 14<=x<626 and 14<=y<466:image[y-13:y+14,x-13:x+14]=patches[j]
        images.append(cv2.cvtColor(image,cv2.COLOR_GRAY2BGR))
    return K,images

def test_real_feature_matching_and_incremental_mapping(tmp_path):
    K,images=authored_walk();m=PhoneMapper(K)
    records=[m.ingest(image,i*.1) for i,image in enumerate(images)]
    registered=[r for r in records if r['status']=='registered']
    assert len(registered)>=7
    assert len(m.points)>500
    assert registered[-1]['centerYUp'][0]>4
    before=len(m.points)
    assert m.ingest(np.zeros_like(images[0]),1.)['status']=='insufficient-features'
    assert len(m.points)==before
    receipt=m.write(tmp_path/'out')
    assert receipt['metricVerified'] is False
    assert receipt['poseGraphOptimized'] is False
    assert (tmp_path/'out/phone-relative.ply').read_text().startswith('ply\nformat ascii 1.0')

def test_flat_frames_and_nonmonotonic_time():
    m=PhoneMapper([[540,0,320],[0,540,240],[0,0,1]])
    frame=np.zeros((480,640,3),np.uint8)
    assert m.ingest(frame,0)['status']=='insufficient-features'
    assert m.ingest(frame,.1)['status']=='insufficient-features'
    assert not m.initialized
    with pytest.raises(ValueError):m.ingest(frame,.1)
