"""Adversarial guard tests exercise dispatch and stops, not schema mirrors."""
import copy
from dataclasses import replace
import unittest

from robotics.cloud_policy import ActionChunk, Binding, Clock, EdgeGuard, GuardError, GuardLimits
from robotics.cloud_policy.examples import (
    EPOCH_US, chunk, clock, example_configuration, heartbeat, lease, observation,
)
from robotics.physical_intelligence.contracts import parse


class GuardTests(unittest.TestCase):
    def setup_guard(self, limits=None, actions=((.01, .01), (.02, .02), (.03, .03))):
        binding, profile, defaults = example_configuration()
        guard = EdgeGuard(binding, profile, limits or defaults)
        current = lease(binding)
        obs = observation(binding)
        guard.acquire(current, clock(0))
        guard.observe(obs, clock(0))
        guard.heartbeat(heartbeat(binding, current), clock(0))
        if actions is not None:
            guard.accept_chunk(chunk(binding, current, obs, actions), clock(0))
        return guard, binding, current, obs

    def test_dispatch_uses_clock_and_never_duplicates_a_step(self):
        guard, _, _, _ = self.setup_guard()
        first = guard.tick(clock(0))
        self.assertEqual((first.kind, first.values, first.step_index), ("candidate", (.01, .01), 0))
        self.assertEqual(first.valid_until_us, EPOCH_US + 50_000)
        self.assertEqual(guard.tick(clock(10_000)).kind, "wait")
        self.assertEqual(guard.tick(clock(100_000)).values, (.03, .03))
        stopped = guard.tick(clock(150_000))
        self.assertEqual((stopped.kind, stopped.reason), ("stop", "chunk-exhausted"))

    def test_delayed_tick_skips_actions_instead_of_playing_catch_up(self):
        guard, _, _, _ = self.setup_guard()
        decision = guard.tick(clock(100_000))
        self.assertEqual((decision.step_index, decision.values), (2, (.03, .03)))

    def test_replacement_discards_unplayed_old_actions(self):
        guard, binding, current, _ = self.setup_guard()
        guard.tick(clock(0))
        obs = observation(binding, 1, 50_000, (.01, .01))
        guard.observe(obs, clock(50_000))
        guard.accept_chunk(chunk(binding, current, obs, ((.04, .04), (.05, .05)), 1), clock(50_000))
        decision = guard.tick(clock(50_000))
        self.assertEqual((decision.chunk_sequence, decision.step_index, decision.values), (1, 0, (.04, .04)))

    def test_every_identity_is_bound_by_the_exact_digest(self):
        for key in Binding.__dataclass_fields__:
            with self.subTest(key=key):
                guard, binding, current, obs = self.setup_guard()
                other = replace(binding, **{key: "a" * 64 if key.endswith("sha256") else "different"})
                bad = chunk(binding, current, obs, sequence=1).to_dict()
                bad["binding_sha256"] = other.digest
                with self.assertRaisesRegex(GuardError, "binding-mismatch"):
                    guard.accept_chunk(bad, clock(0))
                self.assertEqual(guard.tick(clock(0)).kind, "stop")

    def test_profile_hash_is_checked_before_start(self):
        binding, profile, _ = example_configuration()
        with self.assertRaisesRegex(ValueError, "Embodiment"):
            EdgeGuard(replace(binding, embodiment_sha256="f" * 64), profile)

    def test_bad_dimensions_limits_nan_booleans_and_extra_fields_halt(self):
        mutations = [
            lambda x: x.update(actions=[[float("nan"), 0.0]]),
            lambda x: x.update(actions=[[.01]]),
            lambda x: x.update(actions=[[1.1, .01]]),
            lambda x: x.update(actions=[[True, .01]]),
            lambda x: x.update(actions=[[.01, .01], [.2, .2]]),
            lambda x: x.update(frame_rate_hz=100),
            lambda x: x.update(sequence=True),
            lambda x: x.update(allow_unsafe=True),
        ]
        for mutate in mutations:
            with self.subTest(mutate=mutate):
                guard, binding, current, obs = self.setup_guard(actions=None)
                bad = chunk(binding, current, obs).to_dict()
                mutate(bad)
                with self.assertRaises(GuardError):
                    guard.accept_chunk(bad, clock(0))
                self.assertEqual(guard.state, "human_required")
                self.assertIsNone(guard.chunk)

    def test_new_chunk_still_cannot_jump_from_measured_state(self):
        guard, binding, current, obs = self.setup_guard(actions=None)
        guard.accept_chunk(chunk(binding, current, obs, ((.8, .8),)), clock(0))
        result = guard.tick(clock(0))
        self.assertEqual((result.kind, result.reason), ("stop", "dispatch-velocity-limit"))

    def test_replacement_cannot_jump_from_last_dispatched_target(self):
        guard, binding, current, _ = self.setup_guard()
        guard.tick(clock(0))
        obs = observation(binding, 1, 50_000, (.01, .01))
        guard.observe(obs, clock(50_000))
        guard.accept_chunk(chunk(binding, current, obs, ((.2, .2),), 1), clock(50_000))
        self.assertEqual(guard.tick(clock(50_000)).reason, "dispatch-velocity-limit")

    def test_measured_tracking_error_stops_a_smooth_policy(self):
        guard, binding, _, _ = self.setup_guard()
        guard.tick(clock(0))
        guard.observe(observation(binding, 1, 50_000, (-.2, .0)), clock(50_000))
        self.assertEqual(guard.tick(clock(50_000)).reason, "tracking-error")

    def test_policy_input_must_be_a_known_local_observation(self):
        for field, value in (("observation_sha256", "a" * 64), ("observation_sequence", 20), ("capture_time_us", EPOCH_US + 1)):
            guard, binding, current, obs = self.setup_guard(actions=None)
            bad = chunk(binding, current, obs).to_dict()
            bad[field] = value
            with self.assertRaises(GuardError):
                guard.accept_chunk(bad, clock(0))
            self.assertEqual(guard.tick(clock(0)).kind, "stop")

    def test_replayed_chunk_and_same_observation_replacements_stop(self):
        for sequence in (0, 1):
            guard, binding, current, obs = self.setup_guard()
            with self.assertRaisesRegex(GuardError, "replay"):
                guard.accept_chunk(chunk(binding, current, obs, sequence=sequence), clock(0))
            self.assertEqual(guard.state, "human_required")

    def test_observation_and_heartbeat_sequences_cannot_rewind(self):
        guard, binding, current, obs = self.setup_guard()
        with self.assertRaisesRegex(GuardError, "observation-replay"):
            guard.observe(obs, clock(0))
        guard, binding, current, _ = self.setup_guard()
        with self.assertRaisesRegex(GuardError, "heartbeat-replay"):
            guard.heartbeat(heartbeat(binding, current), clock(0))

    def test_missing_heartbeat_and_missing_policy_do_not_emit(self):
        binding, profile, limits = example_configuration()
        guard = EdgeGuard(binding, profile, limits)
        guard.acquire(lease(binding), clock(0))
        guard.observe(observation(binding), clock(0))
        self.assertEqual(guard.tick(clock(0)).reason, "heartbeat-missing")
        guard, binding, current, _ = self.setup_guard(actions=None)
        self.assertEqual(guard.tick(clock(0)).kind, "wait")
        guard.observe(observation(binding, 1, 600_000), clock(600_000))
        guard.heartbeat(heartbeat(binding, current, 1, 600_000), clock(600_000))
        self.assertEqual(guard.tick(clock(600_000)).reason, "policy-timeout")

    def test_old_heartbeat_and_old_policy_input_stop_independently(self):
        guard, binding, _, _ = self.setup_guard()
        guard.observe(observation(binding, 1, 350_000), clock(350_000))
        self.assertEqual(guard.tick(clock(350_000)).reason, "stale-heartbeat")
        guard, binding, current, _ = self.setup_guard(actions=((.01, .01),) * 10)
        guard.observe(observation(binding, 1, 260_000), clock(260_000))
        guard.heartbeat(heartbeat(binding, current, 1, 260_000), clock(260_000))
        self.assertEqual(guard.tick(clock(260_000)).reason, "stale-policy-input")

    def test_future_stale_and_uncertain_clock_inputs_are_refused(self):
        guard, binding, _, _ = self.setup_guard()
        with self.assertRaisesRegex(GuardError, "future-observation"):
            guard.observe(observation(binding, 1, 50_000), clock(0))
        guard, binding, _, _ = self.setup_guard()
        with self.assertRaisesRegex(GuardError, "stale-observation"):
            guard.observe(observation(binding, 1, 1), clock(300_000))
        guard, _, _, _ = self.setup_guard()
        self.assertEqual(guard.tick(clock(0, 10_001)).reason, "clock-uncertain")

    def test_wall_clock_jump_or_monotonic_reversal_latches(self):
        guard, _, _, _ = self.setup_guard()
        self.assertEqual(guard.tick(Clock(EPOCH_US + 30_000, 0, 0)).reason, "clock-jump")
        guard, _, _, _ = self.setup_guard()
        guard.tick(clock(50_000))
        self.assertEqual(guard.tick(clock(49_999)).reason, "clock-reversed")

    def test_uncertainty_cannot_cross_action_deadline(self):
        guard, _, _, _ = self.setup_guard()
        decision = guard.tick(clock(49_000, 2000))
        self.assertEqual(decision.kind, "stop")
        self.assertIn(decision.reason, ("late-action", "action-window-uncertain"))

    def test_uncertainty_cannot_dispatch_before_the_action_window(self):
        guard, _, _, _ = self.setup_guard()
        self.assertEqual(guard.tick(clock(0, 100)).kind, "wait")
        self.assertEqual(guard.tick(clock(100, 100)).kind, "candidate")

    def test_candidate_expiry_is_bounded_by_observation_heartbeat_and_lateness(self):
        cases = [
            (GuardLimits(), 240_000, 250_000),
            (replace(GuardLimits(), max_observation_age_us=500_000, heartbeat_timeout_us=230_000), 220_000, 230_000),
            (replace(GuardLimits(), max_action_lateness_us=20_000), 225_000, 230_001),
        ]
        for limits, at_us, expiry_us in cases:
            with self.subTest(expiry_us=expiry_us):
                guard, binding, current, obs = self.setup_guard(limits, actions=None)
                guard.accept_chunk(chunk(binding, current, obs, ((.01, .01),) * 7, at_us=10_000), clock(10_000))
                decision = guard.tick(clock(at_us))
                self.assertEqual(decision.kind, "candidate")
                self.assertEqual(decision.valid_until_us, EPOCH_US + expiry_us)

    def test_late_action_is_not_dispatched(self):
        guard, _, _, _ = self.setup_guard(replace(GuardLimits(), max_action_lateness_us=1000))
        self.assertEqual(guard.tick(clock(25_000)).reason, "late-action")

    def test_expired_lease_and_revoked_heartbeat_stop(self):
        guard, _, _, _ = self.setup_guard()
        self.assertEqual(guard.tick(clock(1_000_000)).reason, "lease-expired")
        guard, binding, current, _ = self.setup_guard()
        revoked = replace(heartbeat(binding, current, 1, 1), permit=False)
        with self.assertRaisesRegex(GuardError, "authority-revoked"):
            guard.heartbeat(revoked, clock(1))
        self.assertEqual(guard.tick(clock(1)).state, "revoked")

    def test_lease_replays_are_not_renewals(self):
        guard, _, current, _ = self.setup_guard()
        with self.assertRaisesRegex(GuardError, "lease-replay"):
            guard.acquire(current, clock(0))

    def test_old_release_cannot_clear_new_owner(self):
        guard, binding, old, _ = self.setup_guard()
        new = lease(binding, 2, 10_000)
        guard.acquire(new, clock(10_000))
        guard.release(old.lease_id, old.epoch)
        self.assertEqual(guard.state, "active")
        guard.release(new.lease_id, new.epoch)
        self.assertEqual(guard.state, "finished")

    def test_link_loss_needs_fresh_recovery_and_preserves_budget(self):
        guard, binding, _, _ = self.setup_guard()
        guard.link_lost()
        self.assertEqual(guard.tick(clock(0)).kind, "stop")
        second = lease(binding, 2, 50_000)
        with self.assertRaisesRegex(GuardError, "recovery-or-human"):
            guard.acquire(second, clock(50_000))
        obs = observation(binding, 1, 50_000, (.01, .01))
        guard.recover(second, obs, heartbeat(binding, second, at_us=50_000), clock(50_000))
        self.assertEqual((guard.state, guard.recovery_attempts, guard.chunk), ("active", 1, None))
        self.assertEqual(guard.tick(clock(50_000)).kind, "wait")
        guard.acquire(lease(binding, 3, 60_000), clock(60_000))
        self.assertEqual(guard.recovery_attempts, 1)

    def test_human_escalation_cannot_be_downgraded_by_another_fault(self):
        guard, binding, current, obs = self.setup_guard()
        with self.assertRaises(GuardError):
            guard.accept_chunk(chunk(binding, current, obs), clock(0))
        guard.link_lost()
        self.assertEqual(guard.state, "human_required")
        with self.assertRaisesRegex(GuardError, "automatic-recovery-not-allowed"):
            guard.recover(lease(binding, 2, 50_000), observation(binding, 1, 50_000),
                          heartbeat(binding, lease(binding, 2, 50_000), at_us=50_000), clock(50_000))

    def test_inflight_responses_after_link_loss_do_not_force_early_human_escalation(self):
        guard, binding, current, obs = self.setup_guard()
        guard.link_lost()
        with self.assertRaisesRegex(GuardError, "lease-not-active"):
            guard.heartbeat(heartbeat(binding, current, 1, 1), clock(1))
        with self.assertRaisesRegex(GuardError, "lease-not-active"):
            guard.accept_chunk(chunk(binding, current, obs, sequence=1), clock(1))
        self.assertEqual((guard.state, guard.recovery_attempts), ("halted", 0))

    def test_terminal_stops_cannot_be_cleared_by_new_lease_or_human_label(self):
        for operation in ("emergency_stop", "revoke"):
            guard, binding, _, _ = self.setup_guard()
            getattr(guard, operation)()
            expected_state = guard.state
            current = lease(binding, 2, 50_000, "human")
            with self.assertRaises(GuardError):
                guard.human_takeover(current, observation(binding, 1, 50_000),
                                     heartbeat(binding, current, at_us=50_000), clock(50_000))
            guard.link_lost()
            self.assertEqual(guard.tick(clock(50_000)).state, expected_state)

    def test_authenticated_human_takeover_is_separate_from_ai_recovery(self):
        guard, binding, current, obs = self.setup_guard()
        with self.assertRaises(GuardError):
            guard.accept_chunk(chunk(binding, current, obs), clock(0))
        human = lease(binding, 2, 50_000, "human")
        guard.human_takeover(human, observation(binding, 1, 50_000),
                             heartbeat(binding, human, at_us=50_000), clock(50_000))
        self.assertEqual((guard.state, guard.lease.controller_kind, guard.recovery_attempts), ("active", "human", 0))

    def test_input_mutation_after_acceptance_cannot_change_actions(self):
        guard, binding, current, obs = self.setup_guard(actions=None)
        raw = chunk(binding, current, obs).to_dict()
        raw["actions"] = [list(row) for row in raw["actions"]]
        guard.accept_chunk(raw, clock(0))
        raw["actions"][0][0] = .9
        self.assertEqual(guard.tick(clock(0)).values, (.01, .01))

    def test_duplicate_json_keys_and_nonfinite_constants_are_not_accepted(self):
        for raw in (b'{"sequence":1,"sequence":2}', b'{"x":NaN}', b'{"x":Infinity}'):
            with self.assertRaises(ValueError):
                parse(raw)


if __name__ == "__main__":
    unittest.main()
