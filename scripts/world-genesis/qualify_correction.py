#!/usr/bin/env python3
"""Execute native MuJoCo and Genesis to qualify the fixed Reach correction fixture.

Requires the app's locked npm dependencies and a separate Genesis 1.5.0 Python
environment. No mocks, downloaded models, physical robot, or backend fallback.
"""
import argparse
import json
import math
from pathlib import Path
import sys
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
import correct_tabletop as correction
from operator_process import command, require

ROOT = correction.ROOT
CONFIG = {"task": "reach", "distance": .3, "seed": 42}
EXPECTED_MUJOCO = "4.0.1"

# These are the same engine and task implementation used by the real Workspace.
GENERATE = """
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {runRobotTask} from './brainsnn-r3f-app/public/world/robot-task-physics.mjs';
const destination=process.argv[1];
const requireFromApp=createRequire(new URL('./brainsnn-r3f-app/package.json', import.meta.url));
const modulePath=requireFromApp.resolve('@mujoco/mujoco');
const {default:loadMuJoCo}=await import(pathToFileURL(modulePath));
const mujoco=await loadMuJoCo();
const fixed={task:'reach',distance:.3,seed:42};
const limited=runRobotTask(mujoco,{...fixed,controller:'limited'});
const standard=runRobotTask(mujoco,{...fixed,controller:'standard'});
assert.equal(limited.engine.version,'4.0.1');
assert.equal(standard.engine.version,'4.0.1');
assert.equal(limited.provenance.physicsExecuted,true);
assert.equal(standard.provenance.physicsExecuted,true);
assert.equal(limited.modelXML,standard.modelXML);
assert.equal(limited.frames.length,81);
assert.equal(standard.frames.length,81);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const receipt={schema:'brainsnn.mujoco-reach.native-source.v1',engine:'MuJoCo',version:limited.engine.version,
  backend:'Official single-thread WebAssembly',physicsExecuted:true,
  moduleSha256:hash(readFileSync(modulePath)),wasmSha256:hash(readFileSync(join(dirname(modulePath),'mujoco.wasm'))),
  taskImplementationSha256:hash(readFileSync('./brainsnn-r3f-app/public/world/robot-task-physics.mjs'))};
for(const[name,value]of[['limited-episode.json',limited],['standard-episode.json',standard],['runtime.json',receipt]])
  writeFileSync(join(destination,name),JSON.stringify(value)+'\\n',{flag:'wx'});
writeFileSync(join(destination,'scene.xml'),limited.modelXML,{flag:'wx'});
console.log(JSON.stringify({engine:limited.engine,limitedErrorM:limited.score.finalErrorMeters,
  standardErrorM:standard.score.finalErrorMeters,frames:limited.frames.length}));
"""


def positions(episode):
    require(isinstance(episode, dict) and episode.get("engine") == {"name": "MuJoCo", "version": EXPECTED_MUJOCO},
            "The source must come from the pinned native MuJoCo runtime.")
    require(episode.get("provenance", {}).get("physicsExecuted") is True,
            "The native source engine did not complete its physics run.")
    rows = episode.get("frames")
    require(isinstance(rows, list) and len(rows) == 81, "Native source must retain all 81 samples.")
    for i, row in enumerate(rows):
        require(isinstance(row, dict) and type(row.get("time")) in (int, float)
                and math.isclose(row["time"], i * .05, abs_tol=1e-9), "Incomplete native source timing.")
    return correction.validate_positions([row["pusher"] for row in rows])


def errors(poses, goal):
    return [math.hypot(p[0] - goal[0], p[1] - goal[1]) for p in poses]


