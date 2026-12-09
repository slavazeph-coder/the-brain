# Residual policy learning in BrainSNN

The existing kinematic autonomy loop (range/depth ray simulation, fused occupancy, A* and MPPI) now supports an explicitly enabled residual-policy study. Default control and recovery are unchanged. The implementation is independent of the linked game project; no game injection, external code or proprietary assets are used.

The actor sees 24 bounded features: 15 directional ray marches through the fused occupancy clearance field (not raw device LiDAR), relative path heading, goal distance, baseline and previous commands, and two body dimensions. A 16-unit tanh actor/critic chooses one of nine bounded corrections to baseline speed and yaw. The correction is limited by the original acceleration and speed limits, then screened against the current estimated map and a conservative predicted swept-footprint allowance. Rejected corrections fall back to the baseline, not a certified stop. Recovery and no-route states bypass the actor. The map may be stale, and this is not a safety controller or proof of collision-free physical movement.

`scripts/world-residual/collect.mjs` runs the actual autonomy kernel, records simulator rollouts with per-episode authored world/seed/perturbation and controller observations, scores progress, near-obstacle penalties, collisions, keep-out violations and incomplete runs, and retains all outcomes. Crate insertion, missing-map obstacles and drift exercise existing sensing and replanning; moving-object tracking/prediction is not implemented. The actor never receives collision truth; reward scoring does. The fixed training body is vacuum; held-out tests use cleaner and AMR on disjoint seed ranges. These are authored scenes in one geometry family, not proof of generalization to measured sites.

`scripts/world-residual/train.py` performs actual categorical PPO optimization with duration-discounted GAE, clipped surrogate, value and entropy losses, gradient clipping, and Node/PyTorch inference parity checks on every batch. Train at 25% correction scaling; evaluate 25/50/100% as separate paired reports. No automatic promotion: a review gate requires at least 12 cases, two bodies, at least eight baseline successes, no candidate contacts/keep-out violations or lost baseline successes, and no more than 1% aggregate slowdown on common successes. A gate pass is simulation evidence only. Raw transitions and all evaluation rows remain in the output directory. An authority of 100% means the full bounded residual scale, never full robot control.

From repository root, using Node 22 and PyTorch 2.10.0 in a separate environment:

```sh
node --test tests/world/residual-policy.test.mjs tests/world/residual-autonomy.test.mjs
python tests/world/test_residual_ppo.py
python scripts/world-residual/train.py --device cpu --updates 4 --episodes 4 --out output/residual-study-001
# Use --device cuda only on a configured GPU; no silent fallback. Node rollouts stay CPU.
```

The training report includes optimizer device, source-policy file SHA-256, losses and held-out results. Its evaluation policy digest is over the normalized JS JSON representation, not necessarily identical to the exported Python file bytes. Do not treat hashes as authenticated receipts. No physical action, dispatch API, native physics, live video input, learned arm controller, dynamic-object prediction or GPU multi-arm scheduling is provided by this study. Full integration and held-out results require CI or a real checkout; CUDA requires a GPU host.
