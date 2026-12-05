"""Render a deterministic camera revisit that can fool feature matching on repeated texture."""
import argparse
from pathlib import Path
import subprocess

import numpy as np
from PIL import Image, ImageDraw


# Five front-facing planes at different depths. The first fills every pixel.
PLANES = [(4.4, -15, 15, -15, 15), (3.3, -2.0, -.54, -.87, .78),
          (3.0, .29, 1.21, -.55, 1.02), (2.6, -.65, .16, -.9, -.25),
          (2.4, 1.09, 1.9, -.56, .04)]


def render(out):
    out.mkdir(parents=True, exist_ok=False)
    frames = out/'frames'
    frames.mkdir()
    rng = np.random.default_rng(9)
    textures = []
    for _ in PLANES:
        image = Image.new('RGB', (1536, 1536), (160, 150, 140))
        draw = ImageDraw.Draw(image)
        for _ in range(4000):
            x, y = rng.integers(0, 1536, 2)
            dx, dy = rng.integers(3, 30, 2)
            color = tuple(rng.integers(30, 227, 3))
            draw.ellipse((x, y, x + dx, y + dy), fill=color)
        textures.append(np.asarray(image))

    width, height = 448, 320
    ray_x, ray_y = np.meshgrid((np.arange(width) + .5 - width/2) / 350,
                                (np.arange(height) + .5 - height/2) / 350)
    centers = []
    for index in range(74):
        phase = index / 73 * 2 * np.pi
        x, y, z = 1.4 * np.sin(phase), .18 * np.cos(phase + .4), .22 * np.sin(3*phase)
        centers.append((x, y, z))
        pixels = np.empty((height, width, 3), dtype=np.uint8)
        for texture, (depth, xmin, xmax, ymin, ymax) in zip(textures, PLANES, strict=True):
            wx, wy = x + (depth - z) * ray_x, y + (depth - z) * ray_y
            visible = (wx >= xmin) & (wx <= xmax) & (wy >= ymin) & (wy <= ymax)
            col, row = (400*wx[visible]).astype(int) % 1536, (400*wy[visible]).astype(int) % 1536
            pixels[visible] = texture[row, col]
        Image.fromarray(pixels).save(frames/f'{index:03}.png')
    np.save(out/'poses.npy', np.asarray(centers))
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-framerate', '1', '-i', str(frames/'%03d.png'),
                    '-c:v', 'libx264', '-crf', '17', '-pix_fmt', 'yuv420p', str(out/'walk.mp4')], check=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path, help='Fresh directory for the MP4, original images and camera centres.')
    render(parser.parse_args().output)
