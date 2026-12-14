"""No ROS import, network, motor interface or on-robot dependency."""
import json
import math
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace as Params
import unittest
from unittest.mock import MagicMock

from mission import Refusal, parse_mission, parse_review, strict_json
from control import execute, Monitor, Pose, Replay
from nav2_port import Nav2Port, decode_pose

HERE = Path(__file__).resolve().parent
SAMPLE = (HERE / "sample.json").read_bytes()


def raw(value):
    return json.dumps(value).encode()


def review_doc(m):
    return dict(schema="brainsnn.local-review.v1", approved=True,
                robot_id="demo", site_id="room", frame="map", map_sha256="aa34"*16,
                mission_sha256=m.digest, expires_unix=900,
                bounds_xy=[0., -8., 13., 0.], yaw_rad=0., top_left_x=0., top_left_y=0.,
                start_yaw_rad=0., goal_yaws_rad=[0.]*len(m.indices), tolerance_m=.10, max_xy_sd_m=.05, max_yaw_sd_rad=.05,
                profile=dict(schema="brainsnn.follower-profile.v1", reviewed=True,
                             robot_id="demo", model_id=m.model, width_m=m.body_width,
                             depth_m=m.body_depth, safety_margin_m=m.margin,
                             footprint_radius_m=m.radius-m.margin, max_speed_m_s=.8))


class Contracts(unittest.TestCase):
    def setUp(self):
        self.doc = strict_json(SAMPLE)
        self.doc["world"]["provenance"] = "observed"
        self.doc["source"] = "survey"
        self.m = parse_mission(raw(self.doc))
        self.approval = review_doc(self.m)

    def review(self):
        return parse_review(raw(self.approval), self.m, "demo", "room", 100.)

    def test_default_replay(self):
        r = subprocess.run([sys.executable, str(HERE / "runner.py"), str(HERE / "sample.json")],
                           capture_output=True, check=True)
        events = [json.loads(line) for line in r.stdout.splitlines()]
        self.assertEqual(events[-1]["mode"], "offline")
        self.assertEqual(events[-1]["goals"], 2)
        self.assertEqual([e["xy"] for e in events if e["event"] == "arrived"],
                         [[1.5, -4.], [10., -4.]])

    def test_game_cannot_drive(self):
        for provenance in ("observed", "authored", "generated"):
            self.doc["world"]["provenance"] = provenance
            self.doc["source"] = "game"
            self.m = parse_mission(raw(self.doc))
            self.approval = review_doc(self.m)
            with self.assertRaisesRegex(Refusal, "survey"):
                self.review()

    def test_impersonation(self):
        for provenance in ("authored", "generated"):
            self.doc["world"]["provenance"] = provenance
            with self.assertRaisesRegex(Refusal, "provenance"):
                parse_mission(raw(self.doc))

    def test_strict_parsing(self):
        for invalid in (b'{"x":1,"x":2}', b'{"x":NaN}', b'{"x":1e999}', b'[1]', b''):
            with self.assertRaises(Refusal):
                strict_json(invalid)
        for flag in ("scaleReviewed", "mapReviewed"):
            self.doc["world"][flag] = 1
            with self.assertRaises(Refusal):
                parse_mission(raw(self.doc))
            self.doc["world"][flag] = True
        self.doc["motionAuthorized"] = True
        with self.assertRaises(Refusal):
            parse_mission(raw(self.doc))

    def test_geometry(self):
        for kind in ("unknown", "no-go", "obstacle"):
            self.doc["world"]["objects"][0].update(kind=kind, z=3.5)
            with self.assertRaisesRegex(Refusal, "obstacle"):
                parse_mission(raw(self.doc))

    def test_edges_clearance(self):
        self.doc["route"][1]["x"] = .01
        self.doc["goals"][0]["x"] = .01
        with self.assertRaisesRegex(Refusal, "bounds"):
            parse_mission(raw(self.doc))

    def test_polygon(self):
        self.doc["world"]["floor"] = [[0,0],[13,0],[13,8],[0,8]]
        self.m = parse_mission(raw(self.doc))
        self.approval = review_doc(self.m)
        self.review()
        self.doc["world"]["floor"][0] = [0.1, 0.1]
        self.m = parse_mission(raw(self.doc))
        self.approval = review_doc(self.m)
        with self.assertRaisesRegex(Refusal, "rectangular"):
            self.review()
        self.doc["world"]["floor"][2:2] = [[13,2],[6,2],[6,6],[13,6]]
        with self.assertRaisesRegex(Refusal, "floor"):
            parse_mission(raw(self.doc))

    def test_inconsistent_goals(self):
        for i in (0, 1):
            self.doc["goals"][i]["x"] += .1
            with self.assertRaises(Refusal):
                parse_mission(raw(self.doc))
            self.doc["goals"][i]["x"] -= .1

    def test_transform(self):
        r = self.review()
        self.assertEqual(r.to_map((3, 4)), (3, -4))
        self.approval.update(top_left_x=100, top_left_y=50, yaw_rad=math.pi/2,
                             bounds_xy=[100, 50, 108, 63])
        r = self.review()
        self.assertEqual(r.to_map((3, 4)), (104., 53.))
        self.assertLess(math.dist(r.from_map((104, 53)), (3, 4)), 1e-7)

    def test_outside_zone(self):
        self.approval["bounds_xy"][2] = 10.2
        with self.assertRaisesRegex(Refusal, "operating"):
            self.review()

    def test_review_binds_file(self):
        self.m = parse_mission(raw(self.doc) + b' ')
        with self.assertRaisesRegex(Refusal, "digest"):
            self.review()

    def test_wrong_review(self):
        for k, v in (("site_id", "wrong"), ("robot_id", "wrong"), ("approved", 1),
                     ("expires_unix", 99), ("expires_unix", 4000), ("frame", "odom"),
                     ("map_sha256", "")):
            self.approval = review_doc(self.m)
            self.approval[k] = v
            with self.assertRaises(Refusal, msg=k):
                self.review()

    def test_profile(self):
        for k, v in (("width_m", .77), ("depth_m", .80), ("footprint_radius_m", .20),
                     ("safety_margin_m", .2), ("max_speed_m_s", .10), ("reviewed", False),
                     ("robot_id", "other"), ("model_id", "other")):
            self.approval = review_doc(self.m)
            self.approval["profile"][k] = v
            with self.assertRaises(Refusal, msg=k):
                self.review()


