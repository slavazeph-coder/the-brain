# Beckmann synthetic scenario handoff

Use this local operator tool to put a 256 × 256 Scalable Beckmann Maps text-to-image PNG into a [World Builder site timeline](/world/site-timeline.html). Use generated images for scenario discussion or appearance experiments. The timeline classifies the source as **Simulated** and the zone state as **Unknown**.

## Generate the image in a separate upstream environment

The [Scalable Beckmann Maps repository](https://github.com/shiyiwang958/Scalable-Beckmann-Maps/tree/31245c6b36ede60b9fbea580e6f4d1224e12ff3b) publishes the sampler. Its [model card](https://huggingface.co/sbm-models/sbm) lists checkpoint hashes and upstream training-data terms. Review those terms for the intended use before downloading or running a checkpoint. The action-conditioned world models use a separately gated SD3 VAE with a noncommercial research license. This handoff supports the two published text-to-image variants.

In a trusted CUDA environment with `uv`, run:

```bash
git clone https://github.com/shiyiwang958/Scalable-Beckmann-Maps.git
cd Scalable-Beckmann-Maps
git checkout --detach 31245c6b36ede60b9fbea580e6f4d1224e12ff3b
uv sync
source .venv/bin/activate
bash download.sh t2i
printf '%s\n' '5eddd640e3d9d71e4469b954e8b2de12eda1016cb86820be204ec64b6411832b  store/ckpt/t2i/sbm_t2i_b_step1165000_ema0_9999.pt' | sha256sum -c
python sample.py t2i 'Isometric mockup of an empty warehouse loading bay' \
  --model b --ckpt store/ckpt/t2i/sbm_t2i_b_step1165000_ema0_9999.pt \
  --seed 37 --per-prompt 1 --device cuda --out samples/loading-bay
```

## Create and open the replay package

From the BrainSNN checkout, with the original individual image from upstream and its generation time:

```bash
python scripts/world-beckmann/pack_generated_asset.py /path/to/samples/loading-bay/000.png loading-bay.zip \
  --model b --seed 37 --site 'Loading bay study' --zone 'Bay 1' \
  --generated-at 2026-12-03T14:00:00Z --available-at 2026-12-03T14:10:00Z
```

Extract `loading-bay.zip` and open `site-timeline.json` in **Review site history**. The archive includes the unchanged `generated.png` and `generation-receipt.json` with the image's SHA-256, declared seed, upstream revision and published checkpoint identity. The CLI checks the PNG container and binds the bytes it receives. The operator supplies the model and seed, so the receipt identifies external generation as a declaration. The tool runs on local POSIX systems with Python 3.11 or newer and does not contact a model service.

## CPU research smoke

The original [Beckmann Transport Models release](https://github.com/FlorentinCDX/Beckmann-Transport-Models/tree/cee4ca5919adb464816e3030e69781c14147f59a) contains low-dimensional reference experiments. In an environment with its Python dependencies, run Figure 2 from a separate writable directory with the script path pointing to that revision:

```bash
OMP_NUM_THREADS=2 MKL_NUM_THREADS=2 MPLBACKEND=Agg python -B \
  /path/to/Beckmann-Transport-Models/scripts/fig2_iterated_map.py \
  --device cpu --fast --batch 256 --k 1 --seed 0
```

An actual run on Python 3.12 and PyTorch 2.9.1 CPU lowered the five-atom basin-mass mean absolute error from 0.0653 at the Gaussian initialization to 0.0143 after one learned map application. This is a low-dimensional smoke result. The text-to-image command is supported by the pinned upstream CLI. BrainSNN has yet to qualify its output on the owner's RTX 4090 or execute action-conditioned inference.
