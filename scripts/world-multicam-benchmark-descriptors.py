"""Optional synthetic-only appearance ablation. Read published archive data
without copying descriptors into the product or invoking a recognition model."""
import io
import json
import sys
import zipfile
import numpy as np

archive, camera, stride = sys.argv[1:4]
with zipfile.ZipFile(archive) as zipped:
    frames = json.loads(zipped.read(f"hits/{camera}.json"))["frames"]
    with np.load(io.BytesIO(zipped.read(f"reid/{camera}.npz"))) as data:
        indices, vectors = data["ix"], data["vec"]
        if vectors.ndim != 2 or vectors.shape[1] > 512 or len(indices) != len(vectors):
            raise ValueError("Unexpected archived descriptor shape")
        offsets = np.cumsum([0] + [len(frame) for frame in frames])
        selected = set(range(0, len(frames), int(stride)))
        output = {}
        for index, vector in zip(indices, vectors):
            frame = int(np.searchsorted(offsets, index, side="right") - 1)
            if frame not in selected:
                continue
            local = int(index - offsets[frame])
            # Only synthetic class-0 archived descriptors are expected.
            if frames[frame][local][0] != 0:
                raise ValueError("Archived descriptor does not match contact class")
            feature = vector.astype(np.float32)
            norm = float(np.linalg.norm(feature))
            if not np.isfinite(feature).all() or norm <= 0:
                continue
            output[f"{frame}:{local}"] = (feature / norm).round(5).tolist()
        print(json.dumps(output, separators=(",", ":"), allow_nan=False))
