# Compare the World Builder Reach trial in Genesis

In World Builder, open **Make a robot task**. Run **Reach a target** and save its workspace ZIP. The export includes the authored MJCF and the sampled setpoints and poses executed by MuJoCo. The replay imports the same built-in model into Genesis World and holds each recorded setpoint for the same interval. It reports both endpoints, sampled goal containment over the final 200 ms, and the largest pose difference across all 81 samples.

From the repository root, use Node 22 or later and a Python 3.12 virtual environment. This setup uses the CPU build of PyTorch and keeps simulator packages out of the BrainSNN web service.

```sh
python3.12 -m venv .venv-genesis
. .venv-genesis/bin/activate
python -m pip install torch==2.10.0 --index-url https://download.pytorch.org/whl/cpu
python -m pip install genesis-world==1.5.0
python scripts/world-genesis/replay_tabletop.py \
  --workspace /path/to/robot-task.zip --out /path/to/reach-comparison.json
```

If the two engines disagree on sampled goal containment or exceed 5 mm maximum sample deviation, the command writes the full comparison and exits with status 1. The reader validates the bounded workspace entries and regenerates the known local scene before running the engine. The replay uses the observed poses in the supplied archive as its reference. Retain the original ZIP with the comparison.

## Reproduced locally

MuJoCo 4.0.1 WebAssembly and Genesis World 1.5.0 CPU, with seed 42, a 30 cm reach and 2,000 physics steps per run.

| Controller | MuJoCo final error | Genesis final error | Largest pose difference | Sampled goal hold |
|---|---:|---:|---:|---|
| Standard | <0.001 mm | <0.001 mm | <0.001 mm | Both reached |
| Limited travel | 171.00 mm | 171.00 mm | <0.001 mm | Both missed |

The first CPU scene build took 87 seconds. Cached builds took about 9 seconds and replay took 0.95 to 1.36 seconds. These timings cover an authored two-axis tabletop scene on x86-64 CPU. The local replay supports Reach; the browser batch also runs Push. Contact-rich agreement, physical accuracy, flight, policy training and RTX 4090 throughput are unverified here. A separately configured NVIDIA environment can request the CUDA backend with `--backend cuda`. [Pinned Genesis release](https://github.com/Genesis-Embodied-AI/genesis-world/releases/tag/v1.5.0) · [Parallel simulation reference](https://genesis-world.readthedocs.io/en/latest/user_guide/getting_started/parallel_simulation.html)
