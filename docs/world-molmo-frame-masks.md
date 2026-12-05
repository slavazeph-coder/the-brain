# Produce registered image masks with Molmo3

The optional local operator sends each retained RGB image and a requested class to a Molmo3 server on 127.0.0.1. It keeps the original camera raster dimensions, decodes the returned instance masks, and writes the registered-frame mask manifest for object fusion. A native Molmo3 segmentation answer supplies compressed, column-major COCO masks under `multi_modal`. In the pinned processor, single-image inputs can omit image indices and video inputs skip the segmentation decoder. This operator therefore submits each registered frame as an image.

## Start the local service

Use the Ai2 plugin's installation instructions for the model-serving environment. The checkpoint below is pinned to the processor used for the compatibility fixture. Install the server on the machine holding the registered job. The operator records the model identity declared by the operator and checks the served alias on every reply.

```sh
hf download allenai/Molmo3-4B --revision 59552be9728184f8ed4a852100119619032ee864 --local-dir ./molmo3-4b
vllm-omni serve ./molmo3-4b --omni --served-model-name molmo3 \
  --host 127.0.0.1 --port 8000 --dtype bfloat16 \
  --max-model-len 12800 --max-num-batched-tokens 12800 \
  --limit-mm-per-prompt '{"image":1}'
```

[Model card and output format](https://huggingface.co/allenai/Molmo3-4B/blob/59552be9728184f8ed4a852100119619032ee864/README.md) · [Ai2 server setup](https://github.com/allenai/molmo3-vllm)

## Write a mask manifest

Run from the BrainSNN checkout, replacing the job and output paths. Supply the server key through `WORLD_MOLMO_API_KEY` if the local service requires one.

```sh
python -m robotics.world_worker.molmo_frame_masks \
  --job /path/to/registered-job --out /path/to/frame-masks.json \
  --port 8000 --label chair --label table --max-frames 12
```

Each class is a separate request for each selected image. A returned instance retains the model's grounding label when present. The camera and source-image identities in the manifest allow the fusion operator to check whether it can associate each mask with 3D points. The adapter requires complete masks matching the registered frame size. The standard capture and survey workers continue to run independently of this optional model server.

The regression uses an authored, non-square mask encoded by the pinned Ai2 processor, validates every decoded source pixel, and exchanges the real request and response format with a loopback fixture. The fixture exercises source binding and transport. Model inference, throughput and room-level recognition accuracy require a run with the checkpoint and independently annotated captures.
