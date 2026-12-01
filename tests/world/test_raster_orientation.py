"""Image-level phone orientation checks using asymmetric rasters with known corners."""
import shutil

import pytest

from robotics.world_worker import orientation_challenge as challenge
from robotics.world_worker import raster_orientation as orientation
from robotics.world_worker import reconstruction_comparison as rc
from robotics.world_worker import sparse_colmap as sc


def _video(path, angle, flip):
    av = pytest.importorskip('av')
    import numpy as np
    with av.open(str(path), 'w') as container:
        stream = container.add_stream('mpeg4', rate=4)
        stream.width, stream.height, stream.pix_fmt = 400, 300, 'yuv420p'
        stream.set_display_rotation(angle, hflip=flip)
        for i in range(12):
            rgb = np.full((300,400,3), 45+i*10, dtype=np.uint8)
            rgb[15:65,20:80] = [240,5,5]
            for packet in stream.encode(av.VideoFrame.from_ndarray(rgb, format='rgb24')):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)


@pytest.mark.parametrize(('angle','flip','exif'),[(0,False,1),(0,True,2),(180,False,3),(180,True,4),
                                                  (270,True,5),(270,False,6),(90,True,7),(90,False,8)])
def test_real_display_matrix_and_colmap_rasters_agree(tmp_path,angle,flip,exif):
    if not shutil.which('ffmpeg') or not shutil.which('ffprobe'):
        pytest.skip('FFmpeg tools required')
    import numpy as np
    from PIL import Image
    path = tmp_path/'video.mp4'
    _video(path,angle,flip)
    case = tmp_path/'compare'
    capture = rc.prepare(out=case, video=path, frames=3)
    production = tmp_path/'images'
    production.mkdir()
    worker = sc.extract_video(path, production)
    for directory, row in [(case/'frames', capture['frames'][0]),(production,worker['frames'][0])]:
        assert row['displayOrientation'] == exif
        with Image.open(directory/row['image']) as img:
            a = np.asarray(img)
            ys,xs = np.where((a[:,:,0]>180)&(a[:,:,1]<60))
            matrix = np.asarray(row['sourceToFramePixelCenter'])
            expected = matrix @ [49.5,39.5,1]
            assert (xs.mean(),ys.mean()) == pytest.approx(expected[:2],abs=2)
            assert img.size == ((300,400) if exif >= 5 else (400,300))


def test_unknown_matrix_has_no_guess():
    with pytest.raises(ValueError,match='orthogonal'):
        orientation.matrix_orientation([32768,65536,0,-65536,32768,0,0,0,1<<30])
    with pytest.raises(ValueError,match='matrix'):
        orientation.stream_orientation({'side_data_list':[{'side_data_type':'Display Matrix','rotation':90}]})


def test_32_frame_challenge_rebinds_only_canonical_pixels(tmp_path):
    from PIL import Image, ImageDraw
    photos = tmp_path/'photos'
    photos.mkdir()
    for i in range(32):
        im = Image.new('RGB',(300,256),(i,20,40))
        ImageDraw.Draw(im).rectangle((i,40,160,190), fill=(230,120,20))
        im.save(photos/f'{i:02}.png')
    case = tmp_path/'case'
    receipt = rc.prepare(out=case,photos=photos,frames=32)
    before = rc.sha(case/'capture.json')
    out = tmp_path/'challenge'
    check = challenge.build(case,out)
    assert check == challenge.verify(case,out)
    assert len(check['rotatedIndices']) == 8
    assert sum(row['taggedExifOrientation']==6 for row in check['rasterEvidence']) == 8
    assert rc.sha(case/'capture.json') == before
    assert len({receipt['captureSha256'],check['controlCaptureSha256'],check['taggedCaptureSha256']}) == 3
    for row in check['rasterEvidence']:
        assert rc.sha(out/'control/frames'/row['image']) == rc.sha(out/'tagged/frames'/row['image'])
    (out/'tagged/frames/frame_0001.jpg').write_bytes(b'changed')
    with pytest.raises(ValueError,match='missing, modified'):
        challenge.verify(case,out)


def test_missing_orientation_tag_retains_stored_raster(tmp_path):
    from PIL import Image, ImageDraw
    from robotics.world_worker.sparse_colmap import prepare_photo
    image = Image.new('RGB', (384, 256), (15, 20, 25))
    ImageDraw.Draw(image).rectangle((10, 20, 140, 190), fill=(230, 90, 15))
    sideways = image.transpose(Image.Transpose.ROTATE_90)
    path = tmp_path/'missing.png'
    sideways.save(path)
    output = tmp_path/'prepared.jpg'
    record = prepare_photo(path, output, with_evidence=True)
    assert record['exifOrientation'] == 1
    assert (record['width'],record['height']) == sideways.size
