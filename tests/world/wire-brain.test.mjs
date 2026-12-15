// Wire a robot brain (public/world/wire.html). The game's promise is that the wires a player draws ARE a robot
// controller: every level is winnable, the lessons hold (the wrong wiring fails), the robot-ready check is honest,
// and the exported Python, C++/Arduino and ROS 2 files reproduce the browser's wheel commands.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  LEVELS, NEURONS, CHAMPION, READY_AT, NEW_ROOM_SEEDS, levelById, cleanWires, canWire, encodeWires, decodeWires,
  playLevel, runEpisode, newRoom, newRoomsTest, reachable, selftestOutputs, createBrain, stepBrain,
} from '../../brainsnn-r3f-app/public/world/wire-core.mjs';
import { exportBundle, cppCore, cppSelftest, brainFile } from '../../brainsnn-r3f-app/public/world/wire-export.mjs';

const app = new URL('../../brainsnn-r3f-app/', import.meta.url);
const read = path => readFileSync(new URL(path, app), 'utf8');
const has = cmd => spawnSync(cmd, ['--version'], { encoding: 'utf8' }).status === 0;
const scratch = () => mkdtempSync(join(tmpdir(), 'wire-brain-'));
// Covers every code path: helpers, a helper loop, hold-back wires and all inputs.
const BUSY = 'go~h1+3.h1~h2+2.h2~h1-1.lightL~wheelR+2.lightR~wheelL+2.nearL~wheelR-3.nearF~h2+1.h2~wheelL+2.nearR~wheelL-2.go~wheelR+1';

test('every level is winnable with three stars, and an empty brain does nothing', () => {
  assert.equal(LEVELS.length, 6);
  for (const level of LEVELS) {
    const answer = decodeWires(level.answer);
    assert.equal(encodeWires(answer), level.answer, `${level.id}: answer is legal and canonical`);
    assert.ok(answer.every(w => level.allowed.includes(w.from) && level.allowed.includes(w.to)), `${level.id}: answer uses only allowed neurons`);
    const r = playLevel(level, answer);
    assert.equal(r.starCount, 3, `${level.id}: ${JSON.stringify(r)}`);
    const empty = playLevel(level, []);
    assert.equal(empty.outcome, 'still', `${level.id}: no wires, no motion`);
  }
});

test('the lessons hold: the wrong wiring fails where it should', () => {
  const play = (id, code) => playLevel(levelById(id), decodeWires(code));
  assert.equal(play('light', 'lightL~wheelL+2.lightR~wheelR+2').reached, false, 'uncrossed eyes turn away from the light');
  assert.equal(play('hall', 'go~wheelL+2.go~wheelR+2').reached, false, 'driving blind does not get round the corner');
  assert.equal(play('boxes', 'lightL~wheelR+2.lightR~wheelL+2').reached, false, 'eyes alone push into the box');
  assert.equal(play('boxes', 'go~wheelL+2.go~wheelR+2.nearL~wheelL+2.nearR~wheelR+2').reached, false, 'walls alone never find the light');
  assert.equal(play('wake', 'go~wheelL+2.go~wheelR+1').reached, false, 'unequal wheels curve away');
  const level = levelById('wake');
  assert.equal(playLevel(level, decodeWires('go~wheelL+2.go~wheelR+2.lightL~wheelR+3')).wires, 2, 'locked senses are dropped, not run');
});

test('wires are checked, de-duplicated and round-trip through the share code', () => {
  assert.equal(canWire('wheelL', 'wheelR'), false, 'wheels only take wires');
  assert.equal(canWire('go', 'lightL'), false, 'senses only give wires');
  assert.equal(canWire('h1', 'h1'), false, 'no wire to itself');
  assert.equal(canWire('h1', 'h2'), true);
  const messy = [{ from: 'go', to: 'wheelL', weight: 9 }, { from: 'go', to: 'wheelL', weight: 1 }, { from: 'go', to: 'wheelR', weight: 0 }, { from: 'x', to: 'wheelR', weight: 1 }, { from: 'nearF', to: 'h2', weight: -2.4 }];
  assert.deepEqual(cleanWires(messy), [{ from: 'go', to: 'wheelL', weight: 3 }, { from: 'nearF', to: 'h2', weight: -2 }]);
  const busy = decodeWires(BUSY);
  assert.equal(busy.length, 10);
  assert.equal(encodeWires(busy), BUSY);
  assert.deepEqual(decodeWires('go~wheelL 2.nonsense'), [], 'a code mangled by + to space decoding is rejected, not misread');
});

