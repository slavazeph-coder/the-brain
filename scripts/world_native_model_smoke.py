#!/usr/bin/env python3
"""Run local learned weights on an authored two-frame pan; never an accuracy benchmark.

Usage: python scripts/world_native_model_smoke.py sam|pose job.json fresh-output
The job supplies a reviewed local image and imageSha256, plus the same model assets,
parameters and authorization fields as the corresponding native operation. For pose,
authoredFigure:true can replace the image fields with a procedural drawing.
No files, weights, packages or recordings are downloaded by this command.
"""
import argparse
from fractions import Fraction
from pathlib import Path
import time

import world_native_multiview as n


def smoke(kind, job, out):
    import av
    import cv2
    import numpy as np
    n.require(kind in ('sam', 'pose'), 'SAM or RTMW pose operation required')
    n.authorization(job, pose=(kind == 'pose'))
    runner_sha = n.sha(n.__file__)
    if kind == 'pose' and job.get('authoredFigure') is True:
        # A drawing has no real person's identity or data. This only tests execution.
        image = np.full((426,640,3), 235, np.uint8)
        cv2.circle(image,(320,70),32,(130,170,210),-1)
        cv2.rectangle(image,(278,110),(362,242),(170,75,30),-1)
        for a,b in [((282,125),(240,205)),((358,125),(400,205)),
                    ((300,240),(275,372)),((340,240),(365,372))]:
            cv2.line(image,a,b,(45,45,55),25)
        source = str(out / 'authored-figure.png')
        n.require(cv2.imwrite(source,image), 'fixture write failed')
        job = dict(job, image=source, imageSha256=n.sha(source))
    source = n.checked(job['image'], job['imageSha256'])
    image = cv2.imread(source)
    n.require(image is not None and image.ndim == 3, 'image could not be decoded')
    # A bounded deterministic image transform tests two actual native model calls.
    image = cv2.resize(image, (640, 426), interpolation=cv2.INTER_AREA)
    video = out / 'authored-pan.mp4'
    with av.open(str(video), 'w') as container:
        stream = container.add_stream('mpeg4', rate=25)
        stream.width, stream.height, stream.pix_fmt = 640, 426, 'yuv420p'
        for i in range(2):
            frame = av.VideoFrame.from_ndarray(np.roll(image, i * 4, axis=1), format='bgr24')
            frame.pts, frame.time_base = i, Fraction(1, 25)
            for packet in stream.encode(frame):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)
    auth = {k:job.get(k, False) for k in ('authorized_recording','no_identity_tracking','consented_single_subject')}
    capdir = n.newdir(out / 'capture')
    cap = n.decode(dict(auth, cameraId='model-smoke', video=str(video), videoSha256=n.sha(video), limit=2), capdir)
    n.write(capdir / 'receipt.json', cap)
    work = n.newdir(out / kind)
    start = time.perf_counter()
    result = getattr(n, kind)(dict(job, capture=str(capdir / 'receipt.json')), work)
    elapsed = time.perf_counter() - start
    n.require(n.sha(source) == job['imageSha256'], 'smoke image changed')
    n.require(n.sha(n.__file__) == runner_sha, 'native runner changed during smoke')
    if kind == 'sam':
        counts = [len(row['masks']) for row in result['frames']]
        n.require(len(counts) == 2 and all(counts), 'smoke requires nonempty automatic masks on both frames')
    else:
        counts = [len(row['keypoints']) for row in result['frames']]
        n.require(counts == [133, 133], 'smoke requires two RTMW whole-body outputs')
    n.write(work / 'receipt.json', result)
    return dict(schema='brainsnn.native-model-smoke.v1', operation=kind,
                inputKind='authored-two-frame-image-pan', imageSha256=job['imageSha256'],
                sourceSha256=cap['sourceSha256'], checkpointSha256=job['checkpointSha256'],
                configSha256=result.get('configSha256'), resolvedConfigSha256=result.get('resolvedConfigSha256'),
                config=result.get('config'), device=result['device'], runtime=result['runtime'],
                parameters=result.get('parameters'), elapsedS=elapsed, frames=2, outputCounts=counts,
                receiptSha256=n.sha(work / 'receipt.json'), nativeRunnerSha256=runner_sha,
                modelExecutionVerified=True, accuracyQualified=False, realFootageQualified=False,
                multiCameraQualified=False, physicalSafetyCertified=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('operation', choices=('sam', 'pose'))
    parser.add_argument('job')
    parser.add_argument('output')
    args = parser.parse_args()
    result = smoke(args.operation, n.read(args.job), n.newdir(args.output))
    n.write(Path(args.output) / 'summary.json', result)
    print(f"{args.operation} learned-model smoke passed: {result['outputCounts']} on two authored frames")


if __name__ == '__main__':
    main()
