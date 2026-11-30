"""Map FFmpeg's row-vector 16.16 display matrices to orthogonal raster transforms."""
import struct


# The linear part is (a, b, c, d) from the FFmpeg matrix [a b u; c d v; x y w].
# Positive display translations do not change the tight upright raster's pixels.
_LINEAR = {(1, 0, 0, 1): 1, (-1, 0, 0, 1): 2, (-1, 0, 0, -1): 3, (1, 0, 0, -1): 4,
           (0, 1, 1, 0): 5, (0, 1, -1, 0): 6, (0, -1, -1, 0): 7, (0, -1, 1, 0): 8}


def matrix_orientation(values):
    if len(values) != 9:
        raise ValueError('Invalid video display matrix.')
    a, b, u, c, d, v, _, _, w = values
    matrix = (a, b, c, d)
    signs = tuple(round(x / 65536) for x in matrix)
    if u or v or w != 1 << 30 or signs not in _LINEAR or any(
            abs(x - s * 65536) > 1 for x, s in zip(matrix, signs)):
        raise ValueError('Use video with an orthogonal display matrix; skew, scaling and oblique rotation are unsupported.')
    return _LINEAR[signs]


def frame_orientation(frame):
    data = frame.side_data.get('DISPLAYMATRIX')
    if data is None:
        return 1
    raw = bytes(data)
    if len(raw) != 36:
        raise ValueError('Invalid video display matrix size.')
    return matrix_orientation(struct.unpack('=9i', raw))


def stream_orientation(stream):
    matrices = [s for s in stream.get('side_data_list', []) if s.get('side_data_type') == 'Display Matrix']
    if not matrices:
        return 1
    if len(matrices) != 1:
        raise ValueError('Cannot resolve conflicting video display matrices.')
    rows = matrices[0].get('displaymatrix', '').strip().splitlines()
    if len(rows) != 3 or any(':' not in line for line in rows):
        raise ValueError('Cannot read the video display matrix.')
    return matrix_orientation([int(value) for line in rows for value in line.split(':', 1)[1].split()])


def upright(image, orientation):
    from PIL.Image import Transpose
    transpose = {2: Transpose.FLIP_LEFT_RIGHT, 3: Transpose.ROTATE_180, 4: Transpose.FLIP_TOP_BOTTOM,
                 5: Transpose.TRANSPOSE, 6: Transpose.ROTATE_270, 7: Transpose.TRANSVERSE, 8: Transpose.ROTATE_90}
    return image if orientation == 1 else image.transpose(transpose[orientation])


FFMPEG = {1: 'null', 2: 'hflip', 3: 'hflip,vflip', 4: 'vflip', 5: 'transpose=clock,hflip',
          6: 'transpose=clock', 7: 'transpose=clock,vflip', 8: 'transpose=cclock'}
