import hashlib
import json
import math
import os
from pathlib import Path
import tempfile
import unittest

from robotics import engineering as e


WORLD = {
    "schema":"brainsnn.world.v1","name":"Reviewed authored fixture","provenance":"authored",
    "scaleReviewed":True,"mapReviewed":True,"width":10,"depth":8,
    "objects":[{"id":"a","x":1,"z":1,"w":4,"d":3,"h":2},
               {"id":"b","x":3,"z":2,"w":4,"d":3,"h":1,"kind":"unknown"}]
}
DBC = """VERSION ""
NS_ :
BS_:
BU_: Sender Receiver
BO_ 123 Status: 2 Sender
 SG_ Temperature : 0|8@1+ (0.5,-40) [-40|87.5] "degC" Receiver
 SG_ State : 8|8@1+ (1,0) [0|255] "" Receiver
"""


def request(op, params):
    return e.json_bytes({"schema":e.SCHEMA,"operation":op,"params":params})


class ExecutionMixin:
    def execute(self, operation, params):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        evidence_dir = os.environ.get("BRAIN_ENGINEERING_EVIDENCE")
        out = (Path(evidence_dir)/operation if evidence_dir else Path(temp.name)/"job")
        receipt = e.run(request(operation,params),out)
        self.assertTrue(e.verify(out)["integrityValid"])
        self.assertFalse(receipt["hardwareCommandsIssued"])
        self.assertFalse(receipt["physicalValidated"])
        self.assertFalse(receipt["automaticApproval"])
        return out,json.loads((out/"result.json").read_bytes())


