"""Generate per-frame masks locally using a pinned Torchvision Mask R-CNN checkpoint."""
import argparse
import math
from pathlib import Path

from robotics.world_worker import camera_frames
from robotics.world_worker.frame_mask_source import generate_manifest

WEIGHT_SHA256 = 'bf2d0c1efbc936eeee2bc95a48e80ebc86b891f61b0106485937fc29f9315fc0'


def scored_detector(weights, threshold=.75, *, max_detections=24):
    import numpy as np
    import torch
    from PIL import Image
    from torchvision.models.detection import maskrcnn_resnet50_fpn, MaskRCNN_ResNet50_FPN_Weights
    from torchvision.transforms.functional import pil_to_tensor

    if not math.isfinite(threshold) or not 0 < threshold < 1:
        raise ValueError('Choose a score threshold between zero and one.')
    if type(max_detections) is not int or not 1 <= max_detections <= 128:
        raise ValueError('Choose 1–128 detections per model call.')
    weights = Path(weights)
    if not weights.is_file() or weights.is_symlink():
        raise ValueError('Use the pinned COCO_V1 Mask R-CNN checkpoint.')
    torch.set_num_threads(min(4,torch.get_num_threads()))
    model = maskrcnn_resnet50_fpn(weights=None,weights_backbone=None,box_score_thresh=threshold,
                                  box_detections_per_img=max_detections,min_size=640,max_size=1024)
    with weights.open('rb') as checkpoint:
        if camera_frames._sha256_stream(checkpoint) != WEIGHT_SHA256:
            raise ValueError('Use the pinned COCO_V1 Mask R-CNN checkpoint.')
        checkpoint.seek(0)
        model.load_state_dict(torch.load(checkpoint,weights_only=True,map_location='cpu'))
    model.eval()
    classes = MaskRCNN_ResNet50_FPN_Weights.COCO_V1.meta['categories']

    def detect(image):
        small = image.copy()
        small.thumbnail((1024,1024),Image.Resampling.BILINEAR)
        with torch.inference_mode():
            prediction = model([pil_to_tensor(small).float().div(255)])[0]
        for label, score, prob in zip(prediction['labels'].tolist(),prediction['scores'].tolist(),prediction['masks'][:,0],strict=True):
            pixels = Image.fromarray((prob.numpy() >= .5).astype('uint8'))
            if small.size != image.size:
                pixels = pixels.resize(image.size,Image.Resampling.NEAREST)
            yield classes[label], float(score), np.asarray(pixels,dtype=bool)
    return detect


def detector(weights, threshold=.75):
    scored = scored_detector(weights, threshold, max_detections=24)
    def detect(image):
        for label, _, pixels in scored(image):
            yield label, pixels
    return detect


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--job',type=Path,required=True)
    parser.add_argument('--weights',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--max-frames',type=int,default=16)
    parser.add_argument('--score',type=float,default=.75)
    parser.add_argument('--frame-id',action='append',help='Select an exact ledger frame. Repeat for each input view.')
    args = parser.parse_args()
    producer = f'Torchvision Mask R-CNN ResNet50 FPN COCO_V1 SHA256 {WEIGHT_SHA256}, score {args.score:g}'
    generate_manifest(args.job,args.out,producer=producer,detect=detector(args.weights,args.score),max_frames=args.max_frames,frame_ids=args.frame_id)


if __name__ == '__main__':
    main()
