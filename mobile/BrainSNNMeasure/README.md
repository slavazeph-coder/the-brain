# BrainSNN Measure for iPhone

This development app estimates a straight 3D span between two visible marks. It requires an ARKit iPhone running iOS 17 or later. An iPhone with scene depth also checks each endpoint against LiDAR. No tape, reference object, account or network service is required for capture.

## Install and check

1. On a Mac with Xcode 16 or newer, open `BrainSNNMeasure.xcodeproj`. Select the app target and your signing team. Change the bundle identifier if necessary.
2. Select a physical iPhone, build and run, and allow camera access. ARKit requires a real device.
3. From this directory in the repository, `sh check.sh` runs the Swift smoke tests, passes both native JSON exports to BrainSNN's JavaScript validator and builds the unsigned iOS app. It requires Xcode and Node 22 or newer. The app itself has no package dependencies.

## Measure and import

1. Find two distinct landmarks on a stationary, matte, well-lit wall or floor. Avoid mirrors, glass, blank surfaces and edges with another surface directly behind them. Choose a span of 20 cm to 5 m.
2. Sweep slowly to find the surface. Stay 35 cm to 3 m from each mark. Centre the dot on A. Hold it still until the ring fills and **Ready to mark** appears. Tap **Mark A**, then repeat for B. Both must land inside detected plane geometry.
3. Step sideways about 40 cm and aim again at A then B within 90 seconds of the first mark. Change the view of *each* mark by at least 20 cm and 5 degrees. A prompt asks you to move further if either angle is too similar. The first pass disappears to help you aim independently. Tracking loss, a background switch or a disagreement clears the unfinished span.
4. **Save JSON** writes the four AR observations to the destination you choose in Files. In the updated BrainSNN World viewer, choose **Measure with your phone → Open phone scan (JSON)**. To estimate scale, identify the same two physical marks on the reconstruction. The viewer recomputes the length. The phone file contains no photos, video, depth maps or location metadata.

## What the checks mean

The ring tracks steady aim. It requires at least six distinct observations on the same detected plane over at least 250 ms, with no gap over 100 ms. The aim point must stay within 10 mm of the initial hit and the phone within 20 mm of its initial position. Leaving those bounds, changing planes or losing depth on a depth-capable phone resets the ring. The app rechecks a fresh hit at the tap and saves that observation. Ring completion does not certify accuracy.

Both marks must repeat within 2.5 cm. The two lengths must agree within 1% of their mean, with a 1 cm minimum and a 2.5 cm maximum threshold. On [LiDAR phones](https://developer.apple.com/documentation/arkit/ardepthdata), the centre and at least four neighbours of a 3 × 3 depth patch must have high confidence. The accepted patch spans at most 5 cm in depth, and its median must be within 3 cm of the plane hit along the camera's optical axis. A missing or ambiguous depth patch blocks a LiDAR capture.

These are provisional rejection rules. Agreement between two views cannot detect common scale drift, a consistently wrong plane or mistakes when matching the marks on a scan. The displayed mean is a planning estimate. Independently verify dimensions for ordering, fabrication and clearances.

## Device checks before release

- Exercise [world tracking](https://developer.apple.com/documentation/arkit/managing-session-life-cycle-and-tracking-quality) on both device types. Deny camera access, lose tracking mid-pass, interrupt the session, attempt to repeat from the same viewpoint, and reverse A and B. None should produce an export for that attempt.
- Check that sweeping, drifting slowly, switching between two close surfaces and moving immediately before tapping each prevent a mark until the ring refills.
- Compare repeated captures against independently measured reference spans at several lengths and surface angles. Record device, OS, failed attempts, signed error and absolute error. Report rejection rate alongside accepted errors. Do not infer physical accuracy from the synthetic tests.
