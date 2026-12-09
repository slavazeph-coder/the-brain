"""Authored regression inputs exercise qualification integrity, never field/model qualification."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import av
import cv2
import numpy as np

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/"scripts"))
import world_native_multiview as native
import world_native_multiview_qualify as qualification

AUTH=dict(authorized_recording=True,no_identity_tracking=True,consented_single_subject=True)


class QualificationTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.root=Path(self.temp.name)
        self.serial=0
        self.job=self.fixture()

    def tearDown(self):
        self.temp.cleanup()

    def save(self,name,value):
        path=self.root/name
        native.write(path,value)
        return dict(file=str(path),sha256=native.sha(path))

    def replace(self,value):
        self.serial+=1
        return self.save(f"revision-{self.serial}.json",value)

    def encoded_video(self,path,color):
        with av.open(str(path),"w") as output:
            stream=output.add_stream("mpeg4",rate=25)
            stream.width=160;stream.height=120;stream.pix_fmt="yuv420p"
            for _ in range(5):
                image=np.full((120,160,3),color,dtype=np.uint8)
                frame=av.VideoFrame.from_ndarray(image,format="bgr24")
                for packet in stream.encode(frame):output.mux(packet)
            for packet in stream.encode():output.mux(packet)

    def fixture(self):
        # Every annotation, pose, calibration and texture below is authored. Only codecs and
        # reconstruction are executed. The required declaration exercises numeric policy, and
        # output must retain false authenticity/model-execution flags even on a numeric pass.
        job={**AUTH,"recordingKind":"real-authorized-multicamera","recordingId":"authored-regression-not-field-data","independentReference":True,"roomSha256":"a"*64,"samCheckpointSha256":"b"*64,"poseCheckpointSha256":"c"*64,"holdoutCameraId":"cam-2","views":[],"textures":[],"thresholds":dict(minMaskIoU=.75,minPCK=.85,maxSyncMs=20,minWorldCoverage=.85,maxWorldP95M=.08,minTextureCoverage=.8,maxTextureMAE=20,maxCalibrationPx=3,minPoseScore=.4,pckFraction=.1)}
        reference=dict(schema="brainsnn.native-heldout-reference.v1",recordingId=job["recordingId"],masks=[],joints2d=[],timing=[],joints3d=[],textures=[])
        captures=[]
        mask_path=self.root/"reference-mask.png"
        cv2.imwrite(str(mask_path),np.full((120,160),255,dtype=np.uint8))
        candidate_mask=self.root/"candidate-mask.png"
        cv2.imwrite(str(candidate_mask),np.full((120,160),255,dtype=np.uint8))
        points=lambda i:[[.01*(j%10)+.01*i,.01*(j//10),3.] for j in range(133)]
        for camera_index in range(3):
            name=f"cam-{camera_index}"
            video=self.root/(name+".mp4")
            self.encoded_video(video,50+camera_index*60)
            folder=native.newdir(self.root/name)
            cap=native.decode({**AUTH,"video":str(video),"videoSha256":native.sha(video),"cameraId":name},folder)
            capture_ref=self.save(f"{name}/receipt.json",cap);captures.append(cap)
            camera=dict(id=name,sourceSha256=cap["sourceSha256"],width=160,height=120,fx=100,fy=100,cx=80,cy=60,centreM=[camera_index*.3,0,0],cameraToWorldRotation=np.eye(3).tolist(),offsetS=0,lens="undistorted-pinhole")
            cal=self.save(f"cal-{name}.json",dict(schema="brainsnn.native-calibration.v1",passed=True,roomSha256=job["roomSha256"],camera=camera,frameSha256=cap["frames"][0]["frameSha256"],fitPx=[.1]*12,holdoutPx=[.2]*4,holdoutP95Px=.2))
            pose_rows=[];mask_rows=[]
            for index,frame in enumerate(cap["frames"]):
                keypoints=[[(x-camera_index*.3)*100/z+80,y*100/z+60] for x,y,z in points(index)]
                pose_rows.append(dict(index=index,videoTimeS=frame["videoTimeS"],frameSha256=frame["frameSha256"],keypoints=keypoints,scores=[.9]*133))
                mask_rows.append(dict(index=index,videoTimeS=frame["videoTimeS"],frameSha256=frame["frameSha256"],masks=[dict(objectId="local-0",file=candidate_mask.name,sha256=native.sha(candidate_mask))]))
                reference["masks"].append(dict(cameraId=name,index=index,frameSha256=frame["frameSha256"],objectId="local-0",mask=str(mask_path),sha256=native.sha(mask_path)))
                reference["timing"].append(dict(cameraId=name,index=index,frameSha256=frame["frameSha256"],independentMasterTimeS=index*.04))
                for joint in range(8):reference["joints2d"].append(dict(cameraId=name,index=index,joint=joint,frameSha256=frame["frameSha256"],pixel=keypoints[joint],personScalePx=100))
            pose=self.save(f"pose-{name}.json",dict(schema="brainsnn.native-rtmw.v1",cameraId=name,sourceSha256=cap["sourceSha256"],checkpointSha256=job["poseCheckpointSha256"],frames=pose_rows))
            sam=self.save(f"sam-{name}.json",dict(schema="brainsnn.native-sam.v1",cameraId=name,sourceSha256=cap["sourceSha256"],checkpointSha256=job["samCheckpointSha256"],frames=mask_rows))
            job["views"].append(dict(video=str(video),capture=capture_ref,calibration=cal,pose=pose,sam=sam))
        for index in range(5):
            for joint in range(6):reference["joints3d"].append(dict(timeS=index*.04,jointId=f"joint-{joint}",pointM=points(index)[joint]))
            folder=native.newdir(self.root/f"texture-{index}")
            atlas=np.full((16,16,4),128,dtype=np.uint8);atlas[:,:,3]=255
            candidate=folder/"atlas.png";cv2.imwrite(str(candidate),atlas)
            expected=self.root/f"reference-atlas-{index}.png";cv2.imwrite(str(expected),atlas)
            receipt=dict(schema="brainsnn.native-texture.v1",timeS=index*.04,roomSha256=job["roomSha256"],geometrySha256="d"*64,atlasSha256=native.sha(candidate),views=[dict(cameraId=f"cam-{c}",frameSha256=captures[c]["frames"][index]["frameSha256"]) for c in range(2)])
            job["textures"].append(self.save(f"texture-{index}/receipt.json",receipt))
            reference["textures"].append(dict(timeS=index*.04,geometrySha256="d"*64,holdoutCameraId="cam-2",frameSha256=captures[2]["frames"][index]["frameSha256"],atlas=str(expected),sha256=native.sha(expected)))
        ref=self.save("reference.json",reference);job.update(reference=ref["file"],referenceSha256=ref["sha256"])
        self.regenerate(job)
        manifest=self.save("manifest.json",job);job["manifestSha256"]=manifest["sha256"]
        return job

    def regenerate(self,job):
        self.serial+=1
        views=[dict(calibration=v["calibration"]["file"],calibrationSha256=v["calibration"]["sha256"],pose=v["pose"]["file"],poseSha256=v["pose"]["sha256"]) for v in job["views"]]
        evidence=native.assemble({**job,"views":views,"minScore":job["thresholds"]["minPoseScore"]},self.root)
        ref=self.save(f"evidence-{self.serial}.json",evidence);job.update(evidence=ref["file"],evidenceSha256=ref["sha256"])
        output=self.root/f"report-{self.serial}.json"
        module=(ROOT/"brainsnn-r3f-app/public/world/multiview-evidence.mjs").as_uri()
        script="import fs from 'node:fs';import {reconstruct} from "+json.dumps(module)+";const r=await reconstruct(fs.readFileSync(process.argv[1],'utf8'));fs.writeFileSync(process.argv[2],JSON.stringify(r));"
        subprocess.run(["node","--input-type=module","-e",script,ref["file"],str(output)],check=True,capture_output=True,text=True)
        job.update(report=str(output),reportSha256=native.sha(output))

    def test_numeric_pass_does_not_claim_real_model_or_physical_qualification(self):
        result=qualification.qualify(self.job)
        self.assertTrue(result["passedNumericGates"],result["gates"])
        self.assertTrue(result["sourceFramesReproduced"])
        self.assertTrue(result["spatialReportReproduced"])
        self.assertFalse(result["realSourceIndependentlyAuthenticated"])
        self.assertFalse(result["modelExecutionVerified"])
        self.assertFalse(result["fieldSafetyCertified"])
        self.assertTrue(result["reviewRequired"])
        self.assertEqual(result["metrics"]["worldCoverage"],1)

    def test_rehashed_forged_report_is_rejected(self):
        report=native.read(self.job["report"])
        report["frames"][0]["points"][0]["pointM"]=[0,0,100]
        ref=self.replace(report)
        self.job.update(report=ref["file"],reportSha256=ref["sha256"])
        with self.assertRaisesRegex(ValueError,"spatial report does not reproduce"):
            qualification.qualify(self.job)

    def test_valid_report_from_different_pose_evidence_is_rejected(self):
        pose=native.read(self.job["views"][0]["pose"]["file"])
        pose["frames"][0]["keypoints"][0][0]+=5
        self.job["views"][0]["pose"]=self.replace(pose)
        with self.assertRaisesRegex(ValueError,"spatial evidence does not reproduce"):
            qualification.qualify(self.job)

    def test_receipt_timestamps_must_match_decoded_video(self):
        pose=native.read(self.job["views"][0]["pose"]["file"])
        pose["frames"][0]["videoTimeS"]+=.01
        self.job["views"][0]["pose"]=self.replace(pose)
        with self.assertRaisesRegex(ValueError,"inference timestamp mismatch"):
            qualification.qualify(self.job)

    def test_rehashed_capture_must_reproduce_from_source_frames(self):
        view=self.job["views"][0]
        cap=native.read(view["capture"]["file"])
        # Alter a retained frame plus its digest, then update only its receipt. Rehashing cannot
        # detach it from the original video, even when every file hash is internally consistent.
        frame=Path(view["capture"]["file"]).parent/cap["frames"][0]["file"]
        cv2.imwrite(str(frame),np.full((120,160,3),222,dtype=np.uint8),[cv2.IMWRITE_JPEG_QUALITY,95])
        cap["frames"][0]["frameSha256"]=native.sha(frame)
        receipt=Path(view["capture"]["file"])
        receipt.write_text(json.dumps(cap))
        view["capture"]["sha256"]=native.sha(receipt)
        with self.assertRaisesRegex(ValueError,"decoded source frame does not reproduce"):
            qualification.qualify(self.job)

    def test_missing_pose_mask_and_texture_fail_coverage(self):
        pose=native.read(self.job["views"][0]["pose"]["file"])
        for frame in pose["frames"]:frame["scores"]=[0.]*133
        self.job["views"][0]["pose"]=self.replace(pose)
        sam=native.read(self.job["views"][0]["sam"]["file"])
        for frame in sam["frames"]:frame["masks"]=[]
        self.job["views"][0]["sam"]=self.replace(sam)
        self.job["textures"].pop()
        self.regenerate(self.job)
        result=qualification.qualify(self.job)
        for gate in ("pose","mask","world","texture"):self.assertFalse(result["gates"][gate],gate)
        self.assertFalse(result["passedNumericGates"])
        self.assertEqual(result["metrics"]["textureCoverage"]["minimum"],0)
        self.assertEqual(result["metrics"]["worldCoverage"],0)

    def test_reference_cannot_skip_a_weak_camera(self):
        ref=native.read(self.job["reference"])
        ref["masks"]=[r for r in ref["masks"] if r["cameraId"]!="cam-2"]
        updated=self.replace(ref)
        self.job.update(reference=updated["file"],referenceSha256=updated["sha256"])
        with self.assertRaisesRegex(ValueError,"per-camera reference coverage"):
            qualification.qualify(self.job)

    def test_calibration_metric_must_match_residuals(self):
        cal=native.read(self.job["views"][0]["calibration"]["file"])
        cal["holdoutPx"]=[20.]*4
        self.job["views"][0]["calibration"]=self.replace(cal)
        with self.assertRaisesRegex(ValueError,"calibration holdout metric mismatch"):
            qualification.qualify(self.job)

    def test_fixture_declaration_is_rejected(self):
        self.job["recordingKind"]="synthetic"
        with self.assertRaisesRegex(ValueError,"not a synthetic fixture"):
            qualification.qualify(self.job)


if __name__=="__main__":unittest.main()
