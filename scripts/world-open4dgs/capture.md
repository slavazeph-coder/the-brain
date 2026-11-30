# Line up your camera videos

Keep the cameras fixed and film the same moving subject from overlapping views. Include a distinct moment that is visible to every camera. Keep calibration images of the same camera setup, and clean background images if your masking method uses them.

1. In World Builder, open **Make it yours → Watch a moving scene → Line up my camera clips**. Add one video per camera. You can add videos from different folders. For larger rigs, use **Next cameras** to work through four views at a time.
2. In each video, pause on the same event and choose **Mark this moment**. Choose the output frame rate and how long to keep. The shortest available clip sets the end of the shared interval. Move the shared slider to check your marks. For a timing check, pause each video on the same second shared event near the end of the take, then choose **Mark later event** for each view. If the two-event intervals differ by more than one output frame, recheck the marks or record again before saving the checked setup. The original first mark remains the start of extraction.
3. Choose **Save camera setup**. Put the original clips in a directory such as `videos/`. If filenames repeat, use each camera's four-digit folder, for example `videos/0001/clip.mp4` and `videos/0002/clip.mp4`. The camera number follows the order shown in the playground.
4. With Python 3.9+ and FFmpeg installed, run this from the BrainSNN repository.

```sh
python3 scripts/world-open4dgs/extract_capture.py --setup camera-setup.json --videos videos --output-dir capture
```

The extractor checks each clip's name, byte length and SHA-256 of its first and last 64 KiB (counting overlapping bytes once). It writes `capture/images/0001/000001.jpg` and matching numbered views at a common constant frame rate. It publishes the directory only when every camera produces the requested frame count. Use a new output directory for a new extraction. The setup contains filenames and times. Your videos and images stay local.

The timing check records the two user-selected events and compares their elapsed times. It cannot independently establish that the clicks represent the same instant. Clock drift between the marks, rolling shutter and fractional-frame offsets can still affect reconstruction. A setup saved without the second event keeps the original unchecked workflow. Review camera registration and masks, then run the upstream timing solver on the prepared capture to refine the timing. [Continue to reconstruction](README.md)

### Jojo4D research

ETH Zürich's Jojo4D uses dense cross-view matches and bundle adjustment to refine cameras and reconstruct dynamic scenes from already synchronized videos. The authors report an average point-cloud F1 of 80.9% at 2 cm versus 65.9% for the strongest baseline across 373 clips from seven existing datasets. They align each prediction to ground truth with a similarity transform before scoring. Actual scene scale and physical accuracy still need independent references. The authors report that the method runs offline, assumes synchronized views, and can flicker in filled regions. Their two-camera, 30-frame test took 5.33 seconds per time step on a GH200 and peaked at 25.2 GiB. A stock 24 GB RTX 4090 would need a smaller or optimized run. The inspected public repository contains a project summary and teaser. The two-event check prepares recordings for later reconstruction. [Paper and benchmark](https://arxiv.org/html/2611.37946v1#S4) · [Repository](https://github.com/ethz-vlg/jojo4d/tree/de9696c3803a8f713984947a98b066d737f7c623)
