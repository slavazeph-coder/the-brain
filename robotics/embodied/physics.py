"""Native, bounded physics backends for the embodied-control experiment.

The observations are modeled sensors derived from a physics engine. They are
not hardware measurements, calibrated taxel pressure, or biological activity.
"""
from __future__ import annotations

import hashlib
import importlib
import importlib.metadata
import json
import math
from pathlib import Path
import tempfile
import xml.etree.ElementTree as ET

MODEL_DIR = Path(__file__).with_name("models")
MUJOCO_MODEL = Path(__file__).resolve().parents[2] / "brainsnn-r3f-app/public/world/embodied-fixture.xml"
FRAME_ID = "embodied-fixture-z-up"
SOROSIMPP_REFERENCE_REVISION = "33be4e9ffa6e0feaaa5c3eb191f9210da0425125"


class BackendUnavailable(RuntimeError):
    """A requested native engine is not installed; never fall back silently."""


def _number(config, name, default, low, high):
    value = config.get(name, default)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite number")
    value = float(value)
    if not math.isfinite(value) or not low <= value <= high:
        raise ValueError(f"{name} must be between {low} and {high}")
    return value


def _config(config):
    if not isinstance(config, dict):
        raise ValueError("physics config must be an object")
    duration = _number(config, "durationS", 4, .5, 10)
    result = dict(
        durationS=duration,
        controlDtS=_number(config, "controlDtS", .02, .005, .05),
        massKg=_number(config, "massKg", .1, .03, .3),
        frictionBefore=_number(config, "frictionBefore", .65, .05, 1.5),
        frictionAfter=_number(config, "frictionAfter", .22, .05, 1.5),
        disturbanceAtS=_number(config, "disturbanceAtS", min(2, duration), .1, duration),
        maxGripN=_number(config, "maxGripN", 8, .1, 12),
        integrationDtS=_number(config, "integrationDtS", .001, .0005, .001),
    )
    result["visionEnabled"] = config.get("visionEnabled", True)
    if not isinstance(result["visionEnabled"], bool):
        raise ValueError("visionEnabled must be boolean")
    return result


def _native(module):
    try:
        return importlib.import_module(module)
    except (ImportError, OSError) as error:
        raise BackendUnavailable(f"Native {module} backend unavailable: {error}") from error


def _quaternion_from_rotation(rotation):
    """Return a normalized WXYZ quaternion from an actual native rotation."""
    m = [[float(rotation[i, j]) for j in range(3)] for i in range(3)]
    trace = m[0][0] + m[1][1] + m[2][2]
    if trace > 0:
        scale = 2 * math.sqrt(trace + 1)
        quaternion = [scale / 4, (m[2][1] - m[1][2]) / scale,
                      (m[0][2] - m[2][0]) / scale, (m[1][0] - m[0][1]) / scale]
    else:
        i = max(range(3), key=lambda index: m[index][index])
        j, k = (i + 1) % 3, (i + 2) % 3
        scale = 2 * math.sqrt(1 + m[i][i] - m[j][j] - m[k][k])
        quaternion = [(m[k][j] - m[j][k]) / scale, 0., 0., 0.]
        quaternion[i + 1] = scale / 4
        quaternion[j + 1] = (m[j][i] + m[i][j]) / scale
        quaternion[k + 1] = (m[k][i] + m[i][k]) / scale
    norm = math.sqrt(sum(component * component for component in quaternion))
    if not math.isfinite(norm) or norm < 1e-12:
        raise RuntimeError("Native link rotation cannot be represented by a finite quaternion")
    sign = -1 if quaternion[0] < 0 else 1
    return [sign * component / norm for component in quaternion]


def _contact_dot(a, b):
    # These are two- and three-component sensor vectors. Fix the product and
    # summation order so CPU-specific BLAS kernels cannot change a trace hash.
    total = 0.0
    for i in range(len(a)):
        total += float(a[i]) * float(b[i])
    return total


def _contact_norm(v):
    return math.sqrt(_contact_dot(v, v))