def prepare_source(out):
    """Generate both real MuJoCo episodes; no simulator substitute is accepted."""
    folder = out / "mujoco"
    folder.mkdir()
    process = command(["node", "--input-type=module", "-e", GENERATE, folder], ROOT, 60,
                      correction.child_environment(), log_path=out / "logs" / "mujoco-source.log",
                      artifact_root=out, max_file_bytes=64 * 1024**2, max_total_bytes=128 * 1024**2)
    limited_bytes = correction.bounded_bytes(folder / "limited-episode.json", correction.MAX_JSON)
    standard_bytes = correction.bounded_bytes(folder / "standard-episode.json", correction.MAX_JSON)
    xml = correction.bounded_bytes(folder / "scene.xml", 256 * 1024)
    limited, standard = json.loads(limited_bytes), json.loads(standard_bytes)
    a, b = positions(limited), positions(standard)
    require(limited.get("config") == {**CONFIG, "controller": "limited"}
            and standard.get("config") == {**CONFIG, "controller": "standard"}, "Unexpected qualification task settings.")
    require(limited.get("modelXML", "").encode() == xml == standard.get("modelXML", "").encode(),
            "Both native controllers must run the exact same authored scene.")
    goal = limited["scene"]["goal"]
    radius = limited["scene"]["goalRadius"]
    limited_errors, standard_errors = errors(a, goal), errors(b, goal)
    require(abs(limited_errors[-1] - .171) <= 1e-6 and max(standard_errors[-5:]) <= .001,
            "Native MuJoCo did not reproduce the expected limited-travel miss and standard goal hold.")
    archive = out / "source.zip"
    with zipfile.ZipFile(archive, "x", compression=zipfile.ZIP_STORED) as handle:
        handle.writestr("scene.xml", xml)
        handle.writestr("episode.json", limited_bytes)
    runtime = json.loads(correction.bounded_bytes(folder / "runtime.json", correction.MAX_JSON))
    return archive, limited, standard, runtime, process


