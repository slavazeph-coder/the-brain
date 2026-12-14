"""Shared state machine. The in-memory transport cannot import or connect to ROS."""
from dataclasses import dataclass
import math

from mission import number, Refusal, require, Review

MAX_AGE = .5
HEART_PERIOD = .1
ACK_TIMEOUT = 3.
GOAL_TIMEOUT = 180.
STALL_TIMEOUT = 12.


@dataclass(frozen=True)
class Pose:
    timestamp: float
    xy: tuple
    yaw: float
    xy_sd: float
    yaw_sd: float


class Monitor:
    """Latch any fault for this run. No implicit resume on recovery."""
    def __init__(self, mission, review, session):
        self.mission, self.review, self.session = mission, review, session
        self.pose = self.heart = self.fault = None
        self.prev = None
        self.seq = -1

    def heartbeat(self, packet, now):
        if self.fault:
            return
        r = self.review
        try:
            require(packet.get("schema") == "brainsnn.interlock.v1"
                    and packet.get("session") == self.session and packet.get("site_id") == r.site
                    and packet.get("robot_id") == r.robot and packet.get("map_sha256") == r.map_hash
                    and packet.get("mission_sha256") == self.mission.digest,
                    "Supervisor binding mismatch")
            seq = packet.get("seq")
            require(type(seq) is int and seq > self.seq, "Replayed supervisor heartbeat")
            stamp = number(packet.get("stamp_unix"), "supervisor timestamp", 0, 1e10)
            require(-.05 <= now-stamp <= MAX_AGE, "Stale supervisor heartbeat")
            require(self.heart is None or 0 < stamp-self.heart <= MAX_AGE,
                    "Supervisor timestamp gap or replay")
            for flag in ("permit", "route_clear", "localized", "drive_guard_ok"):
                require(packet.get(flag) is True, f"Supervisor denied {flag}")
            self.heart, self.seq = stamp, seq
        except Refusal as exc:
            self.fault = str(exc)

    def position(self, pose, now):
        if self.fault:
            return
        try:
            r, m = self.review, self.mission
            require(-.05 <= now-pose.timestamp <= MAX_AGE, "Stale localization")
            require(self.pose is None or pose.timestamp > self.pose.timestamp, "Out-of-order pose")
            require(math.isfinite(pose.yaw) and 0 < pose.xy_sd <= r.max_xy_sd and
                    0 < pose.yaw_sd <= r.max_yaw_sd, "Invalid pose or excessive uncertainty")
            r.in_zone(pose.xy, m.radius)
            p = r.from_map(pose.xy)
            if self.pose:
                dt = pose.timestamp-self.pose.timestamp
                require(dt <= MAX_AGE, "Localization timestamp gap")
                require(math.dist(self.pose.xy, pose.xy) <= m.speed*dt + r.pose_tolerance,
                        "Localization discontinuity")
            m.clear(self.prev or p, p)
            self.prev, self.pose = p, pose
        except Refusal as exc:
            self.fault = str(exc)

    def check(self, now):
        require(not self.fault, self.fault)
        require(now < self.review.expires, "Review expired")
        require(self.heart is not None and -.05 <= now-self.heart <= MAX_AGE, "Supervisor timeout")
        require(self.pose is not None and -.05 <= now-self.pose.timestamp <= MAX_AGE,
                "Localization timeout")
        return self.pose


class OperatorStop(Refusal):
    """Stop requested by the operator or the local cancellation latch."""


