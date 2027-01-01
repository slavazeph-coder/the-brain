# Grace local vision on one RTX 4090

Run these commands on the Linux GPU host, in the repository's `scripts/pallet-study` directory. Use an account authorized for the footage and [Meta's gated SAM 3.1 checkpoint](https://huggingface.co/facebook/sam3.1). Review the [SAM license](https://github.com/facebookresearch/sam3/blob/8a0d491a3db545df8ef4a72893a01dbb5de8a33d/LICENSE) and request access through Hugging Face if needed. The [Qwen4-35B-A3B model](https://huggingface.co/Qwen/Qwen4-35B-A3B) and [Unsloth GGUF conversion](https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF) are published under Apache 2.0. This repository ships no model weights.

## Prepare the host

Use an idle 4090, Python 3.12, Git, a C++ toolchain, CMake, CUDA toolkit 12.8 with a compatible NVIDIA driver and FFmpeg with ffprobe and libx264. Check `nvidia-smi` and `nvcc --version`. Adjust `CUDA_VISIBLE_DEVICES` if the 4090 is not the first card. Keep one worker per card. Do not stop or preempt other GPU workloads.

Allow about 40 GB for weights plus space for build files, dependencies, caches and clips. The quantized Qwen shards alone total 35.2 GB, exceeding 24 GB of VRAM. Plan for host RAM as well as GPU memory. The worker releases the SAM process before starting llama.cpp with automatic CPU/GPU placement, a CUDA vision projector and a 3 GiB fit margin. Actual headroom and latency must be checked on the target host. A warmup cannot guarantee capacity for every clip.

Create a private environment separate from LitchiSim and the video desk. These commands assume a fresh installation directory.

```bash
umask 077
export CUDA_VISIBLE_DEVICES=0
export GRACE_HOME="$HOME/.local/share/grace-pallet"
export GRACE_MODEL_DIR="$GRACE_HOME/models"
mkdir -p "$GRACE_MODEL_DIR"
python3.12 -m venv "$GRACE_HOME/vision"
source "$GRACE_HOME/vision/bin/activate"
python -m pip install --upgrade pip
python -m pip install torch==2.10.0 torchvision==0.25.0 --index-url https://download.pytorch.org/whl/cu128
python -m pip install 'setuptools==80.9.0' 'numpy==1.26.4' 'opencv-python-headless==4.11.0.86' \
  einops pycocotools psutil scipy scikit-image 'huggingface_hub>=1,<2' \
  'sam3 @ git+https://github.com/facebookresearch/sam3.git@8a0d491a3db545df8ef4a72893a01dbb5de8a33d'
python -m pip check

git clone --filter=blob:none https://github.com/ggml-org/llama.cpp.git "$GRACE_HOME/llama.cpp"
git -C "$GRACE_HOME/llama.cpp" checkout --detach ffb7903aa2c2712de3d93f150581302a0ab1b04b
cmake -S "$GRACE_HOME/llama.cpp" -B "$GRACE_HOME/build" -DGGML_CUDA=ON \
  -DCMAKE_CUDA_ARCHITECTURES=89 -DCMAKE_BUILD_TYPE=Release -DLLAMA_BUILD_TESTS=OFF
cmake --build "$GRACE_HOME/build" --target llama-server -j 4
export PATH="$GRACE_HOME/build/bin:$PATH"
llama-server --list-devices
```

The device list should show CUDA0 as the RTX 4090. The SAM adapter disables FlashAttention 3, tracks the ordered, normalized JPEGs and rejects static or incomplete tracks. For Qwen, a temporary Unix socket inside a private directory carries only the timed samples and boxes. No model server is exposed over TCP. Keep the generated weights directory private and outside web roots.

## Download only the selected checkpoints

Run `hf auth login` in your own terminal if you have not already authenticated with an approved account. Do not place credentials in code, shell arguments or chat. A gated download error requires access to the checkpoint. Do not substitute SAM 3, Qwen 3 or a text-only model.

```bash
hf download facebook/sam3.1 sam3.1_multiplex.pt \
  --revision daa63191845a41281374e725f4c9e51c7a824460 --local-dir "$GRACE_MODEL_DIR"
hf download unsloth/Qwen4-35B-A3B-GGUF \
  UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf \
  UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00002-of-00002.gguf mmproj-F16.gguf \
  --revision e1bd2361e113c6445bcacb4f1f9c8b99e46a2dda --local-dir "$GRACE_MODEL_DIR"
```

## Check the actual models

In later shells repeat the environment exports, activate the vision environment and add the build's `bin` directory to PATH. The following check does not download weights, contact the paid gateway, pair a site or create an approved run.

```bash
python local_models.py --check
```

The check verifies the model files against the pinned sizes and SHA-256 values, runs SAM's full forward pass on a generated four-second blue clip and requests Qwen's structured analysis of the same pixels. A response inventing actions on the blank clip fails readiness. Expect exit code zero and `"ready": true` with both model IDs and the 4090 device. The first run may take minutes. The persistent worker caches a successful warmup until a model or binary changes. A fresh command starts with a fresh check.

For an optional file-only check, replace `move.mov` with a real single-cycle clip and use a new output name. No human approval is inferred.

```bash
python local_models.py move.mov --output labels.json
```

Import the resulting JSON alongside the exact original MOV in either app. Inspect the tracked load, pickup, loaded travel, any waits, release and empty return. Review a manually timed field recording before approving it. A missing phase, invalid box or uncertain track should prompt a new capture or manual review. Never enter generated test clips in site history.

For live jobs run `python grace_worker.py --check` after configuring the separate LitchiSim interpreter. Then run `python grace_worker.py` and pair the intended site at its private terminal. The worker requires all three warmups before pairing. Site pairing and job transport use XIO Connect. Only the vision subprocesses stay offline.

## Test the adapter without CUDA

```bash
python -m unittest -v test_local_models test_semantic
```

These tests use generated clips, mock model outputs and transport fixtures. They do not qualify a GPU installation or establish accuracy on real pallet moves.