class MujocoEnvironment:
    """Two inward motor-driven jaws, each with a compliant hinge finger.

    The object starts on a support. From .70 to .90 s the support moves down.
    At disturbanceAtS the native geom friction changes. Only motor commands
    come from the controller; no object motion or grasp result is prescribed.
    """

    def __init__(self, config):
        self.config = _config(config)
        self.mj = _native("mujoco")
        self.np = _native("numpy")
        tree = ET.fromstring(MUJOCO_MODEL.read_text())
        tree.find("option").set("timestep", str(self.config["integrationDtS"]))
        tree.find(".//geom[@name='object_geom']").set("mass", str(self.config["massKg"]))
        tree.find("default/geom").set("friction", f"{self.config['frictionBefore']} 0.005 0.0001")
        for motor in tree.findall("actuator/motor"):
            motor.set("ctrlrange", f"0 {self.config['maxGripN']}")
        self.model_xml = ET.tostring(tree, encoding="unicode")
        self.model = self.mj.MjModel.from_xml_string(self.model_xml)
        self.data = self.mj.MjData(self.model)
        self._closed = False
        self.pad_ids = [self._id("geom", f"{side}_pad") for side in ("left", "right")]
        self.pad_bodies = [self._id("body", f"{side}_finger") for side in ("left", "right")]
        self.object_id = self._id("body", "object")
        self.object_geom = self._id("geom", "object_geom")
        self.object_qpos = int(self.model.jnt_qposadr[self._id("joint", "object_free")])
        self.flex_qpos = [int(self.model.jnt_qposadr[self._id("joint", f"{s}_flex")]) for s in ("left", "right")]
        self.slide_qpos = [int(self.model.jnt_qposadr[self._id("joint", f"{s}_slide")]) for s in ("left", "right")]
        self.support_mocap = int(self.model.body_mocapid[self._id("body", "support")])
        self._sites = [[self._id("site", f"{s}_{p}") for p in ("root", "taxel", "tip")] for s in ("left", "right")]
        self.reset(0)

    def _id(self, kind, name):
        obj = getattr(self.mj.mjtObj, "mjOBJ_" + kind.upper())
        index = self.mj.mj_name2id(self.model, obj, name)
        if index < 0:
            raise RuntimeError(f"Missing native fixture {kind}: {name}")
        return index

    def _check_open(self):
        if self._closed:
            raise RuntimeError("Physics environment is closed")

    def reset(self, seed=0):
        self._check_open()
        if isinstance(seed, bool) or not isinstance(seed, int) or not 0 <= seed <= 2**32 - 1:
            raise ValueError("seed must be an unsigned 32-bit integer")
        self.mj.mj_resetData(self.model, self.data)
        # A small retained initial perturbation, never a prescribed trajectory.
        self.data.qpos[self.object_qpos] = ((seed * 1664525 + 1013904223) & 0xffffffff) / 2**32 * .001 - .0005
        self.data.mocap_pos[self.support_mocap] = [0, 0, .065]
        self._set_friction(self.config["frictionBefore"])
        self.mj.mj_forward(self.model, self.data)
        return self._observe()

    def _set_friction(self, friction):
        for geom in [*self.pad_ids, self.object_geom]:
            self.model.geom_friction[geom, 0] = friction

    def step(self, grip_n, dt_s):
        self._check_open()
        if isinstance(grip_n, bool) or not isinstance(grip_n, (int, float)) or not math.isfinite(grip_n) or not 0 <= grip_n <= self.config["maxGripN"]:
            raise ValueError("grip effort is outside the configured finite action range")
        if isinstance(dt_s, bool) or not isinstance(dt_s, (int, float)) or not math.isfinite(dt_s) or not .005 <= dt_s <= .05:
            raise ValueError("control interval must be between .005 and .05 seconds")
        timestep = float(self.model.opt.timestep)
        count = int(round(dt_s / timestep))
        if abs(count * timestep - dt_s) > 1e-10:
            raise ValueError("control interval must contain an integer number of physics steps")
        if self.data.time + dt_s > self.config["durationS"] + 1e-8:
            raise ValueError("episode duration would be exceeded")
        self.data.ctrl[:] = grip_n
        for _ in range(count):
            before = float(self.data.time)
            progress = min(1., max(0., (before - .7) / .2))
            self.data.mocap_pos[self.support_mocap, 2] = .065 - .12 * progress
            self._set_friction(self.config["frictionAfter"] if before + 1e-10 >= self.config["disturbanceAtS"] else self.config["frictionBefore"])
            self.mj.mj_step(self.model, self.data)
            if self.data.time < before + timestep * .5 or not self.np.isfinite(self.data.qpos).all() or not self.np.isfinite(self.data.qvel).all():
                raise RuntimeError("Native MuJoCo integration failed or reset its clock")
        self.mj.mj_forward(self.model, self.data)
        return self._observe()

    def _velocity(self, body):
        velocity = self.np.zeros(6)
        # XBODY is centered at xpos; BODY is centered at the inertial COM xipos.
        self.mj.mj_objectVelocity(self.model, self.data, self.mj.mjtObj.mjOBJ_XBODY, body, velocity, 0)
        return velocity

    def _observe(self):
        np, data = self.np, self.data
        normal, shear, slip_sum = np.zeros(2), np.zeros(2), np.zeros(2)
        contacts = 0
        object_velocity = self._velocity(self.object_id)
        pad_velocity = [self._velocity(body) for body in self.pad_bodies]
        for index in range(data.ncon):
            contact = data.contact[index]
            geoms = (int(contact.geom1), int(contact.geom2))
            if self.object_geom not in geoms:
                continue
            for side, geom in enumerate(self.pad_ids):
                if geom not in geoms:
                    continue
                wrench = np.zeros(6)
                self.mj.mj_contactForce(self.model, data, index, wrench)
                force = max(0., float(wrench[0]))
                if force <= 1e-9:
                    continue
                normal[side] += force
                shear[side] += _contact_norm(wrench[1:3])
                object_point_v = object_velocity[3:] + np.cross(object_velocity[:3], contact.pos - data.xpos[self.object_id])
                pad_point_v = pad_velocity[side][3:] + np.cross(pad_velocity[side][:3], contact.pos - data.xpos[self.pad_bodies[side]])
                relative = object_point_v - pad_point_v
                axis = np.asarray(contact.frame).reshape(3, 3)[0]
                tangent_v = relative - axis * _contact_dot(relative, axis)
                slip_sum[side] += force * _contact_norm(tangent_v)
                contacts += 1
        fingers = [[data.site_xpos[index].tolist() for index in sites] for sites in self._sites]
        return dict(
            tS=round(float(data.time), 10), frameId=FRAME_ID,
            normalForceN=normal.tolist(), shearForceN=shear.tolist(),
            slipMps=[float(slip_sum[i] / normal[i]) if normal[i] > 1e-9 else 0. for i in range(2)],
            jointPositionRad=[float(data.qpos[index]) for index in self.flex_qpos],
            jointDisplacementM=[float(data.qpos[index]) for index in self.slide_qpos],
            taxelPositionsM=[points[1] for points in fingers], fingerPointsM=fingers,
            objectPositionM=data.xpos[self.object_id].tolist(),
            objectQuaternionWxyz=data.xquat[self.object_id].tolist(),
            objectVelocityMps=object_velocity[3:].tolist(),
            objectVisible=self.config["visionEnabled"], contactCount=contacts,
            supportPositionM=data.mocap_pos[self.support_mocap].tolist(),
        )

    def metadata(self):
        return dict(
            engine="mujoco", version=self.mj.__version__, physicsExecuted=bool(self.data.time > 0),
            taskId="compliant-grasp", frameId=FRAME_ID, axes="right-handed Z-up", units="metres",
            modelSha256=hashlib.sha256(self.model_xml.encode()).hexdigest(), modelXml=self.model_xml,
            integrationDtS=float(self.model.opt.timestep), supportWithdrawalS=[.7, .9],
            objectSizeM=[.036, .036, .05],
            contactModel="MuJoCo frictional contact; compliant jaw hinge springs",
            sensorModel="Ideal solver-derived normal/shear force; contact-point tangential relative speed; body-attached taxel sites",
            physicalRobot=False, calibratedHardware=False, biological=False,
        )

    def close(self):
        self._closed = True


