# Universal Brain Model recording adapter

BrainSNN can turn an authorized local neural recording into a bounded, source-bound
embedding receipt for the Research workspace at `/app/research`. The optional
runner calls Meta's actual `load_processor` and `load_encoder` interfaces. It uses
a local checkpoint and keeps neural embeddings separate from decoded transcripts,
stimulus-to-brain predictions, simulated spiking controllers and robot commands.

## Release and rights

- Upstream source: [facebookresearch/universal-brain](https://github.com/facebookresearch/universal-brain),
  commit `8bb91c7dfe6336eb3839436aee4568d4b9bad0ed`, package `0.1.1`, Python 3.12+.
- Source code is MIT. [Released weights](https://huggingface.co/facebook/universal-brain-tiny)
  are **CC-BY-NC-4.0**. The release includes xtiny, tiny, small and base; the large
  model behind the headline results was not released when this adapter was made.
- The v0.1 checkpoints use a subset of the paper's pretraining studies. Loading a
  released checkpoint does not reproduce the large-model benchmark result.
- The adapter ships without weights or a model download path. The operator must
  establish that the intended use is permitted and that the recording may be
  processed. `--permitted-use-confirmed` records that operator confirmation;
  selecting research mode does not grant noncommercial or other rights.

## Install and run locally

Install the optional package in an isolated Python environment, separately from
the public website and robot runtime:

```bash
python3.12 -m venv .venv-neural
.venv-neural/bin/python -m pip install -r scripts/universal-brain/requirements-universal-brain.txt
```

Provision a permitted local release snapshot containing `config.json` and
`model.safetensors`. Installation of the pinned source keeps its VCS commit in
Python distribution metadata; the runner verifies this as well as version 0.1.1.
A wheel or editable installation without the matching commit evidence is rejected.

Example for an authorized EEG recording and an already provisioned Tiny snapshot:

```bash
.venv-neural/bin/python scripts/universal-brain/run.py \
  --recording /data/session-01.edf \
  --checkpoint-dir /models/universal-brain-tiny \
  --checkpoint-revision ff11aae548ba58e318f041e2aed581ee69f85383 \
  --size tiny --modality eeg \
  --recording-id session-01 --clock-id recording-clock-01 \
  --starts 0 8 16 --duration 8 \
  --permitted-use-confirmed --data-use-confirmed \
  --output /results/session-01-embeddings.json
```

The output directory must exist and the output filename must be new. Output is
written atomically with owner-only file permissions. Use pseudonymous identifiers;
the receipt does not contain the source filename, absolute path or raw samples.
Embedding vectors are still derived neural data and should be handled according
to the recording's permitted use. The runner does not upload them.

Open the receipt in **Neural recordings** in BrainSNN's Research workspace. The
browser identifies imported execution as a declaration, displays dimensions,
window timing and source/checkpoint hashes, and does not treat latent coordinates
as anatomical regions or decoded intentions.

## Inputs and clocks

| Modality | Accepted recording container | Default window | Additional requirements |
| --- | --- | --- | --- |
| EEG | EDF, BDF, single FIF or FIF.GZ | 8 seconds | Channel types and positions accepted by the official processor |
| MEG | Single FIF/FIF.GZ, or another accepted self-contained raw container carrying actual MEG channels | 8 seconds | Actual magnetometer/gradiometer channels and position metadata |
| iEEG | EDF, BDF, single FIF or FIF.GZ | 8 seconds | Actual sEEG/ECoG/DBS channels; local MNE fsaverage assets when upstream needs them |
| fMRI | CIFTI-2 `.dtseries.nii` | 16 seconds | Time axis in seconds; exact canonical HCP fs_LR 91k brain-model axis |
| fNIRS | Self-contained SNIRF | 16 seconds | Source/detector metadata for the official haemodynamic preprocessing |

BrainVision headers, NIRx sidecars, split FIF recordings and HDF5 external/virtual
datasets are rejected: a single-file SHA-256 would not identify all their input
bytes. The source hash is recomputed after inference. Configuration and weights
are hashed before and after execution; configuration parsed for validation must
match the first hash. An edited recording or checkpoint invalidates the run.

`--starts` and the receipt's `startS` always mean seconds from the recording's
first sample on the supplied `clockId`. They are not wall-clock, stimulus or motor
intent times. No alignment to another device is inferred. The official fMRI and
fNIRS extractors add their configured 5-second offset to requested times; the
adapter calls the official processor with `startS - offset`, preserving the
actual requested sample window in the receipt. The pinned extractor supports
these negative nominal requests when the sampled window begins at zero. EEG,
MEG and iEEG use the released zero offset. Changed offsets are rejected.

The fMRI input axis must exactly match the canonical template already used by the
upstream encoder. Provision it separately at
`<torch.hub.get_dir()>/hcp/91282_Greyordinates.dscalar.nii`:

- [Pinned HCP template source](https://raw.githubusercontent.com/Washington-University/HCPpipelines/6b33da5a22d302c8f1c236b84d3121f7844f798b/global/templates/91282_Greyordinates/91282_Greyordinates.dscalar.nii)
- Required SHA-256: `46a61fff09392e1f3216debaf6c859b4d024e3d7633be72cc9b71478e3de9552`

The runner checks the template hash and the complete input BrainModelAxis,
including vertex/voxel ordering, structures, affine and volume shape. Merely
having 91,282 values is insufficient. The checkpoint must also retain its released
standard-order CIFTI projection. Inputs requiring axis conversion must first be
exported and reviewed as a separate self-contained recording.

Missing model/template dependencies fail explicitly. During upstream imports,
preprocessing and inference, the runner sets Hugging Face offline flags and blocks
Python socket connections. It never downloads fsaverage or HCP templates in order
to make a run succeed. This is a dedicated single-process CLI; its process-wide
network guard is not intended for use inside a multitenant server.

## Resource bounds and output

The adapter permits 1–64 strictly ascending windows, with overlap allowed. A
window is at most 60 seconds and must end within the recording and its first
86,400 seconds. Recording files are limited to 1 GiB, checkpoint config to 1 MiB
and weights to 2 GiB. Header checks limit whole-recording preprocessing to
64 million raw or resampled values, because upstream prepares the entire
recording in memory. Export a shorter self-contained recording when necessary.

Each encoder invocation receives one window. Processed signal arrays are limited
to 8 million values and estimated model input to 8,192 tokens. fMRI uses a
conservative token upper bound; a long fMRI window may be rejected even if the
actual encoder would use fewer tokens. Non-finite input/output, wrong dimensions
and unavailable explicitly requested CUDA fail without fallback.

The JSON schema is `brainsnn.neural-embedding.v1`. It contains:

- A source file hash, byte count, modality, recording/synthetic declaration and
  pseudonymous recording/clock identifiers.
- Model size, operator-declared snapshot revision, verified package code revision,
  config/weights byte hashes and separate source/weight licenses.
- Processing method, compute device and elapsed execution time.
- Per-window mean-pooled vectors of 128, 192, 384 or 768 values for xtiny, tiny,
  small or base, respectively, plus the actual encoder token count.
- Explicit research-only, noncommercial and no-control status.

The snapshot revision is an operator declaration. The byte hashes identify the
files used; they do not prove those bytes are an official checkpoint or establish
the authenticity of a recording device. Imported receipts are not cryptographic
proof that inference occurred. Mean pooling is a recorded aggregation choice, not
a trained downstream decoder. The output makes no confidence, clinical,
anatomical activation, personality, thought-reading or control-readiness claim.

Cultured-neuron/CL1 spike trains, camera frames, audio, touch and chemical sensors
are not supported recording modalities for these weights. They require their own
encoders, task calibration and validation, and must not be relabeled as EEG/iEEG.

## Verification and remaining qualification

Run the dependency-free orchestration and contract tests from the repository root:

```bash
python -m unittest discover -s tests/neural -v
python scripts/universal-brain/run.py --help
```

Tests use explicit upstream/tensor doubles to verify API calls, sample-clock
offset compensation, mean pooling, rejection paths, local-file provenance,
resource bounds and atomic output. They do not execute a pretrained checkpoint.
No fixture output is published as native-execution evidence.

Separate qualification still requires permitted checkpoint execution on an
authorized real recording, independent replay from the retained source/model
bytes, and a task-specific decoder evaluated with held-out subjects/sessions
against an appropriate simple baseline. Passing adapter tests establishes the
software contract, not neurological validity or physical robot performance.

Primary implementation references:

- [Pinned loader](https://github.com/facebookresearch/universal-brain/blob/8bb91c7dfe6336eb3839436aee4568d4b9bad0ed/universal_brain/checkpoints.py)
- [Pinned processor](https://github.com/facebookresearch/universal-brain/blob/8bb91c7dfe6336eb3839436aee4568d4b9bad0ed/universal_brain/processor.py)
- [Tiny checkpoint and model card](https://huggingface.co/facebook/universal-brain-tiny/tree/ff11aae548ba58e318f041e2aed581ee69f85383)
- [NeuralSet neuro extractors](https://github.com/facebookresearch/neuroai/blob/main/neuralset-repo/neuralset/extractors/neuro.py)
- [NeuralSet base extraction and request timing](https://github.com/facebookresearch/neuroai/blob/main/neuralset-repo/neuralset/extractors/base.py)
