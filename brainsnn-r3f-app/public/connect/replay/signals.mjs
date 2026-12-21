// The hotel has no live sensors. Inject one simulated observation at a time,
// then apply the same independent checks to the path and observation.
import { spatialEngineHash as hash } from '../../world/spatial-engine.mjs';

export const faults = Object.freeze(['blackout', 'drift', 'stop', 'timeout', 'mismatch']);

export function checkSignals({views, offset, tolerance, stop, timedOut, handoff, route, expected}) {
  const hold = (code, reason) => ({code, reason, hold:true});
  if (!Number.isInteger(views) || views < 1)
    return hold('blackout','Camera view lost. Hold until the view is restored and the route is checked again.');
  if (!Number.isFinite(offset) || offset < 0 || !Number.isFinite(tolerance) || tolerance < 0 || offset > tolerance)
    return hold('drift','Position readings disagree beyond the clearance margin. Recheck the robot’s location.');
  if (stop !== false)
    return hold('stop','The stop signal takes priority, even in an empty corridor. Confirm the signal has cleared.');
  if (timedOut && handoff !== true)
    return hold('timeout','The wait expired without a confirmed handoff. Leave the delivery incomplete.');
  if (!Array.isArray(route) || !route.length || hash(route) !== expected)
    return hold('mismatch','The proposed path differs from the route Grace selected. Discard it and replan.');
  return {code:'matched',reason:'The path matches the selected route.',hold:false};
}

export function replaySignals(fault, selected, baseline, current, margin) {
  const detour = selected?.strategy === 'detour';
  const path = (detour ? current : baseline)?.route;
  const expected = (detour ? selected?.current : selected?.base)?.routeSha256;
  if (!fault && !selected?.possible) return null;
  const check = checkSignals({
    views: fault === 'blackout' ? 0 : 1,
    offset: fault === 'drift' ? margin + .5 : 0, tolerance:margin,
    stop: fault === 'stop', timedOut: fault === 'timeout', handoff:false,
    route: fault === 'mismatch' ? path?.slice(0,-1) : path, expected,
  });
  let evidence;
  if (fault === 'drift') evidence = (margin + .5).toFixed(2) + ' m apart against a ' + margin.toFixed(2) + ' m margin.';
  if (fault === 'blackout') evidence = '0 camera views available.';
  if (fault === 'mismatch') evidence = 'Expected ' + (path?.length ?? 0) + ' route points. Received ' + Math.max(0, (path?.length ?? 0)-1) + '.';
  if (fault === 'stop') evidence = 'Stop signal active.';
  if (fault === 'timeout') evidence = 'Wait limit reached. No handoff recorded.';
  return {...check, simulated:true, ...(evidence ? {evidence} : {})};
}
