# Impact deformation review and robot skill training

## Compare impact deformation

Open [Compare impact deformation](https://www.brainsnn.com/world/?open=impact-review). The authored channel example illustrates the controls with two generated displacement sequences. For a real study, open two solver or surrogate results that share a declared case and coordinate frame, stable node IDs, rest positions and sample times. Positions and displacement are in metres and time is in seconds. Each frame contains one XYZ displacement from rest per node.

The comparison uses all matching nodes in every frame. It reports the overall RMS vector error and each frame’s RMS, nearest-rank 95th percentile, maximum and hotspot node ID. The viewer draws a sample of the geometry. Change the projected view, scrub through the sequence, or jump to the worst frame. The download includes both input JSON files byte for byte and a report with SHA-256 digests.

The matching rules accept different node and triangle ordering. They compare the two ID sets, rest positions, oriented triangles where supplied, and exact sample times. The workbench accepts up to 16 MiB per file, 20,000 nodes, 40,000 surface triangles, 500 frames and 100,000 node samples per run. The input and output schemas are `brainsnn.impact-run/v1` and `brainsnn.impact-review/v1`.

Mistral's Crashtral motivated the workflow. Its preview covers frontal vehicle impacts and describes an open-weights release planned for January 2027. This BrainSNN review consumes outputs produced elsewhere. Material laws, contact, stress, strain and physical crash results remain outside the replay. [Mistral announcement](https://mistral.ai/news/mistral-crash-dynamics/) · [Technical paper](https://arxiv.org/abs/2612.04257v1)

### Convert XDMF solver results

With meshio 5.3.5 and h5py 3.16 installed, run the converter for each result. Keep HDF5 companions in the XDMF file's directory.

```sh
python scripts/world-impact/convert_xdmf.py reference.xdmf \
  --out reference.json --label 'Reference FEM' --source-type external-fem \
  --case-id bar-study --frame-id rig-local \
  --position-unit m --displacement-unit m --time-unit s
```

Use the same case and frame IDs for the second file. The input needs a shared mesh, a persistent numeric `node_id` and a three-component `displacement` field at each time step. Optional flags name different fields. Supply oriented surface triangles or a node-only export. The converter normalizes units and records the SHA-256 of the original XDMF and HDF5 files. The XDMF files are retained separately by the operator.

### Independent solver verification

Two scikit-fem runs of an axial vibration case used the same 65 reporting nodes and 61 sample times. The reference model used 481 native nodes. Candidate reporting rows were deliberately permuted. The analytical solution gave 4.693 µm RMS for the coarse run and 0.905 µm for the refined run. Comparing both with the World Builder implementation gave 4.876 µm RMS over all nodes and times and 14.764 µm peak error, matching the independent comparison. This is a synthetic linear-elastic vibration case without contact.

```sh
python -m pip install -r scripts/world-impact/requirements-fem.txt
python scripts/world-impact/verify_elastic_bar.py --out elastic-bar-proof
```

Open the two converted JSON files from that output directory. It also contains the original XDMF/HDF5 results and the analytical verification receipt.

## Train a robot docking skill

Open [Train a robot docking skill](https://www.brainsnn.com/world/?open=skill-training). Choose a training seed and number of episodes, then run training and evaluation. A local worker learns a small discrete docking policy on a grid. It applies the trained policy and a fixed controller to matching held-out cases for two simulated robot profiles. View successes and collisions by body and select a paired trace to see where the controllers diverge. Changing settings invalidates the prior report. The report preserves trial outcomes, settings and the learned policy for reproducibility.

The transfer experiment evaluates the same policy on the second simulated body. The two profiles vary command response and modeled duration. Their dimensions describe the profiles, and the grid checks blocked cell moves. Promotion to physical hardware requires separate calibration and paired physical evidence. Flexion's FUSE describes a broader sequence for producing robot skills that includes capture, simulated variations, reinforcement learning and physical evaluation. [Flexion technical writeup](https://flexion.ai/news/fuse-a-new-post-training-paradigm-for-robot-learning)

The default seed trained the compact rover for 1,000 episodes. The learned policy docked on 14 of 16 held-out trials across both bodies. The fixed shortest-action baseline docked on all 16. Starting pose and condition combinations and response seeds used for evaluation are held out from training starts. The report includes both successful and failed trials.
