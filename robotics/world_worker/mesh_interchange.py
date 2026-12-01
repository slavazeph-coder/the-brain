"""Convert the exact, self-contained visual GLB to portable textured formats.

OBJ is a native CPU export; FBX/USDZ require a local Blender with the corresponding
export and import operators. These are visual interchange files, never colliders.
"""
from __future__ import annotations

import argparse
import hashlib
from io import BytesIO
import json
from pathlib import Path, PurePosixPath
import struct
import subprocess
import tempfile
import zipfile

import numpy as np
import trimesh

from .mesh_views import load_mesh, _bytes
from robotics.scene_compiler.nav2_export import _publish_directory

FORMATS = ('obj', 'fbx', 'usdz')
BLENDER_SCRIPT = Path(__file__).resolve().parents[2] / 'scripts/world-mesh-appearance/blender_interchange.py'


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def glb_document(raw):
    if len(raw) < 20:
        raise ValueError('Truncated GLB.')
    magic, version, length, size, kind = struct.unpack_from('<4sIIII', raw)
    if (magic, version, length, kind) != (b'glTF', 2, len(raw), 0x4e4f534a) or 20+size > len(raw):
        raise ValueError('Expected a self-contained GLB 2.0 document.')
    doc = json.loads(raw[20:20+size])
    if any('uri' in row for key in ('buffers','images') for row in doc.get(key, [])):
        raise ValueError('External or URI-based assets are not accepted for interchange.')
    return doc


def canonical(triangles):
    """Sort vertex triplets and faces for comparison independent of mesh grouping."""
    values = np.asarray(triangles, dtype=float)
    order = np.lexsort((values[:,:,2], values[:,:,1], values[:,:,0]), axis=1)
    rows = np.take_along_axis(values, order[:,:,None], axis=1).reshape(-1,9)
    return rows[np.lexsort(tuple(rows[:,i] for i in reversed(range(9))))]


def export_obj(raw, expected, stage):
    scene = trimesh.load_scene(BytesIO(raw), file_type='glb', process=False)
    meshes = list(scene.dump())
    if not meshes or any(not isinstance(m,trimesh.Trimesh) for m in meshes):
        raise ValueError('Only static triangle mesh scenes are supported.')
    actual = np.concatenate([m.triangles for m in meshes])
    if actual.shape != expected.shape or not np.allclose(canonical(actual),canonical(expected),rtol=1e-6,atol=1e-6):
        raise ValueError('Interchange mesh differs from the independently decoded GLB.')
    offset, textured = 0, 0
    with (stage/'scene.obj').open('w',encoding='ascii') as obj, (stage/'scene.mtl').open('w',encoding='ascii') as mtl:
        obj.write('# BrainSNN visual mesh, source GLB coordinate frame, metres as declared by source\nmtllib scene.mtl\n')
        for i, mesh in enumerate(meshes):
            vertices = np.asarray(mesh.vertices,float)
            normals = np.asarray(mesh.vertex_normals,float)
            uv = getattr(mesh.visual,'uv',None)
            material = getattr(mesh.visual,'material',None)
            image = getattr(material,'baseColorTexture',None)
            if image is None:
                image = getattr(material,'image',None)
            if uv is None:
                if image is not None:
                    raise ValueError('Textured GLB primitive has no UVs.')
                uv = np.zeros((len(vertices),2))
            uv = np.asarray(uv,float)
            if (uv.shape != (len(vertices),2) or normals.shape != vertices.shape
                    or not all(np.isfinite(x).all() for x in (vertices,normals,uv))):
                raise ValueError('Invalid vertex, normal or UV data.')
            name = f'part-{i:04d}'
            obj.write(f'o {name}\nusemtl {name}\n')
            factor = getattr(material,'baseColorFactor',None)
            rgb = np.ones(3) if factor is None else np.asarray(factor,float)[:3]
            if factor is None and image is None:
                rgb = np.full(3,.35)
            if rgb.max() > 1:
                rgb = rgb/255
            if not np.isfinite(rgb).all() or np.any(rgb < 0) or np.any(rgb > 1):
                raise ValueError('Invalid material colour.')
            mtl.write(f'newmtl {name}\nKd {rgb[0]:.8g} {rgb[1]:.8g} {rgb[2]:.8g}\nKa 0 0 0\nKs 0 0 0\nd 1\nillum 1\n')
            if image is not None:
                if image.width*image.height > 24_000_000:
                    raise ValueError('Embedded texture exceeds image budget.')
                filename = f'{name}.png'
                image.convert('RGB').save(stage/filename,format='PNG')
                mtl.write(f'map_Kd {filename}\n')
                textured += len(mesh.faces)
            for v in vertices:
                obj.write('v %.9g %.9g %.9g\n'%tuple(v))
            for t in uv:
                obj.write('vt %.9g %.9g\n'%tuple(t))
            for n in normals:
                obj.write('vn %.9g %.9g %.9g\n'%tuple(n))
            for a,b,c in np.asarray(mesh.faces)+offset+1:
                obj.write(f'f {a}/{a}/{a} {b}/{b}/{b} {c}/{c}/{c}\n')
            offset += len(vertices)
    return {'triangles':len(actual),'texturedTriangles':textured,'geometryComparedToGlb':True}


