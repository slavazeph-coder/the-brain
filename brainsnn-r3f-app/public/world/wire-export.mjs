// Wire a robot brain: take the wired brain out of the game. Four files, one controller:
//   brain.json          the wires, the neuron model and a self-test, for any language
//   wired_brain.py      pure Python 3 (Raspberry Pi or any computer), no packages needed
//   wired_brain.ino     Arduino sketch for a two-wheel kit: 3 HC-SR04 distance sensors, 2 light sensors, a motor driver
//   wired_brain_ros2.py ROS 2 node: /scan in, /cmd_vel out, needs wired_brain.py beside it
// Every file carries the same self-test: a fixed run of senses and the wheel commands the browser produced for them.
// The neuron arithmetic uses only + - * / on the literal constants below, so CPython and 64-bit C++ match exactly.
import { BRAIN, BODY, NEURONS, INPUTS, INDEX, cleanWires, encodeWires, selftestInputs, selftestOutputs } from './wire-core.mjs';

export const GAME_URL = 'https://www.brainsnn.com/world/wire.html';
const SIM_ONLY = 'Tested in the BrainSNN game simulator only. It has not driven a real robot.';

// Shortest text that reads back as the same double in JS, Python and C++.
const num = x => { const s = String(x); return /[.eE]/.test(s) ? s : `${s}.0`; };
const label = w => `${NEURONS[INDEX[w.from]].name} -> ${NEURONS[INDEX[w.to]].name}: ${w.weight > 0 ? 'push' : 'hold back'} ${Math.abs(w.weight)}`;

export function exportBundle(wires, results = null) {
  const clean = cleanWires(wires);
  return {
    'brain.json': JSON.stringify(brainFile(clean, results), null, 2) + '\n',
    'wired_brain.py': pythonController(clean),
    'wired_brain.ino': arduinoSketch(clean),
    'wired_brain_ros2.py': ros2Node(clean),
  };
}

export function brainFile(wires, results = null, steps = 120) {
  const clean = cleanWires(wires), inputs = selftestInputs(steps);
  return {
    schema: 'brainsnn.wired-brain.v1',
    game: GAME_URL,
    code: encodeWires(clean),
    tested: SIM_ONLY,
    neurons: NEURONS.map(({ id, kind, name }) => ({ id, kind, name })),
    wires: clean,
    model: {
      ...BRAIN, threshold: 1, reset: 0, dt_s: 0.001, control_period_s: BODY.control,
      neuron_order: 'inputs, helpers, wheels as listed; each 1 ms step updates every neuron, decays every synapse, then delivers spikes',
      input_current: 'inputBias + inputGain * sense, sense clamped to 0..1; go is always 1',
      wheel_command: 'min(1, trace / fullSpeedHz), 0..1, forward only',
    },
    senses: {
      angles: 'degrees from the nose; negative is the robot\'s left',
      wall_angles_deg: BODY.nearAngles, wall_range_m: BODY.nearRange,
      wall_rule: 'sense = clamp((range - distance_from_robot_edge) / range, 0, 1)',
      eye_angles_deg: BODY.eyeAngles,
      eye_rule: 'eye = ((1 + cos(bearing - eye_angle)) / 2)^2 * (0.25 + 0.75 / (1 + (distance / 1.5)^2)), bearing positive to the right',
    },
    game_body: { radius_m: BODY.radius, wheel_base_m: BODY.wheelBase, max_wheel_speed_mps: BODY.maxSpeed },
    ...(results ? { results } : {}),
    selftest: { inputs_order: INPUTS, inputs, outputs: selftestOutputs(clean, inputs) },
  };
}

function rows(list, open, close, indent = '    ') {
  return list.map(r => `${indent}${open}${r.map(num).join(', ')}${close},`).join('\n');
}

