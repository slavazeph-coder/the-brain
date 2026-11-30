# Delivery bay review

Open **Renovation → Check a delivery bay** in World Builder. Select **Open delivery bay example** to try three illustrated frames with authored labels. The truck in the bay produces an occupied candidate. The empty frame and the truck outside the bay both produce unknown. Select an activity and review the evidence to stage a simulated hold. The schedule changes only after you record the event.

## Use a site recording

1. Open a compiled World Builder scene and its matching point cloud. Import a planner CSV in Work Schedule. Choose the work area and activity you want to check.
2. Open **Process a photo or video** with an owner connection to a configured worker, or import the JSON from the [offline detector](../robotics/site_camera_detector/README.md). Enter an identifier for the camera, a separate ID for its fixed view, a unique visit ID, and the original recording start in UTC. The clock comes from your entry. Fixed overhead or elevated views are the intended input. Walking footage needs a different registration method.
3. Mark the delivery zone on the original camera view. You can draw or enter normalized coordinates. Choose the detection classes and score threshold. Change the view ID and register again if the camera moves or its crop, zoom or aspect ratio changes. Export the zone for later visits.
4. Select a frame. The evaluator tests the bottom centre of each qualifying box against the drawn polygon, including its edges. Inspect the underlying JPEG, timestamp and box. The projection is an image-space convention and works poorly for some overhead or occluded objects.
5. Confirm or dismiss the candidate. Save the review receipt and original observation file together. On a real recording you can prepare a separate field-report draft. Hold and field-report drafts require an explicit schedule event. Reviewed field status still uses the existing schedule review process. Times refer to the captured frame. Conditions can change between samples.

The observation file contains the original upload hash, camera/view/visit IDs, detector revision and hash, the JPEG for each sampled instant, class scores and normalized boxes. A downloaded registration, receipt or schedule replay alone does not retain all original image evidence. Retain the source video, observation file and zone as well. The example never supplies a field report. These observations do not measure BIM geometry or establish robot clearance.

## Enable a private worker

1. Install the [detector dependencies and pinned model](../robotics/site_camera_detector/README.md) in the intended CPU or CUDA environment. The worker adapter entry is [adapter.example.json](../robotics/site_camera_detector/adapter.example.json).
2. Add that entry to the worker's existing adapter list. Set its absolute interpreter, script and model paths, choose the installed provider and enable the engine after the operator reviews the model licence. Grant `site-camera-detection` to the relevant owner tenant. Restart the configured worker. A private worker serving the web app needs the site origin in its existing CORS allowlist.
3. In the workbench select **BrainSNN owner session** or **My private World worker**. The form checks the advertised engine before uploading. It accepts JPG, PNG, WebP, MP4, MOV or WebM, samples the supplied times and verifies the downloaded result against the selected file. Raw footage goes only to the explicitly selected worker upon submission. Observation files can instead be reviewed locally.

## Measure performance on a site

Use the [two-visit benchmark and annotation commands](../scripts/world-site-camera/README.md). Collect distinct occupied and empty periods, blind-label the original frames, choose the threshold on visit one, then freeze it before scoring visit two. A failed threshold is a result worth retaining. The target concerns this camera setup. Other sites, views, lighting and occlusion need further validation.

### A real negative example

A CPU run of the pinned Small model on George Hill Timber's published aerial view of a building yard produced zero Truck boxes at the 0.05 extraction floor. The photographer describes trucks moving timber, and two trucks are visible in the frame. The full-frame pass returned one LightVehicle and four Digger boxes. A diagnostic with six overlapping tiles also returned zero Truck boxes at the workbench's default 0.50 threshold. This single image demonstrates a missed class. It has no independently surveyed bay boundary, capture time or site-wide accuracy labels.

To reproduce the full-frame result, download the original PNG from the source page. Its SHA-256 is `82689b78f0a3f38255e8e20fcade072ce393deb81789bfffe9eeb6eb772f8f93`. Use the offline command with the 4.1-S model, CPU provider and minimum score 0.05. Supply a documented test clock because the source only specifies a date. [George Hill Timber's source image and licence](https://commons.wikimedia.org/wiki/File:Aerial_view_of_trucks_at_building_yard.png)

## Run the real browser-to-worker check

Build the app with `npm run build` in `brainsnn-r3f-app`. From the repo root with Playwright, the worker dependencies, the detector runtime and the pinned model installed, run:

```sh
PYTHONPATH=. WORLD_SITE_CAMERA_MODEL=/absolute/path/to/waldo41-s.onnx \
  python tests/world/site_camera_processing_browser.py
```

The check starts an isolated production web server and private worker, uploads a software fixture through an owner session, and verifies the source and displayed-frame hashes after actual CPU inference. Set `WORLD_SITE_CAMERA_TEST_PHOTO` to use a local JPEG instead. The test clock and camera IDs remain supplied metadata.
