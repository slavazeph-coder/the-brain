"""Field records bind selected originals and frozen reading metadata before scoring."""
import copy
import hashlib

import pytest

from robotics.world_worker import doorway_trial as trial
from tests.world.test_doorway_trial import ROBOT, tiny_video, worksheet

rc = trial.rc


def field_record(vids, sheets):
    readings = [{k: v for k, v in span.items() if k != 'landmarks'} for span in sheets['spans']]
    readings[0]['id'] = 'calibration'
    return {'schema':'brainsnn.doorway-field-record.v1', 'independentTakesDeclared':True,
            'withheldReadingsDeclared':True, 'robot':ROBOT, 'readings':readings,
            'takes':{take:{'name':p.name, 'bytes':p.stat().st_size, 'sha256':rc.sha(p)}
                     for take,p in zip(trial.TAKES, vids)}}


def test_record_bound_while_marking_and_scoring(tmp_path, monkeypatch):
    vids = [tmp_path/'f.mp4',tmp_path/'r.mov']
    for i, video in enumerate(vids):
        tiny_video(video, bool(i))
    draft = worksheet({'captureSha256':'0'*64, 'frames':[{'image':'a'}, {'image':'b'}]})
    original = field_record(vids, draft)
    path = tmp_path/'field.json'
    rc.write_json(path, original)
    with pytest.raises(ValueError, match='differs from the original file'):
        trial.prepare(*reversed(vids), tmp_path/'wrong', field_record=path)
    assert not (tmp_path/'wrong').exists()
    cases = tmp_path/'cases'
    trial.prepare(*vids, cases, field_record=path)
    sheets = []
    digest = rc.sha(path)
    for take in trial.TAKES:
        folder = cases/take/'challenge/control'
        assert (folder/trial.FIELD_RECORD).read_bytes() == path.read_bytes()
        receipt = rc.validate_capture(folder)
        assert receipt['preparation']['doorwayFieldRecordSha256'] == digest
        marks = worksheet(receipt)
        marks['spans'][0]['id'] = 'calibration'
        out = tmp_path/f'{take}-marks.json'
        rc.write_json(out, marks)
        sheets.append(out)
    monkeypatch.setattr(rc,'bounded_process',lambda *a,**kw:
                        {'status':'failed-to-start','coldWallSeconds':0.,'exitCode':None,'error':'fixture unavailable'})
    with pytest.raises(ValueError, match='Robot profile differs'):
        trial.run(cases,tmp_path/'bad-robot',*sheets,robot={**ROBOT,'radiusM':.15})
    runs=tmp_path/'runs'
    trial.run(cases,runs,*sheets)
    report = trial.assess(cases,runs)
    assert report['robot'] == ROBOT and len(report['runs']) == 6
    assert report['sources']['reverse']['fieldRecordSha256'] == digest
    # Even if both independently saved worksheets use the same changed value, the record is authoritative.
    for out in sheets:
        doc=rc.read_json(out)
        doc['spans'][1]['distanceMeters'] += .10
        rc.write_json(out,doc)
    with pytest.raises(ValueError,match='differ from the field record'):
        trial.run(cases,tmp_path/'altered',*sheets)
    (cases/trial.FIELD_RECORD).unlink()
    with pytest.raises(ValueError,match='bounded regular file'):
        trial.assess(cases,runs)


def test_record_rejects_malformed_readings_and_unsupported_source(tmp_path):
    fake=tmp_path/'clip.mp4'
    fake.write_bytes(b'unit fixture only')
    draft=worksheet({'captureSha256':'0'*64, 'frames':[{'image':'a'}, {'image':'b'}]})
    record=field_record([fake,fake],draft)
    record['takes']['reverse']['sha256']=hashlib.sha256(b'other').hexdigest()
    for section, key, value in [('root','independentTakesDeclared',False), ('take','name','../clip.mov'),
                                  ('take','bytes',True), ('reading','measuredOn','2026-02-30'),
                                  ('reading','distanceMeters',True), ('reading','method','generated')]:
        item=copy.deepcopy(record)
        obj={'root':item,'take':item['takes']['forward'],'reading':item['readings'][0]}[section]
        obj[key]=value
        path=tmp_path/'record.json'
        rc.write_json(path,item)
        with pytest.raises(ValueError):
            trial.read_field_record(path)