test('runs are deterministic, frame for frame', () => {
  const level = levelById('surprise'), wires = decodeWires(CHAMPION);
  const a = runEpisode(level.room, wires, { limit: level.limit }), b = runEpisode(level.room, wires, { limit: level.limit });
  assert.deepEqual(a.frames, b.frames);
  assert.ok(a.dropped && !a.dropped.skipped, 'the surprise box landed');
});

test('the robot-ready check: unseen, reachable rooms with noise and a weak wheel', () => {
  for (const seed of NEW_ROOM_SEEDS) assert.ok(reachable(newRoom(seed)), `room ${seed} has a way through`);
  const champ = newRoomsTest(decodeWires(CHAMPION));
  assert.ok(champ.ready, `the spoiler brain is ready: ${champ.passed}/10, ${champ.bumps} bumps`);
  assert.ok(champ.passed >= READY_AT);
  assert.deepEqual(newRoomsTest(decodeWires(CHAMPION)).rooms.map(r => r.outcome), champ.rooms.map(r => r.outcome), 'repeatable');
  assert.ok(champ.rooms.every(r => r.mismatch !== 0), 'every room has a weaker wheel');
  for (const id of ['boxes', 'surprise', 'door']) {
    const r = playLevel(levelById(id), decodeWires(CHAMPION));
    assert.ok(r.reached && r.bumps === 0, `the spoiler brain clears ${id} cleanly`);
  }
  for (const id of ['wake', 'hall']) assert.equal(newRoomsTest(decodeWires(levelById(id).answer)).ready, false, `the ${id} answer is not robot-ready`);
});

test('the brain file carries the wires, the model and a self-test that matches the core', () => {
  const file = brainFile(decodeWires(BUSY), { level: 'door', stars: 3 });
  assert.equal(file.schema, 'brainsnn.wired-brain.v1');
  assert.equal(file.code, BUSY);
  assert.equal(file.neurons.length, NEURONS.length);
  assert.deepEqual(file.selftest.outputs, selftestOutputs(decodeWires(BUSY), file.selftest.inputs));
  assert.match(file.tested, /simulator only/);
  assert.ok(file.selftest.outputs.some(([l, r]) => l > 0 && r > 0), 'the self-test exercises both wheels');
  // The page's step and the self-test agree, so the exported numbers are the game's numbers.
  const b = createBrain(decodeWires(BUSY));
  const row = file.selftest.inputs[0];
  const first = stepBrain(b, { lightL: row[1], lightR: row[2], nearL: row[3], nearF: row[4], nearR: row[5] });
  assert.deepEqual([first.left, first.right], file.selftest.outputs[0]);
});