class Failures(unittest.TestCase):
    def setUp(self):
        self.m = parse_mission(SAMPLE)
        self.port = Replay(self.m)
        self.mon = self.port.monitor
        self.log = MagicMock()
        self.port.cancel = MagicMock(return_value=True)
        self.port.send = MagicMock(wraps=self.port.send)

    def run_fault(self, reason, active=True, stop=lambda: False):
        with self.assertRaisesRegex(Refusal, reason):
            execute(self.m, self.port.r, self.port, self.log, stop)
        self.assertFalse(self.port.running)
        self.assertEqual(self.port.cancel.call_count, int(active))
        self.assertEqual(self.port.send.call_count, int(active))

    def test_operator_stop(self):
        self.run_fault("Operator stop", stop=lambda: self.port.t > .2)

    def test_early_stop(self):
        self.run_fault("Operator stop", False, stop=lambda: True)

    def test_lost_localization(self):
        orig = self.mon.position
        self.mon.position = lambda p, t: orig(p, t) if t < .1 else None
        self.run_fault("Localization timeout")

    def test_stale_localization(self):
        self.mon.position = lambda p, t: Monitor.position(self.mon, p, t+1)
        self.run_fault("Stale localization", False)

    def test_implausible_uncertainty(self):
        self.mon.position = lambda p, t: Monitor.position(self.mon, Pose(t, p.xy, 0, .3, .3), t)
        self.run_fault("uncertainty", False)

    def test_lost_supervisor(self):
        orig = self.mon.heartbeat
        self.mon.heartbeat = lambda p, t: orig(p, t) if t < .10 else None
        self.run_fault("Supervisor timeout")

    def deny(self, key, value, msg):
        orig = self.mon.heartbeat
        self.mon.heartbeat = lambda p, t: orig({**p, key:value} if t > .1 else p, t)
        self.run_fault(msg)

    def test_blocked(self):
        self.deny("route_clear", False, "route_clear")

    def test_wrong_map(self):
        self.deny("map_sha256", "other", "binding")

    def test_stale_session(self):
        self.deny("session", "previous", "binding")

    def test_replay(self):
        self.deny("seq", 0, "Replayed")

    def test_interlock_lost(self):
        self.deny("drive_guard_ok", False, "drive_guard")

    def test_action_rejected(self):
        self.port.status = lambda: "rejected"
        self.run_fault("rejected")

    def test_action_acceptance_stuck(self):
        self.port.status = lambda: "pending"
        self.run_fault("acknowledgement timeout")

    def test_server_unavailable(self):
        self.port.ready = lambda: False
        self.run_fault("timed out", False)

    def test_no_progress(self):
        self.port.advance = lambda _dt: None
        self.run_fault("No progress")

    def test_cancellation_failure(self):
        self.port.cancel.return_value = False
        self.run_fault("Cancellation unconfirmed", stop=lambda: self.port.t > .1)

    def test_unexpected_success(self):
        self.port.status = lambda: "succeeded"
        self.run_fault("Success pose")

    def test_misalignment(self):
        self.port.current = (1.7, -3.5)
        self.run_fault("starting position", False)

    def test_bad_heading(self):
        self.mon.position = lambda p, t: Monitor.position(self.mon, Pose(t,p.xy,3.,.01,.01), t)
        self.run_fault("heading mismatch", False)

    def test_bad_arrival_heading(self):
        def send(*args):
            self.port.index = args[2]
            self.port.end = args[3]
            self.port.yaw = 0.
        self.port.send.side_effect = send
        self.run_fault("Success heading")

    def test_expiry_during_run(self):
        self.port.wall = lambda: self.port.r.expires - .2 + self.port.t
        self.port.monitor.check = lambda t: self.port.monitor.pose
        self.run_fault("Review expired")

    def test_out_of_bounds(self):
        self.port.advance = lambda t: setattr(self.port, "current", (-5., 0.)) if self.port.t > .1 else None
        self.run_fault("operating area")

    def test_clock_jump(self):
        self.port.wall = lambda: self.port.t + float(self.port.t > .10)
        self.run_fault("clock changed")


