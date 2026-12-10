"""Authored regression inputs exercise qualification integrity, never field/model qualification."""
import copy
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import av
import cv2
import numpy as np

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/"scripts"))
import world_native_multiview as native
import world_native_multiview_qualify as qualification
import world_native_texture_sequence as sequence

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
        # Every annotation, pose, calibration and geometry below is authored. Codecs,
        # reconstruction and source-conditioned texture fusion actually execute. The required declaration exercises numeric policy, and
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
        geometry=self.root/"geometry.npz"
        x,y=np.meshgrid(np.linspace(-.15,.15,16),np.linspace(-.15,.15,16))
        positions=np.stack((x,y,np.full_like(x,3.)),axis=-1)
        normals=np.zeros_like(positions);normals[:,:,2]=-1
        np.savez(geometry,positions=positions,normals=normals,vertices=np.array([[-.15,-.15,3],[.15,-.15,3],[-.15,.15,3]],float),uv=np.array([[0,0],[1,0],[0,1]],float),triangles=np.array([[0,1,2]],int))
        depth=self.root/"depth.npy";np.save(depth,np.full((120,160),3.,np.float32))
        self.texture_jobs=[]
        for index in range(5):
            for joint in range(6):reference["joints3d"].append(dict(timeS=index*.04,jointId=f"joint-{joint}",pointM=points(index)[joint]))
            folder=native.newdir(self.root/f"texture-{index}")
            # Independent authored expectation for this gray plane, not copied from candidate output.
            atlas=np.full((16,16,4),85,dtype=np.uint8);atlas[:,:,3]=255
            expected=self.root/f"reference-atlas-{index}.png";cv2.imwrite(str(expected),atlas)
            views=[dict(capture=v["capture"]["file"],calibration=v["calibration"]["file"],calibrationSha256=v["calibration"]["sha256"],frameIndex=index,frameSha256=captures[c]["frames"][index]["frameSha256"],depth=str(depth),depthSha256=native.sha(depth),mask=str(candidate_mask),maskSha256=native.sha(candidate_mask)) for c,v in enumerate(job["views"][:2])]
            texture_job={**AUTH,"timeS":index*.04,"roomSha256":job["roomSha256"],"geometry":str(geometry),"geometrySha256":native.sha(geometry),"views":views}
            self.texture_jobs.append(texture_job)
            receipt=native.texture(texture_job,folder)
            job["textures"].append(self.save(f"texture-{index}/receipt.json",receipt))
            reference["textures"].append(dict(timeS=index*.04,geometrySha256=native.sha(geometry),holdoutCameraId="cam-2",frameIndex=index,frameSha256=captures[2]["frames"][index]["frameSha256"],atlas=str(expected),sha256=native.sha(expected)))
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
        self.assertTrue(result["textureAtlasesReproduced"])
        self.assertEqual(result["textureReplayCount"],5)
        self.assertFalse(result["realSourceIndependentlyAuthenticated"])
        self.assertFalse(result["modelExecutionVerified"])
        self.assertFalse(result["fieldSafetyCertified"])
        self.assertTrue(result["reviewRequired"])
        self.assertEqual(result["metrics"]["worldCoverage"],1)

    def test_raw_rtmw_scores_follow_the_predeclared_gate(self):
        # Official MMPose v1.3.2 RTMWHead.predict -> SimCCLabel.decode ->
        # get_simcc_maximum(apply_softmax=False) returns min(max(x), max(y)).
        # Linear head responses can exceed one or be negative; they are not
        # probabilities and must not be clipped or silently normalized here.
        for raw_score in (2.5,-.25):
            with self.subTest(raw_score=raw_score):
                for view in self.job["views"]:
                    pose=native.read(view["pose"]["file"])
                    for frame in pose["frames"]:frame["scores"]=[raw_score]*133
                    view["pose"]=self.replace(pose)
                self.regenerate(self.job)
                result=qualification.qualify(self.job)
                visible=raw_score>=self.job["thresholds"]["minPoseScore"]
                self.assertEqual(result["gates"]["pose"],visible)
                self.assertEqual(result["gates"]["world"],visible)
                self.assertEqual(result["metrics"]["pck"],float(visible))
                self.assertEqual(result["metrics"]["worldCoverage"],float(visible))
                self.assertEqual(result["thresholds"],self.job["thresholds"])
                for view in self.job["views"]:
                    for frame in native.read(view["pose"]["file"])["frames"]:
                        self.assertEqual(frame["scores"],[raw_score]*133)

    def test_nonfinite_rtmw_scores_cannot_qualify(self):
        view=self.job["views"][0]
        pose=native.read(view["pose"]["file"])
        path=self.root/"nonfinite-pose.json"
        for raw_score in (float("nan"),float("inf"),float("-inf")):
            with self.subTest(raw_score=raw_score):
                pose["frames"][0]["scores"][0]=raw_score
                # Exercise malformed external JSON directly; native.write rejects it.
                path.write_text(json.dumps(pose,allow_nan=True),encoding="utf-8")
                view["pose"]=dict(file=str(path),sha256=native.sha(path))
                with self.assertRaisesRegex(ValueError,"invalid 133-joint inference output"):
                    qualification.qualify(self.job)

    def replace_texture(self,receipt,index=0):
        # Preserve the receipt directory so its relative replay references keep their meaning.
        path=Path(self.job["textures"][index]["file"])
        if "inputs" in receipt:
            receipt["inputsSha256"]=native.texture_inputs_sha256(receipt["inputs"])
        path.write_text(json.dumps(receipt,allow_nan=False),encoding="utf-8")
        self.job["textures"][index]["sha256"]=native.sha(path)

    def test_empty_single_duplicate_or_excess_texture_views_cannot_qualify(self):
        original=native.read(self.job["textures"][0]["file"])
        for indices in ([],[0],[0,0],[0,1]*4+[0]):
            with self.subTest(indices=indices):
                receipt=copy.deepcopy(original)
                receipt["inputs"]["views"]=[receipt["inputs"]["views"][i] for i in indices]
                receipt["views"]=[receipt["views"][i] for i in indices]
                self.replace_texture(receipt)
                with self.assertRaisesRegex(ValueError,"texture views|duplicate texture camera"):
                    qualification.qualify(self.job)

    def test_rehashed_edited_atlas_cannot_qualify(self):
        receipt=native.read(self.job["textures"][0]["file"])
        atlas=Path(self.job["textures"][0]["file"]).parent/"atlas.png"
        image=cv2.imread(str(atlas),cv2.IMREAD_UNCHANGED)
        image[0,0,:3]=[84,85,86]  # Still close enough to the reference to pass the old MAE gate.
        cv2.imwrite(str(atlas),image)
        receipt["atlasSha256"]=native.sha(atlas)
        self.replace_texture(receipt)
        with self.assertRaisesRegex(ValueError,"does not reproduce.*atlasSha256"):
            qualification.qualify(self.job)

    def test_rehashed_edited_view_counts_cannot_qualify(self):
        receipt=native.read(self.job["textures"][0]["file"])
        counts=Path(self.job["textures"][0]["file"]).parent/"view-count.npy"
        np.save(counts,np.ones((16,16),np.int16))
        receipt["viewCountSha256"]=native.sha(counts)
        self.replace_texture(receipt)
        with self.assertRaisesRegex(ValueError,"does not reproduce.*viewCountSha256"):
            qualification.qualify(self.job)

    def test_same_image_hash_from_different_time_is_not_a_texture_frame_binding(self):
        receipt=native.read(self.job["textures"][0]["file"])
        cap=native.read(self.job["views"][0]["capture"]["file"])
        self.assertEqual(cap["frames"][0]["frameSha256"],cap["frames"][4]["frameSha256"])
        receipt["inputs"]["views"][0]["frameIndex"]=4
        self.replace_texture(receipt)
        with self.assertRaisesRegex(ValueError,"texture source timestamp mismatch"):
            qualification.qualify(self.job)

    def test_texture_calibration_and_capture_must_match_qualified_camera(self):
        original=native.read(self.job["textures"][0]["file"])
        for field in ("calibration","capture"):
            with self.subTest(field=field):
                receipt=copy.deepcopy(original)
                receipt["inputs"]["views"][0][field]=receipt["inputs"]["views"][1][field]
                self.replace_texture(receipt)
                with self.assertRaisesRegex(ValueError,"does not match qualified camera"):
                    qualification.qualify(self.job)

    def test_rehashed_depth_change_is_replayed_instead_of_trusted(self):
        receipt=native.read(self.job["textures"][0]["file"])
        depth=self.root/"edited-depth.npy";np.save(depth,np.full((120,160),9.,np.float32))
        receipt["inputs"]["views"][0]["depth"]=dict(file="../edited-depth.npy",sha256=native.sha(depth))
        receipt["views"][0]["depthSha256"]=native.sha(depth)
        self.replace_texture(receipt)
        with self.assertRaisesRegex(ValueError,"does not reproduce"):
            qualification.qualify(self.job)

    def test_noncontributing_camera_cannot_supply_the_second_view(self):
        mask=self.root/"empty-mask.png";cv2.imwrite(str(mask),np.zeros((120,160),np.uint8))
        job=copy.deepcopy(self.texture_jobs[0])
        job["views"][0].update(mask=str(mask),maskSha256=native.sha(mask))
        output=native.newdir(self.root/"one-visible-camera")
        receipt=native.texture(job,output)
        self.assertEqual(receipt["views"][0]["visibleTexels"],0)
        self.job["textures"][0]=self.save("one-visible-camera/receipt.json",receipt)
        with self.assertRaisesRegex(ValueError,"every texture view must contribute"):
            qualification.qualify(self.job)

    def test_texture_holdout_uses_an_explicit_frame_index_and_timestamp(self):
        reference=native.read(self.job["reference"])
        reference["textures"][0]["frameIndex"]=4
        ref=self.replace(reference)
        self.job.update(reference=ref["file"],referenceSha256=ref["sha256"])
        with self.assertRaisesRegex(ValueError,"texture holdout timestamp mismatch"):
            qualification.qualify(self.job)

    def test_legacy_texture_receipts_are_explicitly_unqualified(self):
        receipt=native.read(self.job["textures"][0]["file"])
        receipt["schema"]="brainsnn.native-texture.v1"
        receipt.pop("inputs");receipt.pop("inputsSha256")
        self.replace_texture(receipt)
        with self.assertRaisesRegex(ValueError,"legacy v1 receipts are unqualified"):
            qualification.qualify(self.job)

    def test_sequence_retains_replayable_inputs_in_each_nested_receipt(self):
        output=native.newdir(self.root/"sequence")
        result=sequence.sequence({**AUTH,"roomSha256":self.job["roomSha256"],"frames":self.texture_jobs[:2]},output)
        self.assertEqual(result["textureReceiptSchema"],native.TEXTURE_SCHEMA)
        self.assertFalse(result["qualificationPerformed"])
        for index,row in enumerate(result["frames"]):
            receipt_path=output/row["receipt"]
            receipt=native.read(receipt_path)
            self.assertEqual(row["receiptSchema"],native.TEXTURE_SCHEMA)
            self.assertEqual(row["inputsSha256"],receipt["inputsSha256"])
            geometry=receipt["inputs"]["geometry"]
            self.assertFalse(Path(geometry["file"]).is_absolute())
            self.assertEqual(native.sha(receipt_path.parent/geometry["file"]),geometry["sha256"])
            self.job["textures"][index]=dict(file=str(receipt_path),sha256=row["receiptSha256"])
        qualified=qualification.qualify(self.job)
        self.assertTrue(qualified["passedNumericGates"],qualified["gates"])
        self.assertTrue(qualified["textureAtlasesReproduced"])

    def test_geometry_and_mask_edits_cannot_keep_an_old_atlas(self):
        original=native.read(self.job["textures"][0]["file"])
        for field in ("geometry","mask"):
            with self.subTest(field=field):
                receipt=copy.deepcopy(original)
                if field=="geometry":
                    path=self.root/"changed-geometry.npz"
                    with np.load(self.texture_jobs[0]["geometry"],allow_pickle=False) as data:
                        arrays={key:data[key] for key in data.files}
                    arrays["positions"]=arrays["positions"]+[0,0,1]
                    np.savez(path,**arrays)
                    receipt["inputs"]["geometry"]=dict(file="../changed-geometry.npz",sha256=native.sha(path))
                    receipt["geometrySha256"]=native.sha(path)
                else:
                    path=self.root/"changed-mask.png";cv2.imwrite(str(path),np.zeros((120,160),np.uint8))
                    receipt["inputs"]["views"][0]["mask"]=dict(file="../changed-mask.png",sha256=native.sha(path))
                    receipt["views"][0]["maskSha256"]=native.sha(path)
                self.replace_texture(receipt)
                with self.assertRaisesRegex(ValueError,"does not reproduce"):
                    qualification.qualify(self.job)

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


