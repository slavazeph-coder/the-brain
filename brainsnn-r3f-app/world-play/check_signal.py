"""Offline regression checks. All measurements below are synthetic."""
from pathlib import Path
import tempfile
import unittest

import numpy as np
from scipy.spatial.transform import Rotation
from runner.signal_lab import inspect_pairs, follow, interaction, stereo_track, compare_sessions, odyssey, localize, transform


class Signal(unittest.TestCase):
    def test_natural_features(self):
        first = np.random.default_rng(1).integers(0,255,(2,128,128),dtype=np.uint8)
        seeds = np.array([[[27,44],[93,62]],[[30,44],[96,62]]])
        result = follow([first,np.roll(first,3,axis=2)],seeds)
        np.testing.assert_allclose(result[1],seeds+[3,0])
        with self.assertRaises(ValueError):
            follow(np.zeros((2,2,128,128)),seeds)

    def setUp(self):
        self.cloud = np.random.default_rng(22).uniform([-6,-4,1],[6,4,6],(200,3))
        self.track = np.repeat(np.eye(4)[None], 81, axis=0)
        self.times = np.arange(81)*.1
        self.track[:, :3, :3] = Rotation.from_euler('z', .13*self.times[:,None]).as_matrix()
        self.track[:, 2, 3] = 1.5-1.5*np.cos(self.times*np.pi/4)
        self.imu = np.zeros((801,4))
        self.imu[:, 0] = np.arange(801)*.01
        self.imu[:, 3] = .13

    def scans(self):
        for j,t in enumerate(self.track):
            yield np.vstack([transform(self.cloud, np.linalg.inv(t)), [10+j*.4,5,8]])

    def test_floors_and_revisit(self):
        out, stable = localize(self.scans(), self.times, self.imu, [0,3], self.track)
        self.assertLess(out['rmse_m'], 1e-7)
        self.assertEqual(out['levels'][::20], [0,None,1,None,0])
        self.assertTrue(out['closures'])
        self.assertTrue(out['distant_returns'])
        self.assertLess(stable[:,0].max(), 8)
        self.assertFalse(out['motionAuthorized'])

    def test_missing_imu(self):
        with self.assertRaises(ValueError):
            localize(self.scans(), self.times, self.imu[::10], [0])

    def test_gap_across_scan_boundary(self):
        imu = self.imu[[0, 3, 6, 14, 17, 20]]
        with self.assertRaisesRegex(ValueError, "dropout"):
            localize(list(self.scans())[:3], self.times[:3], imu, [0])
        # Gaps entirely outside the observed interval do not invalidate it.
        padded = self.imu[[0, *range(10, 31), 80]]
        out, _ = localize(list(self.scans())[1:4], self.times[1:4], padded, [0])
        self.assertEqual(len(out["frames"]), 3)

    def test_odyssey_files(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            for name in ('metadata','m300','ouster','refsys'):
                (root/name).mkdir()
            np.savetxt(root/'metadata/lidar_timestamps.txt', [0,100,200], fmt='%d')
            m = np.zeros((21,17))
            m[:,0],m[:,10] = np.arange(21)*10,.13
            np.savetxt(root/'m300/imu.txt', m)
            for k,s in zip([0,100,200], self.scans()):
                np.hstack([s,s]).astype('<f4').tofile(root/f'ouster/{k}.bin')
            np.savetxt(root/'refsys/lidar_poses_ref.txt',self.track[:3,:3].reshape(3,12))
            pairs = inspect_pairs(root, 3)
            self.assertEqual([v["start"] for v in pairs["pairs"]], ["0","100"])
            self.assertFalse(pairs["motionAuthorized"])
            data,_ = odyssey(root, 3, [0], .001)
            self.assertLess(data['rmse_m'], 1e-6)

    def test_session(self):
        other = np.vstack([self.cloud+[.06,0,0], [17,8,3]])
        out = compare_sessions(self.cloud, other, np.eye(4))
        self.assertEqual(len(out['proposed_additions']),1)
        self.assertTrue(out['review_required'])
        self.assertEqual(out['unobserved'],[])
        with self.assertRaises(ValueError):
            compare_sessions(self.cloud, other+100, np.eye(4))

    def test_stereo_and_flags(self):
        cams = np.array([np.eye(3,4), np.eye(3,4)])
        cams[1,0,3] = -.4
        cams[:,:2] *= 400
        xyz = np.array([[-.25,0,2],[.25,0,2],[.1,0,2],[.1,.1,2],[0,0,2]])
        model = xyz[2:]-[0,0,2]
        world = xyz + np.arange(4)[:,None,None]*np.array([.1,0,0])
        image = np.einsum('ijk,nlk->nilj',cams,np.concatenate([world,np.ones((4,5,1))],axis=-1))
        pixels = image[:,:,:,:2]/image[:,:,:,2:]
        poses,hands = stereo_track(cams,pixels,model)
        np.testing.assert_allclose(poses[:,0,3], [.0,.1,.2,.3], atol=1e-8)
        out = interaction(poses,30,{'manual':[[1,2]]},hands,.3)
        self.assertAlmostEqual(out['travel_m'],.1)
        self.assertNotIn('proxy_targets',out['frames'][1])
        self.assertAlmostEqual(np.linalg.norm(np.diff(out['frames'][0]['proxy_targets'],axis=0)),.3)
        with self.assertRaises(ValueError):
            stereo_track(cams[[0,0]],pixels[:,[0,0]],model)

    def test_invalid_poses(self):
        with self.assertRaises(ValueError):
            interaction(self.track, 30, [[1,89]])
        self.track[1,0,0] = -1
        with self.assertRaises(ValueError):
            interaction(self.track, 30)


if __name__ == '__main__':
    unittest.main()
