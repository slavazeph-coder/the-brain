# Optional SAM 3.1 and Qwen 4 labels

The paired **Site RTX 4090** path is described in the [worker runbook](README.md#pair-the-warehouse-rtx-4090). The instructions below are for the separate paid VLM Run selection.

Grace automatically proposes motion labels locally. Model requests are separate and may incur provider charges. Use only recordings you are authorized to share with XIO and [VLM Run](https://docs.vlm.run/gateway/openai-compatibility).

## In the browser

Connect learning before recording. Use one full clip of 4–300 seconds, up to 250 MiB. Open **SAM 3.1 + Qwen 4**, preview the samples and check each for sensitive content. Cancel or use a redacted copy if needed. Supply a VLM Run API key for this request if the site has no managed access. After your confirmation the browser sends at most 60 reduced JPEG images, sample times, duration and a source digest to XIO. No audio, filename or original file is uploaded.

The authenticated XIO route strips metadata and builds a silent video for SAM 3.1. It passes the timed frames and moving pallet boxes to Qwen 4 for action proposals. The provider receives no account ID, site code or clip digest. The request may use two provider calls. Cancellation cannot undo a call already sent. Browser approval remains separate. Check the returned boxes and timing against the clip before approving any field observation. On failure use the local motion proposal or manual times.

## Server setup

XIO applies the additive Prisma migration `20261229220000_grace_pallet_workspaces` via its normal migration step. The route uses XIO authentication and the existing PostgreSQL database. BrainSNN sends a scoped in-memory bearer to the XIO endpoint without cross-site cookies. No API key belongs in the public app. For managed access set `VLMRUN_API_KEY` and a comma-separated `PALLET_VLM_USER_IDS` allowlist on the XIO server. An unset or empty allowlist disables managed use. Otherwise operators can supply their own key over HTTPS for one request. Do not log request bodies, keys, bearer headers or pairing codes. Each account can start six recognition attempts per UTC hour across all sites. A failed upstream call counts against that limit. No background labeling jobs run.

Run the XIO Vitest suites for pallet recognition and workspace isolation. Database tests require the disposable CI PostgreSQL database used by XIO QA. Tests simulate provider responses. Verify the live provider with authorized field footage before making accuracy claims.

## Offline preparation and CLI

The separate command requires Python 3.10 or newer, FFmpeg with libx264, and ffprobe on the PATH. There are no Python package dependencies.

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
3. Qwen 4 receives up to 60 reduced JPEGs with original timestamps, available pallet boxes and a fixed action vocabulary. The tool rejects incomplete or out-of-order cycles. A wait may interrupt travel or immediately precede a drop. Confidence is the model's estimate. Long clips have sparse samples, so check short movements carefully.
4. Open the same local video in the pallet study and import `labels.json`. The browser checks its SHA-256 against the video and checks the duration and timeline. A matching hash identifies the clip, but cannot authenticate the label author. Verify the overlays, confirm the times and measurements, and review the run separately before allowing Grace to learn from it.

The output contains only a schema version, method, source digest, duration, proposed actions and normalized pallet boxes. It can still identify a specific file. Keep it private. The CLI cannot approve a run, train on it or command equipment.

## Reproduce the checks

```sh
python3 -B test_semantic.py -v
```

These tests use generated video and mocked gateway responses. They check the transfer gate, redaction, audio and metadata removal, identity matching, action order and box validation. They do not establish live provider compatibility or real-world accuracy.

The workflow draws on [Jeremy Park's action-labeling demo](https://github.com/jeremyipark/vision-demos/tree/main/synthetic_data_generation/kitchen_robot/action_labeling). The pallet vocabulary, privacy controls and review import are specific to Grace.