class CoreTests(ExecutionMixin, unittest.TestCase):
    def test_world_overlap_and_unknown(self):
        out,result = self.execute("world-quantities",{"world":WORLD})
        self.assertEqual(result["floorAreaM2"],80)
        self.assertEqual(result["excludedUnionM2"],20)
        self.assertEqual(result["unobstructedFootprintM2"],60)
        self.assertEqual(result["objects"][1]["kind"],"unknown")
        self.assertEqual(result["objects"][0]["boundingBoxVolumeM3"],24)
        pin = hashlib.sha256((out/"receipt.json").read_bytes()).hexdigest()
        self.assertTrue(e.verify(out,pin)["externallyPinnedReceipt"])
        with self.assertRaises(ValueError):
            e.verify(out,"0"*64)
        (out/"result.json").write_text("{}")
        with self.assertRaises(ValueError):
            e.verify(out)

    def test_beam_analytical(self):
        _,r = self.execute("beam-study",{"spanM":4,"youngsPa":200e9,"secondMomentM4":1e-5,"sectionModulusM3":1e-4,"uniformLoadNm":1000})
        self.assertEqual(r["reactionNEach"],2000)
        self.assertEqual(r["maxMomentNm"],2000)
        self.assertEqual(r["maxElasticStressPa"],20e6)
        self.assertAlmostEqual(r["midspanDeflectionM"],1/600)

    def beam_candidates(self):
        return {"spanM":2,"youngsPa":200e9,"densityKgM3":1000,"uniformLoadNm":1200,
                "includeSelfWeight":False,"allowableStressPa":2e6,"maxDeflectionM":.001,
                "materialSource":"Authored analytical benchmark","loadSource":"Authored 1200 N/m uniform load",
                "baselineId":"baseline","candidates":[
                    {"id":"baseline","widthM":.1,"heightM":.2},
                    {"id":"narrow","widthM":.05,"heightM":.2},
                    {"id":"short","widthM":.1,"heightM":.1}]}

    def test_beam_section_search_known_solution(self):
        _,r=self.execute("beam-section-search",self.beam_candidates())
        self.assertEqual(r["candidateCount"],3)
        self.assertEqual(r["feasibleCount"],2)
        self.assertEqual(r["selectedId"],"narrow")
        self.assertAlmostEqual(r["massReductionVsBaselinePercent"],50)
        baseline,narrow,short=r["candidates"]
        self.assertAlmostEqual(baseline["massKg"],40)
        self.assertAlmostEqual(baseline["maxElasticStressPa"],900000)
        self.assertAlmostEqual(baseline["midspanDeflectionM"],.00001875)
        self.assertAlmostEqual(narrow["maxMomentNm"],600)
        self.assertAlmostEqual(narrow["reactionNEach"],1200)
        self.assertAlmostEqual(narrow["maxElasticStressPa"],1800000)
        self.assertAlmostEqual(narrow["midspanDeflectionM"],.0000375)
        self.assertEqual(short["constraintFailures"],["stress-limit"])

    def test_beam_section_search_self_weight_and_no_feasible_candidate(self):
        params=self.beam_candidates()
        params["includeSelfWeight"]=True
        _,r=self.execute("beam-section-search",params)
        baseline=r["candidates"][0]
        self.assertAlmostEqual(baseline["selfWeightNm"],196.133)
        self.assertAlmostEqual(baseline["totalUniformLoadNm"],1396.133)
        self.assertAlmostEqual(baseline["maxMomentNm"],698.0665)
        params["allowableStressPa"]=1
        _,r=self.execute("beam-section-search",params)
        self.assertEqual(r["feasibleCount"],0)
        self.assertIsNone(r["selectedId"])
        self.assertIsNone(r["massReductionVsBaselinePercent"])
        self.assertFalse(r["baselineFeasible"])

    def test_beam_section_search_model_screens_and_deterministic_ties(self):
        params=self.beam_candidates()
        params["uniformLoadNm"]=0
        params["candidates"]=[{"id":"baseline","widthM":.1,"heightM":.3},
                              {"id":"z","widthM":.1,"heightM":.2},
                              {"id":"a","widthM":.1,"heightM":.2}]
        _,r=self.execute("beam-section-search",params)
        self.assertEqual(r["selectedId"],"a")
        self.assertEqual(r["candidates"][0]["constraintFailures"],["beam-slenderness-screen"])
        params["candidates"].reverse()
        _,r=self.execute("beam-section-search",params)
        self.assertEqual(r["selectedId"],"a")
        params["candidates"]=[{"id":"baseline","widthM":.3,"heightM":.1}]
        _,r=self.execute("beam-section-search",params)
        self.assertIsNone(r["selectedId"])
        self.assertEqual(r["candidates"][0]["constraintFailures"],["beam-slenderness-screen"])
        params=self.beam_candidates()
        params.update(youngsPa=1e6,allowableStressPa=1e12,maxDeflectionM=10)
        _,r=self.execute("beam-section-search",params)
        self.assertIsNone(r["selectedId"])
        self.assertTrue(all("small-deflection-screen" in row["constraintFailures"] for row in r["candidates"]))

    def test_beam_section_search_rejects_bad_contracts_before_publication(self):
        variations=[{"includeSelfWeight":1},{"baselineId":"missing"},{"candidates":[]},
                    {"candidates":[{"id":"x","widthM":.1,"heightM":.2}]*129},
                    {"candidates":[{"id":"baseline","widthM":.1,"heightM":.2}]*2},
                    {"candidates":[{"id":"baseline","widthM":True,"heightM":.2}]},
                    {"densityKgM3":0},{"youngsPa":float("nan")},{"materialSource":""},
                    {"loadSource":""},{"unexpected":True}]
        with tempfile.TemporaryDirectory() as td:
            for i,variation in enumerate(variations):
                path=Path(td)/str(i)
                with self.subTest(i=i),self.assertRaises((ValueError,TypeError)):
                    e.run(request("beam-section-search",{**self.beam_candidates(),**variation}),path)
                self.assertFalse(path.exists())

    def test_ideal_rc(self):
        _,r = self.execute("rc-step",{"resistanceOhm":1000,"capacitanceF":.001,"voltageV":5,"durationS":1,"samples":11})
        self.assertEqual(r["timeConstantS"],1)
        self.assertEqual(r["capacitorV"][0],0)
        self.assertAlmostEqual(r["capacitorV"][-1],5*(1-math.exp(-1)))

    def test_trace_never_confers_approval(self):
        _,r = self.execute("requirements-trace",{"requirements":[{"id":"R1","statement":"Review part","evidenceIds":["A"]},{"id":"R2","statement":"Physical check","evidenceIds":["B"]}],"evidence":[{"id":"A","sha256":"a"*64}]})
        self.assertEqual(r["linkedCount"],1)
        self.assertEqual(r["requirements"][0]["status"],"linked-unverified")
        self.assertEqual(r["requirements"][1]["missing"],["B"])

    def test_refusal_and_no_partial_publication(self):
        cases = [
            b'{"schema":"brainsnn.engineering-job.v1","schema":"duplicate"}',
            b'{"schema":"brainsnn.engineering-job.v1","operation":"rc-step","params":{"voltageV":NaN}}',
            request("execute-python",{"code":"pass"}),
            request("world-quantities",{"world":{**WORLD,"mapReviewed":False}}),
            request("world-quantities",{"world":{**WORLD,"provenance":"generated"}}),
            request("world-quantities",{"world":{**WORLD,"floor":[[0,0],[1,0],[1,1]]}}),
            request("world-quantities",{"world":{**WORLD,"objects":[{**WORLD["objects"][0],"x":9}]}}),
            request("rc-step",{"resistanceOhm":True,"capacitanceF":.001,"voltageV":5,"durationS":1,"samples":11}),
            request("rc-step",{"resistanceOhm":1000,"capacitanceF":.001,"voltageV":5,"durationS":1,"samples":11,"command":"not allowed"}),
        ]
        with tempfile.TemporaryDirectory() as td:
            for i,raw in enumerate(cases):
                path=Path(td)/str(i)
                with self.subTest(i=i),self.assertRaises((ValueError,TypeError)):
                    e.run(raw,path)
                self.assertFalse(path.exists())

    def test_artifact_extra_and_safety_claims_refused(self):
        out,_=self.execute("world-quantities",{"world":WORLD})
        (out/"extra.txt").write_text("extra")
        with self.assertRaises(ValueError):
            e.verify(out)
        (out/"extra.txt").unlink()
        receipt=json.loads((out/"receipt.json").read_bytes())
        receipt["automaticApproval"]=True
        (out/"receipt.json").write_bytes(e.json_bytes(receipt))
        with self.assertRaises(ValueError):
            e.verify(out)

    def test_catalog_covers_six_domains_and_31_libraries_without_misclaim(self):
        c=e.catalog()
        self.assertEqual(len(c["libraryRoadmap"]),6)
        self.assertEqual(sum(len(v) for v in c["libraryRoadmap"].values()),31)
        self.assertEqual(len(c["operations"]),11)
        self.assertEqual({o["domain"] for o in c["operations"]},set(c["libraryRoadmap"]))
        self.assertTrue(all(o["reviewOnly"] and not o["hardwareCommandsAllowed"] for o in c["operations"]))