def validate_usdz(path, has_textures):
    with zipfile.ZipFile(path) as archive:
        rows = archive.infolist()
        if not rows or PurePosixPath(rows[0].filename).suffix.lower() not in ('.usd','.usda','.usdc'):
            raise ValueError('USDZ must begin with a USD scene.')
        if any(row.compress_type != zipfile.ZIP_STORED or row.flag_bits & 1 or
               PurePosixPath(row.filename).is_absolute() or '..' in PurePosixPath(row.filename).parts
               or '\\' in row.filename for row in rows):
            raise ValueError('USDZ contains compressed, encrypted or invalid member paths.')
        if has_textures and not any(PurePosixPath(row.filename).suffix.lower() in ('.png','.jpg','.jpeg','.webp','.exr')
                                    for row in rows):
            raise ValueError('Textured USDZ has no packaged image asset.')
        if archive.testzip() is not None:
            raise ValueError('Corrupt USDZ package.')


def convert(mesh, output, formats=('obj',), blender='blender'):
    formats = tuple(dict.fromkeys(formats))
    if not formats or any(f not in FORMATS for f in formats):
        raise ValueError('Select OBJ, FBX or USDZ.')
    output = Path(output).absolute()
    if output.exists() or output.is_symlink():
        raise FileExistsError('Choose a fresh output directory.')
    raw = _bytes(Path(mesh),50*1024**2)
    doc = glb_document(raw)
    has_textures = bool(doc.get('textures'))
    output.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as temporary:
        work = Path(temporary)
        snapshot = work/'source.glb'
        snapshot.write_bytes(raw)
        triangles, source = load_mesh(snapshot)
        stage = work/'bundle'
        stage.mkdir()
        checks = {}
        if 'obj' in formats:
            checks['obj'] = export_obj(raw,triangles,stage)
        optional = [f for f in formats if f != 'obj']
        if optional:
            log = work/'blender.log'
            cmd = [blender,'--background','--factory-startup','--disable-autoexec','-t','2',
                   '--python-exit-code','1','--python',str(BLENDER_SCRIPT),'--',
                   str(snapshot),str(stage),*optional]
            try:
                with log.open('wb') as stream:
                    subprocess.run(cmd,check=True,stdout=stream,stderr=subprocess.STDOUT,timeout=600)
            except subprocess.CalledProcessError as error:
                raise ValueError('Blender conversion or re-import failed: '+log.read_text(errors='replace')[-1500:]) from error
            verification = json.loads((stage/'blender-verification.json').read_text())
            for kind in optional:
                target = stage/f'scene.{kind}'
                if not target.is_file() or not 0 < target.stat().st_size <= 512*1024**2:
                    raise ValueError(f'Missing or oversized {kind} output.')
                if kind == 'fbx':
                    with target.open('rb') as stream:
                        if not stream.read(23).startswith(b'Kaydara FBX Binary'):
                            raise ValueError('Expected a binary FBX export.')
                else:
                    validate_usdz(target,has_textures)
                if verification[kind]['triangles'] != len(triangles):
                    raise ValueError('Blender re-import triangle count differs from GLB.')
                checks[kind] = verification[kind]
        artifacts = []
        for p in sorted(stage.iterdir()):
            if p.is_symlink() or not p.is_file():
                raise ValueError('Unexpected external asset in portable output.')
            if p.stat().st_size > 512*1024**2:
                raise ValueError('Interchange artifact exceeds byte budget.')
            artifacts.append({'name':p.name,'bytes':p.stat().st_size,'sha256':sha(p.read_bytes())})
        report = {'schema':'brainsnn.mesh-interchange.v1','sourceGlbSha256':source['sha256'],
                  'sourceName':Path(mesh).name,'triangles':len(triangles),'formats':checks,
                  'artifacts':artifacts,'visualOnly':True,'metricVerified':False,'collisionValidated':False}
        (stage/'manifest.json').write_text(json.dumps(report,indent=2,allow_nan=False)+'\n')
        _publish_directory(stage,output)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--mesh',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--formats',nargs='+',choices=FORMATS,default=['obj'])
    parser.add_argument('--blender',default='blender')
    args = parser.parse_args()
    try:
        print(json.dumps(convert(args.mesh,args.out,args.formats,args.blender),indent=2))
    except (ValueError,OSError,RuntimeError,subprocess.TimeoutExpired) as error:
        parser.exit(2,str(error)+'\n')


if __name__ == '__main__':
    main()
