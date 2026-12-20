/**
 * Blender receives only solved geometry, materials, cameras and provenance.
 * No footage, frame pixels, file paths or executable user strings are embedded.
 */
import { spatialEngineCanonical, spatialEngineHash } from './spatial-engine.mjs';
import { validateSiteCameraPose } from './site-capture.mjs';

const check = (ok, message) => { if (!ok) throw Error(message); };
const finite = n => Number.isFinite(n) && Math.abs(n) <= 100000;
const positive = n => finite(n) && n > 0;
const label = x => typeof x === 'string' && x.length > 0 && x.length <= 512 && !x.includes('\0');
const heightBasis = x => ['assumed','entered','estimated'].includes(x);
const color = x => typeof x === 'string' && /^#[0-9a-f]{6}$/i.test(x);
const list = (v, min, max) => Array.isArray(v) && v.length >= min && v.length <= max;

// Select fields explicitly. A camera solve can also contain correspondences,
// confidence maps or review evidence that do not belong in a Blender file.
function payload(input) {
  const {reportSha256, ...body} = JSON.parse(spatialEngineCanonical(input));
  const {schema, sourceSha256, room, cameras, dimensions} = body;
  check(schema === 'brainsnn.phone-room.report.v1' && room && /^[0-9a-f]{64}$/.test(sourceSha256)
    && spatialEngineHash(body) === reportSha256, 'Use an intact phone room report.');
  const {name, outline, heightM, thicknessM, openings, objects, colors} = room;
  check(label(name) && positive(heightM) && positive(thicknessM) && color(colors?.wall) && color(colors?.floor)
    && list(outline,3,32) && outline.every(p=>finite(p?.x) && finite(p?.z))
    && list(openings,0,24) && list(objects,0,32) && list(dimensions,0,2048), 'Invalid room geometry or metadata.');
  const lengths = outline.map(({x,z},i) => {
    const next = outline[(i+1)%outline.length];
    return Math.hypot(next.x-x,next.z-z);
  });
  const area2 = outline.reduce((sum,p,i) => {
    const q = outline[(i+1)%outline.length];
    return sum + p.x*q.z - p.z*q.x;
  },0);
  check(Math.abs(area2)>1e-7 && lengths.every(v=>v>1e-5), 'A floor with positive area and distinct corners is required.');
  const boxes = objects.map(({id,name,x,z,w,d,h,color:hex,basis})=>{
    check(label(id) && label(name) && finite(x) && finite(z) && positive(w) && positive(d) && positive(h)
      && color(hex) && heightBasis(basis), 'Invalid room object.');
    return {id,name,x,z,w,d,h,color:hex,basis};
  });
  const cuts = openings.map(({id,wall,offsetM,widthM,heightM:h,sillM,kind,basis},index)=>{
    check(label(id) && heightBasis(basis) && ['door','window'].includes(kind) && Number.isInteger(wall)
      && finite(offsetM) && offsetM>=0 && positive(widthM) && offsetM+widthM<=lengths[wall]+1e-6
      && positive(h) && finite(sillM) && sillM>=0 && sillM+h<=heightM+1e-6, 'Invalid opening bounds.');
    for (const other of openings.slice(0,index)) {
      if (wall!==other.wall) continue;
      check(offsetM+widthM<=other.offsetM+1e-6 || other.offsetM+other.widthM<=offsetM+1e-6
        || sillM+h<=other.sillM+1e-6 || other.sillM+other.heightM<=sillM+1e-6, 'Overlapping wall openings.');
    }
    return {id,wall,offsetM,widthM,heightM:h,sillM,kind,basis};
  });
  check(list(cameras,1,64), 'Supply at least one solved camera.');
  const poses = cameras.map(({timeMs,width,height,focalPx,cameraToWorld:m,rmsePx,exposureStops=0,exposureBasis,focalSource,control},i)=>{
    check(Number.isSafeInteger(timeMs) && timeMs >= 0 && (!i || timeMs>cameras[i-1].timeMs)
      && timeMs-cameras[0].timeMs<=24*3600*1000
      && [width,height].every(x=>Number.isInteger(x) && x>=32 && x<=16384)
      && width===cameras[0].width && height===cameras[0].height
      && positive(focalPx) && focalPx*36>=width && finite(rmsePx) && rmsePx>=0
      && finite(exposureStops) && Math.abs(exposureStops)<=4, 'Invalid solved camera.');
    validateSiteCameraPose(m);
    return {timeMs,width,height,focalPx,cameraToWorld:m,rmsePx,exposureStops,
      exposureBasis:exposureBasis==='tile-luminance'?'tile-luminance':'assumed',
      focalSource:focalSource==='supplied'?'supplied':'estimated',control:control==='transferred'?'transferred':'tile'};
  });
  return {reportSha256,sourceSha256,
    sourceKind:['video','marks','authored'].includes(body.source?.kind)?body.source.kind:'unknown',
    videoSha256:body.source?.kind==='video' && /^[0-9a-f]{64}$/.test(body.source.sha256)?body.source.sha256:null,
    warnings:list(body.warnings,0,512) && body.warnings.every(label)?body.warnings:[],
    room:{name,outline:outline.map(({x,z})=>[x,-z]),heightM,thicknessM,objects:boxes,
      openings:cuts,colors:{floor:colors.floor,wall:colors.wall}},cameras:poses,
    dimensions:dimensions.map(({id,basis,valueM,labels,frames,spreadM,scaleComponentM})=>{
      check(label(id) && (basis==='reference' || heightBasis(basis)) && finite(valueM)
        && (labels===undefined || (list(labels,0,96) && labels.every(label)))
        && (frames===undefined || (list(frames,0,64) && frames.every(Number.isSafeInteger)))
        && (spreadM==null || finite(spreadM)) && (scaleComponentM==null || finite(scaleComponentM)), 'Invalid dimension record.');
      return {id,basis,valueM,labels,frames,spreadM,scaleComponentM};
    })};
}

