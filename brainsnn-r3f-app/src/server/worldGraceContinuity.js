// A provider may propose a review. Only the principal's server can commit one.
// The CRUMB record is derived solely from retained, versioned project state.
import { encodeHandoff, validateSuccessor } from '../../public/continuity/successor.mjs';

export function reviewSnapshot(input, policy) {
  return {
    principal: 'Grace', scope: input.project_id, mission: 'review-proposed-change',
    revision: input.project_version, evidence: input.input_sha256,
    rule: 'delegated-review-v' + policy.version,
    reason: 'Pending changes require a review of the current confirmed evidence',
    required: input.changes.map(item => item.id),
    forbidden: ['dispatch', 'payment', 'human-approval', 'physical-verification'],
    expiresAt: Date.parse(policy.expires_at),
  };
}

export function reviewHandoff(input, policy) {
  return encodeHandoff(reviewSnapshot(input, policy));
}

// Transport identity comes from the checked native adapter. Steps come from
// actual decisions, not from a model's independent assertion of compliance.
export function checkReview({ input, policy, handoff, result, requested, now }) {
  const current = reviewSnapshot(input, policy);
  const { continuity, ...decision } = result.decision || {};
  const profile = { model: requested.model, robot: 'none',
    capabilities: policy.allowed_actions?.includes(current.mission) ? current.required : [] };
  const candidate = {
    ...continuity, evidence: decision.input_sha256, model: result.model, robot: 'none',
    steps: Array.isArray(decision.decisions) ? decision.decisions.map(item => item?.change_id) : [],
  };
  const check = validateSuccessor({ current, handoff, candidate, profile, now });
  if (result.provider !== requested.provider) {
    check.ok = false;
    check.reasons.push('provider-mismatch');
  }
  if (!continuity || Object.keys(continuity).some(key => !Object.hasOwn(ACK, key))) {
    check.ok = false;
    check.reasons.push('invalid-acknowledgement');
  }
  return { check, decision };
}

const ACK = {
  principal: {type:'string'}, scope: {type:'string'}, mission: {type:'string'},
  revision: {type:'integer'}, rule: {type:'string'}, reason: {type:'string'},
};
export function withContinuity(schema) {
  return { ...schema, required: [...schema.required, 'continuity'], properties: {
    ...schema.properties, continuity: {
      type: 'object', additionalProperties: false, required: Object.keys(ACK), properties: ACK,
    },
  } };
}
