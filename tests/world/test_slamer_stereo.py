"""Rectification and stereo geometry with a known textured plane in map units."""
import unittest

import numpy as np

from robotics.world_worker.slamer_dense import densify


class StereoTest(unittest.TestCase):
    def setUp(self):
        self.h, self.w = 256, 320
        self.k = np.array([[240., 0., 159.5], [0., 240., 127.5], [0., 0., 1.]])
        x, y = np.meshgrid(np.arange(24, self.w-24, 8), np.arange(24, self.h-24, 8))
        self.map = np.column_stack(((x.ravel()-159.5)/24, (y.ravel()-127.5)/24,
                                    np.full(x.size, 10.)))
        self.rgb = np.random.default_rng(543).integers(0, 256, (self.h, self.w, 3), np.uint8)

    def pair(self, axis, sign, *, constant=False, incorrect_depth=False):
        target = np.eye(4)
        target[axis, 3] = -sign*.5
        rgb = np.zeros_like(self.rgb) if constant else self.rgb
        other = np.roll(rgb, -sign*12, axis=1-axis)
        sparse = self.map*3 if incorrect_depth else self.map
        return densify([rgb, other], self.k, {0: np.eye(4), 1: target}, sparse, max_points=2000)

    def test_rectified_disparity_in_all_four_directions(self):
        for axis in (0, 1):
            for sign in (1, -1):
                with self.subTest(axis=axis, sign=sign):
                    xyz, colors, report = self.pair(axis, sign)
                    self.assertEqual(len(xyz), 2000)
                    self.assertLess(np.quantile(abs(xyz[:, 2]-10), .95), .1)
                    pix = xyz @ self.k.T
                    u, v = np.rint(pix[:, :2]/pix[:, 2:3]).astype(int).T
                    np.testing.assert_array_equal(colors, self.rgb[v, u])
                    self.assertGreater(report['pairs'][0]['sparseAgreed'], 50)
                    self.assertFalse(report['collisionQualified'])

    def test_missing_texture_wrong_depth_and_zero_baseline(self):
        for opts in ({'constant': True}, {'incorrect_depth': True}):
            xyz, _, report = self.pair(0, 1, **opts)
            self.assertEqual(len(xyz), 0)
            self.assertEqual(report['status'], 'insufficient-stereo-support')
        points, _, report = densify([self.rgb]*2, self.k, {0:np.eye(4), 1:np.eye(4)}, self.map)
        self.assertEqual(len(points), 0)
        self.assertEqual(report['pairs'][0]['status'], 'insufficient-baseline-or-overlap')
