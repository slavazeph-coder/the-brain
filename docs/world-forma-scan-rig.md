# Landscape phone capture kit

The landscape cradle and optional electronics tray are two separately printable pieces. The independent paper target stays fixed to the room throughout the walk. Download the parts, previews and target from the [capture kit](https://www.brainsnn.com/world/forma/capture-kit.html).

## Print and fit

| Piece | Outer size | Fit features |
| --- | --- | --- |
| Landscape cradle | 194 × 78 × 40 mm | 180 mm between end guides, 15 mm between front lip and back supports, four 15 × 4 mm strap slots |
| Accessory tray | 100 × 76 × 14 mm | 94 × 70 mm inner floor, 6 mm standoff height, four Ø2.8 mm board holes at 58 × 49 mm spacing |

1. Measure the phone **with its case**, including the lens bump where it meets the holders. Leave room for padding and printer tolerances. Check where the straps cross the screen and buttons. The design has been checked digitally. Physical retention, screw engagement and individual device fit need a bench trial.
2. Load the 3MFs into the slicer in millimetres at 100%. Set each flat underside on the bed. Check the dimensions above and preview the short bridges over the tray's nut pockets. Allow room around the 194 mm cradle for the printer's margins and any brim.
3. Place soft pads at the phone contact points. Set the phone in landscape on the 8 mm deck, with the rear camera facing over the low lip. Thread two 10–12 mm hook-and-loop straps through the pairs of slots and over the phone. Keep the active lens, controls and cables clear. Check the selected camera's view and retention over a bench before walking.
4. For tripod use, place a metal 1/4-20 UNC hex nut in the top-facing central pocket (11.6 mm across flats, 5.7 mm deep). Enter from below with the tripod stud. Check that the nut seats, the tripod bears against the base, and the stud engages adequately before mounting the phone.

## Attach the optional tray

The two Ø4.6 mm holes, 64 mm apart, mate to the rear ledge of the cradle. Place the tray floor on the ledge with its hole pair toward the phone. Use two low-profile M4 screws from the tray side, washers and nuts below. Select screw length for 12 mm of combined printed material plus the actual washer and nut. Check clearance under the electronics.

The board posts follow the Raspberry Pi 4 Model B mounting drawing. Seat four M2.5 metal nuts flush in the tray's underside pockets before attaching the tray and use appropriately sized M2.5 screws from above. The posts raise the board 6 mm above the floor. Check underside components, connectors and plug clearance on the actual board. A smaller ESP32 board with different hole spacing can use an insulating carrier secured through the tie slots. The [Pi 4 mechanical drawing](https://pip-assets.raspberrypi.com/categories/545-raspberry-pi-4-model-b/documents/RP-008341-DS-1-raspberry-pi-4-datasheet.pdf#page=8) gives the mounting pattern.

## Capture and check scale

1. Print the A4 target at **actual size (100%)**. Independently measure the nominal 150 mm between the tick centres and the 60 mm horizontal and vertical sides of a black marker. Mount the sheet flat on a wall or rigid stand. The sheet uses ArUco `DICT_4X4_50` IDs 7, 19, 36 and 42.
2. Record one long, identifiable room span with a tape or laser to set scale. Record at least three other distances in different directions, with their endpoints, date, instrument and uncertainty. Examples include a door width, a floor-to-counter height and the distance between two opposite wall corners. Reserve these readings for checking the result after scaling.
3. Film the fixed board in context from several displaced positions, then cover the room with sharp, overlapping views of corners, floor and walls. Return to the starting area. Keep the same lens. The target provides visible landmarks for manual selection. Generating and decoding the target tests its print file. Room-scale registration still uses the measured span.
4. Use **Pick two measured points** in the reconstruction to enter the calibration span. Enter the three reserved readings in the dimension-check workflow. Review the errors at those locations before using dimensions downstream. Follow the [existing measured-room handoff](world-builder-handoff.md#1-film-it-about-10-minutes-on-site) for capture and worker details.

## Check the digital fit

Run `python3 scripts/world-forma/check-rig.py` from the repository root. It samples the shipped 3MF triangle meshes through the phone channel, retention slots, tripod nut seat, shared tray fasteners, board standoffs and cable windows. Rebuild the shared Forma files with `npm ci` and `npm run build` in `scripts/world-forma`. The printable source uses millimetres and Z-up. The viewer's GLBs convert to metres and Y-up.
