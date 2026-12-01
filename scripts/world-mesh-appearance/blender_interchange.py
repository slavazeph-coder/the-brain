"""Run only inside an isolated, operator-provisioned Blender."""
import json
from pathlib import Path
import sys
import shutil
import tempfile

import bpy
from mathutils import Vector

source, output, *formats = sys.argv[sys.argv.index('--')+1:]
output = Path(output)


def clear():
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)


def metrics():
    count, corners = 0, []
    for obj in bpy.context.scene.objects:
        if obj.type != 'MESH':
            continue
        obj.data.calc_loop_triangles()
        count += len(obj.data.loop_triangles)
        corners.extend(obj.matrix_world @ Vector(v) for v in obj.bound_box)
    if not count:
        raise RuntimeError('No mesh in imported scene.')
    return count, [min(v[i] for v in corners) for i in range(3)], [max(v[i] for v in corners) for i in range(3)]


def import_source():
    clear()
    bpy.ops.import_scene.gltf(filepath=source)
    bpy.ops.file.pack_all()


checks = {}
for kind in formats:
    import_source()
    before = metrics()
    target = str(output/f'scene.{kind}')
    if kind == 'fbx':
        bpy.ops.export_scene.fbx(filepath=target,object_types={'MESH'},axis_forward='-Z',axis_up='Y',
                                 path_mode='COPY',embed_textures=True,bake_anim=False)
        clear()
        with tempfile.TemporaryDirectory() as verify:
            isolated = str(Path(verify)/'scene.fbx')
            shutil.copyfile(target,isolated)
            bpy.ops.import_scene.fbx(filepath=isolated)
            after = metrics()
    elif kind == 'usdz':
        props = {p.identifier for p in bpy.ops.wm.usd_export.get_rna_type().properties}
        options = {'filepath':target}
        for name,value in [('export_materials',True),('export_textures',True),('relative_paths',True),
                           ('generate_preview_surface',True),('export_animation',False)]:
            if name in props:
                options[name] = value
        bpy.ops.wm.usd_export(**options)
        clear()
        with tempfile.TemporaryDirectory() as verify:
            isolated = str(Path(verify)/'scene.usdz')
            shutil.copyfile(target,isolated)
            bpy.ops.wm.usd_import(filepath=isolated)
            after = metrics()
    else:
        raise ValueError('Unsupported Blender export.')
    tolerance = max(1e-4,max(abs(v) for side in before[1:] for v in side)*1e-5)
    error = max(abs(a-b) for left,right in zip(before[1:],after[1:]) for a,b in zip(left,right))
    if before[0] != after[0] or error > tolerance:
        raise RuntimeError(f'{kind} re-import changes triangle count or scene bounds: {before} -> {after}')
    checks[kind] = {'triangles':after[0],'boundsErrorM':error,'blenderVersion':bpy.app.version_string,
                    'geometryReimported':True,'textureAppearanceIndependentlyVerified':False}
(output/'blender-verification.json').write_text(json.dumps(checks,indent=2)+'\n')