export function pythonController(wires, steps = 120) {
  const clean = cleanWires(wires), inputs = selftestInputs(steps), outputs = selftestOutputs(clean, inputs);
  const k = BRAIN;
  return `#!/usr/bin/env python3
"""A robot brain wired in BrainSNN's game "Wire a robot brain" (${GAME_URL}).

Brain code: ${encodeWires(clean) || '(no wires)'}
${clean.map(w => `  ${label(w)}`).join('\n') || '  (no wires: the wheels never turn)'}

This file is the whole controller: ${NEURONS.length} leaky integrate-and-fire neurons, stepped every 1 ms and read
out every 20 ms as two wheel commands from 0 (stopped) to 1 (full speed, forward). Run this file to check that it
reproduces the game's numbers exactly.

${SIM_ONLY}
Before a real robot moves: lift its wheels off the ground for the first run, keep a stop switch in reach and
start with a low top speed.

Use:
    from wired_brain import WiredBrain, nearness, light_eye
    brain = WiredBrain()
    every 20 ms:
        left, right = brain.step({"lightL": ..., "lightR": ..., "nearL": ..., "nearF": ..., "nearR": ...})

Senses, each 0..1 ("go" is always 1):
    nearL, nearF, nearR   wall senses 40 degrees left, straight ahead, 40 degrees right: nearness(metres)
    lightL, lightR        light eyes 30 degrees left and right: light_eye(bearing, metres, eye_deg)
"""
import math

INPUTS = (${INPUTS.map(id => `"${id}"`).join(', ')})
NEURONS = (${NEURONS.map(n => `"${n.id}"`).join(', ')})
WHEEL_L, WHEEL_R = ${INDEX.wheelL}, ${INDEX.wheelR}
# (from neuron, to neuron, weight): positive pushes, negative holds back
WIRES = (${clean.map(w => `(${INDEX[w.from]}, ${INDEX[w.to]}, ${w.weight})`).join(', ')}${clean.length === 1 ? ',' : ''})

SUBSTEPS = ${k.substeps}          # 1 ms neuron steps per call to step()
CONTROL_PERIOD_S = ${num(BODY.control)}
LEAK = ${num(k.leak)}             # dt / membrane time constant (1 ms / 20 ms)
SYN_DECAY = ${num(k.synDecay)}    # exp(-1 ms / 10 ms)
TRACE_DECAY = ${num(k.traceDecay)}  # exp(-1 ms / 100 ms)
TRACE_KICK = ${num(k.traceKick)}
REFRACTORY = ${k.refractorySteps}
FLOOR = ${num(k.floor)}
INPUT_BIAS = ${num(k.inputBias)}
INPUT_GAIN = ${num(k.inputGain)}
KICK = ${num(k.kick)}
FULL_SPEED_HZ = ${num(k.fullSpeedHz)}

NEAR_RANGE_M = ${num(BODY.nearRange)}
NEAR_ANGLES_DEG = {"nearL": ${BODY.nearAngles.nearL}, "nearF": ${BODY.nearAngles.nearF}, "nearR": ${BODY.nearAngles.nearR}}  # negative = robot's left
EYE_ANGLES_DEG = {"lightL": ${BODY.eyeAngles.lightL}, "lightR": ${BODY.eyeAngles.lightR}}
GAME_BODY = {"radius_m": ${num(BODY.radius)}, "wheel_base_m": ${num(BODY.wheelBase)}, "max_wheel_speed_mps": ${num(BODY.maxSpeed)}}


def nearness(distance_m):
    """Wall sense from the distance in metres between the robot's edge and the nearest thing on that line."""
    x = (NEAR_RANGE_M - distance_m) / NEAR_RANGE_M
    return 0.0 if x < 0 else 1.0 if x > 1 else x


def light_eye(bearing_rad, distance_m, eye_deg):
    """Light eye for a goal at bearing_rad from the nose (positive = to the robot's right), distance_m away."""
    c = (1 + math.cos(bearing_rad - eye_deg * (math.pi / 180))) / 2
    fall = 0.25 + 0.75 / (1 + (distance_m / 1.5) * (distance_m / 1.5))
    x = c * c * fall
    return 0.0 if x < 0 else 1.0 if x > 1 else x


def twist(left, right, max_speed_mps, wheel_base_m):
    """Wheel commands to (forward m/s, turn rad/s) with the ROS sign: positive turn is to the left."""
    vl, vr = left * max_speed_mps, right * max_speed_mps
    return (vl + vr) / 2, (vr - vl) / wheel_base_m


class WiredBrain:
    def __init__(self):
        self.reset()

    def reset(self):
        n = len(NEURONS)
        self.v = [0.0] * n
        self.s = [0.0] * n
        self.ref = [0] * n
        self.spiked = [False] * n
        self.spikes = [0] * n  # spikes per neuron in the last step, for logging
        self.trace_l = 0.0
        self.trace_r = 0.0

    def step(self, senses):
        """One 20 ms step. senses: dict keyed by INPUTS, or a sequence in INPUTS order. Returns (left, right) 0..1."""
        if isinstance(senses, dict):
            values = [senses.get(name, 0.0) for name in INPUTS]
        else:
            values = list(senses)
        n = len(NEURONS)
        current = [0.0] * n
        for i in range(len(INPUTS)):
            x = 1.0 if i == 0 else float(values[i] or 0.0)
            if x != x:
                x = 0.0
            x = 0.0 if x < 0 else 1.0 if x > 1 else x
            current[i] = INPUT_BIAS + INPUT_GAIN * x
        v, s, ref, spiked = self.v, self.s, self.ref, self.spiked
        count = [0] * n
        for _ in range(SUBSTEPS):
            for i in range(n):
                if ref[i] > 0:
                    ref[i] -= 1
                    v[i] = 0.0
                    spiked[i] = False
                    continue
                v[i] = v[i] + LEAK * ((current[i] + s[i]) - v[i])
                if v[i] < FLOOR:
                    v[i] = FLOOR
                if v[i] >= 1:
                    v[i] = 0.0
                    ref[i] = REFRACTORY
                    spiked[i] = True
                    count[i] += 1
                else:
                    spiked[i] = False
            for i in range(n):
                s[i] = s[i] * SYN_DECAY
            for pre, post, weight in WIRES:
                if spiked[pre]:
                    s[post] = s[post] + KICK * weight
            self.trace_l = self.trace_l * TRACE_DECAY
            if spiked[WHEEL_L]:
                self.trace_l = self.trace_l + TRACE_KICK
            self.trace_r = self.trace_r * TRACE_DECAY
            if spiked[WHEEL_R]:
                self.trace_r = self.trace_r + TRACE_KICK
        self.spikes = count
        return min(1.0, self.trace_l / FULL_SPEED_HZ), min(1.0, self.trace_r / FULL_SPEED_HZ)


# The game's own numbers for a fixed run of senses (INPUTS order) and the wheel commands it produced.
SELFTEST_INPUTS = [
${rows(inputs, '[', ']')}
]
SELFTEST_OUTPUTS = [
${rows(outputs, '(', ')')}
]


def selftest():
    """Largest difference from the game's wheel commands. 0.0 means this file matches the game exactly."""
    brain = WiredBrain()
    worst = 0.0
    for senses, expected in zip(SELFTEST_INPUTS, SELFTEST_OUTPUTS):
        got = brain.step(senses)
        worst = max(worst, abs(got[0] - expected[0]), abs(got[1] - expected[1]))
    return worst


if __name__ == "__main__":
    import sys
    worst = selftest()
    print(f"wired brain self-test: {len(SELFTEST_INPUTS)} steps, largest difference from the game {worst:.3g}")
    sys.exit(0 if worst <= 1e-12 else 1)
`;
}

