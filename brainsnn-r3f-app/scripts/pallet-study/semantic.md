# Optional SAM 3.1 and Qwen 4 labels

Grace can propose a local motion timeline in the browser. This separate operator tool is for people authorized to send reduced imagery to [VLM Run](https://docs.vlm.run/gateway/openai-compatibility). It requires Python 3.10 or newer, FFmpeg with libx264, and ffprobe on the PATH. There are no Python package dependencies.

## Inspect the images locally

Record one complete pallet move from a fixed viewpoint. Include pickup, loaded travel, set-down and empty return. Trim any lead-in or trailing footage before starting. Use the same trimmed file in Grace. The CLI accepts a local MOV, MP4 or M4V lasting 4 to 300 seconds, up to 250 MiB and up to 4K. The sound and video tracks should end together.

Run these commands from the directory containing `semantic.py`. Choose a new private directory for each preview.

```sh
python3 semantic.py move.mov --redact 0,0,0.3,0.15 --preview check
```

This runs offline. Check every JPEG and the silent `check/samples.mp4` for faces, displays and customer details. The example covers the upper left 30% of the width and 15% of the height. Repeat `--redact x,y,width,height` up to 16 times using fractions of the upright frame. The black rectangles stay fixed. Remove or obscure moving sensitive details in a local editor before using this tool. Protect and remove the preview files after checking them.

## Request model suggestions

Only after authorizing third-party processing, set `VLMRUN_API_KEY` in the process environment using your credential manager. Use the same clip and redaction options you reviewed. The separate transfer flag is required each time.

```sh
python3 semantic.py move.mov --redact 0,0,0.3,0.15 --send-to-vlm-run --output labels.json
```

Each invocation can make up to two billable HTTPS requests to `gateway.vlm.run`. There are no automatic retries or redirects. The provider receives video pixels even with metadata and audio removed. Check the provider's applicable retention and usage terms first. The tool sends no source filename, original file hash, original audio or site metadata.

1. FFmpeg samples up to 120 upright frames at up to four per second and scales the longer side to 512 pixels. The local MP4 plays at four frames per second, so longer clips appear accelerated.
2. [SAM 3.1](https://vlm.run/gateway/models/facebook-sam3.1) segments pallets in that silent MP4. The tool uses the [normalized box](https://docs.vlm.run/gateway/response-types) of each visible segmented instance and favors a persistent moving pallet over a stationary stack. It keeps one track. If no suitable track appears, it stops before requesting Qwen.
3. Qwen 4 receives up to 60 reduced JPEGs with original timestamps, available pallet boxes and a fixed action vocabulary. The tool rejects incomplete or out-of-order cycles. A wait must interrupt loaded or empty travel and resume that same phase. Confidence is the model's estimate. Long clips have sparse samples, so check short movements carefully.
4. Open the same local video in the pallet study and import `labels.json`. The browser checks its SHA-256 against the video and checks the duration and timeline. A matching hash identifies the clip, but cannot authenticate the label author. Verify the overlays, confirm the times and measurements, and review the run separately before allowing Grace to learn from it.

The output contains only a schema version, method, source digest, duration, proposed actions and normalized pallet boxes. It can still identify a specific file. Keep it private. The CLI cannot approve a run, train on it or command equipment.

## Reproduce the checks

```sh
python3 -B test_semantic.py -v
```

These tests use generated video and mocked gateway responses. They check the transfer gate, redaction, audio and metadata removal, identity matching, action order and box validation. They do not establish live provider compatibility or real-world accuracy.

The workflow draws on [Jeremy Park's action-labeling demo](https://github.com/jeremyipark/vision-demos/tree/main/synthetic_data_generation/kitchen_robot/action_labeling). The pallet vocabulary, privacy controls and review import are specific to Grace.
