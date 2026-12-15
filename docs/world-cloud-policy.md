# Grace supervision and cloud policy execution

`robotics/cloud_policy/` implements a first-party, clocked edge guard for policy
action candidates. Grace can manage the task and attempt bounded recovery. Human
takeover is an explicit escalation after the recovery allowance is exhausted or
the independent guard refuses the mission. Grace decisions retain their AI
identity; they are never recorded as human approvals.

The runnable path in this package is an **authored offline replay**. It executes
the actual guard and writes exact input and result receipts. It makes no model
calls and imports no hardware driver. An optional Adamo HTTP library supports a
customer-authorized provider account, but no provider account, subscription,
credentials, robot connection or production route is configured by this package.

## Responsibilities

| Component | Responsibility |
| --- | --- |
| Grace supervisor | Choose a task and permitted policy; inspect outcomes; request bounded recovery or a human handoff. |
| Tenant service | Authenticate the client; check paid entitlement, current budget, data sharing and delegated task authority; pin the approved deployment. |
| Robot policy | Produce embodiment-specific joint-position candidates from known observations. Chat-model output is not an actuator contract. |
| Edge guard | Check exact bindings, source freshness, clocks, ownership, sequence and position/velocity limits before emitting a candidate. |
| Local robot controller | Enforce the qualified physical operating envelope, collision/force/speed limits and independent stopping. Confirm actual standstill. |

This module does not change the existing physical mission runner or its
independent supervisor. A cloud stop response or a guard `stop` decision is not
evidence that a physical robot has stopped.

## Contracts and trusted inputs

The package reuses the existing strict finite-number, duplicate-key rejection,
SHA-256 and atomic-output helpers in `robotics/physical_intelligence/contracts.py`.
All new contracts reject missing and unknown fields, booleans masquerading as
numbers, non-finite values and unbounded shapes. Validated arrays become immutable
tuples; changing an incoming JSON object cannot change an accepted chunk.

`Binding` pins tenant, robot, scene revision, embodiment digest, model identifier,
model revision digest, policy revision digest, task identifier and SHA-256 of the
exact UTF-8 task text. Every message carries the binding digest. The local
`Embodiment` specifies a fixed frame rate and each joint's name, unit, minimum,
maximum, velocity limit and measured tracking tolerance. Supported candidates are
absolute joint positions; the guard never guesses unit conversions or joint order.

The following inputs must come from independently authenticated systems, not the
policy model or editable browser fields:

- `Lease`: holder kind, unique ID, monotonically increasing epoch and fixed expiry.
- `Heartbeat`: the active lease, sequence, time, authority, drive guard and scene status.
- `Observation`: source hash, sequence, capture time and actual joint measurements.
- `Clock`: synchronized wall time, local monotonic time and a bounded synchronization error.
- The deployment binding, embodiment, limits and recovery allowance.

A digest establishes byte identity, not the truth of a sensor reading or the
identity of its author. The host must authenticate and verify these inputs. The
local controller still owns physical protections; these numerical checks are not
a collision solver, force controller or hardware safety certification.

## Python interface

```python
from robotics.cloud_policy import EdgeGuard

guard = EdgeGuard(binding, embodiment, limits)
guard.acquire(authorized_lease, local_clock)
guard.observe(authenticated_observation, local_clock)
guard.heartbeat(independent_supervisor_heartbeat, local_clock)
guard.accept_chunk(policy_action_chunk, local_clock)
decision = guard.tick(local_clock)
```

Methods accept typed immutable contracts or their exact schema-bearing dictionaries.
`tick()` returns a `Decision` with `kind` equal to `candidate`, `wait` or `stop`.
A candidate includes its source binding, chunk sequence, step index, vector and
`valid_until_us`. It is a short-lived input to a separately qualified controller,
not permission to connect to a robot. Its expiry is the earliest action-window,
lease, heartbeat or input-freshness deadline. The clock error bound must also
place it inside the action window before it can be emitted.

The edge guard rejects stale or unexplained future observations, excessive clock
uncertainty, clock jumps, expired leases, lost heartbeats, repeated sequences,
unknown input hashes, wrong robot/model/revision bindings, invalid dimensions and
limit violations. It measures freshness conservatively using the clock error bound.
Only a newer chunk derived from a newer known observation replaces the old queue.
Late steps are skipped rather than played in a catch-up burst. No candidate is
emitted outside its action time window, and the guard stops at chunk exhaustion.

`recover(new_lease, observation, heartbeat, clock)` is allowed only from a
recoverable halt. Every attempt consumes the mission-wide allowance. It requires
a newer Grace lease, fresh independent local state and a current heartbeat. It
restores readiness but does not emit an action or reuse the previous chunk. The
authored default is two recoveries; actual deployment limits are trusted server
configuration. Lease renewals do not reset the recovery counter.

