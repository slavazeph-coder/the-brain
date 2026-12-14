"""Only --live imports rclpy. No velocity publisher or direct motor interface."""
import json
import math
import secrets
import time

from control import Monitor, Pose, execute
from mission import require, strict_json


def decode_pose(msg):
    require(msg.header.frame_id == "map", "Incorrect pose frame")
    c = msg.pose.covariance
    p = msg.pose.pose.position
    q = msg.pose.pose.orientation
    require(all(map(math.isfinite, (q.x, q.y, q.z, q.w, p.x, p.y, p.z, *c))),
            "Nonfinite localization")
    require(abs(math.hypot(q.z, q.w)-1) < .001 and abs(q.x)+abs(q.y) < .01, "Invalid planar orientation")
    require(c[0] > 0 and c[7] > 0 and c[35] > 0 and abs(c[1]-c[6]) < 1e-9
            and c[0]*c[7] >= c[1]**2, "Invalid or unknown covariance")
    max_var = (c[0]+c[7]+math.hypot(c[0]-c[7], 2*c[1])) / 2
    t = msg.header.stamp
    return Pose(t.sec + t.nanosec/1e9, (p.x, p.y), 2*math.atan2(q.z, q.w),
                math.sqrt(max_var), math.sqrt(c[35]))


class Nav2Port:
    mode = "nav2"
    mono = staticmethod(time.monotonic)
    wall = staticmethod(time.time)

    def __init__(self, mission, review, node, rclpy):
        from action_msgs.msg import GoalStatus
        from geometry_msgs.msg import PoseWithCovarianceStamped
        from nav2_msgs.action import NavigateToPose
        from rclpy.action import ActionClient
        from std_msgs.msg import String

        self.node, self.ros, self.string = node, rclpy, String
        self.goal_type, self.codes = NavigateToPose.Goal, GoalStatus
        self.monitor = Monitor(mission, review, secrets.token_hex(16))
        self.client = ActionClient(node, NavigateToPose, "navigate_to_pose")
        self.output = node.create_publisher(String, "brainsnn/runner", 5)
        node.create_subscription(String, "brainsnn/interlock", self.on_heart, 5)
        node.create_subscription(PoseWithCovarianceStamped, "brainsnn/pose", self.on_pose, 5)
        self.ack = self.handle = self.result = None

    def on_heart(self, message):
        try:
            require(len(message.data) <= 4096, "Supervisor message too large")
            self.monitor.heartbeat(strict_json(message.data), self.wall())
        except Exception as exc:
            self.monitor.fault = f"Invalid supervisor message ({exc})"

    def on_pose(self, msg):
        try:
            self.monitor.position(decode_pose(msg), self.wall())
        except Exception as exc:
            self.monitor.fault = f"Invalid localization ({exc})"

    def ready(self):
        return (self.client.server_is_ready() and not self.node.get_parameter("use_sim_time").value
                and self.node.count_publishers("brainsnn/pose") == 1
                and self.node.count_publishers("brainsnn/interlock") == 1
                and self.node.count_publishers("brainsnn/runner") == 1
                and self.output.get_subscription_count() > 0)

    def publish(self, state):
        mon = self.monitor
        body = dict(schema="brainsnn.runner.v1", state=state, stamp_unix=self.wall(),
                    session=mon.session, robot_id=mon.review.robot, site_id=mon.review.site,
                    map_sha256=mon.review.map_hash, mission_sha256=mon.mission.digest)
        self.output.publish(self.string(data=json.dumps(body)))

    def poll(self, dt):
        self.ros.spin_once(self.node, timeout_sec=dt)

    def send(self, target, yaw, first, index):
        # Only the endpoint is sent. The commissioned Nav2 installation plans the path.
        self.ack = self.handle = self.result = None
        goal = self.goal_type()
        goal.pose.header.frame_id = "map"
        goal.pose.header.stamp = self.node.get_clock().now().to_msg()
        goal.pose.pose.position.x, goal.pose.pose.position.y = target
        goal.pose.pose.orientation.z = math.sin(yaw/2)
        goal.pose.pose.orientation.w = math.cos(yaw/2)
        self.ack = self.client.send_goal_async(goal)

    def status(self):
        if not self.ack.done():
            return "pending"
        if self.handle is None:
            self.handle = self.ack.result()
        if not self.handle.accepted:
            return "rejected"
        if self.result is None:
            self.result = self.handle.get_result_async()
        if not self.result.done():
            return "running"
        response = self.result.result()
        if response.status == self.codes.STATUS_SUCCEEDED and response.result.error_code == 0:
            return "succeeded"
        return f"failed (status {response.status}, code {response.result.error_code})"

    def cancel(self):
        # An operator stop may race an in-flight goal acceptance. Wait briefly
        # for that specific handle, then cancel it. Never cancel other clients.
        self.action_cancelled = False
        deadline = self.mono()+3
        try:
            if self.ack is None:
                return False
            while not self.ack.done() and self.mono() < deadline:
                self.poll(.02)
            if not self.ack.done():
                return False
            handle = self.ack.result()
            if not handle.accepted:
                return True
            result = self.result or handle.get_result_async()
            if not result.done():
                handle.cancel_goal_async()
                while not result.done() and self.mono() < deadline:
                    self.poll(.02)
            if not result.done():
                return False
            status = result.result().status
            self.action_cancelled = status == self.codes.STATUS_CANCELED
            return status in (
                self.codes.STATUS_CANCELED, self.codes.STATUS_ABORTED, self.codes.STATUS_SUCCEEDED)
        except Exception:
            return False


def run_live(mission, review, log, stopped):
    import rclpy
    from rclpy.signals import SignalHandlerOptions

    rclpy.init(args=[], signal_handler_options=SignalHandlerOptions.NO)
    node = None
    try:
        node = rclpy.create_node("brainsnn_mission_runner", namespace=f"/{review.robot}",
                                 use_global_arguments=False)
        execute(mission, review, Nav2Port(mission, review, node, rclpy), log, stopped)
    finally:
        if node is not None:
            node.destroy_node()
        rclpy.try_shutdown()
