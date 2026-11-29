# A real camera track on six Freiburg3 exposures

This replay measures what BrainSNN’s CPU COLMAP path recovered from the six RGB frames in its depth-workbench example. The frames cover 0.979 s and 16.45 cm of end-to-end camera movement. The published Kinect depth and optical motion-capture trajectory stay out of reconstruction. The scene contains textured objects captured by a Kinect. It has no field-measured doorway or second phone walkthrough.

## Observed results

Two fresh CPU mappings used the same six prepared JPEGs decoded from the packet’s H.264 clip. A third used the same exposures prepared from the original TUM PNGs. Relative rotation is the angular difference between consecutive estimated turns and independently recorded motion-capture turns. Reprojection error measures the fit of the reconstruction to its own feature observations.

| Observation | Encoded clip, run 1 | Encoded clip, run 2 | Original PNGs |
| --- | ---: | ---: | ---: |
| Registered frames | 6/6 | 6/6 | 6/6 |
| 3D feature points | 1,519 | 1,515 | 1,584 |
| Mean internal reprojection error | 0.376 px | 0.371 px | 0.375 px |
| Median rotation difference over 5 adjacent pairs | 0.305° | 0.270° | 0.379° |
| Frame-zero depth samples used to set scale | 986 | 987 | 1,062 |
| Later observations on tracks excluded from scale fitting | 1,814 | 1,804 | 1,755 |
| Mean absolute optical-depth discrepancy on those observations | 4.88 cm | 4.13 cm | 6.43 cm |
| Median / 90th percentile on those observations | 2.28 / 12.42 cm | 2.09 / 10.98 cm | 3.06 / 15.63 cm |
| Largest discrepancy on those observations | 109.41 cm | 84.60 cm | 128.07 cm |

One scale factor is fitted to the median of Kinect-depth-to-SfM-depth ratios at valid frame-zero features. That factor applies to every later image. The table holds out the Kinect readings in frames 1 through 5 and excludes point IDs used to fit scale. COLMAP used all six RGB images to reconstruct its tracks. Several observations can belong to one 3D feature. Depth samples at silhouettes and object boundaries remain in the results, including large disagreements. The separately reported dense MoGe test used a different pixel population and no scale fit. Neither result qualifies a phone doorway, an IFC dimension or robot clearance.

The native reconstruction took 3.2 to 7.9 seconds per engine process on the available Xeon Platinum 8573C CPU, plus frame preparation. These are machine-specific run times. Feature counts and errors varied even when the decoded frames were identical.

## Reproduce from the public dataset

Run from the repository root with Python 3.12, PyCOLMAP 4.2.1, NumPy and Pillow. This replay used PyAV 19.0.2 for the packet video. The public-photo route does not decode a video. The extractor checks the original archive SHA-256 and each selected PNG before writing twelve images to a new directory. The 6.8 KB reference JSON alongside the script records the source timestamps, file hashes and interpolated TUM optical poses.

```bash
python -m pip install 'pycolmap==4.2.1' numpy Pillow
curl -fL 'https://cvg.cit.tum.de/rgbd/dataset/freiburg3/rgbd_dataset_freiburg3_structure_texture_near.tgz' -o structure.tgz
python scripts/world-demo/benchmark/tum_sparse_track.py extract structure.tgz fr3-input
python -m robotics.world_worker.reconstruction_comparison prepare --photos fr3-input/rgb --frames 6 --out fr3-case
python -m robotics.world_worker.reconstruction_comparison run --case fr3-case --out fr3-run --engines colmap --timeout 180
python scripts/world-demo/benchmark/tum_sparse_track.py score fr3-input fr3-case fr3-run
```

For the earlier `BrainSNN-Depth-Build-and-Evidence.zip` packet, start with the unzipped `evidence/capture` directory, a new case and a new run. The scorer verifies the original clip SHA-256, capture timestamps, frame hashes, registered sensor pixels and bound camera results.

```bash
python -m pip install 'av==19.0.2'
python -m robotics.world_worker.reconstruction_comparison prepare --video evidence/capture/TUM-Freiburg3-RGB.mp4 --frames 6 --out clip-case
python -m robotics.world_worker.reconstruction_comparison run --case clip-case --out clip-run --engines colmap --timeout 180
python scripts/world-demo/benchmark/tum_sparse_track.py score evidence/capture clip-case clip-run
```

Jürgen Sturm, Nikolas Engelhard, Felix Endres, Wolfram Burgard and Daniel Cremers published the source capture as part of the TUM RGB-D SLAM benchmark. This derived reference selects six RGB exposures, associates registered sensor depth by timestamp and interpolates motion-capture poses. [Dataset and license](https://cvg.cit.tum.de/data/datasets/rgbd-dataset) · [Calibration and file conventions](https://cvg.cit.tum.de/data/datasets/rgbd-dataset/file_formats) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
