#!/bin/bash
# Runs a BrainSNN Nav2 package end to end in real Nav2 (ROS 2 Jazzy) with Nav2's loopback simulator: no robot, no
# physics, no display. Not part of CI: it needs a ROS 2 Jazzy environment with Nav2 (about 5 GB). One way, without
# root or apt:
#   micromamba create -p ~/ros2env -c conda-forge -c robostack-jazzy \
#     ros-jazzy-navigation2 ros-jazzy-nav2-bringup ros-jazzy-nav2-loopback-sim ros-jazzy-nav2-minimal-tb3-sim
# Then, from the repository root:
#   ROS_ENV=~/ros2env tests/world/nav2_loopback_run.sh
# It exports the sample room's route to a goal, writes the package, merges the package's footprint into Nav2's stock
# parameters, starts the runner and then Nav2, and exits with the runner's code (0 = Nav2 reported SUCCEEDED).
# Last run 2026-12-15: SUCCEEDED in 91 s, no recoveries (FORMAT_TESTED in public/world/nav2-export.mjs).
set -euo pipefail
ROS_ENV=${ROS_ENV:?set ROS_ENV to a ROS 2 Jazzy environment with Nav2}
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
WORK=$(mktemp -d)
# Scope cleanup to process groups this test starts. A name-based pkill can stop another user's ROS job, and PID 0
# signals our own process group when setup fails before LAUNCH exists.
cleanup() {
  local code=$?
  trap - EXIT INT TERM
  for sig in INT TERM KILL; do
    for pid in "${RUNNER:-}" "${LAUNCH:-}"; do
      if [[ "$pid" =~ ^[1-9][0-9]*$ ]]; then kill -"$sig" -- "-$pid" 2>/dev/null || true; fi
    done
    if [[ -n "${RUNNER:-}" || -n "${LAUNCH:-}" ]]; then
      if [[ "$sig" == INT ]]; then sleep 5; elif [[ "$sig" == TERM ]]; then sleep 3; fi
    fi
  done
  rm -rf "$WORK"
  exit "$code"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
command -v setsid >/dev/null || { echo 'This loopback test requires setsid (util-linux).' >&2; exit 2; }
export ROS_DOMAIN_ID=${ROS_DOMAIN_ID:-42} ROS_LOCALHOST_ONLY=1 RCUTILS_COLORIZED_OUTPUT=0
cat > "$WORK/make.mjs" <<JS
import { sampleWorld, ROBOTS, routeWorld } from '$ROOT/brainsnn-r3f-app/public/world/core.mjs';
import { nav2Script } from '$ROOT/brainsnn-r3f-app/public/world/nav2-export.mjs';
import { writeFileSync } from 'node:fs';
const robot = { ...ROBOTS.cleaner, margin: 0.1 }, w = sampleWorld();
writeFileSync('$WORK/room-nav2.py', await nav2Script(w, robot, routeWorld(w, robot, { x: 16, z: 11.5 })));
JS
node "$WORK/make.mjs"
python3 -I "$WORK/room-nav2.py" --out "$WORK/pkg"
"$ROS_ENV/bin/python" - "$ROS_ENV/share/nav2_bringup/params/nav2_params.yaml" "$WORK/pkg/nav2-params-override.yaml" "$WORK/params.yaml" <<'PY'
import sys, yaml
base, over = (yaml.safe_load(open(p)) for p in sys.argv[1:3])
def merge(a, b):
    for k, v in b.items():
        if isinstance(v, dict) and isinstance(a.get(k), dict): merge(a[k], v)
        else: a[k] = v
merge(base, over)
yaml.safe_dump(base, open(sys.argv[3], 'w'), sort_keys=False)
PY
export PATH="$ROS_ENV/bin:$PATH"
set +u; source "$ROS_ENV/setup.bash"; set -u
cd "$WORK/pkg"
setsid python run_route.py --execute --localizer robot_localization --distro jazzy --timeout 600 &
RUNNER=$!
sleep 5
setsid ros2 launch nav2_bringup tb3_loopback_simulation.launch.py map:="$WORK/pkg/nav2-map.yaml" params_file:="$WORK/params.yaml" use_rviz:=False > "$WORK/launch.log" 2>&1 &
LAUNCH=$!
set +e; wait $RUNNER; CODE=$?; set -e
cat "$WORK/pkg/run-report.json" 2>/dev/null || true
exit $CODE
