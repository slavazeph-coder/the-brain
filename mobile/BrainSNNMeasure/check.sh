#!/bin/sh
set -eu
cd "$(dirname "$0")"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
xcrun swiftc Sources/PhoneSpan.swift Tests/Smoke.swift -o "$tmp/smoke"
"$tmp/smoke" "$tmp/plane.json" "$tmp/lidar.json"
node --input-type=module - "$tmp/plane.json" "$tmp/lidar.json" <<'JS'
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {evaluatePhoneSpan} from '../../brainsnn-r3f-app/public/world/phone-span.mjs';
for (const [index, file] of process.argv.slice(2).entries()) {
  const result = evaluatePhoneSpan(JSON.parse(readFileSync(file, 'utf8')));
  assert.equal(result.source, ['arkit-plane', 'arkit-lidar'][index]);
  assert.equal(result.metricVerified, false);
  assert(Math.abs(result.distanceM - [1.004, 1][index]) < 1e-9);
}
console.log('Both Swift exports imported in BrainSNN');
JS
xcodebuild -project BrainSNNMeasure.xcodeproj -target BrainSNNMeasure -configuration Debug \
  -sdk iphoneos CODE_SIGNING_ALLOWED=NO SYMROOT="$tmp/build" OBJROOT="$tmp/obj" build
