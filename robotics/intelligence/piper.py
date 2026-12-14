"""Optional position-only MuJoCo reach test. No controllers, meshes or motion output."""
from __future__ import annotations

import hashlib

import numpy as np

from .planner import MAX_STEPS

SOURCE_REVISION = "c78175e250ba36b0c131b8886bdce64eb77bb22a"
SOURCE_SHA256 = "acda99733d0fc09ec8f750cf14dd8e1548414d4e51ec670c8ed88def3b410a97"
TOLERANCE_M = .001

# Six arm bodies adapted from google-deepmind/mujoco_menagerie agilex_piper/piper.xml
# Copyright (c) 2024 RosenYin. MIT license included in piper-LICENSE.txt.
# The fixed site uses the common link7/link8 origin in link6 coordinates.
_CHAIN = """
<mujoco model="PiPER reach study">
  <compiler angle="radian" />
  <worldbody>
    <body name="link1" pos="0 0 0.123" quat="0.707105 0 0 -0.707108">
      <joint name="joint1" axis="0 0 1" range="-2.618 2.618" />
      <inertial pos="0.00131676 0.000310289 -0.00922875" quat="0.557105 0.432155 0.377373 0.600388" mass="0.097868" diaginertia="9.25942e-05 8.3083e-05 7.69469e-05" />
      <body name="link2" quat="0.499998 0.5 -0.500002 -0.5">
        <joint name="joint2" axis="0 0 1" range="0 3.14" />
        <inertial pos="0.148794 -0.00242027 0.00175155" quat="-0.0249063 0.70684 0.00803509 0.706889" mass="0.290889" diaginertia="0.00177549 0.00173142 0.00014552" />
        <body name="link3" pos="0.28358 0.028726 0" quat="0.998726 0 0 0.0504536">
          <joint name="joint3" pos="0 0 0" axis="0 0 1" range="-2.697 0" />
          <inertial pos="-0.0996835 0.0349477 0.000508026" quat="0.0777021 0.702287 -0.0990541 0.700674" mass="0.290848" diaginertia="0.000241946 0.000222224 0.000100384" />
          <body name="link4" pos="-0.24221 0.068514 0" quat="0.544767 -0.544769 -0.450809 0.450808">
            <joint name="joint4" axis="0 0 1" range="-1.832 1.832" />
            <inertial pos="0.000276465 -0.00102804 -0.00472831" quat="0.492305 0.505285 0.503294 0.499017" mass="0.127087" diaginertia="4.87057e-05 4.10595e-05 3.82001e-05" />
            <body name="link5" quat="0.707105 0.707108 0 0">
              <joint name="joint5" axis="0 0 1" range="-1.22 1.22" />
              <inertial pos="8.82262e-05 0.0566829 -0.0019612" quat="0.507447 0.490986 0.506887 0.494466" mass="0.144711" diaginertia="0.001 0.001 0.001" />
              <body name="link6" pos="0 0.091 0.0014165" quat="0 0 -0.707105 -0.707108">
                <joint name="joint6" axis="0 0 1" range="-3.14 3.14" />
                <inertial pos="0.0010312 0.0121761 0.0315481" quat="0.0230402 0.707091 0.0373344 0.70576" mass="1.2" diaginertia="0.001 0.001 0.001" />
                <site name="tip" pos="0 0 0.13503" />
              </body>
            </body>
          </body>
        </body>
      </body>
    </body>
  </worldbody>
</mujoco>
"""


def _point(p):
    if (not isinstance(p, list) or len(p) != 3
            or any(type(x) not in (float, int) or not -3 <= x <= 3 for x in p)):
        raise ValueError("Expected three coordinates in metres within ±3")
    return np.array(p, dtype=np.float64)


def _solve(mj, model, data, target, iterations):
    """Damped Jacobian inverse with bounded increments and joint projection."""
    jac = np.zeros((3, model.nv))
    ridge = np.eye(3) * .01**2
    low, high = model.jnt_range.T
    best = float("inf")
    for _ in range(iterations):
        mj.mj_forward(model, data)
        error = target - data.site_xpos[0]
        best = min(best, float(np.linalg.norm(error)))
        if best <= TOLERANCE_M:
            break
        mj.mj_jacSite(model, data, jac, None, 0)
        step = jac.T @ np.linalg.solve(jac @ jac.T + ridge, error)
        data.qpos[:] = np.clip(data.qpos + step / max(1., np.max(np.abs(step)) / .20), low, high)
    return best


def check(actions: list, base_m: list) -> dict:
    """Check every XYZ sample until the first unresolved target. Grip is unmodeled."""
    import mujoco

    base = _point(base_m)
    if not isinstance(actions, list) or not 1 <= len(actions) <= MAX_STEPS+1:
        raise ValueError("Expected action rows and optional initial state")
    targets = []
    for row in actions:
        if (not isinstance(row, list) or len(row) != 4
                or type(row[3]) not in (int, float) or row[3] not in (0, 1)):
            raise ValueError("Expected a tabletop action")
        targets.append(_point(row[:3]) - base)

    model = mujoco.MjModel.from_xml_string(_CHAIN)
    data = mujoco.MjData(model)
    data.qpos[:] = [0, 1.57, -1.3485, 0, 0, 0]  # arm portion of upstream home
    worst = 0.
    failed = None
    for index, target in enumerate(targets):
        residual = _solve(mujoco, model, data, target, 80 if index == 0 else 25)
        worst = max(worst, residual)
        if residual > TOLERANCE_M:
            failed = index
            break
    return {
        "passed": failed is None, "reason": "ok" if failed is None else "ik_unresolved",
        "base_m": base.tolist(), "max_residual_m": worst, "tolerance_m": TOLERANCE_M,
        "samples": len(targets), "checked": index+1, "failed_sample": failed,
        "simulation_only": True, "position_only": True, "link_collisions_checked": False,
        "profile": "agilex_piper_finger_origin", "mujoco": mujoco.__version__,
        "source_revision": SOURCE_REVISION, "source_sha256": SOURCE_SHA256,
        "chain_sha256": hashlib.sha256(_CHAIN.encode()).hexdigest(),
    }
