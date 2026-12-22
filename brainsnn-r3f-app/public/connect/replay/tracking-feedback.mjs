import { spatialEngineHash } from '../../world/spatial-engine.mjs';

export const trackingFindings = Object.freeze([
  'tracking-gap', 'ambiguous-association', 'handoff-unconfirmed', 'clock-mismatch', 'metric-below-threshold',
]);

const referenceKeys = [
  'schema', 'fromPlanId', 'fromReceiptId', 'reportId', 'source', 'outcome',
  'confirmedTraversals', 'elapsedSeconds', 'findings',
];
const planIdPattern = /^replay_[a-f0-9]{64}$/;
const receiptIdPattern = /^campaign_[a-f0-9]{32}$/;
const reportIdPattern = /^multicam_[a-f0-9]{64}$/;
const maxTrialSeconds = 3600;

export function validTrackingFeedback(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== referenceKeys.length ||
      !referenceKeys.every(key => Object.hasOwn(value, key)) ||
      value.schema !== 'brainsnn.grace.tracking-feedback.v1' || value.source !== 'simulation' ||
      !planIdPattern.test(value.fromPlanId) || !receiptIdPattern.test(value.fromReceiptId) ||
      !reportIdPattern.test(value.reportId) || !['complete', 'hold'].includes(value.outcome) ||
      ![0, 1].includes(value.confirmedTraversals) || !Array.isArray(value.findings) ||
      value.findings.length > trackingFindings.length || new Set(value.findings).size !== value.findings.length ||
      !value.findings.every(code => trackingFindings.includes(code))) return false;

  const elapsed = value.elapsedSeconds;
  if (value.confirmedTraversals === 0 ? elapsed !== null :
      !Number.isFinite(elapsed) || elapsed <= 0 || elapsed > maxTrialSeconds) return false;
  return value.outcome === 'complete'
    ? value.confirmedTraversals === 1 && value.findings.length === 0
    : value.findings.length > 0;
}

/** A reviewed fictional tracking report supplies evidence for one traversal. It
 * cannot supply a full shift, set a business limit, or confer approval. The
 * report must match the currently displayed simulation before it enters review. */
export function trackingFeedbackFromReport(plan, report) {
  const { reportId, ...payload } = report ?? {};
  if (report?.schema !== 'brainsnn.grace.hotel-multicam.v1' || report.principal !== 'Grace' ||
      report.source !== 'simulation' || report.simulationOnly !== true ||
      report.physicalValidated !== false || report.hardwareCommands !== false ||
      report.planId !== plan.id || report.receiptId !== plan.receipt.receiptId ||
      report.floorSha256 !== spatialEngineHash(plan.site.world) ||
      spatialEngineHash(report.config) !== spatialEngineHash(plan.config) ||
      typeof reportId !== 'string' || reportId !== 'multicam_' + spatialEngineHash(payload)) {
    throw Error('Review a complete camera report from the current hotel simulation.');
  }
  const reference = {
    schema: 'brainsnn.grace.tracking-feedback.v1', fromPlanId: plan.id, fromReceiptId: plan.receipt.receiptId,
    reportId, source: 'simulation', outcome: report.outcome?.status,
    confirmedTraversals: report.outcome?.delivery?.confirmedTraversals,
    elapsedSeconds: report.outcome?.delivery?.elapsedSeconds,
    findings: report.outcome?.findings,
  };
  if (!validTrackingFeedback(reference)) throw Error('The report does not contain a consistent traversal review.');
  return reference;
}

export function nextTrackingReview(reference) {
  if (!validTrackingFeedback(reference)) throw Error('Review an intact camera report first.');
  return reference.outcome === 'hold'
    ? {patch: {cart: 'unknown'}, message: 'Hold the next simulation. Recheck the camera coverage, position or handoff evidence before planning another trial.'}
    : {patch: null, message: 'One simulated traversal is supported by the camera evidence. Review other operating conditions and record a full shift separately.'};
}
