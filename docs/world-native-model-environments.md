# Tested local learned-model environments

On December 9, 2026, the native runner executed official SAM 2.1 tiny and RTMW medium weights on CPU. Both runs used `scripts/world_native_model_smoke.py`, which produces a two-frame image pan, decodes it with PyAV, calls the native operation, verifies nonempty outputs, and writes source-bound receipts. It does not download models or packages.

The retained execution record is [native-model-smoke-2026-12-09.json](evidence/native-model-smoke-2026-12-09.json). SAM automatically seeded and propagated one nonempty mask per frame. RTMW strictly loaded the checkpoint and returned 133 finite landmarks and scores per frame. The inputs were an authored pan of the upstream truck photograph and an authored figure drawing. **This verifies learned-model execution, not real footage accuracy, GPU performance, multi-camera qualification or photorealism.** Timings include model loading and are smoke observations, not performance benchmarks.

## SAM 2.1 tiny: successful CPU configuration

Python 3.12.16; Torch 2.5.1+cpu; TorchVision 0.20.1+cpu; SAM-2 1.0 from source commit `2b90b9f5ceec907a1c18123530e92e794ad901a4`; NumPy 1.26.4; OpenCV 4.11.0.86; PyAV 19.0.2. The optional SAM CUDA extension was not built. Upstream reported that its small-hole postprocessing was skipped; automatic proposals and video propagation still executed.

