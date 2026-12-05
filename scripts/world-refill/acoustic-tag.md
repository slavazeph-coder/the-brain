# Dock strip and contact-microphone check

Each strip has nine transverse grooves. The intervals between impacts encode a label. This lets the dock report which strip the probe crossed even when the robot's camera cannot see its printed marker. The contact switch or load cell supplies the separate seating measurement. The design adapts the swiped-notch principle in [Acoustic Barcodes, UIST 2012](https://www.robertxiao.ca/research/acoustic-barcodes/) to a guided docking swipe.

## Make the fixtures

From the repository root, generate the three codes and a blank with identical geometry apart from the grooves.

```sh
for code in A B C blank
do
  python3 scripts/world-refill/acoustic_tag.py layout "$code" --format scad --out "strip-$code.scad"
done
python3 scripts/world-refill/acoustic_tag.py layout A --format svg --out strip-A.svg
```

Open the SCAD in OpenSCAD, render (F6), and export STL to your slicer. The SVG is a 1:1 mm drawing of the top face, with the outline in gray and the grooves in black. Printing the SVG on paper gives a visual template. The contact test needs physical grooves.

The 48 × 14 × 3 mm strip has a 36 mm active lane, from x = 6 mm to x = 42 mm. Each groove is 0.45 mm wide and 0.6 mm deep. The guide should carry a compliant tip through the lane's centre at y = 7 mm, travelling in +X. Mark direction on the holder. Measure groove widths on the first cured or milled strip. Use a common holder and keep pressure repeatable. Mount the contact mic on this holder. Set its gain once, leave room for the strongest strike, and record one pass per file with at least 50 ms of quiet at each end.

## Record and decode

Record a mono, 16-bit integer PCM WAV at 8–96 kHz. Keep the brush/drive state, probe setup, gain and surface finish in the physical trial ledger. A recorder should record the swipe's end time on the capture system's shared clock. This time determines the reading's age when the run is replayed.

```sh
python3 scripts/world-refill/acoustic_tag.py decode swipe.wav \
  --id encounter17-swipe1 --bay bay-2 --at-ms 1796428800123 \
  --instrument bench-dock-mic-01 --calibration holder-01-gain-3 \
  >> observations.jsonl
```

Replace the example timestamp with the actual acquisition-end timestamp. The JSONL row carries the tagged bay decoded from the audio. The separate `--bay` argument identifies where the mic was mounted. Reading a Bay 3 strip at a Bay 2 mic therefore preserves the discrepancy. Codes A, B and C map to `bay-1`, `bay-2` and `bay-3`. To use other labels, pass `--tag-map site-map.json` containing a unique label for every code, for example `{"A":"west","B":"east","C":"service"}`.

A valid recording without one identifiable forward swipe emits an empty `value.tag`. It still contributes a recorded attempt and receives its own ID. The diagnostic goes to standard error. A malformed file or argument exits with code 2 and emits no observation.

## Set gain and verify the decoder

The bench decoder covers steady swipes of 30–120 mm/s. It looks for nine transients and tests all three codes against their normalized intervals. The default acceptance limits are 16% RMS interval error, 28% worst interval error and a 0.12 RMS score margin between the best two fits. The default `--min-edge 0.012` is a minimum normalized RMS first difference. It is a signal-processing parameter, not a force threshold. Record the gain and any threshold change under a new calibration ID.

1. Use a training set of labelled swipes to choose gain and check the speed range. Listen to recordings and check for clipping, repeated impacts from one groove and finish-dependent noise. Keep the settings fixed for evaluation.
2. Randomize A, B, C and blank strips across held-out passes, include motor on/off, multiple speeds, a partly hidden visual tag, and a reverse swipe. Log the observer's strip ID and whether the robot actually seated before showing the result.
3. Count correct IDs, wrong IDs, unreadable attempts, and blank controls that produced an ID separately. Repeat after normal wear or a holder change. The code and synthetic fixtures verify the decoder logic. Field accuracy requires these physical observations.

Run the synthetic regression fixtures with `python3 tests/world/test_refill_acoustic.py`.
