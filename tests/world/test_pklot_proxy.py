"""Pin the parking proxy's human-reference annotation to the frozen registration."""
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

import pytest

spec = spec_from_file_location('pklot_proxy', Path(__file__).resolve().parents[2] / 'scripts/world-site-camera/pklot_proxy.py')
proxy = module_from_spec(spec)
spec.loader.exec_module(proxy)


def test_held_out_truth_cannot_be_rebased_to_another_space():
    expected = {'slot': '1', 'polygon': [[0, 0], [640, 0], [640, 360], [0, 360]]}
    zone = {'schema': 'brainsnn.site-camera-zone.v1', 'zoneName': 'PKLot PUCPR space 1', 'polygon': [[0, 0], [.5, 0], [.5, .5], [0, .5]], 'classes': ['LightVehicle'],
            'cameraId': 'PUCPR', 'viewId': 'PUCPR-fixed', 'referenceSourceKind': 'capture', 'width': 1280, 'height': 720, 'threshold': .5}
    frozen = {'zone': zone}
    proxy.verify_registration(expected, expected, zone, frozen)
    with pytest.raises(ValueError, match='calibration-day slot'):
        proxy.verify_registration(expected, {**expected, 'slot': '2', 'polygon': [[1,1], [2,1], [2,2]]}, zone, frozen)
    with pytest.raises(ValueError, match='calibration registration'):
        proxy.verify_registration(expected, expected, {**zone, 'polygon': [[0,0], [1,0], [1,1]]}, frozen)
    changed_anchor = {**zone, 'schema': 'brainsnn.site-camera-zone.v2', 'anchor': 'box-center'}
    with pytest.raises(ValueError, match='calibration registration'):
        proxy.verify_registration(expected, expected, changed_anchor, {'zone': changed_anchor})
    with pytest.raises(ValueError, match='same zone'):
        proxy.verify_registration(expected, expected, zone, {'zone': {**zone, 'zoneName': 'PKLot PUCPR space 2'}})


def test_fetch_repairs_corrupt_cache_from_complete_verified_replacement(tmp_path, monkeypatch):
    import hashlib
    remote, work = tmp_path / 'remote', tmp_path / 'cache'
    remote.mkdir(); work.mkdir()
    (remote / 'samples.json').write_bytes(b'pinned index')
    (work / 'fiftyone-samples.json').write_bytes(b'partial previous download')
    monkeypatch.setattr(proxy, 'HUB', remote.as_uri() + '/')
    monkeypatch.setattr(proxy, 'METADATA_SHA', proxy.sha(remote / 'samples.json'))
    day = '2012-09-12'
    rows = [{'name':name, 'remote':name} for name in ('a.jpg','b.jpg')]
    monkeypatch.setattr(proxy, 'selected_rows', lambda metadata: {day: rows})
    directory = work / 'PUCPR' / day
    directory.mkdir(parents=True)
    for name in ('a.jpg','b.jpg'):
        (remote / name).write_bytes(name.encode())
    (directory / 'a.jpg').write_bytes(b'partial')
    (directory / 'b.jpg').write_bytes(b'b.jpg')
    original_good = (directory / 'b.jpg').stat().st_mtime_ns
    wanted = ''.join(f"{row['name']} {proxy.sha(remote / row['name'])}\n" for row in rows)
    monkeypatch.setattr(proxy, 'IMAGE_MANIFEST_SHA', {day: hashlib.sha256(wanted.encode()).hexdigest()})
    proxy.fetch(work)
    assert (directory / 'a.jpg').read_bytes() == b'a.jpg'
    assert (work / 'fiftyone-samples.json').read_bytes() == b'pinned index'
    assert (directory / 'b.jpg').stat().st_mtime_ns == original_good
    proxy.fetch(work)
    assert (directory / 'b.jpg').stat().st_mtime_ns == original_good


def test_interrupted_stage_is_retryable_and_completed_stage_is_preserved(tmp_path, monkeypatch):
    day = proxy.DAYS['calibrate']
    name = '2012-09-12_08_00_00.jpg'
    row = {'name':name, 'spaces':{'1':('occupied', [[0,0],[2,0],[2,2],[0,2]])}}
    metadata=tmp_path / 'fiftyone-samples.json'; metadata.write_bytes(b'pinned index')
    monkeypatch.setattr(proxy,'METADATA_SHA',proxy.sha(metadata))
    monkeypatch.setattr(proxy,'selected_rows',lambda file: {day:[row]})
    monkeypatch.setattr(proxy,'verify_images',lambda directory, frames: {name:'a'*64})
    monkeypatch.setattr(proxy,'first_slot',lambda rows: {'slot':'1','polygon':row['spaces']['1'][1]})
    attempts = []
    def infer(out, *_):
        attempts.append(out)
        (out / ('PUCPR-'+day+'.mkv')).write_bytes(b'fixture')
        if len(attempts) == 1:
            raise RuntimeError('test interruption')
        (out / 'observations.json').write_text('{}')
    monkeypatch.setattr(proxy,'infer_day',infer)
    def node(command, **options):
        out = Path(command[-2])
        for name in ['frozen.json', 'zone.json', 'labels.json']:
            (out / name).write_text('{}')
    monkeypatch.setattr(proxy.subprocess,'run',node)
    with pytest.raises(RuntimeError,match='test interruption'):
        proxy.run('calibrate',tmp_path,tmp_path/'model')
    assert not (tmp_path/'calibrate').exists()
    proxy.run('calibrate',tmp_path,tmp_path/'model')
    proxy.run('calibrate',tmp_path,tmp_path/'model')
    assert len(attempts) == 2
    frozen=tmp_path/'calibrate/frozen.json'; frozen.write_text('edited evidence')
    with pytest.raises(ValueError,match='Modified calibrate result'):
        proxy.run('calibrate',tmp_path,tmp_path/'model')
    assert frozen.read_text() == 'edited evidence'
