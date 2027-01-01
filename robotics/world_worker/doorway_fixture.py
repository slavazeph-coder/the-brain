"""Rehearse RGB reconstruction on two independently rendered paths through a known opening.

From the checkout: python -m robotics.world_worker.doorway_fixture render NEW_INPUT
then: python -m robotics.world_worker.doorway_fixture run INPUT NEW_RUN --take forward
Repeat run with --take reverse and a different destination. The renderer sends only
encoded RGB to reconstruction. Projected pixels and one calibration span reach the
scorer and scene handoff. Optional SLAMer intrinsics are specified in prepared pixels.
"""
import argparse
from pathlib import Path
import subprocess
import tempfile

import cv2
import numpy as np

from . import reconstruction_comparison as rc

WIDTH, HEIGHT, FOCAL, FRAMES = 640, 432, 370., 32
CENTRE = np.array([(WIDTH-1)/2, (HEIGHT-1)/2])
TAKES = ('forward', 'reverse')
SPANS = (('calibration','Calibration above the opening', 'scale_left','scale_right'),
         ('check_1','Clear opening width','jamb_left','jamb_right'),
         ('check_2','Clear opening height','bottom','soffit'),
         ('check_3','Approach width on this side','floor_left','floor_right'))


def camera(take, index):
    if take not in TAKES or not 0 <= index < FRAMES:
        raise ValueError('Choose a known path and a frame from 0 to 31.')
    t = index / (FRAMES-1)
    side = 1 if take == 'forward' else -1
    phase = .25 if take == 'forward' else 1.6
    z = side * (-4 + (4.45 if take == 'forward' else 4.65)*t)
    x = (1-t)*.65*np.sin(2.4*np.pi*t+phase) + .07*np.sin(t*8+phase)
    y = (1.36 if take == 'forward' else 1.51) + .08*np.sin(5*t+phase)
    eye = np.array([x,y,z])
    look = np.array([-.35*x+side*.07*np.sin(5*t+phase), -.10+.07*np.cos(5*t+phase), side])
    look /= np.linalg.norm(look)
    right = np.cross([0,1,0],look)
    right /= np.linalg.norm(right)
    down = np.cross(right,look)
    return eye, np.stack([right,down,look])


def landmarks(take):
    side = 1 if take == 'forward' else -1
    z = -.08*side
    return {name: np.array(value) for name, value in {
        'scale_left':(-.86,2.30,z), 'scale_right':(.86,2.30,z),
        'jamb_left':(-.56,1.,z), 'jamb_right':(.56,1.,z),
        'bottom':(-.56,0.,z), 'soffit':(-.56,2.10,z),
        'floor_left':(-.8,0.,-.82*side), 'floor_right':(.8,0.,-.82*side)
    }.items()}


def faces():
    # Each face is its fixed world axis and two intervals on the other axes in XYZ order.
    room = [(1,0,(-2.2,2.2),(-6,6)), (1,2.9,(-2.2,2.2),(-6,6)),
            (0,-2.2,(0,2.9),(-6,6)), (0,2.2,(0,2.9),(-6,6)),
            (2,-6,(-2.2,2.2),(0,2.9)), (2,6,(-2.2,2.2),(0,2.9))]
    for z in (-.08,.08):
        room.extend([(2,z,(-2.2,-.56),(0,2.9)), (2,z,(.56,2.2),(0,2.9)),
                     (2,z,(-.56,.56),(2.10,2.9))])
    room.extend([(0,-.56,(0,2.10),(-.08,.08)), (0,.56,(0,2.10),(-.08,.08)),
                 (1,2.10,(-.56,.56),(-.08,.08))])
    return room