class NativeTests(ExecutionMixin, unittest.TestCase):
    # CI explicitly selects these methods in separate installed-runtime jobs.
    # No mock/fallback/skip is permitted if selected.
    def test_native_cad(self):
        out,r=self.execute("cad-box-step",{"width":20,"depth":30,"height":40})
        self.assertAlmostEqual(r["readbackVolumeMm3"],24000,places=5)
        self.assertGreater((out/"part.step").stat().st_size,100)

    def test_native_dxf(self):
        out,r=self.execute("world-floor-dxf",{"world":WORLD})
        self.assertEqual(r["closedOutlines"],3)
        self.assertGreater((out/"floor.dxf").stat().st_size,100)

    def test_native_gmsh(self):
        out,r=self.execute("box-volume-mesh",{"widthM":.3,"depthM":.2,"heightM":.1,"targetSizeM":.05})
        self.assertAlmostEqual(r["geometryVolumeM3"],.006,places=8)
        self.assertGreater(r["tetrahedra"],0)
        self.assertGreater((out/"volume.msh").stat().st_size,100)

    def test_native_rf(self):
        _,r=self.execute("rf-reflection",{"frequencyHz":1e9,"referenceOhm":50,"s11Real":.2,"s11Imag":0})
        self.assertAlmostEqual(r["inputResistanceOhm"],75,places=5)
        self.assertAlmostEqual(r["returnLossDb"],13.9794000867,places=5)
        self.assertAlmostEqual(r["vswr"],1.5)

    def test_native_control(self):
        _,r=self.execute("feedback-step",{"plantGain":2,"timeConstantS":1,"proportionalGain":1,"durationS":2,"samples":101})
        self.assertAlmostEqual(r["dcGain"],2/3)
        self.assertAlmostEqual(r["response"][-1],2/3*(1-math.exp(-6)),places=5)

    def test_native_can(self):
        _,r=self.execute("can-decode",{"dbc":DBC,"frameId":123,"hexPayload":"6402"})
        self.assertEqual(r["decodedSignals"],{"Temperature":10,"State":2})
        with tempfile.TemporaryDirectory() as temp:
            with self.assertRaises(ValueError):
                e.run(request("can-decode",{"dbc":DBC,"frameId":123,"hexPayload":"64"}),Path(temp)/"bad")


if __name__ == "__main__":
    unittest.main()
