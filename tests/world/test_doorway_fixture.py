import numpy as np
import pytest

from robotics.world_worker import doorway_fixture as fixture


def test_camera_paths_cross_authored_opening_from_different_approaches():
    centers = {}
    for take, sign in [('forward',1),('reverse',-1)]:
        centers[take] = []
        for i in range(fixture.FRAMES):
            eye, axes = fixture.camera(take,i)
            assert axes @ axes.T == pytest.approx(np.eye(3))
            assert sign*axes[2,2] > .9
            centers[take].append(eye)
        path = np.array(centers[take])
        assert sign*path[0,2]<0 and sign*path[-1,2]>0
        assert np.all(np.diff(sign*path[:,2])>0)
        left,right = np.searchsorted(sign*path[:,2],[-.08,.08])
        assert max(np.abs(path[left-1:right+1,0])) < .56
    assert not np.allclose(centers['forward'],centers['reverse'][::-1])


def test_reference_geometry_and_pixel_worksheet_have_synthetic_provenance():
    capture = {'captureSha256':'1'*64,'sources':[{'sha256':'2'*64}],
               'frames':[{'sourceFrameIndex':i,'image':f'frame_{i:04d}.jpg',
                          'width':fixture.WIDTH,'height':fixture.HEIGHT} for i in range(fixture.FRAMES)]}
    for take in fixture.TAKES:
        pts = fixture.landmarks(take)
        truth = {'videoSha256':'2'*64,'observations': {
            name:[{'index':i,'xy':[100.,170.]} for i in range(18)] for name in pts}}
        marks = fixture.annotations(capture,take,truth)
        assert marks['referenceBasis']=='synthetic-fixture'
        assert [s['distanceMeters'] for s in marks['spans']] == pytest.approx([1.72,1.12,2.10,1.60])
        assert all(s['method']=='synthetic' for s in marks['spans'])
        assert all(len(l['observations'])==12 for l in marks['landmarks'])
        with pytest.raises(ValueError,match='original rendered video'):
            fixture.annotations(capture,take,{**truth,'videoSha256':'3'*64})
        truth['observations']['soffit'] = []
        with pytest.raises(ValueError,match='Insufficient visible projections'):
            fixture.annotations(capture,take,truth)


def test_seeded_surfaces_retain_detail_and_are_repeatable():
    surface = fixture.texture(12,80,120)
    assert np.array_equal(surface, fixture.texture(12,80,120))
    assert not np.array_equal(surface,fixture.texture(13,80,120))
    assert surface.min()<40 and surface.max()>220
