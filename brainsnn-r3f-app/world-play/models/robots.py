import bpy, math, os, sys
from math import pi, cos, sin, radians
from mathutils import Vector
from bpy import data, context
ROOT = os.path.dirname(os.path.realpath(__file__))
bpy.ops.wm.read_factory_settings(use_empty=True)
S = context.scene
S.render.engine = 'CYCLES'
S.cycles.device='CPU'
S.cycles.samples=32
S.cycles.use_denoising=False
S.cycles.max_bounces=4
S.cycles.diffuse_bounces=2
S.cycles.glossy_bounces=2
S.render.resolution_percentage=100
S.render.image_settings.file_format='PNG'
S.render.image_settings.color_mode='RGBA'
S.render.film_transparent=True
S.view_settings.view_transform='AgX'
S.view_settings.look='AgX - Medium High Contrast'
S.view_settings.exposure=.0
S.world = data.worlds.new('Studio')
S.world.use_nodes=True
def rgb(code):
    code=code.lstrip('#')
    return tuple(((int(code[i:i+2],16)/255+.055)/1.055)**2.4 for i in (0,2,4))+(1,)
S.world.node_tree.nodes['Background'].inputs[0].default_value=rgb('a4bcdc')
S.world.node_tree.nodes['Background'].inputs[1].default_value=.56
def material(n,c,r=.29,m=.02,e=0,coat=.08):
    a=data.materials.new(n)
    a.use_nodes=True
    b=a.node_tree.nodes.get('Principled BSDF')
    for name,v in [('Base Color',rgb(c)),('Metallic',m),('Roughness',r),('Coat Weight',coat),('Coat Roughness',.17),('Emission Color',rgb(c)),('Emission Strength',e)]:
        b.inputs[name].default_value=v
    return a
white=material('Ceramic','f8fcff',.245,.05,0,.2)
shell=material('Pearl','d2e3ef',.28,.08)
ivory=material('Warm white','fff7e5')
grey=material('Gunmetal','35475e',.33,.48)
metal=material('Alloy','a6bccc',.225,.68)
dark=material('Graphite','18263a',.32,.28)
black=material('Jet','0a1019',.31,.1)
rubber=material('Rubber','121926',.58,.04,0,.0)
rubber2=material('Tread','202b3c',.46,.05,0,.0)
visor=material('Visor','041327',.22,.36,0,.22)
blue=material('Optic','004868',.22,.22)
eye=material('Eye','09f8ff',.22,.0,3.4)
led=material('LED','0aceff',.25,.0,2.0)
amber=material('Beacon','ff7807',.23,.0,1.25)
orange=material('Orange','ff5b05',.26,.10,0,.17)
yellow=material('Tangerine','ff8105',.26,.10,0,.16)
teal=material('Aqua','00b9b8',.25,.13)
tealDark=material('Cyan black','0a5164',.28,.34)
brown=material('Box','cb8550',.45,.0)
tape=material('Tape','ffd194',.39,.0)
def lookat(o,pt):
    o.rotation_euler=(Vector(pt)-o.location).to_track_quat('-Z','Y').to_euler()
def light(pos,energy,size,c,target=(0,0,.49),height=None):
    a=data.lights.new('Lamp','AREA')
    a.energy=energy
    a.shape='RECTANGLE' if height else 'DISK'
    a.size=size
    if height:a.size_y=height
    a.color=rgb(c)[:3]
    o=data.objects.new('Light',a)
    S.collection.objects.link(o)
    o.location=pos
    lookat(o,target)
    return o
light((-3,-2,5),430,3.2,'fff2e8')
light((2,-2.2,2.1),85,2.6,'b3d6ff',height=1.2)
light((2.4,1.8,2),330,1.55,'67cdff',height=3)
light((-2.4,2,1.85),195,1.7,'ffbe88',height=2.)
light((-2,-.3,.1),26,1.25,'9ebeff',height=.33)
lens=data.cameras.new('Camera')
lens.type='ORTHO'
lens.ortho_scale=2.6
cam=data.objects.new('Camera',lens)
S.collection.objects.link(cam)
S.camera=cam
def camera(degrees):
    origin=Vector((0,0,.55))
    cam.location=origin+Vector((-sin(radians(32)),-cos(radians(32)),math.tan(radians(degrees))))*8
    lookat(cam,origin)
def mesh(n,p,pts,faces):
    dataM=data.meshes.new(n)
    dataM.from_pydata(pts,[],faces)
    dataM.update()
    ob=data.objects.new(n,dataM)
    ob.location=p
    S.collection.objects.link(ob)
    return ob
def finish(ob,mat,b=0,rot=None,smooth=True):
    ob.parent=base
    ob.data.materials.append(mat)
    if rot: ob.rotation_euler=rot
    if b>0:
        mod=ob.modifiers.new('Fillet','BEVEL')
        mod.width=b
        mod.segments=5 if b<.04 else 9
        mod.limit_method='ANGLE'
        mod.harden_normals=True
    if smooth:
        for f in ob.data.polygons:f.use_smooth=True
        if b>0:
            mod=ob.modifiers.new('Normals','WEIGHTED_NORMAL')
            mod.keep_sharp=True
    return ob