def qualify(out, backend):
    require(backend in ("cpu", "cuda"), "Choose an explicit CPU or CUDA qualification backend.")
    out = Path(out).absolute()
    require(not out.exists() and not out.is_symlink(), "Choose a fresh native qualification directory.")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.mkdir(mode=0o700)
    (out / "logs").mkdir()
    phase = "native-mujoco-source"
    try:
        archive, limited, standard, runtime, source_process = prepare_source(out)
        source_sha = correction.sha(correction.bounded_bytes(archive, correction.MAX_ARCHIVE))
        phase = "native-genesis-correction"
        report = correction.run(archive, out / "correction", backend=backend)
        phase = "independent-qualification"
        require(report.get("schema") == "brainsnn.genesis-reach.correction.v1"
                and report.get("engineVersion") == correction.replay.ENGINE_VERSION
                and report.get("sourceArchiveSha256") == source_sha
                and report.get("backend") == backend and report.get("physicsEngineExecuted") is True
                and report.get("cudaExecuted") is (backend == "cuda"), "Correction runtime or source binding mismatch.")
        require(correction.sha(correction.bounded_bytes(archive, correction.MAX_ARCHIVE)) == source_sha,
                "The original native source changed during correction.")
        trials = report.get("trials", [])
        require(3 <= len(trials) <= 5 and all(row.get("status") == "completed" for row in trials),
                "Qualification requires completed native trials and a final retest.")
        require(sum(row.get("role") == "baseline" for row in trials) == 1
                and sum(row.get("role") == "candidate" for row in trials) <= 3
                and sum(row.get("role") == "retest" for row in trials) == 1,
                "Unexpected native correction/retest trial count.")
        for trial in trials:
            raw = correction.bounded_bytes(out / "correction" / trial["resultFile"], correction.MAX_JSON)
            require(correction.sha(raw) == trial["resultSha256"], "A native trial result hash does not match.")
            native = json.loads(raw)
            timing = native.get("timing", {})
            require(native.get("backend") == backend and native.get("cudaExecuted") is (backend == "cuda")
                    and native.get("physicsEngineExecuted") is True and timing.get("backend") == backend
                    and timing.get("physicsEngineExecuted") is True
                    and str(timing.get("tensorDevice", "")).split(":")[0] == backend,
                    "Native trial used an unqualified backend or tensor device.")
            require(native.get("positions") == trial.get("positions"), "Trial poses differ from the retained native output.")
            actions = correction.bounded_bytes(out / "correction" / trial["actionsFile"], correction.MAX_JSON)
            require(correction.sha(actions) == trial["actionsSha256"] == native.get("actionsSha256"),
                    "Native trial action hashes do not agree.")
        baseline = next(row for row in trials if row["role"] == "baseline")
        retest = next(row for row in trials if row["role"] == "retest")
        selected = next(row for row in trials if row["id"] == report["chosenCandidateId"])
        goal, radius = limited["scene"]["goal"], limited["scene"]["goalRadius"]
        old = errors(baseline["positions"], goal)
        new = errors(retest["positions"], goal)
        # These checks recompute from retained native positions, independently of
        # the correction module's score and acceptance functions.
        source_delta = max(math.dist(a, b) for a, b in zip(baseline["positions"], positions(limited), strict=True))
        standard_delta = max(math.dist(a, b) for a, b in zip(retest["positions"], positions(standard), strict=True))
        repeat_delta = max(math.dist(a, b) for a, b in zip(retest["positions"], selected["positions"], strict=True))
        later_old = sum(old[61:81]) / 20
        later_new = sum(new[61:81]) / 20
        checks = {
            "nativeBaselineReproduced171mmMiss": abs(old[-1] - .171) <= .005,
            "nativeBaselineMatchesMuJoCoWithin5mm": source_delta <= .005,
            "correctedFinalErrorBelow1mm": new[-1] <= .001,
            "correctedFinal200msInsideGoalAtAllSamples": max(new[-5:]) <= radius,
            "laterSamplesImproveByAtLeast1mm": later_new <= later_old - .001,
            "noSampleRegressesBeyond1mm": all(new_value <= old_value + .001 for new_value, old_value in zip(new, old, strict=True)),
            "freshRetestMatchesSelectedWithin10um": repeat_delta <= .00001,
            "correctedTrajectoryMatchesIndependentStandardWithin5mm": standard_delta <= .005,
            "correctionAcceptedAndGoalReached": report.get("accepted") is True and report.get("goalReached") is True,
        }
        result = {"schema": "brainsnn.genesis-reach.native-qualification.v1", "status": "completed",
                  "qualified": all(checks.values()), "backend": backend, "checks": checks,
                  "scope": "One authored fixed Reach scene and bounded position-command correction; not renderer, general robot, or physical qualification.",
                  "mujoco": runtime, "genesisVersion": correction.replay.ENGINE_VERSION,
                  "sourceArchiveSha256": source_sha, "sourceFile": "source.zip",
                  "correctionFile": "correction/correction.json",
                  "correctionSha256": correction.sha(correction.bounded_bytes(out / "correction/correction.json", correction.MAX_JSON)),
                  "baselineFinalErrorM": old[-1], "correctedFinalErrorM": new[-1],
                  "baselineMuJoCoMaxDeltaM": source_delta, "correctedStandardMaxDeltaM": standard_delta,
                  "retestMaxDeltaM": repeat_delta, "nativeSourceProcess": source_process,
                  "nativePhysicsExecuted": True, "cudaExecuted": backend == "cuda",
                  "physicalValidation": False, "renderedObservation": False, "learnedPolicyExecuted": False}
        correction.write_json(out / "qualification.json", result)
        return result
    except BaseException as error:
        correction.write_json(out / "qualification-failure.json", {
            "schema": "brainsnn.genesis-reach.native-qualification.v1", "status": "failed", "qualified": False,
            "stage": phase, "backend": backend, "failureType": type(error).__name__, "message": str(error)[:1000]})
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--backend", choices=("cpu", "cuda"), required=True)
    args = parser.parse_args()
    result = qualify(args.out, args.backend)
    print(json.dumps({"qualified": result["qualified"], "backend": args.backend,
                      "baselineFinalErrorM": result["baselineFinalErrorM"],
                      "correctedFinalErrorM": result["correctedFinalErrorM"],
                      "report": str(args.out / "qualification.json")}, indent=2))
    return 0 if result["qualified"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
