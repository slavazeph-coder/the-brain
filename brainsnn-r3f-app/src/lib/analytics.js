// Event tracking.
//
// Events post to /api/events by default. The allowlist prevents ad-hoc event
// names from silently widening what the product collects, and pasted content is
// stripped before anything leaves the browser.
import { attribution } from './attribution.js';

const allowedEvents = new Set([
  'visit',
  'cortex_viewed',
  'scan_started',
  'scan_completed',
  'scan_fallback_completed',
  'scan_failed',
  'example_selected',
  'result_section_viewed',
  'result_feedback_submitted',
  'improve_started',
  'fix_applied',
  'fix_applied_all',
  'fix_undone',
  'draft_copied',
  'rewrite_goal_selected',
  'version_compared',
  'export_downloaded',
  'share_text_copied',
  'upgrade_clicked',
  'pilot_clicked',
  'pricing_viewed',
  'checkout_started',
  'lead_form_viewed',
  'lead_captured',
  'autopsy_started',
  'autopsy_completed',
  'layer_trace_viewed',
  'classic_preset_selected',
  'share_card_shared',
  'share_card_downloaded',
  'brain3d_fallback_used',
  'gaugegap_landing_viewed',
  'gaugegap_lab_selected',
  'gaugegap_filter_selected',
  'gaugegap_surprise_clicked',
  'gaugegap_pathway_selected',
  'gaugegap_client_cta_clicked',
  'gaugegap_content_scan_started',
  'gaugegap_content_scan_completed',
  'gaugegap_content_challenge_opened',
  'gaugegap_content_challenge_shared',
  'gaugegap_content_challenge_copied',
  'gaugegap_content_sample_loaded',
  'gaugegap_content_rewrite_created',
  'gaugegap_snn_run',
  'gaugegap_brain_challenge_opened',
  'gaugegap_brain_mission_won',
  'gaugegap_brain_intervention',
  'gaugegap_brain_level_loaded',
  'gaugegap_brain_proof_exported',
  'reconstruct_page_viewed',
  'reconstruct_command_copied',
  'reconstruct_scan_copy_clicked',
  'holdout_evidence_viewed',
  'holdout_evidence_cta_clicked',
  'coherence_landing_viewed',
  'coherence_demo_played',
  'behaviour_home_viewed',
  'lobby_home_viewed',
  'front_door_viewed',
  'front_door_opened',
  'version_created',
  'memory_saved',
  'queue_added',
  'content_approved',
  'export_opened',
  'analyzer_checkout_returned',
  'agent_lab_viewed',
  // Fired by the static robot game (public/world/game.mjs) straight to /api/events; listed here so both lists match.
  'robot_game_viewed',
  'robot_game_run',
  'robot_game_level_completed',
  'robot_game_level_opened',
  'robot_game_reset',
  'robot_game_challenge_shared',
  'robot_game_challenge_opened',
  'robot_game_for_work_opened',
  'robot_game_link_opened',
  // Wire a robot brain (public/world/wire.mjs); the page posts these itself, like the robot game.
  'wire_brain_viewed',
  'wire_brain_run',
  'wire_brain_level_completed',
  'wire_brain_tested',
  'wire_brain_exported',
  'companies_viewed',
  'companies_link_opened',
  'world_engine_home_viewed',
  'world_engine_scan_cta_clicked',
  'world_industry_opened',
  'world_capture_opened',
  'world_capture_local_files_prepared',
  'world_capture_goal_selected',
  'world_capture_local_handoff',
  'toy_opened',
  'toy_first_poke',
  'toy_shake',
  'toy_sound_toggled',
  'toy_slice_toggled',
  'toy_palette_changed',
  'toy_share_opened',
  'toy_clip_saved',
  'toy_card_saved',
  'toy_link_copied',
  'toy_more_clicked',
  'toy_fool_finished',
  'toy_duel_finished',
  'toy_defend_finished',
  'survival_world_opened',
  'survival_world_external_clicked',
  'proof_missions_viewed',
  'proof_mission_opened',
  'refund_mission_viewed',
  'refund_mission_run',
  'refund_mission_forked',
  'refund_mission_proof_exported',
  'workflow_mission_viewed',
  'workflow_mission_run',
  'workflow_mission_forked',
  'workflow_mission_proof_exported',
  'bug_hunt_mission_viewed',
  'bug_hunt_mission_run',
  'bug_hunt_mission_forked',
  'bug_hunt_mission_proof_exported',
  'reproduce_mission_viewed',
  'reproduce_mission_run',
  'reproduce_mission_forked',
  'reproduce_mission_proof_exported',
  'navigation_mission_viewed',
  'navigation_mission_run',
  'navigation_mission_forked',
  'navigation_mission_proof_exported',
]);

export const __ALLOWED_EVENTS_FOR_TEST = Object.freeze([...allowedEvents]);

const REDACTED_PROPERTIES = ['content', 'rawContent', 'text'];

export function sanitizeProperties(properties = {}) {
  const safe = { ...properties };
  for (const field of REDACTED_PROPERTIES) delete safe[field];
  return safe;
}

export const DEFAULT_SINK_URL = '/api/events';

function sinkUrl() {
  let configured;
  try {
    // Static member access only. Optional chaining or indexing on import.meta.env
    // makes Vite inline the whole env object, including every VITE_* variable
    // present at build time (scripts/check-env-exposure.mjs enforces this). Outside
    // Vite, import.meta.env is undefined and this throws into the catch below.
    configured = import.meta.env.VITE_ANALYTICS_URL;
  } catch {
    configured = undefined;
  }
  if (configured === 'off') return '';
  return configured || DEFAULT_SINK_URL;
}

export function isAnalyticsConfigured() {
  return Boolean(sinkUrl());
}

export function track(eventName, properties = {}) {
  if (!allowedEvents.has(eventName)) return;
  const safeProperties = sanitizeProperties(properties);

  if (typeof window !== 'undefined' && window.__BRAINSNN_ANALYTICS_DEBUG__) {
    console.info('[brainsnn:track]', eventName, safeProperties);
  }

  const url = sinkUrl();
  if (!url || typeof window === 'undefined') return;

  const payload = JSON.stringify({
    event: eventName,
    properties: safeProperties,
    from: attribution(),
    path: window.location?.pathname,
    at: new Date().toISOString(),
  });

  try {
    if (navigator.sendBeacon) {
      navigator.sendBeacon(url, new Blob([payload], { type: 'application/json' }));
      return;
    }
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Analytics must never break the page it is measuring.
  }
}