/** Portable C++ for the brain alone: the Arduino sketch inlines it and the tests compile it with g++. */
export function cppCore(wires) {
  const clean = cleanWires(wires), k = BRAIN, n = Math.max(1, clean.length);
  const pad = list => (list.length ? list : ['0']).join(', ');
  return `// ---------- the wired brain: the same arithmetic as the game, step for step ----------
namespace wired {
const int N = ${NEURONS.length};
const int INPUT_COUNT = ${INPUTS.length};   // ${INPUTS.join(', ')}
const int WHEEL_L = ${INDEX.wheelL};
const int WHEEL_R = ${INDEX.wheelR};
const int WIRE_COUNT = ${clean.length};
const int WIRE_FROM[${n}] = {${pad(clean.map(w => INDEX[w.from]))}};
const int WIRE_TO[${n}] = {${pad(clean.map(w => INDEX[w.to]))}};
const double WIRE_WEIGHT[${n}] = {${pad(clean.map(w => num(w.weight)))}};
const int SUBSTEPS = ${k.substeps};
const int REFRACTORY = ${k.refractorySteps};
const double LEAK = ${num(k.leak)};
const double SYN_DECAY = ${num(k.synDecay)};
const double TRACE_DECAY = ${num(k.traceDecay)};
const double TRACE_KICK = ${num(k.traceKick)};
const double FLOOR_V = ${num(k.floor)};
const double INPUT_BIAS = ${num(k.inputBias)};
const double INPUT_GAIN = ${num(k.inputGain)};
const double KICK = ${num(k.kick)};
const double FULL_SPEED_HZ = ${num(k.fullSpeedHz)};

struct Brain {
  double v[N], s[N], current[N];
  int ref[N];
  bool spiked[N];
  unsigned int spikes[N];
  double traceL, traceR;
};

void reset(Brain &b) {
  for (int i = 0; i < N; i++) { b.v[i] = 0; b.s[i] = 0; b.current[i] = 0; b.ref[i] = 0; b.spiked[i] = false; b.spikes[i] = 0; }
  b.traceL = 0; b.traceR = 0;
}

// senses: INPUT_COUNT values 0..1 in the order above (the first, go, is always treated as 1).
void step(Brain &b, const double senses[], double &left, double &right) {
  for (int i = 0; i < N; i++) b.current[i] = 0;
  for (int i = 0; i < INPUT_COUNT; i++) {
    double x = i == 0 ? 1.0 : senses[i];
    if (!(x == x)) x = 0;
    if (x < 0) x = 0; else if (x > 1) x = 1;
    b.current[i] = INPUT_BIAS + INPUT_GAIN * x;
  }
  for (int i = 0; i < N; i++) b.spikes[i] = 0;
  for (int t = 0; t < SUBSTEPS; t++) {
    for (int i = 0; i < N; i++) {
      if (b.ref[i] > 0) { b.ref[i] -= 1; b.v[i] = 0; b.spiked[i] = false; continue; }
      b.v[i] = b.v[i] + LEAK * ((b.current[i] + b.s[i]) - b.v[i]);
      if (b.v[i] < FLOOR_V) b.v[i] = FLOOR_V;
      if (b.v[i] >= 1) { b.v[i] = 0; b.ref[i] = REFRACTORY; b.spiked[i] = true; b.spikes[i] += 1; } else b.spiked[i] = false;
    }
    for (int i = 0; i < N; i++) b.s[i] = b.s[i] * SYN_DECAY;
    for (int j = 0; j < WIRE_COUNT; j++) if (b.spiked[WIRE_FROM[j]]) b.s[WIRE_TO[j]] = b.s[WIRE_TO[j]] + KICK * WIRE_WEIGHT[j];
    b.traceL = b.traceL * TRACE_DECAY; if (b.spiked[WHEEL_L]) b.traceL = b.traceL + TRACE_KICK;
    b.traceR = b.traceR * TRACE_DECAY; if (b.spiked[WHEEL_R]) b.traceR = b.traceR + TRACE_KICK;
  }
  left = b.traceL / FULL_SPEED_HZ; if (left > 1) left = 1;
  right = b.traceR / FULL_SPEED_HZ; if (right > 1) right = 1;
}
}  // namespace wired
`;
}

