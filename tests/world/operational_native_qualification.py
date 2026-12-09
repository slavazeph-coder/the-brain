"""Independent native MuJoCo checks for the browser's exported authored pack.

Run explicitly in the pinned native job, not the broad Python suite:
  python tests/world/operational_native_qualification.py
"""
from pathlib import Path
import importlib.util
import json
import math
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("interactive_audit", ROOT / "scripts/world-mujoco/audit_operational_twin.py")
AUDIT = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(AUDIT)


def fixture(*, collision=False, yaw=0, home=0, tiny=False, axis_scale=1):
    code = f"""
import {{interactiveRoomExample}} from './brainsnn-r3f-app/public/world/operational-twin-interactive-example.mjs';
import {{exportInteractiveMJCF}} from './brainsnn-r3f-app/public/world/operational-twin-physics.mjs';
import {{sha256}} from './brainsnn-r3f-app/public/world/operational-twin.mjs';
const f=await interactiveRoomExample();
if({str(collision).lower()})f.scene.objects.find(p=>p.name==='door').size[1]=.65;
f.scene.objects.find(p=>p.name==='box').yaw_degrees={yaw};
f.twin.joints.find(j=>j.id==='door-hinge').home={home};
if({str(tiny).lower()})f.twin.joints.find(j=>j.id==='drawer-slide').max=1e-12;
f.twin.joints.find(j=>j.id==='drawer-slide').axis=[0,0,-{axis_scale}];
f.scene.componentGraph.contentSha256=await sha256(JSON.stringify(f.scene.objects));
f.sceneSha=await sha256(JSON.stringify(f.scene));
f.twin.source.sceneSha256=f.sceneSha;
f.twin.source.contentSha256=f.scene.componentGraph.contentSha256;
process.stdout.write(JSON.stringify(await exportInteractiveMJCF(f.twin,f.scene,f.sceneSha)));
"""
    return json.loads(subprocess.run(["node", "--input-type=module", "-e", code], cwd=ROOT, check=True, capture_output=True).stdout)