The following installation sequence succeeded in an isolated Python 3.12 environment. `SAM2_SOURCE` is the path to a checkout of the [official source](https://github.com/facebookresearch/sam2) at the revision above, outside this repository.

```sh
python3.12 -m venv .sam-venv
.sam-venv/bin/python -m pip install --only-binary=:all: \
  --index-url https://download.pytorch.org/whl/cpu \
  torch==2.5.1 torchvision==0.20.1
SAM2_BUILD_CUDA=0 .sam-venv/bin/python -m pip install --no-build-isolation \
  -e "$SAM2_SOURCE" numpy==1.26.4 opencv-contrib-python-headless==4.11.0.86 \
  av==19.0.2 scipy==1.13.1 plyfile==1.1.2
```

Run from the BrainSNN checkout. Do not put the smoke script in the directory immediately above a source checkout named `sam2`; upstream detects that Python package shadowing and rejects the import.

Local assets used:

- [Official tiny checkpoint](https://dl.fbaipublicfiles.com/segment_anything_2/092824/sam2.1_hiera_tiny.pt), SHA-256 `7402e0d864fa82708a20fbd15bc84245c2f26dff0eb43a4b5b93452deb34be69`.
- Configuration `sam2/configs/sam2.1/sam2.1_hiera_t.yaml` in that checkout, SHA-256 `f932eac1c6241e910031b2f000a81cd9f8a8d4896e2277ab5ffb721f378b188d`.
- [Upstream truck photograph](https://github.com/facebookresearch/sam2/blob/2b90b9f5ceec907a1c18123530e92e794ad901a4/notebooks/images/truck.jpg), SHA-256 `941715e721c8864324a1425b445ea4dde0498b995c45ddce0141a58971c6ff99`.

A local SAM smoke manifest supplies `image`, `imageSha256`, `checkpoint`, `checkpointSha256`, `authorized_recording:true`, `no_identity_tracking:true`, `variant:"t"`, `device:"cpu"`, `chunkFrames:2`, `maxObjects:3`, `pointsPerSide:4`, and `pointsPerBatch:4`. The deliberately sparse proposal grid is an execution check, not a segmentation quality setting.

```sh
OMP_NUM_THREADS=4 MKL_NUM_THREADS=4 .sam-venv/bin/python \
  scripts/world_native_model_smoke.py sam sam-smoke.json fresh-sam-output
```

## RTMW medium: successful CPU configuration

Python 3.11.18; Torch 2.1.0+cpu; TorchVision 0.16.0+cpu; MMCV 2.1.0 with its official CPU extension wheel; MMEngine 0.10.7; MMPose 1.3.2; MMDetection 3.3.0; NumPy 1.26.4; OpenCV 4.11.0.86; PyAV 18.1.1. The model config came from the official MMPose `v1.3.2` source revision `5408bc76f5b848cf925a0d1857899011d8c5b497`. The installed inference API, RTMW head, CSPNeXt backbone and neck source files were byte-checked against that revision.

Use a separate environment. MMCV-lite did not suffice: importing the full MMPose API eagerly imports modules that need MMDetection and compiled MMCV operators. The official Torch 2.1 CPU wheel index supplied a compatible Python 3.11 MMCV 2.1.0 wheel. No source edits, fake operators or version-assertion bypasses were used.

```sh
uv venv --python 3.11 --seed .rtmw-venv
.rtmw-venv/bin/python -m pip install --only-binary=:all: \
  --index-url https://download.pytorch.org/whl/cpu \
  torch==2.1.0 torchvision==0.16.0 numpy==1.26.4
.rtmw-venv/bin/python -m pip install setuptools==78.1.0 cython==3.0.12
.rtmw-venv/bin/python -m pip install --only-binary=:all: --no-deps mmcv==2.1.0 \
  -f https://download.openmmlab.com/mmcv/dist/cpu/torch2.1/index.html
.rtmw-venv/bin/python -m pip install --only-binary=:all: av==18.1.1
cat > model-constraints.txt <<'EOF'
numpy==1.26.4
opencv-python==4.11.0.86
opencv-contrib-python-headless==4.11.0.86
EOF
CC=gcc CXX=g++ .rtmw-venv/bin/python -m pip install --no-build-isolation \
  -c model-constraints.txt mmengine==0.10.7 mmpose==1.3.2 mmdet==3.3.0 \
  opencv-contrib-python-headless==4.11.0.86 scipy==1.13.1 plyfile==1.1.2
```

`--no-build-isolation` and installing Cython first avoided Chumpy/xtcocotools packaging failures in the initial Python 3.12 attempt. The successful Python 3.11 installation used the xtcocotools wheel. PyAV 19.0.2 had no Python 3.11 wheel; PyAV 18.1.1 did. PyAV 14.4.0 selected a source build requiring FFmpeg development libraries, so it was not used. These are observed runtime setup differences, not changes to the native output contract.

Local assets used:

- [Official RTMW medium checkpoint](https://download.openmmlab.com/mmpose/v1/projects/rtmw/rtmw-dw-l-m_simcc-cocktail14_270e-256x192-20231122.pth), SHA-256 `6c481e4f9d3bed228984cf274289378151332ac7932812ad16de77749ae2cfaf`.
- [Official matching configuration](https://github.com/open-mmlab/mmpose/blob/5408bc76f5b848cf925a0d1857899011d8c5b497/configs/wholebody_2d_keypoint/rtmpose/cocktail14/rtmw-m_8xb1024-270e_cocktail14-256x192.py), SHA-256 `760808674c8080d83271e8eff7308e51b1a068ca71750233bbb9de45c2d18742`. Keep the surrounding official configuration tree because it imports relative base files.

A local pose smoke manifest supplies `authoredFigure:true`, `config`, `configSha256`, `checkpoint`, `checkpointSha256`, `device:"cpu"`, `authorized_recording:true`, `no_identity_tracking:true`, and `consented_single_subject:true`. The drawing contains no real person. For an actual image instead, supply the reviewed `image` and `imageSha256` and omit `authoredFigure`.

```sh
OMP_NUM_THREADS=4 MKL_NUM_THREADS=4 .rtmw-venv/bin/python \
  scripts/world_native_model_smoke.py pose pose-smoke.json fresh-pose-output
```

Both commands require a new output directory and publish the summary last. Preserve the complete output locally for review; its source, frame, checkpoint and receipt hashes are distinct from model or field accuracy claims. Qualified GPU environments and real-camera evaluation still need their own recorded runs.
