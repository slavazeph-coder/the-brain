"""Maximum camera-count regression through the actual browser reconstruction."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/"scripts"))
import world_native_multiview as native


class NativeAssemblyBudgetTests(unittest.TestCase):
    def test_180_frames_eight_cameras_fit_browser_observation_budget(self):
        # Authored projections exercise the assembly contract, not pose-model accuracy.
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder)
            views=[]
            for i in range(8):
                camera={"id":f"cam-{i}","sourceSha256":f"{i+1:064x}","width":640,"height":480,"fx":520,"fy":520,"cx":320,"cy":240,"centreM":[i*.1,0,0],"cameraToWorldRotation":[[1,0,0],[0,1,0],[0,0,1]],"offsetS":0,"lens":"undistorted-pinhole"}
                calibration=root/f"calibration-{i}.json"
                native.write(calibration,{"schema":"brainsnn.native-calibration.v1","passed":True,"roomSha256":"a"*64,"camera":camera})
                frames=[{"index":j,"videoTimeS":j/25,"frameSha256":f"{j+1:064x}","keypoints":[[320-i*.1*520/3,240]]*133,"scores":[.9]*133} for j in range(180)]
                pose=root/f"pose-{i}.json"
                native.write(pose,{"schema":"brainsnn.native-rtmw.v1","cameraId":camera["id"],"sourceSha256":camera["sourceSha256"],"frames":frames})
                views.append({"calibration":str(calibration),"calibrationSha256":native.sha(calibration),"pose":str(pose),"poseSha256":native.sha(pose)})
            job={"authorized_recording":True,"no_identity_tracking":True,"consented_single_subject":True,"roomSha256":"a"*64,"holdoutCameraId":"cam-7","views":views}
            result=native.assemble(job,root)
            observations=sum(len(point["observations"]) for frame in result["frames"] for point in frame["points"])
            self.assertLessEqual(observations,24000)
            self.assertGreater(len(result["frames"]),1)
            self.assertTrue(all(len(point["observations"])==8 for frame in result["frames"] for point in frame["points"]))
            source=root/"source.json"
            native.write(source,result)
            module=(ROOT/"brainsnn-r3f-app/public/world/multiview-evidence.mjs").as_uri()
            js="import fs from 'node:fs';import {reconstruct} from "+json.dumps(module)+";const r=await reconstruct(fs.readFileSync(process.argv[1],'utf8'));console.log(JSON.stringify(r.coverage));"
            run=subprocess.run(["node","--input-type=module","-e",js,str(source)],check=True,capture_output=True,text=True)
            coverage=json.loads(run.stdout)
            self.assertEqual(coverage["reconstructed"],len(result["frames"])*133)


if __name__=="__main__":unittest.main()