def texture(seed, rows, cols):
    rng = np.random.default_rng(seed)
    paper = cv2.resize(rng.integers(70,205,(max(rows//22,2),max(cols//22,2)),dtype=np.uint8),
                       (cols,rows), interpolation=cv2.INTER_CUBIC)
    for _ in range(max(25,rows*cols//45)):
        x, y = int(rng.integers(cols)), int(rng.integers(rows))
        shade = int(rng.choice([35,50,70,170,210,235]))
        cv2.rectangle(paper, (x,y), (x+int(rng.integers(2,16)),y+int(rng.integers(2,12))),shade,-1)
    return paper


def render_inputs(out):
    """Ray-cast actual planar surfaces with stable, seeded, original textures."""
    out = Path(out)
    out.mkdir(parents=True, exist_ok=False)
    cv2.setNumThreads(1)
    planes = []
    for i,(axis,level,u,v) in enumerate(faces()):
        cols, rows = int(np.ceil((u[1]-u[0])*150))+1, int(np.ceil((v[1]-v[0])*150))+1
        planes.append((axis,level,u,v,texture(820+i,rows,cols)))
    y,x = np.indices((HEIGHT,WIDTH), dtype=np.float32)
    local_rays = np.stack(((x-CENTRE[0])/FOCAL,(y-CENTRE[1])/FOCAL,np.ones_like(x)),axis=-1).astype('float32')
    result = {'schema':'brainsnn.synthetic-doorway-input.v1','basis':'authored geometry and camera paths',
              'frameCountPerTake':FRAMES,'physicalReadings':False,'takes':{}}
    for take in TAKES:
        observations = {k:[] for k in landmarks(take)}
        video = out/f'{take}.mp4'
        with tempfile.TemporaryDirectory(dir=out) as tmp:
            tmp = Path(tmp)
            for i in range(FRAMES):
                eye, axes = camera(take,i)
                rays = local_rays @ axes.astype('float32')
                depth = np.full((HEIGHT,WIDTH), np.inf,dtype=np.float32)
                grey = np.zeros((HEIGHT,WIDTH),np.uint8)
                for axis,level,u,v,ink in planes:
                    a,b = [j for j in range(3) if j != axis]
                    with np.errstate(divide='ignore', invalid='ignore'):
                        z = (level-float(eye[axis]))/rays[...,axis]
                        U,V = eye[a]+rays[...,a]*z,eye[b]+rays[...,b]*z
                        mask = (z>.01)&(z<depth)&(U>=u[0])&(U<=u[1])&(V>=v[0])&(V<=v[1])
                    if not mask.any():
                        continue
                    tx = np.clip(np.rint((U[mask]-u[0])*150).astype(int),0,ink.shape[1]-1)
                    ty = np.clip(np.rint((V[mask]-v[0])*150).astype(int),0,ink.shape[0]-1)
                    grey[mask] = ink[ty,tx]
                    depth[mask] = z[mask]
                if not cv2.imwrite(str(tmp/f'{i:03d}.png'),grey):
                    raise OSError('Could not write rendered frame.')
                for name, point in landmarks(take).items():
                    pc = axes @ (point-eye)
                    if pc[2] <= .05:
                        continue
                    xy = CENTRE+FOCAL*pc[:2]/pc[2]
                    if np.all(xy >= 2) and np.all(xy < [WIDTH-2,HEIGHT-2]):
                        xx,yy = np.rint(xy).astype(int)
                        # Points on a jamb edge can straddle two pixels at different depths.
                        nearby = depth[yy-1:yy+2,xx-1:xx+2]
                        if np.min(np.abs(nearby-pc[2])) < .04 and nearby.max() >= pc[2]-.04:
                            observations[name].append({'index':i,'xy':xy.tolist()})
            subprocess.run(['ffmpeg','-nostdin','-v','error','-framerate','4','-i',str(tmp/'%03d.png'),
                            '-c:v','libx264','-threads','2','-crf','16','-pix_fmt','yuv420p',str(video)],check=True)
        result['takes'][take] = {'videoSha256':rc.sha(video),'observations':observations}
    rc.write_json(out/'fixture.json',result)
    return result


def annotations(capture, take, truth):
    video = capture['sources']
    if (len(video)!=1 or truth['videoSha256']!=video[0]['sha256'] or len(capture['frames'])!=FRAMES
            or any(f['width']!=WIDTH or f['height']!=HEIGHT for f in capture['frames'])):
        raise ValueError('Expected the original rendered video and unchanged frame dimensions.')
    frames = {f['sourceFrameIndex']:f['image'] for f in capture['frames']}
    records = []
    for key, obs in truth['observations'].items():
        usable = [o for o in obs if o['index'] in frames]
        if len(usable)<2:
            raise ValueError(f'Insufficient visible projections for {key}.')
        indices = np.linspace(0,len(usable)-1,min(len(usable),12),dtype=int)
        records.append({'id':key,'observations':[{'image':frames[usable[i]['index']],'xy':usable[i]['xy']} for i in indices]})
    pts = landmarks(take)
    spans = [{'id':k,'label':label,'role':'calibration' if k=='calibration' else 'held-out','landmarks':[a,b],
              'distanceMeters':float(np.linalg.norm(pts[a]-pts[b])),'uncertaintyMeters':0.,'method':'synthetic',
              'instrument':'Authored fixture coordinates in metres','measuredOn':'2026-11-27'}
             for k,label,a,b in SPANS]
    return {'schema':'brainsnn.comparison-annotations.v1','referenceBasis':'synthetic-fixture',
            'captureSha256':capture['captureSha256'],'spans':spans,'landmarks':records,'floorLandmarks':[]}


def checked_replay(source, out, take):
    """Exercise the same checked runner as a real capture, using authored references."""
    from . import slamer_checked
    out.mkdir(parents=True, exist_ok=False)
    case = out / 'case'
    capture = rc.prepare(video=source / f'{take}.mp4', frames=FRAMES, out=case)
    truth = rc.read_json(source / 'fixture.json')
    marks = annotations(capture, take, truth['takes'][take])
    marks['floorLandmarks'] = ['bottom', 'floor_left', 'floor_right']
    rc.write_json(out / 'marks.json', marks)
    return slamer_checked.run_checked(
        case, out / 'checked', annotations=out / 'marks.json', compile_scene=True,
        intrinsics=[FOCAL, FOCAL, *CENTRE.tolist()], direction=1 if take == 'forward' else -1,
        robot={'id': 'cart', 'radiusM': .25, 'heightM': 1., 'marginM': .05})


def run(source, out, take, *, engine='colmap', slamer_intrinsics=None, slamer_estimate_focal=False):
    import ifcopenshell
    from . import camera_scene, route_memory
    if engine not in ('colmap', 'slamer-v2') or (slamer_intrinsics is not None or slamer_estimate_focal) and engine != 'slamer-v2':
        raise ValueError('Choose COLMAP or SLAMer, with optional prepared pinhole intrinsics for SLAMer.')
    out.mkdir(parents=True,exist_ok=False)
    case, arm = out/'case',out/'run'
    capture = rc.prepare(video=source/f'{take}.mp4',frames=FRAMES,out=case)
    truth = rc.read_json(source/'fixture.json')
    marks = annotations(capture,take,truth['takes'][take])
    rc.write_json(out/'marks.json',marks)
    rc.execute(case=case, out=arm, engines=[engine], annotations=out/'marks.json',
               slamer_intrinsics=slamer_intrinsics, slamer_estimate_focal=slamer_estimate_focal)
    score = rc.score_run(case=case,run=arm,annotations=out/'marks.json',write_outputs=True)
    camera_result = score['runs'][0]
    result = {'schema':'brainsnn.synthetic-doorway-run.v1','take':take,'referenceBasis':'synthetic-fixture',
              'sourceVideoSha256':capture['sources'][0]['sha256'],'physicalRobotValidated':False,
              'surveyAccuracyValidated':False,'camera':camera_result,'bundle':None,'route':None}
    if camera_result['status']=='completed':
        build = out/'build'
        try:
            result['bundle'] = camera_scene.build(case, arm, engine, build)
            model = ifcopenshell.open(str(build/'scene/scene.ifc'))
            result['ifcCounts'] = {t:len(model.by_type(t)) for t in ('IfcWall','IfcOpeningElement','IfcSlab')}
            scene, nav = build/'scene/scene.json',build/'nav2'
            result['mapCounts'] = rc.read_json(nav/'nav2-map.json')['counts']
            if engine == 'slamer-v2':
                from .doorway_assembly import automatic_review
                result['openingReview'] = automatic_review(case, arm, build, out/'opening-review')
            robot = {'id':'fixture-cart','radiusM':.25,'heightM':1.,'marginM':.05}
            goal = {'id':'cross','openingKey':'entry','direction':1 if take=='forward' else -1,'approachM':.50}
            try:
                start = route_memory.goal_approach_cell(scene,nav,goal,robot)
                spec = {'schema':route_memory.SPEC,'sceneSha256':rc.sha(scene),'robot':robot,'goals':[goal],
                        'episodes':[{'id':'crossing','startCell':start,'goals':['cross']}]}
                route_memory.freeze(scene,nav,spec,out/'memory')
                result['route'] = route_memory.evaluate(nav,out/'memory/memory.json')['episodes'][0]['plan']
            except ValueError as exc:
                result['route'] = {'status':'unavailable','reason':str(exc)}
        except (RuntimeError, ValueError, OSError, subprocess.SubprocessError) as exc:
            result['compileFailure'] = str(exc)
    rc.write_json(out/'fixture-result.json',result)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='cmd',required=True)
    render = commands.add_parser('render')
    render.add_argument('out',type=Path)
    checked = commands.add_parser('checked', help='Run the reserved-view SLAMer audit and scene checks')
    checked.add_argument('source', type=Path)
    checked.add_argument('out', type=Path)
    checked.add_argument('--take', required=True, choices=TAKES)
    start = commands.add_parser('run')
    start.add_argument('source',type=Path)
    start.add_argument('out',type=Path)
    start.add_argument('--take',required=True,choices=TAKES)
    start.add_argument('--engine', choices=('colmap', 'slamer-v2'), default='colmap')
    focal = start.add_mutually_exclusive_group()
    focal.add_argument('--slamer-intrinsics', type=float, nargs=4, metavar=('FX', 'FY', 'CX', 'CY'))
    focal.add_argument('--slamer-estimate-focal', action='store_true')
    args = parser.parse_args()
    if args.cmd=='render':
        render_inputs(args.out)
    elif args.cmd == 'checked':
        report = checked_replay(args.source, args.out, args.take)
        print(report['status'], args.out / 'checked/checked.json')
        if 'exportError' in report:
            parser.exit(2, report['exportError'] + '\n')
        if report['route']['status'] == 'held':
            parser.exit(1, 'Route held. Inspect checked.json for the map and doorway evidence.\n')
    else:
        run(args.source, args.out, args.take, engine=args.engine, slamer_intrinsics=args.slamer_intrinsics,
            slamer_estimate_focal=args.slamer_estimate_focal)


if __name__=='__main__':
    main()