class NativeInteractiveQualification(unittest.TestCase):
    def test_actual_contacts_joints_and_unactuated_settle(self):
        pack = fixture(yaw=27)
        result = AUDIT.audit(pack, json.loads(pack["sceneJson"]), json.loads(pack["overlayJson"]))
        self.assertTrue(result["dynamicsExecuted"])
        self.assertTrue(result["diagnosticsClear"])
        self.assertEqual(result["partCount"], 7)
        self.assertEqual(result["jointCount"], 2)
        self.assertTrue(all(len(s["samples"]) == 17 for s in result["sweeps"]))
        box = result["settle"]["freeBodies"][0]
        self.assertLess(box["displacementMeters"], .0001)
        self.assertLess(box["linearSpeedMetersPerSecond"], 1e-6)
        self.assertFalse(result["physicalRobotValidated"])
        self.assertFalse(result["metricVerified"])

    def test_obstruction_is_confirmed_by_native_contacts(self):
        pack = fixture(collision=True)
        result = AUDIT.audit(pack, json.loads(pack["sceneJson"]), json.loads(pack["overlayJson"]))
        drawer = next(s for s in result["sweeps"] if s["jointId"] == "drawer-slide")
        self.assertEqual(drawer["collidingSamples"], 12)
        self.assertFalse(result["diagnosticsClear"])
        self.assertEqual(result["rest"]["count"], 0)

    def test_nonzero_home_native_frames_and_limits_match_retained_inputs(self):
        pack = fixture(home=15, yaw=35)
        result = AUDIT.audit(pack, json.loads(pack["sceneJson"]), json.loads(pack["overlayJson"]), steps=10)
        self.assertEqual(result["partCount"], 7)
        hinge = next(s for s in result["sweeps"] if s["jointId"] == "door-hinge")
        self.assertTrue(any(s["value"] == 15 for s in hinge["samples"]))
        end = next(s for s in hinge["samples"] if s["value"] == 90)
        self.assertAlmostEqual(end["componentCenter"][0], -1.55 + .55 * math.cos(math.radians(75)), places=8)
        self.assertAlmostEqual(end["componentCenter"][2], -.45 - .55 * math.sin(math.radians(75)), places=8)
        drawer = next(s for s in result["sweeps"] if s["jointId"] == "drawer-slide")
        self.assertAlmostEqual(drawer["samples"][-1]["componentCenter"][2], -.5, places=8)

    def test_tiny_nonzero_ranges_and_tolerated_axis_rounding_still_compile(self):
        pack = fixture(tiny=True, axis_scale=.9999995)
        self.assertIn('range="0 1e-12"', pack["xml"])
        self.assertIn('axis="0 0 -1"', pack["xml"])
        result = AUDIT.audit(pack, json.loads(pack["sceneJson"]), json.loads(pack["overlayJson"]), steps=5)
        self.assertEqual(result["jointCount"], 2)

    def test_changed_xml_or_source_metadata_cannot_reuse_a_receipt(self):
        pack = fixture()
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "pack.json"
            changed = dict(pack, xml=pack["xml"].replace('mass="2"', 'mass="8"'))
            path.write_text(json.dumps(changed))
            with self.assertRaisesRegex(ValueError, "Changed xml"):
                AUDIT.read_pack(path)
            # Rehashing the replacement still cannot hide a mismatch with retained physical inputs.
            changed["xmlSha256"] = AUDIT.digest(changed["xml"])
            path.write_text(json.dumps(changed))
            checked, scene, twin, _ = AUDIT.read_pack(path)
            with self.assertRaisesRegex(ValueError, "part mass"):
                AUDIT.audit(checked, scene, twin)

    def test_external_xml_and_unbounded_runs_are_rejected(self):
        pack = fixture()
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "pack.json"
            pack["xml"] = pack["xml"].replace("<worldbody>", '<include file="private.xml"/><worldbody>')
            pack["xmlSha256"] = AUDIT.digest(pack["xml"])
            path.write_text(json.dumps(pack))
            with self.assertRaisesRegex(ValueError, "self-contained"):
                AUDIT.read_pack(path)
        with self.assertRaisesRegex(ValueError, "1 to 5000"):
            AUDIT.audit({}, {}, {}, steps=100000)

    def test_disabling_contact_or_joint_limits_cannot_turn_obstruction_into_a_pass(self):
        pack = fixture(collision=True)
        for change in [lambda x: x.replace('type="box"', 'contype="0" conaffinity="0" type="box"', 1),
                       lambda x: x.replace('filterparent="disable"', 'filterparent="disable" contact="disable"'),
                       lambda x: x.replace('limited="true"', 'limited="false"', 1),
                       lambda x: x.replace('condim="6"', 'condim="1"', 1)]:
            changed = dict(pack, xml=change(pack["xml"]))
            changed["xmlSha256"] = AUDIT.digest(changed["xml"])
            with self.assertRaises(ValueError):
                AUDIT.audit(changed, json.loads(pack["sceneJson"]), json.loads(pack["overlayJson"]))

    def test_original_source_bytes_must_also_match_retained_scene_content(self):
        pack = fixture()
        original = pack["sceneJson"]
        scene = json.loads(original)
        scene["objects"][-1]["centre"][0] = 5
        pack["sceneJson"] = json.dumps(scene)
        pack["canonicalSceneSha256"] = AUDIT.digest(pack["sceneJson"])
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            (directory / "source.json").write_text(original)
            (directory / "pack.json").write_text(json.dumps(pack))
            run = subprocess.run(["python", str(ROOT / "scripts/world-mujoco/audit_operational_twin.py"), str(directory / "pack.json"), "--source-scene", str(directory / "source.json"), "--output-dir", str(directory / "result")], capture_output=True, text=True)
            self.assertNotEqual(run.returncode, 0)
            self.assertIn("content differs", run.stderr)


if __name__ == "__main__":
    unittest.main()
