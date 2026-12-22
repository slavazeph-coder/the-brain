# Grace hotel continuity across advisors and robot brands

Open the continuity panel at `/connect/replay/#continuity-panel`. Grace retains the same delivery count, deadline, budget and staff-help constraint while comparing robot-specific simulations. The principal agent's review remains authoritative. Each candidate has a new source-bound plan and campaign receipt and requires separate approval.

The panel consumes the current review on every run and again before download. It retains the original plan and receipt ID, source decision, digest of the reported outcome, any previous approved-outcome lineage and the reviewed multi-camera report reference. A hold from an unresolved camera observation, a stopped or declined trial or a discrepancy in a previously reviewed outcome carries forward to every brand. The comparison cannot change the active plan or approve a trial. A changed review rejects stale downloads.

## Actual two-model handoff

On December 22, 2026, the local Ollama service ran two distinct model families using two fixed fictional hotel contexts. Qwen3 4B produced a structured continuation proposal first, then Gemma3 1B was given that proposal and the same immutable context. Both models returned the exact required mission and evidence references, a hold and the requirement for fresh approval in both cases: staff intervention, and the actual simulated camera-dropout report carried into a separate held plan. Neither run used a cloud provider or accessed actual hotel data. These are bounded structured-output conformance checks with the transport constraining the reference IDs; this is not a general planning, vision or agent performance benchmark.

| Model | Execution / qualification case | Accepted proposal | Wall time observed |
| --- | --- | --- | ---: |
| Qwen3 `qwen3:4b` | Local Ollama / staff intervention | Hold and review | 14.503 s |
| Gemma3 `gemma3:1b` | Local Ollama / staff intervention, previous advisor proposal supplied | Hold and review | 5.935 s |
| Qwen3 `qwen3:4b` | Local Ollama / camera dropout | Hold and review | 18.292 s |
| Gemma3 `gemma3:1b` | Local Ollama / camera dropout, previous advisor proposal supplied | Hold and review | 7.684 s |

The mission was 24 deliveries within 35 minutes, US$10 budget, no staff assistance. The existing fictional outcome contained one staff intervention; the separate camera case carries report `multicam_b62394aec7a31231b3c8f26e72c9cdf6fb7ef434a2320c5e468fa76f26f66e3f` with no confirmed traversal into a distinct held plan, while preserving the original report reference. All four model responses passed exact local schema and context comparison. For each accepted response, the local gate rejected five deliberately altered copies covering the budget, history digest, receipt, action and fresh approval. The recorded model outputs and distinct model manifest digests are in `continuity-model-evidence.mjs` and `continuity-camera-model-evidence.mjs`; they are fixed local evidence, not fresh browser inference. The browser also checks two response transports (`json-direct`, `tool-json`) against the current plan. They are deterministic fixtures, not additional model executions.

To reproduce actual local calls after installing the two models in the operator's Ollama instance, run from `brainsnn-r3f-app`:

```sh
node scripts/grace-continuity-local.mjs staff-intervention > /tmp/grace-continuity-model-evidence.mjs
node scripts/grace-continuity-local.mjs camera-dropout > /tmp/grace-continuity-camera-model-evidence.mjs
```

This sends only authored sample data to loopback and prints a new evidence module. The script exits nonzero when a model proposal is rejected or the mutation checks fail. It does not change production configuration. Check the model-family and context bindings before promoting new evidence. Model sources: [Qwen3](https://ollama.com/library/qwen3:4b) and [Gemma3](https://ollama.com/library/gemma3:1b).

## Robot-brand simulation

The comparison uses manufacturer-published outer dimensions for two hospitality robots. KEENON BUTLERBOT W3 is 0.459 × 0.549 m (published maximum 0.8 m/s). PUDU FlashBot Max is 0.534 × 0.538 m (published cruise range 0.5–1.2 m/s). Sources: [KEENON W3 product specifications](https://www.keenon.com/en/product/W3), [PUDU FlashBot Max product specifications](https://www.pudurobotics.com/en/products/flashbot-new). Verify dimensions including payload and actual required clearances at the site. The model uses an authored common speed of 0.5 m/s or the user's lower limit, 0.15 m margin or the user's larger margin, and the same original labor, runtime, handling and obstruction assumptions. It does not implement OEM transport, elevator access, acceleration, braking, proprietary navigation, payload fit or device qualification. Speeds below a manufacturer's published cruising range are planning assumptions only.

Default active hotel mission using the original cart and route:

| Profile | Simulated on-time shifts | Trip distance | Estimated shift cost |
| --- | ---: | ---: | ---: |
| KEENON BUTLERBOT W3 | 128/128 | 28.526 m | US$5.97 |
| PUDU FlashBot Max | 128/128 | 28.526 m | US$5.97 |

The optional authored **tight-passage** scenario adds partitions at x=5.8 m, leaving a 1.37 m opening centered at z=7.05 m. With the same active business constraints and known cart, the conservative grid permits the W3 profile (128/128) and holds the FlashBot Max profile (no supported route or cost). This demonstrates separate fit checking for a changed footprint within a deliberately modeled site condition. It does not represent either manufacturer's physical minimum passage width or an independently measured hotel floor.

Both variants are computed with `runGrace` on separate model-specific copies of the same authored hotel floor, and the original source and plan stay unchanged. No physical robot commands, transfers of approval or claims of operational field validation are made. The current review and recorded model qualification contexts are exposed independently when different. The downloaded `brainsnn.grace.continuity.v1` report carries the current context, source review references, model evidence summary and distinct robot campaign results, keyed by `reportSha256`. XIO Connect can inspect the file locally; it cannot turn it into an approved execution.

## Regression checks

From `brainsnn-r3f-app`, with dependencies installed:

```sh
node --test ../tests/world/grace-continuity.test.mjs
npx playwright test tests/e2e/grace-model-robot-continuity.spec.ts --workers=1
```

The automated tests cover model transport validation, tamper rejection, real recorded model evidence, original goal and prior outcome carry-forward, camera and stop holds, narrow-passage brand differences, retained limits, current review rebind and fresh approval.