def block(pos,dims,b,mat,rot=None):
    w,l,h=[d/2 for d in dims]
    pts=[(x,y,z) for z in [-h,h] for x,y in [(-w,-l),(w,-l),(w,l),(-w,l)]]
    faces=[(0,3,2,1),(4,5,6,7),(0,1,5,4),(1,2,6,5),(2,3,7,6),(3,0,4,7)]
    return finish(mesh('Block',pos,pts,faces),mat,b,rot)
def panel(pos,dims,r,b,mat,rot=None):
    w,d,h=[a/2 for a in dims]
    pts=[]
    for y in [-d,d]:
        for x,z,st in [(w-r,h-r,0),(-w+r,h-r,1),(-w+r,-h+r,2),(w-r,-h+r,3)]:
            for i in range(11):
                a=(st+i/10)*pi/2
                pts.append((x+r*cos(a),y,z+r*sin(a)))
    n=len(pts)//2
    faces=[tuple(range(n)),tuple(reversed(range(n,n*2)))]
    faces += [(i,i+n,(i+1)%n+n,(i+1)%n) for i in range(n)]
    return finish(mesh('Panel',pos,pts,faces),mat,b,rot)
def cyl(pos,r,d,b,mat,axis='z',N=44):
    p=[(r*cos(i*2*pi/N),r*sin(i*2*pi/N),z) for z in (-d/2,d/2) for i in range(N)]
    faces=[tuple(reversed(range(N))),tuple(range(N,2*N))]
    faces+=[(i,(i+1)%N,(i+1)%N+N,i+N) for i in range(N)]
    return finish(mesh('Ring',pos,p,faces),mat,b,{'x':(0,pi/2,0),'y':(pi/2,0,0)}.get(axis))
def orb(pos,r,mat):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=32,ring_count=16,radius=r,location=pos)
    return finish(context.object,mat)
def wheel(x,y,r,d,accent,hub=white):
    s=1 if x>0 else -1
    z=r
    cyl((x,y,z),r*.965,d,.032,rubber,'x')
    for i in range(18):
        a=i*pi*2/18
        block((x,y-(r-.018)*sin(a),z+(r-.018)*cos(a)),(d*.89,.24*r,.035),.009,rubber2,(a,0,0))
    for depth,rad,m in [(.005,.725,dark),(.015,.635,accent),(.021,.476,grey),(.03,.39,hub),(.033,.165,metal)]:
        cyl((x+s*(d/2+depth),y,z),rad*r,.023,.007,m,'x')
def baseunit(length=.75,width=.66,accent=orange):
    block((0,.0,.24),(width,length,.27),.095,dark)
    block((0,.0,.30),(width+.022,length+.058,.14),.063,accent)
    block((0,.0,.39),(width+.058,length+.09,.205),.086,white)
    panel((0,-length/2-.042,.354),(.46,.059,.108),.053,.012,dark)
    for s in (-1,1):
        panel((s*.155,-length/2-.074,.357),(.092,.018,.034),.016,.004,led)
        panel((s*.19,length/2+.041,.353),(.141,.022,.05),.022,.007,amber)
    for i in range(3):
        block(((i-1)*.044,-length/2-.073,.35),(.018,.013,.041),.005,grey)
def head(h=.79,w=.86,d=.674,height=.51,accent=orange,surface=white):
    cyl((0,.0,h-height/2-.033),.18,.14,.028,dark)
    cyl((0,.0,h-height/2-.045),.19,.043,.01,accent)
    block((0,.0,h),(w,d,height),.168,surface)
    panel((0,-d/2+.023,h),(.903*w,.128,.814*height),height*.335,.051,dark)
    panel((0,-d/2-.026,h),(.842*w,.072,.721*height),height*.287,.032,visor)
    for s in [-1,1]:
        x=s*w*.153
        panel((x,-d/2-.062,h+.014),(.101,.016,.193),.05,.006,blue)
        panel((x,-d/2-.071,h+.017),(.076,.018,.166),.037,.006,eye)
        for t,rad,m in [(.004,.117,dark),(.018,.102,accent),(.034,.071,white),(.038,.036,grey),(.044,.022,led)]:
            cyl((s*(w/2+t),-.014,h),rad,.028,.01,m,'x')
        for i in range(3):
            panel((s*.198,.5*d,h-.039+i*.046),(.13,.014,.019),.009,.004,grey)
    panel((0,.5*d,h),(.16,.032,.096),.035,.01,dark)
    panel((0,.5*d+.021,h),(.10,.014,.025),.011,.004,led)
def antenna(x,y,z,accent=orange):
    cyl((x,y,z-.004),.066,.055,.013,dark)
    cyl((x,y,z+.026),.05,.023,.007,accent)
    cyl((x,y,z+.094),.018,.15,.004,grey)
    orb((x,y,z+.174),.056,accent)
    cyl((x,y,z+.176),.057,.022,.006,amber)
