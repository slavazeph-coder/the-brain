# Field evidence in World Builder

Use the tools from the World Builder catalog or open their direct routes. Imported files are handled locally. The examples are authored so they can be reviewed without a sensor or a GPU.

| Reference | World Builder implementation | Qualification boundary |
| --- | --- | --- |
| [Z-Up LoLMap](https://zedup.it/) | [Field recordings](../brainsnn-r3f-app/public/world/field-recording.html), with PCD import and an optional companion cloud beside a TUM path | Uses mapping outputs from an external engine. The proprietary browser SLAM engine, raw MCAP and LoLMap's undocumented native path text require separate integration. |
| [visloc-rs](https://github.com/rsasaki0109/visloc-rs/blob/main/examples/basalt_euroc_online_slam_demo.rs) | Open an exported TUM trajectory and inspect the estimated positions, timing and track length | Replays raw or loop-corrected outputs as opened. Live visual-inertial tracking and raw browser `.vrec` input require the upstream engine. |
| [WebXR Spatial Toolbox](https://github.com/PiMaV/WebXR-Spatial-Toolbox/blob/main/docs/controls.md) | Import diagnostics JSON and scrub individual AprilTag tracks | Retains the upstream optical/predicted flags and discontinuities. Quest capture, coordinate registration to the site and physical accuracy need device tests. |
| [Stereolabs ZED SDK](https://docs.stereolabs.com/docs/development/zed-sdk/release-notes/5-x/5-6) | [ZED depth review and SVO frame export](world-zed-depth.md) | A GPU-host command extracts depth, confidence and rectified-left intrinsics for one selected frame. Tests cover the adapter and browser format. Authentic SDK playback and Neural Max inference still need a hardware run. |
| [Living Boston](https://github.com/RealMithrandir/living-boston) | [Site observations](../brainsnn-r3f-app/public/world/site-timeline.html) with replay by evidence availability | The workbench reviews a local history. Live sources need a configured connector and site-specific permissions. |
| [Beckmann Transport Models](https://arxiv.org/abs/2608.01692) | [Operator handoff](../scripts/world-beckmann/README.md) for externally generated images, imported as simulated timeline records | A CPU toy experiment qualifies the upstream learning method on its authored distribution. RTX 4090 model inference and metric scene reconstruction need separate evidence. |
| [CAD 101 meshing lesson](https://lnkd.in/p/gYKr2ihj) | [Simulation mesh check](../brainsnn-r3f-app/public/world/mesh-readiness.html) for triangulated OBJ | Reports surface topology and triangle quality. Volume meshing, solver-specific conditions and convergence require a solver workflow. |
| [NVIDIA cuGeo](https://github.com/NVIDIA/cugeo) | [Site geometry and visibility](world-spatial-review.md) with buffers, clipping, merging, selection and footprint visibility | Runs the existing CPU geometry kernel and models selected footprint prisms with supplied heights. Native CUDA and LiDAR-based visibility remain unqualified. |
| [Reason2Relight](https://arxiv.org/abs/2612.02417) | [Gaussian material review](world-gaussian-materials.md) with supplied materials, reviewed view proposals and direct relighting | Uses supplied material rows and reviewed estimate inputs. The upstream model and path-traced lighting require separate execution. |

## Field recordings

Open `/world/?open=field-recording` and select a source format. PCD accepts ASCII, little-endian binary and PCL field-major LZF `binary_compressed` XYZ. Declare metres and the file's up axis. The reader accepts up to 32 MiB and two million source points. The normalized preview is bounded to 75,000 sampled points and records the input count, sample stride and invalid point count. The source file stays whole inside the export. The screen plots a further bounded sample.

TUM expects exactly eight whitespace-separated columns in the order `timestamp x y z qx qy qz qw`. Use seconds, metres and XYZW quaternion order. Timestamps must strictly increase. Select the coordinate convention used by the export. The workbench preserves the start timestamp and uses elapsed time for track playback. For visloc-rs, raw VIO output and loop-corrected output should be opened as separate records so their identities remain clear. Import a companion cloud only after verifying both files share an origin, axes and metre units. The overlay records that declaration and does not calculate registration.

The WebXR adapter consumes `rawRecordings` in Spatial Toolbox diagnostics JSON. It treats `t` as milliseconds and `pos` as flat metres in the Z-up L frame. Each tag becomes a track with independent timestamp ordering. `source` distinguishes optical observations from fused or predicted samples. `brk` splits path distance at discontinuities, and dropped readings are retained in the normalized track. Peak sample speed and total path length describe the selected stream, including its predicted poses where present.

The exported ZIP includes exact originals, normalized JSON in the BrainSNN Y-up metre frame, and a SHA-256 receipt. A normalized JSON is a derived recording and can be reopened on its own. Retain the ZIP if exact original bytes are needed later.

## Observation history and mesh checks

Open `/world/?open=site-timeline` to scrub an authored site, open a `brainsnn.site-timeline/v1` history, register a local generated image, or save a history or as-of snapshot. Each record separates the time of observation from the time it became available. Replay never shows a record before its availability time. Observed, estimated and simulated records occupy separate lanes. An attached generated image is simulated evidence with a local hash and a declared model. Its site state is unknown.

Open `/world/?open=mesh-readiness` to inspect an authored example or a triangulated OBJ in source units. Check shape quality, degenerate faces, boundary edges, non-manifold edges, inconsistent winding and duplicates. The report binds the exact source bytes and screening settings. Volume elements, boundary conditions and convergence remain unassessed.

## Public recordings checked

Download these samples from their publishers. Open the PCD and TUM files individually in **Review field recordings**. They come from different scenes. In **Screen a simulation mesh**, open the complete Sofa OBJ from the vendor archive and use the default triangle quality floor of 0.15.

| Source | Result |
| --- | --- |
| [Point Cloud Library LMS400 table scan](https://github.com/PointCloudLibrary/data/blob/5c26bdd0591ba150b91858b5c9fe5e91cb39ae86/tutorials/table_scene_lms400.pcd) | 460,400 input points. The preview retained 65,772 at stride seven. All retained XYZ coordinates matched an independent LZF decode. The source ZIP preserved the legacy writer's 3,870 trailing zero bytes. |
| [TUM RGB-D Freiburg 1 XYZ ground truth](https://webshare.cvg.cit.tum.de/g/rgbd/dataset/freiburg1/rgbd_dataset_freiburg1_xyz-groundtruth.txt) | 3,000 poses over 30.0896 s. Consecutive positions give 9.1593 m of travel. This checks trajectory replay. The source is an external reference trajectory, and no SLAM estimate was evaluated against it. |
| [Stereolabs Sofa spatial mesh](https://download.stereolabs.com/assets/mesh_samples/sofa) | The complete 11,731,143-byte OBJ contained 111,133 triangles. Screening found 3,829 boundary edges and 1,147 triangles below the quality floor. Splitting the two material groups would introduce artificial boundaries. |
| [Stereolabs Well spatial mesh](https://download.stereolabs.com/assets/mesh_samples/well) | The complete 12,331,188-byte OBJ contained 123,049 triangles. Screening found 1,627 boundary edges and 1,311 triangles below the same quality floor. |
| [Stanford Bunny zippered reconstruction](https://graphics.stanford.edu/data/3Dscanrep/) | Converted the PLY vertex coordinates and faces to OBJ without decimation. All 69,451 triangles were screened. Its 223 boundary edges formed five loops in an independent traversal, matching Stanford's description. |

The PCD and TUM ZIPs were reopened and checked against the original downloads. The mesh checks report surface topology in the source coordinate frame. They do not establish site scale, a watertight volume, or solver convergence.
