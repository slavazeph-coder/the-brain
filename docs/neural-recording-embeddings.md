# Neural recording embeddings in BrainSNN

## What this integration does

BrainSNN can review local recording embeddings from Meta FAIR's Universal Brain
Model (UBM) in the existing Research workspace at `/app/research`. A separate,
optional Python runner applies the pinned upstream processor and encoder to an
operator-provided recording and checkpoint. It writes a bounded JSON receipt
containing mean-pooled latent vectors, recording-clock windows and source/model
provenance. The browser validates that receipt, compares windows, and exports the
checked result without sending it to the server.

The implementation keeps these features separate from decoded communication and
the stimulus-to-parcel Neural Mirror model. This mean-pooled receipt supplies no
anatomical region labels, decoded words, calibrated confidence or motor commands.
Putting them into either existing contract would invent meaning that the encoder
does not supply.

## Reference and verified release

The source request was [this LinkedIn post](https://lnkd.in/p/gfTaa2Vc), resolved
to [Karina Kalicka-Molin's UBM post](https://www.linkedin.com/posts/karina-kalicka-molin-52193a280_neuroai-foundationmodels-bci-activity-7536653752582311938-904n).
The implementation uses the primary sources below, checked on December 11, 2026:

- [Official repository](https://github.com/facebookresearch/universal-brain).
- [Pinned source API](https://github.com/facebookresearch/universal-brain/blob/8bb91c7dfe6336eb3839436aee4568d4b9bad0ed/universal_brain/checkpoints.py)
  and [processor](https://github.com/facebookresearch/universal-brain/blob/8bb91c7dfe6336eb3839436aee4568d4b9bad0ed/universal_brain/processor.py).
- [Research paper](https://github.com/facebookresearch/universal-brain/blob/8bb91c7dfe6336eb3839436aee4568d4b9bad0ed/paper/universal_brain_model.pdf).
- [Tiny model card](https://huggingface.co/facebook/universal-brain-tiny) and
  [Base model card](https://huggingface.co/facebook/universal-brain-base).
- [NeuralBench documentation](https://facebookresearch.github.io/neuroai/stable/neuralbench/models/universal_brain.html).

The code is MIT licensed. The released checkpoints have CC-BY-NC-4.0 terms.
The model card's intended use is research on brain decoding and foundation
models. Setting a research flag is not a grant of permission for a commercial
project. The operator must establish permission for the particular use and data.
This integration supplies no weights and does not add UBM to a paid analysis or
robot-control route.

The paper describes 113,000 hours and 74 NeuralBench tasks. The released v0.1
checkpoints were trained on a subset of the studies. The headline benchmark
results belong to the Large model, which was not released at the source check.
No BrainSNN benchmark result is inferred from those numbers.

| Released size | Embedding width |
| --- | ---: |
| xtiny | 128 |
| tiny | 192 |
| small | 384 |
| base | 768 |

The upstream model's five recording modalities are EEG, MEG, intracranial EEG, fMRI and fNIRS.
They are five recording modalities, not the five robotic senses. CL1 cell-culture
spikes, force sensors, camera video and robot joint states must not be relabeled
as EEG or iEEG to make the model accept them.

## Running and reviewing

Follow [the local runner guide](../scripts/universal-brain/README.md) for the
isolated optional environment and complete command. Provide a self-contained
recording, a locally provisioned checkpoint, explicit recording windows and a
pseudonymous recording/clock identifier. The runner requires explicit permitted
use and data authorization declarations. It refuses network connections during
inference; required templates must already exist locally.

Then open **Research → Neural recordings** at `/app/research`, choose the resulting
JSON receipt and inspect its recording, model, window and source identifiers.
Two windows from the same receipt can be compared by cosine similarity and
Euclidean distance. These are feature-space measures, with no task accuracy or
decoded intent implied. A zero-norm vector has undefined cosine similarity.
The download action saves the normalized receipt only when requested.

The receipt remains in the page's memory. Selecting a new file clears the old
result immediately; invalid or oversized replacements cannot leave an earlier
recording looking current. Clearing or leaving the panel invalidates outstanding
file reads. Nothing is uploaded or persisted by this panel.

## Execution and provenance contract

The schema is `brainsnn.neural-embedding.v1`:

| Section | Retained evidence |
| --- | --- |
| `source` | Pseudonymous recording ID, SHA-256, file byte count, modality, declared recorded/synthetic kind, clock ID |
| `model` | Released size, declared checkpoint revision, pinned code revision, exact configuration/weights SHA-256, separate licenses, embedding width |
| `processing` | Official processor identifier, token pooling method, compute device, package version, elapsed time |
| `usage` | Research restriction, explicit data/use declarations, no commercial or control permission |
| `execution` | The runner's assertion that the official encoder executed |
| `windows` | Ascending recording-clock start, duration, encoder token count and finite mean-pooled embedding |

The Python runner checks the source and checkpoint bytes before and after
execution. It pins the installed source distribution to upstream commit
`8bb91c7dfe6336eb3839436aee4568d4b9bad0ed` (package 0.1.1), passes a local snapshot
directory to the real public API and uses the `device` argument for the recording
modality. CPU/CUDA is selected separately through the encoder's `.to(...)` method.
An unavailable selected runtime fails rather than substituting random vectors or
an alternative backend.

The current upstream public wrapper accepts a released size or local directory.
It does not accept the `hf://...` call syntax shown in older model-card snippets.
The adapter follows the pinned source API.

The browser validates structure, limits and numerical values. It does not possess
the original recording or checkpoint and cannot authenticate an imported claim
that the model ran. Every imported result therefore remains **execution
unverified**, including a syntactically valid receipt claiming native execution.
Digests identify bytes for reproduction; they do not authenticate a person,
device, acquisition or biological origin.

Bounds include a 2 MiB browser import, 1–64 windows, released embedding widths,
strict finite numbers, a 24-hour recording clock and at most 60 seconds per
window. The runner applies additional tensor/token resource bounds. Multi-file
recordings need a self-contained export so the single recording digest covers
the actual input.

## Timing and future multimodal experiments

Receipt times refer to the source recording's sample clock. The runner accounts
for the checkpoint processor's configured offset so its reported start identifies
the samples actually used. A physiological delay does not establish synchronization
with a video, a robot, Touch Lab or a CL1 recording. Cross-device experiments need
their own measured clock alignment and retained stimulus/task annotations.

The useful design lesson for BrainSNN's embodied work is modality-specific input
encoders feeding a common representation. Reusing UBM itself for robot vision,
force, proprioception or cultured-neuron spikes requires different inputs,
training and held-out evidence. This change adds a real integration point for
human neural recording research; it does not establish that transfer.

## Validation and remaining qualification

The contract tests exercise the pinned API call shape with explicit doubles,
window accounting, shape and finite-value checks, source mutation detection,
offline execution and file-output restrictions. Browser tests use visibly
synthetic, hand-authored vectors to check import, comparison, exact export,
privacy, oversized replacement and asynchronous file selection on desktop and
phone. Those tests do not demonstrate pretrained inference or decoding quality.

Pretrained weights and human recordings were not run for this change. Before
claiming task capability, reproduce real inference with permitted assets, verify
the target device's preprocessing and channel coordinates, freeze a downstream
decoder, and evaluate held-out subjects/sessions against a simple baseline. Record
failures and latency as well as accuracy. Motor control requires its own qualified
decoder and the existing action/control gates. Clinical interpretation is outside
this integration.
