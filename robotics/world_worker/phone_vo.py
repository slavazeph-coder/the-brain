"""Bounded, local monocular keyframe mapping; relative scale only."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import time

import cv2
import numpy as np


class PhoneMapper:
    """OpenCV camera coordinates internally; output transformed to first camera Y-up."""
    def __init__(self, K, max_points=20000):
        self.K = np.asarray(K, dtype=np.float64)
        if (self.K.shape != (3, 3) or not np.isfinite(self.K).all()
                or min(self.K[0, 0], self.K[1, 1]) <= 0
                or not np.allclose(self.K[2], [0, 0, 1])):
            raise ValueError('Supply calibrated pinhole intrinsics.')
        if not 100 <= max_points <= 20000:
            raise ValueError('Invalid point budget.')
        self.max_points = max_points
        self.orb = cv2.ORB_create(nfeatures=2200, fastThreshold=12)
        self.matcher = cv2.BFMatcher(cv2.NORM_HAMMING)
        self.key = None
        self.points, self.colors, self.records = [], [], []
        self.last_time = -1
        self.initialized = False

    @staticmethod
    def center(R, t):
        return -R.T @ t.reshape(3)

    def matches(self, a, b):
        if a is None or b is None or len(a) < 2 or len(b) < 2:
            return []
        pairs = self.matcher.knnMatch(a, b, k=2)
        reverse = {p[0].queryIdx: p[0].trainIdx for p in self.matcher.knnMatch(b, a, k=2)
                   if len(p) == 2 and p[0].distance < .8 * p[1].distance}
        return [(p[0].queryIdx, p[0].trainIdx) for p in pairs
                if len(p) == 2 and p[0].distance < .8 * p[1].distance
                and reverse.get(p[0].trainIdx) == p[0].queryIdx]

    def triangulate(self, a, b, R0, t0, R1, t1):
        if not len(a):
            return np.empty((0, 3)), np.empty(0, dtype=bool)
        P0 = self.K @ np.column_stack((R0, t0.reshape(3)))
        P1 = self.K @ np.column_stack((R1, t1.reshape(3)))
        h = cv2.triangulatePoints(P0, P1, a.T, b.T).T
        good_w = np.abs(h[:, 3]) > 1e-10
        xyz = h[:, :3] / np.where(good_w, h[:, 3], 1.)[:, None]
        qa = xyz @ R0.T + t0.reshape(3); qb = xyz @ R1.T + t1.reshape(3)
        pa = qa @ self.K.T; pb = qb @ self.K.T
        ua = pa[:, :2] / np.where(np.abs(pa[:, 2]) > 1e-10, pa[:, 2], 1.)[:, None]
        ub = pb[:, :2] / np.where(np.abs(pb[:, 2]) > 1e-10, pb[:, 2], 1.)[:, None]
        ray0 = xyz - self.center(R0, t0); ray1 = xyz - self.center(R1, t1)
        denom = np.linalg.norm(ray0, axis=1) * np.linalg.norm(ray1, axis=1)
        cosine = (ray0 * ray1).sum(1) / np.maximum(denom, 1e-10)
        mask = (good_w & np.isfinite(xyz).all(1) & (qa[:, 2] > .01) & (qb[:, 2] > .01)
                & (np.linalg.norm(xyz, axis=1) < 500) & (cosine < np.cos(np.deg2rad(1.2)))
                & (np.linalg.norm(ua-a, axis=1) < 2.) & (np.linalg.norm(ub-b, axis=1) < 2.))
        return xyz, mask

    def ingest(self, image, timestamp):
        if (len(self.records) >= 300 or not np.isfinite(timestamp) or timestamp <= self.last_time
                or image.ndim != 3 or image.shape[2] != 3 or image.dtype != np.uint8
                or max(image.shape[:2]) > 1600 or min(image.shape[:2]) < 64):
            raise ValueError('Ordered, bounded uint8 BGR frames required.')
        self.last_time = float(timestamp)
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        kp, desc = self.orb.detectAndCompute(gray, None)
        xy = np.array([k.pt for k in kp], np.float64).reshape(-1, 2)
        record = {'t': self.last_time, 'features': len(xy), 'status': 'insufficient-features', 'points': len(self.points)}
        def finish(status, R=None, t=None, inliers=0):
            record.update(status=status, points=len(self.points), inliers=int(inliers))
            if R is not None:
                flip = np.diag([1., -1., -1.])
                record['centerYUp'] = (flip @ self.center(R, t)).tolist()
                record['worldToCameraOpenCV'] = np.column_stack((R, t.reshape(3))).tolist()
            self.records.append(record)
            return record
        if len(xy) < 60 or desc is None:
            return finish('insufficient-features')
        if self.key is None:
            self.key = (xy, desc, np.full(len(xy), -1, dtype=int), np.eye(3), np.zeros(3))
            return finish('anchor-awaiting-parallax')
        old, old_desc, ids, R0, t0 = self.key
        matches = self.matches(old_desc, desc)
        if len(matches) < 40:
            return finish('tracking-lost')
        i, j = np.asarray(matches, dtype=int).T
        a, b = old[i], xy[j]
        accepted = np.zeros(len(i), dtype=bool)
        if not self.initialized:
            E, mask = cv2.findEssentialMat(a, b, self.K, method=cv2.RANSAC, prob=.999, threshold=1.)
            if E is None or E.shape != (3, 3) or mask is None:
                return finish('initialization-wait')
            count, R, t, pose_mask = cv2.recoverPose(E, a, b, self.K, mask=mask)
            t = t.reshape(3)
            if count < 40 or count / len(i) < .45:
                return finish('initialization-wait')
            xyz, good = self.triangulate(a, b, R0, t0, R, t)
            good &= pose_mask.ravel() != 0
            if good.sum() < 40:
                return finish('initialization-wait')
            self.initialized = True
            accepted = good.copy()
        else:
            known = ids[i] >= 0
            if known.sum() < 20:
                return finish('tracking-lost')
            obj = np.asarray(self.points)[ids[i[known]]]
            ok, rv, tv, inliers = cv2.solvePnPRansac(obj, b[known], self.K, None,
                    iterationsCount=150, reprojectionError=3., confidence=.999, flags=cv2.SOLVEPNP_EPNP)
            if not ok or inliers is None or len(inliers) < 20 or len(inliers)/len(obj) < .6:
                return finish('tracking-lost')
            inside = inliers.ravel()
            rv, tv = cv2.solvePnPRefineLM(obj[inside], b[known][inside], self.K, None, rv, tv)
            R, t = cv2.Rodrigues(rv)[0], tv.reshape(3)
            if not np.isfinite(R).all() or not np.isfinite(t).all() or np.linalg.norm(self.center(R,t)-self.center(R0,t0)) > 3.:
                return finish('tracking-lost')
            accepted[np.flatnonzero(known)[inside]] = True
            xyz, good = self.triangulate(a, b, R0, t0, R, t)
            good &= ~known
        next_ids = np.full(len(xy), -1, dtype=int)
        for k in np.flatnonzero(accepted & (ids[i] >= 0)):
            next_ids[j[k]] = ids[i[k]]
        for k in np.flatnonzero(good & (ids[i] < 0)):
            if len(self.points) >= self.max_points:
                break
            next_ids[j[k]] = len(self.points)
            self.points.append(xyz[k].tolist())
            u,v = np.rint(b[k]).astype(int)
            self.colors.append(image[np.clip(v,0,image.shape[0]-1),np.clip(u,0,image.shape[1]-1),::-1].tolist())
        # Keep the last accepted keyframe if very few 3D tracks survived.
        if (next_ids >= 0).sum() >= 20:
            self.key = (xy, desc, next_ids, R, t)
        return finish('registered', R, t, accepted.sum())

    def write(self, out):
        out.mkdir(parents=True, exist_ok=False)
        with (out/'phone-relative.ply').open('w') as f:
            f.write(f'ply\nformat ascii 1.0\ncomment relative scale; not metric\nelement vertex {len(self.points)}\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n')
            for (x,y,z),c in zip(self.points,self.colors):
                f.write(' '.join(map(str,[x,-y,-z,*c]))+'\n')
        return {'schema':'brainsnn.phone-keyframes.v1','algorithm':'ORB mutual ratio, essential initialization, PnP, triangulation','scale':'relative-first-baseline','metricVerified':False,'poseGraphOptimized':False,'points':len(self.points),'frames':self.records}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('video',type=Path);p.add_argument('out',type=Path)
    for k in ('fx','fy','cx','cy'):p.add_argument('--'+k,type=float,required=True)
    p.add_argument('--stride',type=int,default=3);p.add_argument('--max-frames',type=int,default=120)
    args=p.parse_args()
    if not 1<=args.stride<=60 or not 2<=args.max_frames<=300:raise ValueError('Frame budget out of range.')
    if not args.video.is_file() or args.video.stat().st_size>2*1024**3:raise ValueError('Local video up to 2 GiB required.')
    cap=cv2.VideoCapture(str(args.video));fps=cap.get(cv2.CAP_PROP_FPS)
    if not cap.isOpened() or not np.isfinite(fps) or fps<=0:raise ValueError('Video could not be opened.')
    m=None;index=0;processed=0;start=time.monotonic()
    try:
        while processed<args.max_frames and index<args.max_frames*args.stride:
            ok,frame=cap.read()
            if not ok:break
            if index%args.stride==0:
                if frame is None or frame.ndim!=3:raise ValueError('Invalid frame.')
                h,w=frame.shape[:2];scale=min(1,1280/max(h,w));sw,sh=round(w*scale),round(h*scale)
                if m is None:m=PhoneMapper([[args.fx*sw/w,0,(args.cx+.5)*sw/w-.5],[0,args.fy*sh/h,(args.cy+.5)*sh/h-.5],[0,0,1]])
                frame=cv2.resize(frame,(sw,sh),interpolation=cv2.INTER_AREA) if (w,h)!=(sw,sh) else frame
                record=m.ingest(frame,index/fps);print(json.dumps(record,allow_nan=False),flush=True);processed+=1
            index+=1
    finally:cap.release()
    if m is None or not m.initialized:raise ValueError('No valid monocular initialization; capture more overlap and sideways motion.')
    receipt=m.write(args.out);receipt['elapsedSeconds']=time.monotonic()-start
    with args.video.open('rb') as f:receipt['videoSha256']=hashlib.file_digest(f,'sha256').hexdigest()
    (args.out/'phone-reconstruction.json').write_text(json.dumps(receipt,indent=2,allow_nan=False)+'\n')

if __name__=='__main__':main()