class QualificationManifestTests(unittest.TestCase):
    def test_exact_manifest_bytes_identify_evaluated_job(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary);manifest=root/"manifest.json";output=root/"receipt.json"
            # Whitespace and UTF-8 are part of the input identity, not normalized JSON.
            payload=' {\r\n  "recordingId": "caf\u00e9", "manifestSha256": "stale"\r\n}\n'.encode("utf-8")
            manifest.write_bytes(payload)
            def evaluate(job):
                self.assertEqual(job["recordingId"],"caf\u00e9")
                self.assertEqual(job["manifestSha256"],hashlib.sha256(payload).hexdigest())
                return dict(schema="brainsnn.native-heldout-qualification.v1",inputsSha256=job["manifestSha256"])
            with patch.object(qualification,"qualify",side_effect=evaluate) as run:
                qualification.main([str(manifest),str(output)])
            run.assert_called_once()
            self.assertEqual(native.read(output)["inputsSha256"],hashlib.sha256(payload).hexdigest())

    def test_manifest_changed_during_evaluation_cannot_publish_receipt(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary);manifest=root/"manifest.json";output=root/"receipt.json"
            payload=b'{"recordingId":"original"}\n';manifest.write_bytes(payload)
            def evaluate(job):
                self.assertEqual(job["recordingId"],"original")
                self.assertEqual(job["manifestSha256"],hashlib.sha256(payload).hexdigest())
                replacement=root/"replacement.json"
                replacement.write_text('{"recordingId":"edited"}\n',encoding="utf-8")
                replacement.replace(manifest)
                return dict(schema="brainsnn.native-heldout-qualification.v1",inputsSha256=job["manifestSha256"])
            with patch.object(qualification,"qualify",side_effect=evaluate):
                with self.assertRaisesRegex(ValueError,"source digest mismatch"):
                    qualification.main([str(manifest),str(output)])
            self.assertFalse(output.exists())
            self.assertEqual(sorted(p.name for p in root.iterdir()),["manifest.json"])

    def test_oversized_manifest_is_rejected_before_evaluation(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary);manifest=root/"manifest.json";output=root/"receipt.json"
            manifest.write_bytes(b"{}"+b" "*63)
            with patch.object(qualification,"MAX_JSON",64),patch.object(qualification,"qualify") as run:
                with self.assertRaisesRegex(ValueError,"JSON exceeds budget"):
                    qualification.main([str(manifest),str(output)])
            run.assert_not_called()
            self.assertFalse(output.exists())


if __name__=="__main__":unittest.main()