def rover():
    baseunit()
    for s in (-1,1):
        for y in (-.213,.213):
            wheel(s*.382,y,.193,.157,orange)
    cyl((0,.0,.5),.244,.067,.018,grey)
    head()
    antenna(-.248,.075,1.042)
    for i in range(4):
        panel((.065+.021*i,.036,1.044),(.012,.018,.128),.005,.005,grey,(pi/2,0,0))
    panel((0,-.089,1.046),(.146,.016,.039),.018,.006,orange,(pi/2,0,0))
def render(name):
    S.render.filepath=os.path.join(ROOT,name+'.png')
    bpy.ops.render.render(write_still=True)
def run(name):
    global base
    base=data.objects.new('Bot',None)
    S.collection.objects.link(base)
    globals()[name]()
    for n in views:
        if n=='p':
            base.rotation_euler.z=radians(2)
            camera(14)
            S.render.resolution_x=S.render.resolution_y=768
            S.cycles.samples=48
            render(name)
        else:
            base.rotation_euler.z=radians(90-45*int(n))
            camera(36)
            S.render.resolution_x=S.render.resolution_y=384
            S.cycles.samples=32
            render(name+n)
    for ob in list(base.children)+[base]:
        data.objects.remove(ob,do_unlink=True)
def pip():
    cyl((0,0,.099),.34,.145,.039,dark)
    cyl((0,0,.135),.411,.103,.031,tealDark)
    cyl((0,0,.195),.42,.102,.029,teal)
    cyl((0,0,.246),.412,.083,.027,white)
    cyl((0,0,.286),.342,.016,.006,tealDark)
    cyl((0,0,.292),.327,.029,.012,shell)
    for side in (-1,1):
        cyl((side*.222,-.263,.029),.079,.023,.009,grey)
        for k in range(3):
            a=pi*2*k/3+.6
            block((side*(.222+.1*cos(a)),-.263+.1*sin(a),.018),(.159,.077,.022),.009,teal,(0,0,a*side))
        cyl((side*.307,0,.102),.099,.1,.012,rubber,'x')
    panel((0,-.413,.17),(.23,.039,.07),.034,.017,tealDark)
    panel((0,-.435,.17),(.166,.014,.027),.012,.005,led)
    block((0,0,.469),(.655,.465,.395),.171,white)
    panel((0,-.202,.464),(.61,.13,.335),.156,.051,tealDark)
    panel((0,-.248,.464),(.55,.077,.286),.129,.037,visor)
    for s in (-1,1):
        panel((s*.117,-.292,.476),(.065,.014,.107),.031,.005,eye)
        cyl((s*.324,-.012,.462),.09,.058,.018,teal,'x')
        cyl((s*.359,-.012,.462),.055,.025,.01,led,'x')
        for i in range(3):
            panel((s*.083,.23,.42+.04*i),(.079,.011,.017),.008,.003,tealDark)
    cyl((.0,.009,.669),.121,.036,.012,tealDark)
    cyl((.0,.009,.692),.11,.021,.006,led)
    cyl((.0,.009,.722),.115,.045,.015,teal)
    cyl((.0,.009,.746),.094,.011,.004,white)
    cyl((0,.009,.75),.043,.012,.005,teal)
def atlas():
    block((0,0,.285),(.846,1.195,.347),.092,dark)
    block((0,0,.403),(.895,1.228,.216),.076,orange)
    block((0,0,.495),(.898,1.218,.131),.052,yellow)
    panel((0,-.604,.338),(.783,.073,.197),.073,.026,dark)
    for s in (-1,1):
        for y in (-.39,0,.39):
            wheel(s*.43,y,.19,.186,yellow,dark)
        block((s*.476,0,.434),(.152,1.24,.091),.039,orange)
        panel((s*.28,-.646,.343),(.147,.048,.093),.036,.013,led)
        panel((s*.3,.608,.36),(.144,.031,.108),.028,.012,amber)
    for i in range(-2,3):
        block((i*.055,-.645,.346),(.025,.039,.1),.01,metal)
    block((0,.24,.575),(.795,.696,.102),.036,grey)
    block((0,.246,.913),(.718,.627,.611),.021,brown)
    block((0,.246,.914),(.148,.634,.616),.004,tape)
    block((0,.246,.914),(.724,.116,.62),.004,tape)
    block((-.36,.438,.982),(.008,.138,.15),.003,ivory)
    for i in range(6):
        block((-.365,.399+i*.015,.986),(.004,.008,.081),.002,dark)
    for s in (-1,1):
        block((s*.395,.294,.653),(.055,.622,.127),.019,orange)
    idx=len(data.objects)
    current=set(data.objects)
    head(.848,.84,.567,.445,white,orange)
    for o in (set(data.objects)-current):
        o.location.y-=.332
    cyl((0,-.335,.59),.198,.093,.019,dark)
    for s in (-1,1):
        cyl((s*.266,-.33,1.067),.074,.059,.015,dark)
        cyl((s*.266,-.33,1.126),.061,.079,.021,amber)
    for i in range(5):
        block((.046*(i-2),-.313,1.069),(.025,.111,.014),.006,grey)
if __name__=='__main__':
    types,views=sys.argv[sys.argv.index('--')+1:]
    for name in types.split(','):
        run(name)