test('the Python export reproduces the game exactly', { skip: !has('python3') && 'python3 not installed' }, () => {
  for (const code of [CHAMPION, BUSY, '']) {
    const dir = scratch();
    try {
      writeFileSync(join(dir, 'wired_brain.py'), exportBundle(decodeWires(code))['wired_brain.py']);
      const run = spawnSync('python3', ['-I', join(dir, 'wired_brain.py')], { encoding: 'utf8' });
      assert.equal(run.status, 0, run.stdout + run.stderr);
      assert.match(run.stdout, /largest difference from the game 0\b/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

const cxx = ['g++', 'c++', 'clang++'].find(has);
test('the C++ core and the whole Arduino sketch reproduce the game exactly', { skip: !cxx && 'no C++ compiler' }, () => {
  const dir = scratch();
  try {
    for (const [i, code] of [CHAMPION, BUSY, ''].entries()) {
      const wires = decodeWires(code), src = join(dir, `core${i}.cpp`), bin = join(dir, `core${i}`);
      writeFileSync(src, `#include <cstdio>\n${cppCore(wires)}${cppSelftest(wires, 120)}int main(){ double w = wiredSelftest(); std::printf("%.17g\\n", w); return w == 0 ? 0 : 1; }\n`);
      const build = spawnSync(cxx, ['-O2', '-Wall', '-Werror', '-o', bin, src], { encoding: 'utf8' });
      assert.equal(build.status, 0, build.stderr);
      const run = spawnSync(bin, { encoding: 'utf8' });
      assert.equal(run.status, 0, `${code}: largest difference ${run.stdout}`);
    }
    // The sketch itself, against a stand-in for the Arduino API: self-test, steering and the enable switch.
    mkdirSync(join(dir, 'stub'));
    writeFileSync(join(dir, 'stub', 'Arduino.h'), `#pragma once
#include <cstdint>
#include <cstdio>
#include <map>
const uint8_t HIGH = 1, LOW = 0, INPUT = 0, OUTPUT = 1, INPUT_PULLUP = 2, A0 = 14, A1 = 15;
extern std::map<int, int> pins, pwm, analogIn; extern unsigned long fakeMillis, fakeEcho[64];
inline void pinMode(uint8_t, uint8_t) {}
inline void digitalWrite(uint8_t p, bool v) { pins[p] = v; }
inline int digitalRead(uint8_t p) { return pins.count(p) ? pins[p] : HIGH; }
inline void analogWrite(uint8_t p, int v) { pwm[p] = v; }
inline int analogRead(uint8_t p) { return analogIn[p]; }
inline void delayMicroseconds(unsigned) {}
inline unsigned long millis() { return fakeMillis; }
inline unsigned long pulseIn(uint8_t p, uint8_t, unsigned long) { return fakeEcho[p]; }
struct FakeSerial { void begin(long) {} void print(const char *s) { std::printf("%s", s); } void println(const char *s) { std::printf("%s\\n", s); } void println(double d, int n) { std::printf("%.*f\\n", n, d); } };
extern FakeSerial Serial;
`);
    writeFileSync(join(dir, 'wired_brain.ino'), exportBundle(decodeWires(CHAMPION))['wired_brain.ino']);
    writeFileSync(join(dir, 'sketch.cpp'), `#include "Arduino.h"
std::map<int, int> pins, pwm, analogIn; unsigned long fakeMillis = 0, fakeEcho[64] = {0}; FakeSerial Serial;
#include "wired_brain.ino"
int main() {
  setup();
  pins[ENABLE_PIN] = LOW; analogIn[A0] = 600; analogIn[A1] = 600;
  for (int i = 0; i < 3; i++) fakeEcho[ECHO_PIN[i]] = (unsigned long)(0.90 / 0.0001715);
  fakeEcho[ECHO_PIN[0]] = (unsigned long)(0.20 / 0.0001715);  // a wall 20 cm off the left side
  for (int i = 0; i < 100; i++) { fakeMillis += 20; loop(); }
  std::printf("drive %d %d\\n", pwm[PWM_PIN[0]], pwm[PWM_PIN[1]]);
  fakeEcho[ECHO_PIN[1]] = 0;  // unplugged or out of range: unknown unless the operator selects a no-echo policy
  for (int i = 0; i < 100; i++) { fakeMillis += 20; loop(); }
  std::printf("missing %d %d\\n", pwm[PWM_PIN[0]], pwm[PWM_PIN[1]]);
  pins[ENABLE_PIN] = HIGH; fakeMillis += 20; loop();
  std::printf("open %d %d\\n", pwm[PWM_PIN[0]], pwm[PWM_PIN[1]]);
}
`);
    const build = spawnSync(cxx, ['-O2', '-Wall', '-I', join(dir, 'stub'), '-o', join(dir, 'sketch'), join(dir, 'sketch.cpp')], { encoding: 'utf8' });
    assert.equal(build.status, 0, build.stderr);
    const run = spawnSync(join(dir, 'sketch'), { encoding: 'utf8' });
    assert.match(run.stdout, /largest difference from the game: 0\.000000000000\n/);
    const [, l, r] = run.stdout.match(/drive (\d+) (\d+)/).map(Number);
    assert.ok(l > r, 'a wall on the left speeds the left wheel: the robot turns right, away from it');
    assert.match(run.stdout, /missing 0 0/, 'a missing ultrasonic return stops both wheels by default');
    assert.match(run.stdout, /open 0 0/, 'opening the enable switch stops both wheels');
    const configured = exportBundle(decodeWires(CHAMPION))['wired_brain.ino'].replace(
      'const bool NO_ECHO_IS_CLEAR = false;', 'const bool NO_ECHO_IS_CLEAR = true;');
    writeFileSync(join(dir, 'wired_brain.ino'), configured);
    const policyBuild = spawnSync(cxx, ['-O2', '-Wall', '-I', join(dir, 'stub'), '-o', join(dir, 'sketch-policy'), join(dir, 'sketch.cpp')], { encoding: 'utf8' });
    assert.equal(policyBuild.status, 0, policyBuild.stderr);
    const policyRun = spawnSync(join(dir, 'sketch-policy'), { encoding: 'utf8' });
    const [, pl, pr] = policyRun.stdout.match(/missing (\d+) (\d+)/).map(Number);
    assert.ok(pl > 0 || pr > 0, 'the operator can explicitly opt into a documented no-echo-is-clear policy');
    assert.match(policyRun.stdout, /open 0 0/, 'the enable switch stops motion even with the no-echo policy enabled');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the ROS 2 node uses sensor QoS and stops on stale acquisition, replay, clock faults and invalid coverage (stand-in rclpy)', { skip: !has('python3') && 'python3 not installed' }, () => {
  const dir = scratch();
  try {
    const files = exportBundle(decodeWires(CHAMPION));
    writeFileSync(join(dir, 'wired_brain.py'), files['wired_brain.py']);
    writeFileSync(join(dir, 'wired_brain_ros2.py'), files['wired_brain_ros2.py']);
    const stub = join(dir, 'stub');
    for (const pkg of ['rclpy', 'sensor_msgs', 'geometry_msgs', 'std_msgs']) { mkdirSync(join(stub, pkg), { recursive: true }); writeFileSync(join(stub, pkg, '__init__.py'), pkg === 'rclpy' ? 'def init(args=None): pass\ndef spin(node): pass\ndef shutdown(): pass\n' : ''); }
    writeFileSync(join(stub, 'rclpy', 'node.py'), `class _P:
    def __init__(self, v): self.value = v
class _T:
    def __init__(self, ns): self.nanoseconds = ns
class _C:
    ns = 1_800_000_000_000_000_000  # Authored ROS clock; preserve nanosecond precision at epoch scale.
    def now(self): return _T(self.ns)
class _Pub:
    def __init__(self): self.sent = []
    def publish(self, m): self.sent.append(m)
class Node:
    def __init__(self, name): self.params, self.subs, self.subscription_qos, self.pubs, self.timers, self.clock = {}, {}, {}, {}, [], _C()
    def declare_parameter(self, n, v): self.params[n] = v
    def get_parameter(self, n): return _P(self.params[n])
    def create_publisher(self, t, topic, q): self.pubs[topic] = _Pub(); return self.pubs[topic]
    def create_subscription(self, t, topic, cb, q): self.subs[topic] = cb; self.subscription_qos[topic] = q
    def create_timer(self, period, cb): self.timers.append(cb)
    def get_clock(self): return self.clock
    def destroy_node(self): pass
`);
    writeFileSync(join(stub, 'rclpy', 'qos.py'), `from types import SimpleNamespace
# Authored stand-in for the standard ROS sensor profile; this does not implement DDS.
qos_profile_sensor_data = SimpleNamespace(reliability='best_effort', durability='volatile', history='keep_last', depth=5)
`);
    writeFileSync(join(stub, 'geometry_msgs', 'msg.py'), 'class V:\n    x = y = z = 0.0\nclass Twist:\n    def __init__(self): self.linear, self.angular = V(), V()\n');
    writeFileSync(join(stub, 'sensor_msgs', 'msg.py'), `class Stamp:
    def __init__(self): self.sec, self.nanosec = 0, 0
class Header:
    def __init__(self): self.stamp = Stamp()
class LaserScan:
    angle_min = angle_increment = range_min = range_max = 0.0
    ranges = []
    def __init__(self): self.header = Header()
`);
    writeFileSync(join(stub, 'std_msgs', 'msg.py'), 'class Float32MultiArray:\n    def __init__(self, data=()): self.data = list(data)\n');
    writeFileSync(join(dir, 'drive.py'), `import math, sys
sys.path[:0] = [sys.argv[1], sys.argv[2]]
from sensor_msgs.msg import LaserScan
from rclpy.qos import qos_profile_sensor_data
import wired_brain_ros2 as m
node = m.WiredBrainNode(); pub = node.pubs['cmd_vel']; tick = node.timers[0]
assert node.subscription_qos['scan'] is qos_profile_sensor_data, 'LaserScan must request the sensor profile compatible with best-effort publishers'
assert node.subscription_qos['scan'].reliability == 'best_effort'
assert node.subscription_qos['wired_brain/light'] == 10, 'the optional light subscription retains its existing QoS'
tick(); assert pub.sent[-1].linear.x == 0 and pub.sent[-1].angular.z == 0, 'no scan yet: stop'
scan = LaserScan(); scan.angle_min = -math.pi; scan.angle_increment = math.radians(1); scan.range_min = 0.05; scan.range_max = 10
def stamp(acquired_ns=None):
    acquired_ns = node.clock.ns if acquired_ns is None else acquired_ns
    scan.header.stamp.sec, scan.header.stamp.nanosec = divmod(acquired_ns, 1_000_000_000)
scan.ranges = [0.3 if abs(math.degrees(scan.angle_min + i * scan.angle_increment) - 40) < 8 else 10.0 for i in range(360)]
for _ in range(100):
    node.clock.ns += 20_000_000; stamp(); node.subs['scan'](scan); tick()
assert pub.sent[-1].linear.x > 0 and pub.sent[-1].angular.z < 0, 'wall on the left (ROS +40 deg): drive on and turn right'
node.clock.ns += 500_000_000; tick()
assert pub.sent[-1].linear.x == 0 and pub.sent[-1].angular.z == 0, 'late scan: stop'

def assert_stopped(label):
    assert pub.sent[-1].linear.x == 0 and pub.sent[-1].angular.z == 0, label

def drive_fresh():
    scan.ranges = [10.0] * 360
    for _ in range(100):
        node.clock.ns += 20_000_000; stamp(); node.subs['scan'](scan); tick()
    assert pub.sent[-1].linear.x > 0, 'current increasing acquisition stamps permit the authored controller'

# A stream arriving on time must not turn old measurements into current observations.
drive_fresh()
for _ in range(100):
    node.clock.ns += 20_000_000; stamp(node.clock.ns - 500_000_000); node.subs['scan'](scan); tick()
    assert_stopped('fresh delivery of a scan acquired 500 ms ago must stop motion')

# One nanosecond matters for ordering/future checks even at an epoch-sized ROS clock.
drive_fresh()
for _ in range(100):
    node.clock.ns += 20_000_000; stamp(node.clock.ns + 1); node.subs['scan'](scan); tick()
    assert_stopped('a future acquisition stamp must not be accepted at arrival')
node.clock.ns += 100_000_000; tick()
assert_stopped('a rejected future scan cannot become usable as the clock catches up')

for offset, label in [(0, 'replayed'), (-1, 'out-of-order')]:
    drive_fresh()
    previous_acquisition = node.clock.ns
    node.clock.ns += 20_000_000; stamp(previous_acquisition + offset); node.subs['scan'](scan); tick()
    assert_stopped(label + ' acquisition must stop even while both observations are young')
    for _ in range(20):
        node.clock.ns += 20_000_000; node.subs['scan'](scan); tick()
        assert_stopped(label + ' acquisition cannot refresh the arrival watchdog')

drive_fresh()
node.clock.ns += 300_000_000
stamp(node.clock.ns - 250_000_000); node.subs['scan'](scan)
for _ in range(20): tick()
assert pub.sent[-1].linear.x > 0, 'the exact acquisition-age limit remains usable'
node.clock.ns += 1; tick()
assert_stopped('acquisition ages past the deadline independently of its recent delivery')

for seconds, nanos, label in [(0, 0, 'missing acquisition'), (-1, 0, 'negative acquisition'),
                              (True, 0, 'boolean seconds'), (1.0, 0, 'fractional-type seconds'),
                              (2_147_483_648, 0, 'overflow seconds'),
                              (1, -1, 'negative nanoseconds'), (1, 1_000_000_000, 'overflow nanoseconds'),
                              (1, True, 'boolean nanoseconds'), (1, 0.5, 'fractional nanoseconds')]:
    drive_fresh()
    node.clock.ns += 20_000_000
    scan.header.stamp.sec, scan.header.stamp.nanosec = seconds, nanos
    node.subs['scan'](scan); tick(); assert_stopped(label + ': invalid acquisition stamp stops')
drive_fresh()
header = scan.header; del scan.header
node.clock.ns += 20_000_000; node.subs['scan'](scan); tick()
assert_stopped('a missing header must fail closed without throwing')
scan.header = header
for timeout in [float('nan'), float('inf'), 1e308, 0, -1]:
    node.params['scan_timeout'] = timeout
    node.clock.ns += 20_000_000; stamp(); node.subs['scan'](scan); tick()
    assert_stopped('invalid timeout configuration stops without overflowing timestamp conversion')
node.params['scan_timeout'] = 0.25

# A backward jump must stop even if a newly arriving stamp would otherwise look current.
drive_fresh()
node.clock.ns += 100_000_000; tick()
before_jump = node.clock.ns
node.clock.ns -= 20_000_000; stamp(); node.subs['scan'](scan); tick()
assert_stopped('a fresh-looking scan cannot hide a backward ROS clock jump')
node.clock.ns = before_jump + 20_000_000; tick()
assert_stopped('clock recovery alone cannot resurrect a rejected scan')
drive_fresh()

def feed(values, label):
    scan.ranges = values
    node.clock.ns += 20_000_000
    stamp()
    node.subs['scan'](scan)
    tick()
    assert_stopped(label)

# A current packet is not evidence that the required directions were observed.
for values, label in [([], 'empty'), ([float('nan')] * 360, 'NaN'), ([-float('inf')] * 360, 'negative infinity'),
                      ([0.0] * 360, 'below sensor range'), ([11.0] * 360, 'above sensor range'),
                      ([float('inf')] * 360, 'positive infinity without scanner policy')]:
    feed(values, label + ': stop even though the packet just arrived')

# A scanner can explicitly declare +Infinity means clear to range_max. That policy
# never turns NaN, negative infinity, an empty array or a missing sector into free space.
node.params['allow_infinite_ranges'] = True
scan.ranges = [float('inf')] * 360
for _ in range(100):
    node.clock.ns += 20_000_000; stamp(); node.subs['scan'](scan); tick()
assert pub.sent[-1].linear.x > 0, 'explicit valid no-return policy can drive'
feed([float('nan')] * 360, 'scanner policy does not admit invalid samples')
scan.angle_min = -math.radians(10)
feed([10.0] * 21, 'front-only scan lacks both side sectors')
scan.angle_min = -math.pi
scan.angle_increment = 0
feed([10.0] * 360, 'zero angular spacing is invalid')
scan.angle_increment = math.radians(1)
scan.range_max = float('nan')
feed([10.0] * 360, 'non-finite range metadata is invalid')
scan.range_max = 10
node.params['allow_infinite_ranges'] = False
scan.ranges = [10.0] * 360
for _ in range(100):
    node.clock.ns += 20_000_000; stamp(); node.subs['scan'](scan); tick()
assert pub.sent[-1].linear.x > 0, 'valid finite observations resume after a stop'
node.clock.ns -= 1_000_000_000
tick()
assert_stopped('a backward clock cannot make a scan valid indefinitely')
print('ok')
`);
    const run = spawnSync('python3', ['-I', join(dir, 'drive.py'), stub, dir], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stdout + run.stderr);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the page is wired into the site', () => {
  const page = read('public/world/wire.html'), ui = read('public/world/wire.mjs'), sw = read('public/world/sw.js');
  assert.match(page, /<script type="module" src="\.\/wire\.mjs"><\/script>/);
  assert.match(page, /data-build-marker="wire-brain-v1"/);
  for (const file of ['wired_brain.py', 'wired_brain.ino', 'wired_brain_ros2.py', 'brain.json']) assert.match(page, new RegExp(`data-file="${file.replace('.', '\\.')}"`));
  for (const file of ['wire.html', 'wire.css', 'wire.mjs', 'wire-core.mjs', 'wire-export.mjs']) assert.ok(sw.includes(`'./${file}'`), `${file} works offline`);
  for (const name of ['wire_brain_viewed', 'wire_brain_run', 'wire_brain_level_completed', 'wire_brain_tested', 'wire_brain_exported']) {
    assert.match(ui, new RegExp(`'${name}'`));
    assert.match(read('src/lib/eventSink.js'), new RegExp(`'${name}'`), `${name} is allowed by the server`);
  }
  assert.match(read('public/world/game.html'), /href="\/world\/wire\.html"/, 'the robot game leads here');
  assert.match(ui, /location\.hash\.match\(/, 'share codes are read without URLSearchParams turning + into a space');
});