export function exportPhoneRoomBlender(report) {
  const bytes = new TextEncoder().encode(JSON.stringify(payload(report)));
  // Hexadecimal bytes are the sole substitution into Python source. Even
  // quotation marks, newlines and Unicode separators remain inert JSON data.
  const data = Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
  return `# BrainSNN | Editable room from a phone solve
# Run in Blender's Scripting workspace. The new scene is in metres.
# Re-running the same export selects its existing scene and preserves edits.
# Save your project in Blender after inspecting the evidence and geometry.
import json
import math
import bpy
from mathutils import Matrix, Vector

def build_phone_room(report):
    digest = report["reportSha256"]
    for prior in bpy.data.scenes:
        if prior.get("brainsnn_report_sha256") == digest and prior.get("brainsnn_complete"):
            return prior

    room = report["room"]
    points = [Vector(xy) for xy in room["outline"]]
    height, thick = room["heightM"], room["thicknessM"]
    dimensions = {d["id"]: d for d in report["dimensions"]}
    scene = bpy.data.scenes.new("Phone room | " + room["name"])
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.length_unit = "METERS"
    scene.unit_settings.scale_length = 1.0
    scene["brainsnn_room"] = room["name"]
    scene["brainsnn_source_kind"] = report["sourceKind"]
    scene["brainsnn_warnings"] = json.dumps(report["warnings"])
    if report["videoSha256"]:
        scene["brainsnn_video_sha256"] = report["videoSha256"]
    scene["brainsnn_report_sha256"] = digest
    scene["brainsnn_source_sha256"] = report["sourceSha256"]
    scene["brainsnn_dimensions"] = json.dumps(report["dimensions"])
    scene["brainsnn_review"] = "Inspect estimated and assumed dimensions. Physical accuracy is unverified."
    scene["brainsnn_axes"] = "Site (x,y,z) to Blender (x,-z,y). Optical right, down, forward to local X,-Y,-Z."

    def collection(name):
        group = bpy.data.collections.new(name)
        scene.collection.children.link(group)
        return group

    shell = collection("01 | Room shell")
    apertures = collection("02 | Openings and clearances")
    assets = collection("03 | Objects")
    shot = collection("04 | Camera and lighting")

    def link(group, obj, kind, uid, basis, keys=()):
        group.objects.link(obj)
        obj["brainsnn_id"] = uid
        obj["brainsnn_kind"] = kind
        obj["brainsnn_basis"] = basis
        obj["brainsnn_report_sha256"] = digest
        obj["brainsnn_source_sha256"] = report["sourceSha256"]
        obj["brainsnn_dimensions"] = json.dumps([dimensions[k] for k in keys if k in dimensions])
        return obj

    def material(name, hex_rgb, roughness):
        def linear(n):
            c = n / 255.0
            return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055)**2.4
        rgba = tuple(linear(int(hex_rgb[j:j+2], 16)) for j in (1,3,5)) + (1.0,)
        mat = bpy.data.materials.new(name)
        mat.diffuse_color = rgba
        mat.use_nodes = True
        shader = next(node for node in mat.node_tree.nodes if node.type == "BSDF_PRINCIPLED")
        shader.inputs["Base Color"].default_value = rgba
        shader.inputs["Roughness"].default_value = roughness
        return mat

    def mesh_object(name, vertices, faces, mat):
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(vertices, [], faces)
        mesh.update()
        mesh.materials.append(mat)
        obj = bpy.data.objects.new(name, mesh)
        obj.color = mat.diffuse_color
        return obj

    # Preserve the surveyed floor edge on the inner face. Offset the opposite
    # face outwards, meeting the next segment at a miter where space allows.
    poses = report["cameras"]
    scene.render.fps = 30
    scene.render.fps_base = 1.0
    base_ms = poses[0]["timeMs"]
    scene["brainsnn_frame_origin_ms"] = base_ms
    times = [1.0 + (pose["timeMs"]-base_ms)*scene.render.fps/1000.0 for pose in poses]
    n = len(points)
    area2 = sum(p.x * points[(i+1)%n].y - points[(i+1)%n].x * p.y for i,p in enumerate(points))
    outside = -1 if area2 > 0 else 1
    floor_mat = material("Floor finish", room["colors"]["floor"], 0.56)
    wall_mat = material("Wall finish", room["colors"]["wall"], 0.82)
    floor_face = list(range(n)) if area2 > 0 else list(reversed(range(n)))
    floor = mesh_object("Floor", [(p.x,p.y,0) for p in points], [floor_face], floor_mat)
    link(shell, floor, "floor", "floor", "estimated", ["wall.%d.length" % i for i in range(n)])
    edges = [points[(i+1)%n]-p for i,p in enumerate(points)]
    directions = [v.normalized() for v in edges]
    normals = [Vector((-v.y,v.x))*outside for v in directions]

    def miter(i, axis):
        a,b = normals[i-1],normals[i]
        shift = thick * (a+b).dot(axis) / max(1e-8,1+a.dot(b))
        return shift if abs(shift) <= 4*thick else 0.0

    def inside(q):
        odd = False
        for j,b in enumerate(points):
            a = points[j-1]
            if (a.y > q.y) != (b.y > q.y):
                if q.x < a.x+(b.x-a.x)*(q.y-a.y)/(b.y-a.y):
                    odd = not odd
        return odd

    # An exterior shot can look across a traced floor edge. Avoid replacing
    # the view with a solid wall while retaining all editable geometry.
    origins = [Vector((o["cameraToWorld"][3], -o["cameraToWorld"][11])) for o in poses]
    exterior = [not inside(q) for q in origins]
    scene["brainsnn_cutaway"] = "For outside views, facing perimeter walls are hidden in renders. Geometry is retained."

    def cuts(values):
        result = []
        for v in sorted(values):
            if not result or v-result[-1] > 1e-6:
                result.append(v)
        return result

    for i,p in enumerate(points):
        axis, size = directions[i], edges[i].length
        angle = math.atan2(axis.y,axis.x)
        openings = [o for o in room["openings"] if o["wall"] == i]
        holes = [(o["offsetM"], min(size,o["offsetM"]+o["widthM"]), o["sillM"],
                  min(height,o["sillM"]+o["heightM"])) for o in openings]
        us = cuts([0.0,size] + [u for h in holes for u in h[:2]])
        zs = cuts([0.0,height] + [z for h in holes for z in h[2:]])
        start, end = miter(i,axis), miter((i+1)%n,axis)
        if start >= us[1]-1e-6 or size+end <= us[-2]+1e-6 or start >= size+end-1e-6:
            start, end = 0.0, 0.0
        solid = set()
        for j in range(len(us)-1):
            for k in range(len(zs)-1):
                u,z = (us[j]+us[j+1])/2, (zs[k]+zs[k+1])/2
                if not any(a < u < b and c < z < d for a,b,c,d in holes):
                    solid.add((j,k))

        # Weld a regular u/height grid into a single editable wall mesh.
        # Omit both the holes and all internal faces between occupied cells.
        verts, faces, indices = [], [], {}
        def vertex(j,side,k):
            key = (j,side,k)
            if key not in indices:
                u, y = us[j], side*thick
                if side:
                    u += start if j==0 else end if j==len(us)-1 else 0.0
                indices[key] = len(verts)
                verts.append((u,y,zs[k]))
            return indices[key]

        lo,hi = sorted((0,outside))
        for j,k in sorted(solid):
            a,b,c,d = vertex(j,lo,k),vertex(j+1,lo,k),vertex(j+1,hi,k),vertex(j,hi,k)
            e,f,g,h = vertex(j,lo,k+1),vertex(j+1,lo,k+1),vertex(j+1,hi,k+1),vertex(j,hi,k+1)
            faces.extend([(a,b,f,e),(d,h,g,c)])
            if (j-1,k) not in solid: faces.append((a,e,h,d))
            if (j+1,k) not in solid: faces.append((b,c,g,f))
            if (j,k-1) not in solid: faces.append((a,d,c,b))
            if (j,k+1) not in solid: faces.append((e,f,g,h))
        if faces:
            uid = "wall.%d" % i
            obj = mesh_object("Wall %02d" % (i+1), verts, faces, wall_mat)
            link(shell, obj, "wall", uid, "estimated", [uid+".length","wall.thickness","room.height"])
            obj.location = (p.x,p.y,0)
            obj.rotation_euler.z = angle
            obj["brainsnn_interior_length_m"] = size
            obj["brainsnn_openings"] = json.dumps(openings)
            hidden = [out and (q-p).dot(normals[i]) > 0.0001 for out,q in zip(exterior,origins)]
            if any(hidden):
                obj["brainsnn_cutaway_frames"] = json.dumps([t for t,h in zip(times,hidden) if h])
                if all(hidden):
                    obj.hide_render = True
                    obj.display_type = "WIRE"
                else:
                    for t,hide in zip(times,hidden):
                        obj.hide_render = hide
                        obj.keyframe_insert(data_path="hide_render",frame=t)

        for opening,(a,b,c,d) in zip(openings,holes):
            uid,kind = opening["id"],opening["kind"]
            obj = bpy.data.objects.new(kind.title()+" | "+uid, None)
            link(apertures, obj, kind, uid, opening["basis"], [uid+s for s in (".width",".height",".sill")])
            obj.empty_display_type = "CUBE"
            obj.empty_display_size = 1.0
            obj.scale = ((b-a)/2,thick/2,(d-c)/2)
            q = p + axis*((a+b)/2) + normals[i]*(thick/2)
            obj.location = (q.x,q.y,(c+d)/2)
            obj.rotation_euler.z = angle
            obj["brainsnn_wall"] = i
            obj["brainsnn_offset_m"] = a
            obj["brainsnn_note"] = "Clearance marker. Edit the wall mesh to change the opening."

    for box in room["objects"]:
        uid, name = box["id"], box["name"]
        x,y,z = box["w"]/2,box["d"]/2,box["h"]/2
        verts = [(-x,-y,-z),(x,-y,-z),(x,y,-z),(-x,y,-z),(-x,-y,z),(x,-y,z),(x,y,z),(-x,y,z)]
        faces = [(0,3,2,1),(4,5,6,7),(0,1,5,4),(1,2,6,5),(2,3,7,6),(3,0,4,7)]
        obj = mesh_object(name,verts,faces,material(name+" finish",box["color"],0.62))
        link(assets,obj,"object",uid,box["basis"],[uid+s for s in (".width",".depth",".height")])
        obj.location = (box["x"]+x,-box["z"]-y,z)
        bevel = obj.modifiers.new("Editable edge finish","BEVEL")
        bevel.width = min(0.008,min(x,y,z)*0.05)
        bevel.segments = 3

    # Fitted camera samples. Intermediate times are interpolated for preview.
    camera = bpy.data.cameras.new("Phone optics")
    camera.sensor_fit = "HORIZONTAL"
    camera.sensor_width = 36.0
    camera.clip_start = 0.01
    camera.clip_end = 10000.0
    device = link(shot,bpy.data.objects.new("Phone track",camera),"camera","camera","estimated")
    device.rotation_mode = "QUATERNION"
    device["brainsnn_camera_samples"] = json.dumps(poses)
    scene.camera = device
    scene.render.resolution_x = poses[0]["width"]
    scene.render.resolution_y = poses[0]["height"]
    scene.render.resolution_percentage = 100
    world_axes = Matrix(((1,0,0,0),(0,0,-1,0),(0,1,0,0),(0,0,0,1)))
    optical_axes = Matrix.Diagonal((1.0,-1.0,-1.0,1.0))
    previous = None
    for pose,t in zip(poses,times):
        m = pose["cameraToWorld"]
        transform = world_axes @ Matrix([m[i:i+4] for i in range(0,16,4)]) @ optical_axes
        q = transform.to_quaternion()
        if previous is not None and q.dot(previous) < 0:
            q.negate()
        previous = q
        device.location = transform.translation
        device.rotation_quaternion = q
        device.keyframe_insert(data_path="location",frame=t)
        device.keyframe_insert(data_path="rotation_quaternion",frame=t)
        camera.lens = pose["focalPx"]*camera.sensor_width/pose["width"]
        camera.keyframe_insert(data_path="lens",frame=t)
        scene.view_settings.exposure = pose["exposureStops"]
        scene.view_settings.keyframe_insert(data_path="exposure",frame=t)
    scene.frame_start = 1
    scene.frame_end = math.ceil(times[-1])
    for block in (scene,device,camera):
        action = block.animation_data.action
        # Blender 4.x legacy actions and Blender 5.x layered actions.
        if hasattr(action, "fcurves"):
            curves = action.fcurves
        else:
            curves = [curve for layer in action.layers for strip in layer.strips
                      for bag in strip.channelbags for curve in bag.fcurves]
        for curve in curves:
            for key in curve.keyframe_points:
                key.interpolation = "LINEAR"

    # The area lights are editable presentation aids, independent of the
    # exposure samples. No fixture or lighting measurements are implied.
    scene.world = bpy.data.worlds.new("Room ambience")
    scene.world.color = (0.22,0.25,0.29)
    xmin,xmax = min(p.x for p in points),max(p.x for p in points)
    ymin,ymax = min(p.y for p in points),max(p.y for p in points)
    for i,ratio in enumerate((0.30,0.70)):
        data = bpy.data.lights.new(("Soft key","Soft fill")[i],"AREA")
        data.shape = "DISK"
        data.size = max(0.25,min(xmax-xmin,ymax-ymin)*0.5)
        data.energy = (xmax-xmin)*(ymax-ymin)*(14 if i==0 else 9)
        data.color = ((1.0,0.94,0.86),(0.82,0.92,1.0))[i]
        light = link(shot,bpy.data.objects.new(data.name,data),"light","light.%d" % i,"assumed")
        light.location = (xmin+(xmax-xmin)*ratio,(ymin+ymax)*0.5,height*0.95)

    scene["brainsnn_complete"] = True
    scene.frame_set(scene.frame_start)
    return scene

BRAIN_SNN_SCENE = build_phone_room(json.loads(bytes.fromhex("${data}").decode("utf-8")))
if bpy.context.window is not None:
    bpy.context.window.scene = BRAIN_SNN_SCENE
    bpy.context.view_layer.update()
`;
}