class Transport(unittest.TestCase):
    def setUp(self):
        self.port = object.__new__(Nav2Port)
        self.port.codes = Params(STATUS_SUCCEEDED=4, STATUS_CANCELED=5, STATUS_ABORTED=6)
        self.port.handle = None
        self.port.result = None
        self.port.ack = MagicMock()
        self.handle = self.port.ack.result.return_value
        self.result = self.handle.get_result_async.return_value
        self.result.result.return_value = Params(status=4, result=Params(error_code=0))

    def test_action_status(self):
        self.port.ack.done.return_value = False
        self.assertEqual(self.port.status(), "pending")
        self.port.ack.done.return_value = True
        self.handle.accepted = False
        self.assertEqual(self.port.status(), "rejected")
        self.handle.accepted = True
        self.result.done.return_value = False
        self.assertEqual(self.port.status(), "running")
        self.result.done.return_value = True
        self.assertEqual(self.port.status(), "succeeded")
        self.result.result.return_value.result.error_code = 42
        self.assertIn("failed", self.port.status())

    def test_late_acceptance_cancel(self):
        self.port.ack.done.side_effect = [False, True, True]
        self.port.poll = MagicMock()
        self.handle.accepted = True
        self.result.done.side_effect = [False, False, True, True]
        self.result.result.return_value.status = 5
        self.assertTrue(self.port.cancel())
        self.handle.cancel_goal_async.assert_called_once()

    def test_message_format(self):
        self.port.client = MagicMock()
        self.port.node = MagicMock()
        self.port.goal_type = MagicMock()
        self.port.send((1., -2.), math.pi/2, 0, 1)
        msg = self.port.client.send_goal_async.call_args.args[0]
        self.assertEqual(msg.pose.header.frame_id, "map")
        self.assertEqual(msg.pose.pose.position.y, -2.)
        self.assertAlmostEqual(msg.pose.pose.orientation.z, math.sqrt(.5))

    def test_pose_decode(self):
        c = [0.]*36
        c[0], c[7], c[35] = .001, .002, .003
        q = Params(w=1., z=0., x=0., y=0.)
        msg = Params(header=Params(frame_id="map", stamp=Params(sec=100, nanosec=100_000_000)),
                     pose=Params(covariance=c, pose=Params(position=Params(x=2.,y=3.,z=0.),
                                                          orientation=q)))
        self.assertAlmostEqual(decode_pose(msg).timestamp, 100.1)
        self.assertAlmostEqual(decode_pose(msg).xy_sd, math.sqrt(.002))
        msg.header.frame_id = "odom"
        with self.assertRaises(Refusal):
            decode_pose(msg)


if __name__ == "__main__":
    unittest.main()