class SorosimEnvironment:
    """Native SoRoSim++ version of the compliant-grasp task.

    Each jaw uses a constant-curvature Cosserat flexure and a rigid pad. This
    is a different discretization from the MuJoCo hinge fixture, not a claim
    of engine equivalence. The public Python API has no friction setter, so
    a material change transfers a native checkpoint into an otherwise equal
    second world. Both full models and the transition are retained in metadata.
    """

    def __init__(self, config):
        self.config = _config(config)
        self.srs = _native("sorosimpp")
        self.np = _native("numpy")
        self.version = importlib.metadata.version("sorosimpp")
        if self.version != "0.1.0":
            raise BackendUnavailable("SoRoSim++ adapter requires the qualified 0.1.0 API")
        extension = Path(_native("sorosimpp._sorosimpp").__file__)
        self._native_hashes = {extension.name: hashlib.sha256(extension.read_bytes()).hexdigest()}
        self._native_hashes.update({p.name: hashlib.sha256(p.read_bytes()).hexdigest()
                                   for p in extension.parent.glob("libcoal*") if p.is_file()})
        self._closed = False
        self._directory = tempfile.TemporaryDirectory(prefix="brainsnn-embodied-")
        self._path = Path(self._directory.name)
        self.bundle = {}
        for filename in ("compliant_grasp.urdf", "grasp_support.urdf"):
            self.bundle[filename] = (MODEL_DIR / filename).read_text()
        object_tree = ET.fromstring((MODEL_DIR / "grasp_object.urdf").read_text())
        object_tree.find(".//mass").set("value", str(self.config["massKg"]))
        inertia = object_tree.find(".//inertia")
        for axis in ("ixx", "iyy", "izz"):
            inertia.set(axis, str(float(inertia.get(axis)) * self.config["massKg"] / .1))
        self.bundle["grasp_object.urdf"] = ET.tostring(object_tree, encoding="unicode")
        for phase in ("Before", "After"):
            world = ET.fromstring((MODEL_DIR / "compliant_grasp.world").read_text())
            world.find(".//max_step_size").text = str(self.config["integrationDtS"])
            world.find(".//friction/coefficient").text = str(self.config["friction" + phase])
            self.bundle[phase.lower() + ".world"] = ET.tostring(world, encoding="unicode")
        for filename, content in self.bundle.items():
            (self._path / filename).write_text(content)
        self.reset(0)

    def _check_open(self):
        if self._closed:
            raise RuntimeError("Physics environment is closed")

    def reset(self, seed=0):
        self._check_open()
        if isinstance(seed, bool) or not isinstance(seed, int) or not 0 <= seed <= 2**32 - 1:
            raise ValueError("seed must be an unsigned 32-bit integer")
        pose = self.np.eye(4)
        pose[:3, 3] = [((seed * 1664525 + 1013904223) & 0xffffffff) / 2**32 * .001 - .0005, 0, .1]
        self._initial_pose = pose.tolist()
        self._simulations = [self.srs.Simulation(str(self._path / (phase + ".world")), poses={"block": pose}) for phase in ("before", "after")]
        first, second = self._simulations
        for name in ("n_dof", "n_inputs", "joint_names", "link_names", "input_names"):
            if getattr(first, name) != getattr(second, name):
                raise RuntimeError("Material variants do not share the same native state layout")
        self.sim = first
        self._transitioned = False
        self._grip_inputs = [self.sim.input_names.index(f"gripper/{side}_slide") for side in ("left", "right")]
        self._support_coordinate = self.sim.coordinates("support/withdraw")
        return self._observe()

    def step(self, grip_n, dt_s):
        self._check_open()
        if isinstance(grip_n, bool) or not isinstance(grip_n, (int, float)) or not math.isfinite(grip_n) or not 0 <= grip_n <= self.config["maxGripN"]:
            raise ValueError("grip effort is outside the configured finite action range")
        if isinstance(dt_s, bool) or not isinstance(dt_s, (int, float)) or not math.isfinite(dt_s) or not .005 <= dt_s <= .05:
            raise ValueError("control interval must be between .005 and .05 seconds")
        timestep = float(self.sim.dt)
        count = int(round(dt_s / timestep))
        if abs(count * timestep - dt_s) > 1e-10:
            raise ValueError("control interval must contain an integer number of physics steps")
        if self.sim.time + dt_s > self.config["durationS"] + 1e-8:
            raise ValueError("episode duration would be exceeded")
        for _ in range(count):
            before = float(self.sim.time)
            if not self._transitioned and before + 1e-10 >= self.config["disturbanceAtS"]:
                self._simulations[1].load_state(self.sim.save_state())
                self.sim = self._simulations[1]
                self._transitioned = True
            self.sim.u[self._grip_inputs] = grip_n
            command = self.np.array(self.sim.q)
            command[self._support_coordinate] = -.12 * min(1., max(0., (before - .7) / .2))
            self.sim.set_position_command(command)
            self.sim.step()
            if self.sim.time < before + timestep * .5 or not self.np.isfinite(self.sim.q).all() or not self.np.isfinite(self.sim.qd).all():
                raise RuntimeError("Native SoRoSim++ integration failed or reset its clock")
        return self._observe()

    def _point(self, link, local):
        pose = self.sim.link_pose(link)
        return (pose[:3, :3] @ self.np.asarray(local) + pose[:3, 3]).tolist()

    def _velocity(self, link, point):
        pose = self.sim.link_pose(link)
        local = self.sim.link_velocity(link)
        omega = pose[:3, :3] @ local[:3]
        linear = pose[:3, :3] @ local[3:]
        return linear + self.np.cross(omega, self.np.asarray(point) - pose[:3, 3])

    def _observe(self):
        np, sim = self.np, self.sim
        normal, shear, slip_sum = np.zeros(2), np.zeros(2), np.zeros(2)
        count = 0
        contact = sim.contacts()
        for index in range(len(contact)):
            names = (contact.name_A[index], contact.name_B[index])
            if "block/object" not in names:
                continue
            for side, label in enumerate(("left", "right")):
                pad = f"gripper/{label}_pad"
                if pad not in names:
                    continue
                force = np.asarray(contact.force[index])
                axis = np.asarray(contact.normal[index])
                fn = max(0., float(force @ axis))
                if fn <= 1e-9:
                    continue
                normal[side] += fn
                shear[side] += float(np.linalg.norm(force - fn * axis))
                point = contact.position[index]
                relative = self._velocity("block/object", point) - self._velocity(pad, point)
                slip_sum[side] += fn * float(np.linalg.norm(relative - axis * float(relative @ axis)))
                count += 1
        fingers, pad_boxes = [], []
        angles, slides = [], []
        for side, inward in (("left", 1), ("right", -1)):
            flex, pad = f"gripper/{side}_flex", f"gripper/{side}_pad"
            pad_pose = sim.link_pose(pad)
            pad_boxes.append(dict(
                side=side,
                positionM=(pad_pose[:3, :3] @ np.asarray([.03, 0, 0]) + pad_pose[:3, 3]).tolist(),
                quaternionWxyz=_quaternion_from_rotation(pad_pose[:3, :3]),
                sizeM=[.06, .042, .018],
            ))
            fingers.append([sim.link_pose(flex, X=0.)[:3, 3].tolist(), self._point(pad, [.025, 0, .009 * inward]), self._point(pad, [.06, 0, 0])])
            root_rotation = sim.link_pose(flex, X=0.)[:3, :3]
            tip_rotation = sim.link_pose(flex, X=.01)[:3, :3]
            relative_rotation = root_rotation.T @ tip_rotation
            # Use the actual flexure orientation, not a strain-basis coefficient.
            angles.append(math.atan2(float(relative_rotation[0, 2]), float(relative_rotation[0, 0])))
            slides.append(float(sim.q[sim.coordinates(f"gripper/{side}_slide")][0]))
        object_pose = sim.link_pose("block/object")
        position = object_pose[:3, 3]
        return dict(
            tS=round(float(sim.time), 10), frameId=FRAME_ID,
            normalForceN=normal.tolist(), shearForceN=shear.tolist(),
            slipMps=[float(slip_sum[i] / normal[i]) if normal[i] > 1e-9 else 0. for i in range(2)],
            jointPositionRad=angles, jointDisplacementM=slides,
            taxelPositionsM=[points[1] for points in fingers], fingerPointsM=fingers,
            geometry=dict(pads=pad_boxes),
            objectPositionM=position.tolist(), objectVelocityMps=self._velocity("block/object", position).tolist(),
            objectQuaternionWxyz=_quaternion_from_rotation(object_pose[:3, :3]),
            objectVisible=self.config["visionEnabled"], contactCount=count,
            supportPositionM=sim.link_pose("support/plate")[:3, 3].tolist(),
        )

    def metadata(self):
        model_bytes = json.dumps(self.bundle, sort_keys=True, separators=(",", ":")).encode()
        return dict(
            engine="sorosimpp", version=self.version, physicsExecuted=bool(self.sim.time > 0),
            taskId="compliant-grasp", frameId=FRAME_ID, axes="right-handed Z-up", units="metres",
            modelSha256=hashlib.sha256(model_bytes).hexdigest(), modelBundle=self.bundle,
            modelFormat="hurdf-world-bundle/v1", modelHashFormat="sha256 of UTF-8 compact key-sorted JSON bundle",
            referenceSourceRevision=SOROSIMPP_REFERENCE_REVISION,
            nativeLibrarySha256=self._native_hashes,
            integrationDtS=float(self.sim.dt), supportWithdrawalS=[.7, .9], objectSizeM=[.036, .036, .05],
            initialObjectPose=self._initial_pose,
            contactModel="SoRoSim++ ICF contact; constant-curvature Cosserat flexures",
            sensorModel="Ideal solver-derived normal/shear force; contact-point tangential relative speed; material-attached taxel frames",
            replayGeometry="Actual object rotation, oriented native pad boxes, finger pose polylines and material-attached taxels",
            materialTransition="Native state checkpoint transfer into identical before/after material worlds; solver warm starts reset",
            physicalRobot=False, calibratedHardware=False, biological=False,
        )

    def close(self):
        self._closed = True
        self._simulations = []
        self.sim = None
        self._directory.cleanup()


def create_environment(backend, config):
    if backend == "mujoco":
        return MujocoEnvironment(config)
    if backend == "sorosimpp":
        return SorosimEnvironment(config)
    raise ValueError("Unknown physics backend; choose mujoco or sorosimpp")
