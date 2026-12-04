"""Run an authored linear-elastic FEM benchmark and convert both runs for World Builder."""

from argparse import ArgumentParser
from contextlib import chdir
from hashlib import sha256
from importlib.metadata import version
from pathlib import Path
import json
import math

import meshio
import numpy as np
from scipy.sparse.linalg import splu
from skfem import Basis, BilinearForm, ElementTriP1, ElementVector, MeshTri, asm
from skfem.helpers import dot
from skfem.models.elasticity import lame_parameters, linear_elasticity

from convert_xdmf import convert_xdmf


LENGTH_M = 0.6
HEIGHT_M = 0.12
YOUNG_PA = 4e6
DENSITY_KG_M3 = 1000
POISSON_RATIO = 0
INITIAL_SPEED_M_S = 0.33
OMEGA_RAD_S = math.pi * math.sqrt(YOUNG_PA / DENSITY_KG_M3) / LENGTH_M
TIMES = np.linspace(0, 4 * math.pi / OMEGA_RAD_S, 61)
CASE_ID = "authored-elastic-bar-axial-mode-01"
FRAME_ID = "elastic-bar-xyz"


@BilinearForm
def body_mass(u, v, _):
    return DENSITY_KG_M3 * dot(u, v)


def solve(nx, ny, substeps):
    # Unit thickness, both ends fixed, traction-free lateral faces and no applied force after t=0.
    mesh = MeshTri.init_tensor(np.linspace(0, LENGTH_M, nx + 1), np.linspace(0, HEIGHT_M, ny + 1)).oriented()
    basis = Basis(mesh, ElementVector(ElementTriP1()))
    fixed = basis.get_dofs(lambda point: np.isclose(point[0], 0) | np.isclose(point[0], LENGTH_M)).all()
    free = np.setdiff1d(np.arange(basis.N), fixed)
    stiffness = asm(linear_elasticity(*lame_parameters(YOUNG_PA, POISSON_RATIO)), basis)[free][:, free]
    mass = asm(body_mass, basis)[free][:, free]
    step = TIMES[1] / substeps
    # The Newmark constant-average acceleration method has beta=1/4 and gamma=1/2.
    step_factor = splu((mass + 0.25 * step ** 2 * stiffness).tocsc())
    displacement = np.zeros(free.size)
    acceleration = np.zeros_like(displacement)
    initial_velocity = basis.zeros()
    initial_velocity[basis.nodal_dofs[0]] = INITIAL_SPEED_M_S * np.sin(math.pi * mesh.p[0] / LENGTH_M)
    velocity = initial_velocity[free]
    recorded = np.zeros((len(TIMES), mesh.nvertices, 3))
    initial_energy = 0.5 * (velocity @ (mass @ velocity))
    max_drift = 0.0
    for frame in range(1, len(TIMES)):
        for _ in range(substeps):
            predicted_position = displacement + step * velocity + 0.25 * step ** 2 * acceleration
            predicted_velocity = velocity + 0.5 * step * acceleration
            acceleration = step_factor.solve(-(stiffness @ predicted_position))
            displacement = predicted_position + 0.25 * step ** 2 * acceleration
            velocity = predicted_velocity + 0.5 * step * acceleration
        state = basis.zeros()
        state[free] = displacement
        recorded[frame, :, :2] = state[basis.nodal_dofs].T
        energy = 0.5 * (velocity @ (mass @ velocity) + displacement @ (stiffness @ displacement))
        max_drift = max(max_drift, abs(energy - initial_energy) / initial_energy)
    return mesh, recorded, float(max_drift)


def sample_reference(coarse, fine, result):
    fine_index = {tuple(np.round(point, 12)): index for index, point in enumerate(fine.p.T)}
    matching = [fine_index[tuple(np.round(point, 12))] for point in coarse.p.T]
    np.testing.assert_allclose(fine.p[:, matching], coarse.p, atol=1e-14, rtol=0)
    return result[:, matching]


def analytical_solution(points):
    result = np.zeros((len(TIMES), points.shape[0], 3))
    amplitude = (INITIAL_SPEED_M_S / OMEGA_RAD_S) * np.sin(OMEGA_RAD_S * TIMES)
    result[:, :, 0] = amplitude[:, None] * np.sin(math.pi * points[:, 0] / LENGTH_M)
    return result


def errors_m(left, right):
    norms = np.linalg.norm(left - right, axis=2)
    return {"rmsM": float(np.sqrt(np.mean(norms ** 2))), "maxM": float(np.max(norms))}