export function cppSelftest(wires, steps = 40) {
  const inputs = selftestInputs(steps), outputs = selftestOutputs(cleanWires(wires), inputs);
  return `// The game's numbers for a fixed run of senses, and the wheel commands it produced.
const int SELFTEST_STEPS = ${steps};
const double SELFTEST_IN[${steps}][${INPUTS.length}] = {
${rows(inputs, '{', '}', '  ')}
};
const double SELFTEST_OUT[${steps}][2] = {
${rows(outputs, '{', '}', '  ')}
};

// Largest difference from the game. 64-bit doubles (a PC, ESP32, Raspberry Pi Pico) should give 0.
double wiredSelftest() {
  wired::Brain b; wired::reset(b);
  double worst = 0;
  for (int i = 0; i < SELFTEST_STEPS; i++) {
    double l, r; wired::step(b, SELFTEST_IN[i], l, r);
    double dl = l - SELFTEST_OUT[i][0], dr = r - SELFTEST_OUT[i][1];
    if (dl < 0) dl = -dl;
    if (dr < 0) dr = -dr;
    if (dl > worst) worst = dl;
    if (dr > worst) worst = dr;
  }
  return worst;
}
`;
}

export function arduinoSketch(wires) {
  const clean = cleanWires(wires);
  return `// A robot brain wired in BrainSNN's game "Wire a robot brain" (${GAME_URL}).
// Brain code: ${encodeWires(clean) || '(no wires)'}
${clean.map(w => `//   ${label(w)}`).join('\n') || '//   (no wires: the wheels never turn)'}
//
// ${SIM_ONLY}
// First run: wheels off the ground, USB cable in, Serial Monitor at 115200. The motors only run while the
// ENABLE switch connects its pin to ground; open the switch to stop.
// A missing ultrasonic return stops motion by default. The HC-SR04 cannot distinguish an out-of-range object
// from a failed/disconnected sensor. Set NO_ECHO_IS_CLEAR only after explicitly accepting that sensor policy.
//
// The kit this expects (change the pins below to match yours):
//   3 x HC-SR04 distance sensors at the robot's edge: 40 degrees left, straight ahead, 40 degrees right
//   2 x light sensors (photoresistor + 10 kOhm to ground) facing 30 degrees left and right
//   a two-channel motor driver with a PWM pin and a direction pin per wheel (TB6612FNG, L298N or similar)
// Boards with 64-bit doubles (ESP32, Raspberry Pi Pico) can match the game exactly. Uno and Nano use 32-bit
// numbers, so they skip the self-test and drift slightly from the game.

const uint8_t TRIG_PIN[3] = {2, 4, 7};      // left, front, right
const uint8_t ECHO_PIN[3] = {3, 5, 8};
const uint8_t LIGHT_PIN[2] = {A0, A1};      // left, right
const uint8_t PWM_PIN[2] = {9, 10};         // left wheel, right wheel (PWM pins)
const uint8_t DIR_PIN[2] = {12, 13};
const uint8_t ENABLE_PIN = 6;               // switch to ground: closed = drive, open = stop
const bool DIR_FORWARD[2] = {HIGH, HIGH};   // flip one if a wheel spins backwards
const int MAX_PWM = 140;                    // top speed, out of 255. Start low.
const float TRIM[2] = {1.0, 1.0};           // slow the faster wheel until full commands drive straight
const float LIGHT_DARK[2] = {80, 80};       // analogRead with the light far away: measure yours
const float LIGHT_BRIGHT[2] = {900, 900};   // analogRead with the light 10 cm in front: measure yours
const unsigned long ECHO_TIMEOUT_US = 6000; // about 1 m
const bool NO_ECHO_IS_CLEAR = false;        // explicit opt-in; a missing return is otherwise unknown
const float NEAR_RANGE_M = ${num(BODY.nearRange)};
const unsigned long PERIOD_MS = ${Math.round(BODY.control * 1000)};

${cppCore(clean)}
#if !defined(__AVR__)
${cppSelftest(clean)}#endif

wired::Brain brain;
unsigned long lastStep = 0;

float clamp01(float x) { return x < 0 ? 0 : x > 1 ? 1 : x; }

bool wallSense(uint8_t i, double &sense) {
  digitalWrite(TRIG_PIN[i], LOW); delayMicroseconds(2);
  digitalWrite(TRIG_PIN[i], HIGH); delayMicroseconds(10);
  digitalWrite(TRIG_PIN[i], LOW);
  unsigned long us = pulseIn(ECHO_PIN[i], HIGH, ECHO_TIMEOUT_US);
  if (us == 0) { sense = 0; return NO_ECHO_IS_CLEAR; }
  double metres = us * 0.0001715;           // speed of sound / 2
  sense = clamp01((NEAR_RANGE_M - metres) / NEAR_RANGE_M);
  return true;
}

double lightSense(uint8_t i) {
  return clamp01((analogRead(LIGHT_PIN[i]) - LIGHT_DARK[i]) / (LIGHT_BRIGHT[i] - LIGHT_DARK[i]));
}

void drive(double left, double right) {
  bool on = digitalRead(ENABLE_PIN) == LOW;
  double cmd[2] = {left, right};
  for (uint8_t i = 0; i < 2; i++) {
    digitalWrite(DIR_PIN[i], DIR_FORWARD[i]);
    analogWrite(PWM_PIN[i], on ? (int)(clamp01(cmd[i]) * TRIM[i] * MAX_PWM + 0.5) : 0);
  }
}

void setup() {
  Serial.begin(115200);
  for (uint8_t i = 0; i < 3; i++) { pinMode(TRIG_PIN[i], OUTPUT); pinMode(ECHO_PIN[i], INPUT); }
  for (uint8_t i = 0; i < 2; i++) { pinMode(PWM_PIN[i], OUTPUT); pinMode(DIR_PIN[i], OUTPUT); analogWrite(PWM_PIN[i], 0); }
  pinMode(ENABLE_PIN, INPUT_PULLUP);
  wired::reset(brain);
#if !defined(__AVR__)
  double worst = wiredSelftest();
  Serial.print("wired brain self-test, largest difference from the game: ");
  Serial.println(worst, 12);
  wired::reset(brain);
#else
  Serial.println("wired brain: 32-bit board, self-test skipped");
#endif
}

void loop() {
  unsigned long now = millis();
  if (now - lastStep < PERIOD_MS) return;
  lastStep = now;
  if (digitalRead(ENABLE_PIN) != LOW) { wired::reset(brain); drive(0, 0); return; }
  double senses[wired::INPUT_COUNT] = {1, lightSense(0), lightSense(1), 0, 0, 0};
  bool observed = true;
  for (uint8_t i = 0; i < 3; i++) if (!wallSense(i, senses[3 + i])) observed = false;
  if (!observed) { wired::reset(brain); drive(0, 0); return; }
  double left, right;
  wired::step(brain, senses, left, right);
  drive(left, right);
}
`;
}

export function ros2Node(wires) {
  const clean = cleanWires(wires);
  return `#!/usr/bin/env python3
"""ROS 2 node for a robot brain wired in BrainSNN's game "Wire a robot brain" (${GAME_URL}).

Brain code: ${encodeWires(clean) || '(no wires)'}

${SIM_ONLY} This node has been checked against a stand-in for rclpy, not on a ROS graph or a robot.
Keep a hardware stop within reach. Missing, late, invalid or uncovered range sectors stop the robot.
Scan header stamps must use the node's ROS clock and identify acquisition of the first ray.
Zero, future, stale, repeated or out-of-order stamps stop motion; delivery alone never refreshes acquisition.
By default each sector needs a finite in-range reading. Only set allow_infinite_ranges:=true if your scanner
documents positive infinity as clear to range_max. Empty sectors, NaN and negative infinity never count as clear.

Needs wired_brain.py from the same download in this folder. Run:
    python3 wired_brain_ros2.py --ros-args -p max_speed:=0.1

Subscribes  scan               sensor_msgs/LaserScan       wall senses at 40 deg left, ahead, 40 deg right
            wired_brain/light  std_msgs/Float32MultiArray  optional [left, right] light eyes, 0..1
                                                           (or compute them from a goal with wired_brain.light_eye)
Publishes   cmd_vel            geometry_msgs/Twist         every 20 ms
The scan subscription uses ROS's sensor-data QoS profile for best-effort scanner compatibility.
"""
import math
import sys

import rclpy
from rclpy.node import Node
from rclpy.qos import qos_profile_sensor_data
from geometry_msgs.msg import Twist
from sensor_msgs.msg import LaserScan
from std_msgs.msg import Float32MultiArray

from wired_brain import CONTROL_PERIOD_S, NEAR_ANGLES_DEG, WiredBrain, nearness, twist


def clamp01(x):
    x = float(x)
    if x != x:
        return 0.0
    return 0.0 if x < 0 else 1.0 if x > 1 else x


class WiredBrainNode(Node):
    def __init__(self):
        super().__init__("wired_brain")
        self.declare_parameter("max_speed", 0.1)        # m/s per wheel at full command; the game used 0.35
        self.declare_parameter("wheel_base", 0.18)      # m between the wheels
        self.declare_parameter("robot_radius", 0.11)    # m from the scanner to the robot's edge
        self.declare_parameter("scan_timeout", 0.25)    # s; bound acquisition age and time since arrival separately
        self.declare_parameter("beam_half_width_deg", 5.0)
        self.declare_parameter("allow_infinite_ranges", False)  # opt in only for a documented scanner no-return policy
        self.brain = WiredBrain()
        self.scan = None
        self.scan_received_ns = None
        self.scan_acquired_ns = None
        self.last_scan_stamp_ns = None
        self.clock_high_water_ns = None
        self.light = (0.0, 0.0)
        self.pub = self.create_publisher(Twist, "cmd_vel", 10)
        self.create_subscription(LaserScan, "scan", self.on_scan, qos_profile_sensor_data)
        self.create_subscription(Float32MultiArray, "wired_brain/light", self.on_light, 10)
        self.timer = self.create_timer(CONTROL_PERIOD_S, self.tick)

    def param(self, name):
        return float(self.get_parameter(name).value)

    def now_ns(self):
        current = self.get_clock().now().nanoseconds
        if type(current) is not int or not 0 < current <= 9_223_372_036_854_775_807:
            return None
        if self.clock_high_water_ns is not None and current < self.clock_high_water_ns:
            return None
        self.clock_high_water_ns = current
        return current

    def on_scan(self, msg):
        received_ns = self.now_ns()
        stamp = getattr(getattr(msg, "header", None), "stamp", None)
        seconds, nanos = getattr(stamp, "sec", None), getattr(stamp, "nanosec", None)
        valid_stamp = type(seconds) is int and 0 <= seconds <= 2_147_483_647
        valid_stamp = valid_stamp and type(nanos) is int and 0 <= nanos < 1_000_000_000
        acquired_ns = seconds * 1_000_000_000 + nanos if valid_stamp else None
        timeout = self.param("scan_timeout")
        valid_time = received_ns is not None and acquired_ns is not None and acquired_ns > 0
        valid_time = valid_time and math.isfinite(timeout) and timeout > 0 and math.isfinite(timeout * 1_000_000_000)
        valid_time = valid_time and 0 <= received_ns - acquired_ns <= int(timeout * 1_000_000_000)
        valid_time = valid_time and (self.last_scan_stamp_ns is None or acquired_ns > self.last_scan_stamp_ns)
        values = (msg.angle_min, msg.angle_increment, msg.range_min, msg.range_max)
        valid = bool(msg.ranges) and all(math.isfinite(value) for value in values)
        valid = valid and msg.angle_increment != 0 and 0 <= msg.range_min < msg.range_max
        if not valid_time or not valid:
            self.stop()
            return
        self.scan = msg
        self.scan_received_ns = received_ns
        self.scan_acquired_ns = acquired_ns
        self.last_scan_stamp_ns = acquired_ns

    def on_light(self, msg):
        if len(msg.data) >= 2:
            self.light = (clamp01(msg.data[0]), clamp01(msg.data[1]))

    def beam(self, game_deg, half_deg, allow_infinite):
        """Nearest valid range, or None when the sector is unknown. ROS counts left as positive."""
        centre = -math.radians(game_deg)
        half = math.radians(half_deg)
        best = math.inf
        clear_return = False
        for i, r in enumerate(self.scan.ranges):
            a = self.scan.angle_min + i * self.scan.angle_increment
            off = math.atan2(math.sin(a - centre), math.cos(a - centre))
            if abs(off) > half:
                continue
            if math.isfinite(r) and self.scan.range_min <= r <= self.scan.range_max:
                best = min(best, r)
            elif allow_infinite and r == math.inf:
                clear_return = True
        if math.isfinite(best):
            return best
        return self.scan.range_max if clear_return else None

    def stop(self):
        self.scan = None
        self.scan_received_ns = None
        self.scan_acquired_ns = None
        # Keep the accepted stamp and clock watermarks across stops. Neither a
        # duplicate packet nor clock recovery alone may resurrect an old scan.
        self.brain.reset()
        self.pub.publish(Twist())

    def tick(self):
        values = {name: self.param(name) for name in ("max_speed", "wheel_base", "robot_radius", "scan_timeout", "beam_half_width_deg")}
        valid_config = all(math.isfinite(value) for value in values.values())
        valid_config = valid_config and values["max_speed"] >= 0 and values["wheel_base"] > 0 and values["robot_radius"] >= 0
        valid_config = valid_config and values["scan_timeout"] > 0 and 0 <= values["beam_half_width_deg"] <= 180
        valid_config = valid_config and math.isfinite(values["scan_timeout"] * 1_000_000_000)
        current_ns = self.now_ns()
        age_limit_ns = int(values["scan_timeout"] * 1_000_000_000) if valid_config else 0
        arrival_age = current_ns - self.scan_received_ns if current_ns is not None and self.scan_received_ns is not None else None
        acquisition_age = current_ns - self.scan_acquired_ns if current_ns is not None and self.scan_acquired_ns is not None else None
        fresh_arrival = arrival_age is not None and 0 <= arrival_age <= age_limit_ns
        fresh_acquisition = acquisition_age is not None and 0 <= acquisition_age <= age_limit_ns
        if not valid_config or self.scan is None or not fresh_arrival or not fresh_acquisition:
            self.stop()
            return
        senses = {"go": 1.0, "lightL": self.light[0], "lightR": self.light[1]}
        allow_infinite = self.get_parameter("allow_infinite_ranges").value is True
        for name, deg in NEAR_ANGLES_DEG.items():
            r = self.beam(deg, values["beam_half_width_deg"], allow_infinite)
            if r is None:
                self.stop()
                return
            senses[name] = nearness(max(0.0, r - values["robot_radius"]))
        left, right = self.brain.step(senses)
        forward, turn = twist(left, right, values["max_speed"], values["wheel_base"])
        msg = Twist()
        msg.linear.x = forward
        msg.angular.z = turn
        self.pub.publish(msg)


def main(args=None):
    rclpy.init(args=args if args is not None else sys.argv)
    node = WiredBrainNode()
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        node.stop()
        node.destroy_node()
        rclpy.shutdown()


if __name__ == "__main__":
    main()
`;
}