def execute(mission, review, port, log, stopped=lambda: False):
    timer, wall = port.mono, port.wall
    t0, unix0 = timer(), wall()
    last_tx = -float("inf")
    monitor = port.monitor
    active = False
    completed = False

    def guard(waiting=False):
        nonlocal last_tx
        now, epoch = timer(), wall()
        if stopped():
            raise OperatorStop("Operator stop")
        require(waiting or now-last_tx < MAX_AGE, "Runner heartbeat missed")
        require(abs((epoch-unix0)-(now-t0)) < .2, "Local clock changed")
        require(epoch < review.expires and now-t0 < review.expires-unix0, "Review expired")
        require(not monitor.fault, monitor.fault)
        if waiting:
            require(now-t0 < 10, "Waiting for local supervisor, pose or action server timed out")
            if now-last_tx >= HEART_PERIOD:
                port.publish("checking")
                last_tx = now
            if monitor.pose is None or monitor.heart is None or not port.ready():
                return None
        require(port.ready(), "Nav2 unavailable")
        pose = monitor.check(epoch)
        if not waiting and now-last_tx >= HEART_PERIOD:
            port.publish("running")
            last_tx = now
        return pose

    try:
        log("checking", mode=port.mode, mission_sha256=mission.digest)
        while (pose := guard(waiting=True)) is None:
            port.poll(.025)
        require(math.dist(pose.xy, review.to_map(mission.route[0])) <= review.pose_tolerance,
                "Robot is not at the approved starting position")
        require(abs(math.remainder(pose.yaw-review.start_yaw, math.tau)) <= review.max_yaw_sd,
                "Start heading mismatch")
        port.publish("running")
        last_tx = timer()
        first = 0
        for i, index in enumerate(mission.indices, start=1):
            target = review.to_map(mission.route[index])
            tail = next((q for q in reversed(mission.route[first:index])
                         if math.dist(q, mission.route[index]) > 1e-6), None)
            require(tail is not None, "Zero-length goal")
            if review.goal_yaws:
                yaw = review.goal_yaws[i-1]
            else:
                tx, ty = review.to_map(tail)
                yaw = math.atan2(target[1]-ty, target[0]-tx)
            log("dispatch", goal=i, xy=target, yaw=yaw)
            guard()
            active = True
            port.send(target, yaw, first, index)
            sent = best_time = timer()
            best_distance = float("inf")
            update = sent
            while True:
                port.poll(.025)
                pose = guard()
                state = port.status()
                now = timer()
                delta = math.dist(target, pose.xy)
                # Offline playback follows a known polyline. Long detours may move away
                # from the endpoint while the remaining path length decreases.
                # Nav2 chooses its own path, so keep its independent endpoint check.
                progress_distance = port.remaining if type(port) is Replay else delta
                if progress_distance < best_distance-.03:
                    best_distance, best_time = progress_distance, now
                if now >= update:
                    log("pose", goal=i, xy=pose.xy, world_xz=review.from_map(pose.xy),
                        pose_stamp_s=pose.timestamp, remaining_m=round(delta, 3))
                    update = now+.5
                require(now-sent < GOAL_TIMEOUT, "Goal timeout")
                if state == "succeeded":
                    require(delta <= review.pose_tolerance, "Success pose disagrees with goal")
                    require(abs(math.remainder(pose.yaw-yaw, math.tau)) <= review.max_yaw_sd,
                            "Success heading disagrees with approved goal")
                    active = False
                    log("arrived", goal=i, xy=pose.xy, world_xz=review.from_map(pose.xy),
                        pose_stamp_s=pose.timestamp)
                    break
                require(state in ("pending", "running"), f"Nav2 action {state}")
                require(state != "pending" or now-sent < ACK_TIMEOUT, "Goal acknowledgement timeout")
                require(now-best_time < STALL_TIMEOUT, "No progress toward goal")
            first = index
        completed = True
    finally:
        try:
            port.publish("finished" if completed else "stop")
        finally:
            if active:
                confirmed = port.cancel()
                log("action_cancel", terminal_state_confirmed=confirmed,
                    action_cancelled=getattr(port, "action_cancelled", False))
                if not confirmed:
                    raise Refusal("Cancellation unconfirmed. Use the independent site stop immediately")
    log("complete", goals=len(mission.indices), mode=port.mode)


class Replay:
    """Virtual time and exact preview positions. No Nav2 or hardware emulation."""
    mode = "offline"
    def __init__(self, mission):
        self.t = 0.
        self.yaw = 0.
        self.m = mission
        self.r = Review("simulation", "replay", "none", 0., 0., 0., 0.,
                        (), (0., -mission.depth, mission.width, 0.), 24*3600, .05, .05, .1)
        self.monitor = Monitor(mission, self.r, "offline")
        self.current = self.r.to_map(mission.route[0])
        self.index, self.end = 0, 0
        self.remaining = 0.
        self.running = False

    def mono(self):
        return self.t

    wall = mono

    def ready(self):
        return True

    def publish(self, state):
        self.running = state == "running"

    def send(self, target, yaw, first, index):
        self.yaw = yaw
        self.index = first
        self.end = index
        self.remaining = sum(math.dist(self.m.route[i], self.m.route[i+1])
                             for i in range(first, index))

    def advance(self, dt):
        left = self.m.speed * dt
        while self.index < self.end and left > 0:
            goal = self.r.to_map(self.m.route[self.index+1])
            dist = math.dist(self.current, goal)
            self.remaining = max(0., self.remaining-min(dist, left))
            if dist <= left:
                self.current = goal
                left -= dist
                self.index += 1
            else:
                self.current = tuple(a+(b-a)*left/dist for a, b in zip(self.current, goal))
                break

    def poll(self, dt):
        self.t += dt
        self.advance(dt)
        self.monitor.heartbeat(dict(schema="brainsnn.interlock.v1", session="offline",
                                    seq=self.monitor.seq+1, stamp_unix=self.t,
                                    robot_id=self.r.robot, site_id=self.r.site, map_sha256=self.r.map_hash,
                                    mission_sha256=self.m.digest, permit=True, route_clear=True,
                                    localized=True, drive_guard_ok=True), self.t)
        self.monitor.position(Pose(self.t, self.current, self.yaw, .01, .01), self.t)

    def status(self):
        return "succeeded" if self.index == self.end else "running"

    def cancel(self):
        return True