def export_run(output, role, label, mesh, values, order):
    inverse_order = np.argsort(order)
    points = np.column_stack((mesh.p.T, np.zeros(mesh.nvertices)))[order]
    triangles = inverse_order[mesh.t.T]
    reordered_values = values[:, order]
    source_name = f"{role}.xdmf"
    # meshio 5.3.5 writes the companion HDF5 into the current directory.
    with chdir(output), meshio.xdmf.TimeSeriesWriter(source_name) as writer:
        writer.write_points_cells(points, [("triangle", triangles)])
        for time, frame in zip(TIMES, reordered_values, strict=True):
            writer.write_data(float(time), point_data={"node_id": order + 1, "displacement": frame})
    converted = convert_xdmf(output / source_name, label=label, case_id=CASE_ID, frame_id=FRAME_ID,
                             source_type="external-fem", position_unit="m", displacement_unit="m", time_unit="s")
    np.testing.assert_array_equal([node["id"] for node in converted["nodes"]], (order + 1).astype(str))
    np.testing.assert_array_equal([node["restM"] for node in converted["nodes"]], points)
    np.testing.assert_array_equal(converted["triangles"], triangles)
    np.testing.assert_array_equal([frame["timeS"] for frame in converted["frames"]], TIMES)
    np.testing.assert_array_equal([frame["displacementsM"] for frame in converted["frames"]], reordered_values)
    return write_json(output / f"{role}.impact.json", converted)


def write_json(path, data):
    payload = (json.dumps(data, allow_nan=False, separators=(",", ":")) + "\n").encode()
    with path.open("xb") as stream:
        stream.write(payload)
    return {"name": path.name, "bytes": len(payload), "sha256": sha256(payload).hexdigest()}


def verify(output):
    coarse, candidate, candidate_drift = solve(12, 4, 1)
    fine, refined_result, reference_drift = solve(36, 12, 6)
    reference = sample_reference(coarse, fine, refined_result)
    oracle = analytical_solution(coarse.p.T)
    candidate_error = errors_m(candidate, oracle)
    reference_error = errors_m(reference, oracle)
    if not (reference_error["rmsM"] < candidate_error["rmsM"] and reference_error["maxM"] < 20e-6
            and candidate_error["maxM"] < 0.12e-3 and max(candidate_drift, reference_drift) < 2e-11):
        raise RuntimeError("The analytical error or energy check did not meet the authored benchmark bounds.")

    output.mkdir()
    reference_file = export_run(output, "reference", "Refined elastic FEM reference", coarse, reference,
                                np.arange(coarse.nvertices))
    candidate_file = export_run(output, "candidate", "Coarse elastic FEM candidate", coarse, candidate,
                                np.random.default_rng(31).permutation(coarse.nvertices))
    script = Path(__file__)
    receipt = {
        "schema": "brainsnn.elastic-bar-verification/v1",
        "caseId": CASE_ID,
        "scope": "Authored fixed-end linear-elastic vibration. No contact, material failure or physical observations.",
        "scriptSha256": sha256(script.read_bytes()).hexdigest(),
        "dependencies": {name: version(name) for name in ("scikit-fem", "scipy", "numpy", "meshio", "h5py")},
        "materialAndGeometry": {"lengthM": LENGTH_M, "heightM": HEIGHT_M, "unitThicknessM": 1,
                                "youngModulusPa": YOUNG_PA, "densityKgM3": DENSITY_KG_M3,
                                "poissonRatio": POISSON_RATIO, "initialVelocityAmplitudeMS": INITIAL_SPEED_M_S,
                                "boundaryConditions": "Both ends fixed, lateral faces traction-free"},
        "numerics": {"integrator": "Newmark constant-average acceleration, P1 triangle elements",
                     "candidateNativeNodes": int(coarse.nvertices), "referenceNativeNodes": int(fine.nvertices),
                     "candidateStepS": float(TIMES[1]), "referenceStepS": float(TIMES[1] / 6),
                     "commonNodes": int(coarse.nvertices), "commonTimes": len(TIMES),
                     "referenceSampling": "Coincident reference vertices without field interpolation",
                     "candidateNodeOrdering": "Deterministically permuted with identity and orientation preserved"},
        "analyticalSolution": "ux=(V0/omega)*sin(pi*x/L)*sin(omega*t), uy=uz=0, omega=(pi/L)*sqrt(E/rho)",
        "candidateVsAnalytical": candidate_error,
        "referenceVsAnalytical": reference_error,
        "candidateVsReference": errors_m(candidate, reference),
        "maximumRelativeEnergyDrift": {"candidate": candidate_drift, "reference": reference_drift},
        "convertedFiles": [reference_file, candidate_file],
    }
    write_json(output / "verification.json", receipt)
    return receipt


def main():
    parser = ArgumentParser(description=__doc__, epilog="Install dependencies from requirements-fem.txt first.")
    parser.add_argument("--out", required=True, type=Path, help="New output directory with an existing parent")
    arguments = parser.parse_args()
    output = arguments.out.absolute()
    if output.exists() or output.is_symlink() or not output.parent.is_dir():
        parser.error("--out must name a new directory with an existing parent.")
    receipt = verify(output)
    print(json.dumps(receipt["candidateVsReference"], indent=2))


if __name__ == "__main__":
    main()
