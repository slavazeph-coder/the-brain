---
type: project
description: Five-sense cart and delivery evaluation with training-only clue priorities and recorded-view recall
---

PR [328](https://github.com/slavazeph-coder/the-brain/pull/328) builds on the showroom PR 327. Feature commit 77f4b68e. The interactive cart trial uses five simulated input channels and an independent scorer. A small fixed food station classifies virtual sweet/sour readings; smell is a local categorical sample. There is no hardware capture, chemical source tracking or model training on the test rooms. Memory learns the priority of observations from 12 seeded cases on three training layouts. A decision receives only a restricted observation record. The ground simulation plans from a known floor after the agent chooses an object. The transfer goal requires fitting a cargo width and distinguishing applicable bay signals.

On 180 balanced cases across three other layouts, fixed-order active/memory strategies got 71/75 evidence-backed decisions in difficult cart search and 178/178 (each out of 180) in the delivery task. Removing smell or taste from the memory strategy gave 54 or 60 decisions versus 75 with all channels. Memory is not a consistent improvement across bodies or suites. The 18-case quick benchmark remains separate, plus visual positive controls. No physical validation or AGI claim. Reproduce with node scripts/world-demo/benchmark-senses.mjs.

Autoregressive View Model (Meta/Oxford) inspired retrieving a room’s actual retained pictures by position, optional heading, time-associated frame and observed object. No upstream AVM weights or synthetic view generation. Scentience motivated local olfactory input; no SDK integrated. The initial implementation passed 636 World tests.

The optional follow-up at 88d3d68d uses the same room, original observations, one visitor answer, and a separately visible 14-point grant. The policy decides eligibility before the evaluator scores the room. Run node scripts/world-demo/benchmark-sense-followup.mjs to reproduce the second 180-case evaluation. The memory policy moved from 82 to 171 correct decisions, 3 to 57 confirmed two-cart matches out of 60, and 6 wrong choices in each run. Mean cost rose from 11.91 to 15.74. Fixed-order multisense scored 80 and 173. These are simulated, balanced trials. The standard 14-point comparison is unchanged. All 639 World tests passed with the follow-up.

The Robot Handshake Lab opens in the Robot chapter at `/world/?open=robot-handshake`. It compares an enrolled synthetic tag to a simulated reread, checks enabled sensory traces and times a fresh local challenge. The demo registration and all sensor samples are simulated. The page can recheck the selected policy continuously and retains the last eight outcomes while open.


The refill bay opens at `/world/?open=refill-bay` on the five-sense refill branch. A reviewer can replay the 10-second encounter, run 30 paired simulated trials, import an attributed instrument capture and score it against an independently entered outcome. The bench guide is in [scripts/world-refill](../scripts/world-refill/README.md). Surveyed tag poses and manually chosen camera-studio shots retain distinct frames. Physical trials and OEM control remain unverified.