`human_takeover(...)` requires a distinct authenticated human lease. It can handle
an escalated mission but cannot clear an emergency stop, revoked authority or a
finished mission. `emergency_stop()` and `revoke()` clear pending candidates and
latch the respective state. An old controller's delayed release cannot cancel a
new owner. In-flight traffic after a halt cannot resume it or force an early
human escalation.

Guard state and diagnostics are process-local. A deployed host must persist
revocations, used lease epochs, recovery counts and run ownership; on restart it
must hold motion until it has reconciled those records and obtained fresh
independent readiness. Creating a new guard instance is not an authorized reset
of a physical stop. Diagnostics retain at most 256 events; persist full receipts
through the existing project evidence service when needed.

## Run the authored example

From the repository root, with Python 3.10 or later and no extra dependencies:

```bash
python -m robotics.cloud_policy replay
python -m robotics.cloud_policy replay --output /tmp/brainsnn-cloud-policy-replay
python -m robotics.cloud_policy replay --input /tmp/brainsnn-cloud-policy-replay/input.json
python -m unittest discover -s tests/cloud_policy -p 'test_*.py' -v
```

The built-in example emits six position candidates, halts on exhausted chunks,
successfully resumes twice with fresh state and new leases, then escalates the
third attempted recovery. Its receipts mark `origin: authored-replay`,
`modelInferenceExecuted: false`, `networkCalls: false`, `physicalRobot: false` and
`hardwareCommandsAllowed: false`. `automatic_recovery_attempts` counts consumed
attempts; `automatic_recoveries` counts only successful readiness restorations.
Exit 0 means the explicit fixture expectations
matched; it does not mean the final mission remained active or a robot completed
a physical task. Unexpected outcomes return exit 1; invalid input or an existing
output directory returns exit 2. Outputs never overwrite previous evidence.

## Optional Adamo customer-account adapter

The December 15 reference describes [Adamo Cloud inference](https://docs.adamohq.com/inference/):
robot sensor/state streams feed hosted policies and action chunks return to the
robot. [Adamo's control documentation](https://docs.adamohq.com/control/) requires
robot-side ownership and freshness checks; an ownership message alone is not an
access-control boundary. Its documented Python SDK 1.0 lacks the robot link
heartbeat helper, so this package does not assume that helper exists.

`robotics.cloud_policy.adamo.AdamoClient` provides only the documented HTTP
lifecycle: start, status and stop, at the fixed HTTPS origin
`https://api.adamohq.com`. It does not follow redirects, accept arbitrary endpoint
URLs, put credentials in URLs, echo provider error bodies or automatically retry
side effects. A single tenant/account instance has an exact deployment allowlist
and run handles scoped to that instance. Each task binding receives at most one
start attempt, including when the outcome is unknown after a timeout. The host
must reconcile the provider before authorizing a new task.

Construction requires `authorize(binding, operation)`. It must return exactly
`True` after checking current server-side paid entitlement, budget, observation
sharing, task authority and independently verified local execution readiness.
The task text must hash to the approved binding. Payment revocation should block
new inference while leaving the authenticated stop path available. A model answer
or caller-supplied `paid: true` must never implement this callback.

**`start()` can cause real motion at the provider.** The local edge guard is not
automatically installed between Adamo's output channels and a robot. Do not expose
this library through a production control route until the downstream robot
integration enforces the qualified guard and independent stopping. The default
CLI deliberately exposes no start operation. Adapter tests inject fake HTTP
responses and never contact Adamo.

The start/status API does not attest the checkpoint hashes in a BrainSNN binding.
Those configured revisions remain declarations until the operator verifies the
upstream artifacts. The adapter forwards documented task/camera/state/action/rate
arguments. Region and provider-side staleness settings require a separately
verified provider configuration; the local guard does not rely on cloud defaults.

[Adamo's MCP documentation](https://docs.adamohq.com/mcp/) describes plan-gated
inference and usage reports. Its [published terms](https://adamohq.com/Adamo_ToS.pdf)
place restrictions on third-party access and copying the service. This is an
independent BrainSNN implementation and optional authorized-account adapter; no
upstream source code or commercial service is copied or subscribed to here.

## Qualification represented by this change

Tests exercise exact replay, network absence, multiple recovery attempts, human
escalation, duplicate/cross-tenant actions, stale/future timestamps, clock faults,
lease races, limits, revocation, malformed provider replies and unknown request
outcomes. This establishes software behavior on authored inputs only. Paid model
availability, provider latency, clock synchronization, persisted control leases,
sensor accuracy, real network degradation and physical stopping remain deployment
qualification tasks on the chosen robot and site.
