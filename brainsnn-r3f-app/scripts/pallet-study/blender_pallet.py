"""Render one bounded synthetic pallet move in a fresh headless Blender process."""
import argparse
import json
import math
from pathlib import Path
import random
import sys


def require(test):
    if not test:
        raise ValueError("Expected one complete Grace synthetic pallet manifest")


def number(n, high):
    return type(n) in (float, int) and 0 <= n <= high and math.isfinite(n)


def read_move(path):
    with path.open('rb') as stream:
        raw = stream.read(65537)
    require(len(raw) <= 65536)
    data = json.loads(raw)
    require(type(data) is dict and set(data) == {
        'schema', 'source', 'simulationOnly', 'seed', 'index', 'id', 'size', 'truck', 'move',
        'distanceM', 'loadKg', 'shiftStartSec', 'durationSec', 'actions', 'knots'})
    require(data['schema'] == 'brainsnn.pallet.synthetic.v1' and data['simulationOnly'] is True
            and data['source'] == 'simulation' and data['id'] in ('agilox','seegrid','visionnav'))
    for name, lo, hi in [('seed',0,4294967295), ('index',0,4294967295), ('size',1,4),
                         ('truck',0,3), ('move',1,2000)]:
        require(type(data[name]) is int and lo <= data[name] <= hi)
    require(data['truck'] < data['size'])
    require(number(data['distanceM'],1000) and data['distanceM'] >= 1)
    require(number(data['loadKg'],10000) and data['loadKg'] >= 1)
    duration = data['durationSec']
    require(number(duration,86400.001) and duration > 0 and number(data['shiftStartSec'],86400))
    require(data['shiftStartSec'] + duration <= 86400.001)
    acts, knots = data['actions'], data['knots']
    require(type(acts) is list and 4 <= len(acts) <= 32)
    require(type(knots) is list and 5 <= len(knots) <= 64)
    last, phases = 0, []
    for a in acts:
        require(type(a) is dict and set(a) in ({'label','startSec','endSec','finished'},
                                               {'label','startSec','endSec','finished','cause'}))
        require(a['label'] in ('pickup','loaded','drop','return','wait') and type(a['finished']) is bool)
        require(a.get('cause') in (None,'site-stop','blocked-aisle','pickup-retry','drop-recovery'))
        require(number(a['startSec'],duration) and number(a['endSec'],duration))
        require(abs(a['startSec']-last) < 1e-7 and a['startSec'] < a['endSec'])
        if a['label'] != 'wait' and phases[-1:] != [a['label']]:
            phases.append(a['label'])
        last = a['endSec']
    require(last == duration and phases == ['pickup','loaded','drop','return'])
    require(acts[-1]['label'] == 'return' and acts[-1]['finished'])
    last = -1
    for k in knots:
        require(type(k) is list and len(k)==3 and number(k[0],duration) and k[0]>last)
        require(number(k[1],1.000001) and number(k[2],1.000001))
        last = k[0]
    require(knots[0] == [0,0,0] and knots[-1] == [duration,0,0])
    return data


def sample_times(actions, count):
    # Every action gets at least one sample. Compress prolonged waits and log
    # each frame's exact simulation time so labels remain aligned after retiming.
    if count < len(actions):
        raise ValueError("Increase --frames to include every labeled action")
    weights = [min(45, a['endSec'] - a['startSec']) for a in actions]
    extra = [w / sum(weights) * (count-len(actions)) for w in weights]
    counts = [1 + int(v) for v in extra]
    order = sorted(range(len(actions)), key=lambda i: extra[i] % 1, reverse=True)
    for i in order[:count-sum(counts)]:
        counts[i] += 1
    for i, (a, n) in enumerate(zip(actions, counts)):
        for j in range(n):
            yield i, a['startSec'] + (a['endSec']-a['startSec'])*(j+.5)/n


def interpolate(knots, t):
    for a, b in zip(knots,knots[1:]):
        if a[0] <= t <= b[0]:
            f = (t-a[0])/(b[0]-a[0])
            return [a[i] + f*(b[i]-a[i]) for i in (1,2)]
    raise ValueError("Missing motion segment")


def build(data, output, count, fps, preview):
    import bpy
    from bpy_extras.object_utils import world_to_camera_view
    from mathutils import Vector

    if not bpy.app.background:
        raise RuntimeError("Run this renderer in a separate background Blender process")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    rng = random.Random((data['seed'] << 32) + data['index'])
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 4 if preview else 12
    # Direct light plus a small ambient term avoids relying on a GPU denoiser.
    scene.cycles.max_bounces = 0
    scene.cycles.use_denoising = False
    scene.render.use_persistent_data = True
    scene.render.resolution_x, scene.render.resolution_y = (384,216) if preview else (768,432)
    scene.render.resolution_percentage = 100
    scene.render.fps = fps
    scene.frame_start, scene.frame_end = 1, count
    scene.render.image_settings.file_format = 'FFMPEG'
    scene.render.ffmpeg.format = 'MPEG4'
    scene.render.ffmpeg.codec = 'H264'
    scene.render.ffmpeg.constant_rate_factor = 'HIGH'
    scene.render.filepath = str(output / 'move.mp4')
    scene.render.use_file_extension = False
    scene.render.use_overwrite = False
    scene.world = bpy.data.worlds.new('Ambient')
    scene.world.color = (.025,.03,.04)
    scene.view_settings.view_transform = 'AgX'
    scene.view_settings.look = 'AgX - Medium High Contrast'

    def put(kind, name, loc, parent=None):
        obj = bpy.data.objects.new(name, kind)
        scene.collection.objects.link(obj)
        obj.parent = parent
        obj.location = loc
        return obj

    def paint(name, color):
        mat = bpy.data.materials.new(name)
        mat.diffuse_color = (*color,1)
        mat.use_nodes = True
        mat.cycles.emission_sampling = "NONE"
        shader = mat.node_tree.nodes.get('Principled BSDF')
        shader.inputs['Base Color'].default_value = (*color,1)
        shader.inputs['Emission Color'].default_value = (*color,1)
        shader.inputs['Emission Strength'].default_value = .32
        shader.inputs['Roughness'].default_value = .72
        return mat

    mesh = bpy.data.meshes.new('Panel')
    mesh.from_pydata([(a*.5,b*.5,c*.5) for a in (-1,1) for b in (-1,1) for c in (-1,1)], [],
                     [(0,1,3,2),(4,6,7,5),(0,4,5,1),(2,3,7,6),(0,2,6,4),(1,5,7,3)])
    mesh.update()
    panels = {}

    def box(x,y,z,w,d,h,mat,parent=None,rounding=0):
        if mat.name not in panels:
            panel = mesh.copy()
            panel.materials.append(mat)
            panels[mat.name] = panel
        obj = put(panels[mat.name],mat.name,(x,y,z),parent)
        obj.scale = (w,d,h)
        if rounding:
            bev = obj.modifiers.new('Soft edge','BEVEL')
            bev.width = rounding
            bev.segments = 3
        return obj

    ink = paint('Graphite',(.025,.045,.06))
    frame = paint('Steel',(.075,.12,.16))
    rim = paint('Foil',(.55,.61,.66))
    white = paint('Label',(.94,.92,.78))
    gold = paint('Lane',(.98,.52,.025))
    beam = paint('Crossbeam',(.8,.14,.02))
    blue = paint('Upright',(.02,.13,.28))
    teal = paint('Dock',(.005,.36,.31))
    wood = paint('Pallet',(.59,.335,.145))
    tape = paint('Tape',(.89,.66,.39))
    boxes = [paint('Carton'+str(i),clr) for i,clr in enumerate(
        [(.62,.36,.17),(.53,.26,.11),(.7,.45,.24),(.76,.51,.25)])]
    truck_color = paint('Forklift',{'agilox':(.93,.53,.02),'seegrid':(.93,.145,.01),
                                    'visionnav':(.015,.255,.68)}[data['id']])

    # Paired rack beams, mixed cartons, receiving bays and floor edge markings.
    box(0,0,-.09,40,34,.18,paint('Concrete',(.35,.42,.45)))
    box(0,6,4,34,.3,9,paint('Wall',(.68,.74,.77)))
    for i in range(-6,7):
        x = 2.3*i
        for y in [3.48,4.83]:
            box(x,y,2.7,.11,.105,5.4,blue)
        for z in [.25,1.94,3.63,5.32]:
            box(x+1.15,4.14,z,2.3,1.34,.10,frame)
            box(x+1.15,3.42,z,2.29,.06,.145,beam)
            box(x+1.15,3.38,z,.45,.018,.09,white)
            if z > 5 or rng.random() < .16:
                continue
            for offset in [.61,1.69]:
                h = rng.uniform(.65,1.34)
                box(x+offset,4.1,z+.05+h/2,.98,1.07,h,rng.choice(boxes))
                box(x+offset,4.1,z+.05+h/2,.09,1.08,h+.009,tape)
                box(x+offset-.22,3.55,z+.33,.18,.02,.16,white)
    for y in [1.45,-1.45]:
        box(0,y,.003,30,.09,.006,gold)
        box(0,y+.115,.003,30,.03,.006,white)
    for x in range(-12,13,2):
        box(x,-2.95,.004,1.05,.055,.006,white)
    for x,label in [(-4.2,'A'),(5.8,'B')]:
        box(x,-2.0,.008,1.65,.78,.012,teal)
        font = bpy.data.curves.new(label,'FONT')
        font.body, font.size, font.align_x, font.align_y = label,.72,'CENTER','CENTER'
        font.materials.append(white)
        put(font,label,(x,-2.0,.017))
        for k in [-1,1]:
            box(x+k*.8,0,.007,.07,1.45,.009,white)
            box(x,k*.72,.007,1.65,.07,.009,white)
        for k in range(8):
            stripe = box(x-1.38+k*.39,2.24,.01,.21,.97,.012,gold)
            stripe.rotation_euler.z = -.48

    # A generic electric lift truck. Mast and forks move independently of the
    # chassis. The load is a separate rigid assembly that stays at the drop.
    body = put(None,'Truck',(0,0,0))
    carriage = put(None,'Carriage',(0,0,0),body)
    load = put(None,'Load',(0,0,0))
    box(-.06,0,.49,2.04,1.09,.45,ink,body,.16)
    box(-.45,0,.91,1.28,1.08,.79,truck_color,body,.14)
    box(-.65,0,1.36,.69,.93,.14,frame,body,.08)
    box(-.18,0,1.53,.17,.73,.58,ink,body,.12)
    box(.04,0,1.26,.47,.72,.16,ink,body,.12)
    box(.5,0,1.25,.24,.8,.34,frame,body,.1)
    box(-.06,0,2.25,1.62,1.15,.13,truck_color,body,.08)
    box(-.53,0,2.4,.19,.2,.19,gold,body,.15)
    for side in [-1,1]:
        for x in [-.76,.63]:
            box(x,.48*side,1.49,.075,.075,1.47,frame,body)
        box(-.51,.545*side,.98,.42,.012,.165,white,body)
        box(.96,.4*side,1.38,.12,.13,2.66,ink,body)
        box(1.037,.4*side,1.35,.036,.065,2.48,rim,body)
        box(1.64,.32*side,.098,1.14,.13,.05,frame,carriage)
        box(1.072,.32*side,.43,.065,.13,.71,frame,carriage)
        for x in [-.69,.64]:
            for radius,depth,y,mat in [(.336,.206,.49,ink),(.208,.218,.5,rim),(.115,.225,.51,frame)]:
                bpy.ops.mesh.primitive_cylinder_add(vertices=28, radius=radius, depth=depth)
                wheel = bpy.context.object
                wheel.parent, wheel.location = body,(x,y*side,.336)
                wheel.rotation_euler.x = math.pi/2
                wheel.data.materials.append(mat)
    for z in [.63,2.58]:
        box(.965,0,z,.1,.91,.1,frame,body)
    for y in [-.51,0,.51]:
        box(0,y,.073,1.13,.105,.139,wood,load)
    for i in range(6):
        box(-.494+i*.198,0,.159,.163,1.16,.06,wood,load)
    for x in [-.267,.267]:
        for y in [-.265,.265]:
            for z in [.412,.872]:
                box(x,y,z,.518,.514,.445,rng.choice(boxes),load,.018)
                box(x,y,z,.061,.52,.451,tape,load)
                box(x+.12,y-.262,z-.019,.121,.009,.108,white,load)
    for x in [-.36,.36]:
        box(x,0,.625,.026,1.068,.966,teal,load)

    camera = put(bpy.data.cameras.new('Observer'),'Observer',
                 (rng.uniform(-3.9,3.9),-18,rng.uniform(7.5,11)))
    camera.rotation_euler = (Vector((0,.56,1.71))-camera.location).to_track_quat('-Z','Y').to_euler()
    camera.data.type, camera.data.ortho_scale = 'ORTHO',rng.uniform(16.7,19.1)
    scene.camera = camera
    light = put(bpy.data.lights.new('Skylight','SUN'),'Skylight',(0,0,8))
    light.rotation_euler = (rng.uniform(.32,.72),rng.uniform(-.6,.6),-.15)
    light.data.energy = rng.uniform(2.0,3.1)
    light.data.angle = .19
    bpy.context.view_layer.update()

    def box2d(x,z,w,d,h):
        points = [world_to_camera_view(scene,camera,Vector((x+a*w,b*d,z+c*h)))
                  for a in (-.5,.5) for b in (-.5,.5) for c in (-.5,.5)]
        xs, ys = [v.x for v in points],[1-v.y for v in points]
        left,top = max(0,min(xs)), max(0,min(ys))
        return [round(v,6) for v in (left,top,min(1,max(xs))-left,min(1,max(ys))-top)]

    release = max(a['endSec'] for a in data['actions'] if a['label']=='drop')
    labels = []
    for frame,(i,t) in enumerate(sample_times(data['actions'],count),1):
        p, lift = interpolate(data['knots'],t)
        truck_x = -5.84 + p*10
        load_x = 5.8 if t>=release else truck_x+1.64
        height = lift*.6
        body.location.x = truck_x
        carriage.location.z = height
        load.location = (load_x,0,height)
        for obj in (body,carriage,load):
            obj.keyframe_insert(data_path='location',frame=frame)
        labels.append({'frame':frame-1,'timeSec':(frame-1)/fps,'sourceSec':t,'action':i,
                       'label':data['actions'][i]['label'],
                       'truckBox':box2d(truck_x+.555,1.355,3.31,1.25,2.71),
                       'palletBox':box2d(load_x,height+.555,1.15,1.16,1.11)})
    bpy.ops.render.render(animation=True)
    if not (output/'move.mp4').is_file():
        raise RuntimeError('Blender did not write the expected H.264 file')
    # An ISO BMFF free-space box marks our time-compressed videos. The web
    # review checks this marker before enabling approval, even after a rename.
    payload = b'brainsnn.pallet.synthetic.v1'
    with (output/'move.mp4').open('ab') as file:
        file.write((8+len(payload)).to_bytes(4,'big') + b'free' + payload)
    with (output/'labels.json').open('x') as file:
        json.dump({'manifest':data,'fps':fps,'frames':labels},file,indent=2,allow_nan=False)


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('manifest',type=Path)
    parser.add_argument('--out',required=True,type=Path)
    parser.add_argument('--preview',action='store_true')
    parser.add_argument('--frames',type=int)
    parser.add_argument('--fps',type=int,default=12)
    args = parser.parse_args(argv)
    count = args.frames if args.frames is not None else (48 if args.preview else 144)
    if not 4<=count<=720 or not 1<=args.fps<=30:
        parser.error("Use 4–720 frames and 1–30 fps")
    data = read_move(args.manifest)
    if count<len(data['actions']):
        parser.error("Use at least one frame per action")
    output = args.out.absolute()
    output.mkdir(exist_ok=False)
    build(data, output, count, args.fps, args.preview)


if __name__ == '__main__':
    main(sys.argv[sys.argv.index('--')+1:])
