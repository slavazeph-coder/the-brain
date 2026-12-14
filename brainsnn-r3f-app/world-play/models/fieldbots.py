"""Industrial mobile robots for BrainSNN World (Blender 4.x, Cycles CPU).

Render all PNGs beside this file. You can also select machines and headings.
    blender -b -t 3 -P fieldbots.py
    blender -b -t 3 -P fieldbots.py -- rover,atlas,pip 0,4,8,12,p

A 384 px frame covers 2.6 metres. The 36° orthographic camera aims at z=.55 m.
Ground anchor is (192, 257.717). Heading indices advance clockwise by 22.5°
from world +X. Portraits use a tighter 640 px frame and a 21° camera.

Convert the PNGs to WebP for game use with ImageMagick from this directory.
    mkdir -p webp
    for f in rover*.png atlas*.png pip*.png; do
        convert -limit thread 1 "$f" -strip -quality 94 -define webp:method=6 "webp/${f%.png}.webp"
    done
"""
import bpy, math, os, sys
from math import pi, cos, sin, radians
from mathutils import Vector
from bpy import data, context
ROOT = os.path.dirname(os.path.realpath(__file__))
bpy.ops.wm.read_factory_settings(use_empty=True)
S = context.scene
S.render.engine = 'CYCLES'
S.cycles.device='CPU'
S.cycles.samples=24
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
ivory=material('Warm white','fff7e5')
grey=material('Gunmetal','35475e',.33,.48)
metal=material('Alloy','a6bccc',.225,.68)
dark=material('Graphite','18263a',.32,.28)
black=material('Jet','0a1019',.31,.1)
rubber=material('Rubber','121926',.58,.04,0,.0)
blue=material('Optic','004868',.22,.22)
led=material('LED','0aceff',.25,.0,2.0)
yellow=material('Tangerine','ff8105',.26,.10,0,.16)
tealDark=material('Cyan black','0a5164',.28,.34)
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
light((-3,-2,5),505,2.7,'fff8ee')
light((2,-2.2,2.1),96,2.6,'d7e6ef',height=1.2)
light((2.4,1.8,2),230,1.75,'a3dcff',height=3)
light((-2.4,2,1.85),158,1.6,'ffdbc6',height=2.)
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
        mod.segments=3 if b<.02 else 5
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
# Front is Y- in the body frame. The chassis uses cold-rolled, painted and extruded aluminium.
steel = material('Steel','85919e',.29,.72)
alu = material('Aluminium','c3ced8',.29,.7)
nylon=material('Polyamide','242b33',.42,.065)
powder=material('Powder coating','e0e5eb',.27,.25)
amberPaint=material('Signal yellow','ffb900',.27,.12,0,.15)
safety=material('Traffic orange','ff630d',.29,.13,0,.14)
red=material('Push button','de1513',.3,.06)
on=material('On','1ffff0',.3,.08,4)
signal=material('Signal','ff7b12',.3,.10,3)
laser=material('Laser scanner','031323',.11,.23,0,.6)
off=material('Off','d54e2c',.2,.23,1.)
glow=material('Illumination','f2faff',.25,.05,4.2)
oak=material('Natural wood','b87c4c',.63,.02)
pine=material('Pine','d9985c',.59,.02)
sea=material('Turquoise','00a79c',.28,.22)
def txt(s,pos,sz,m,rot=(0,0,0)):
    a=data.curves.new('Serial','FONT'); a.body=s;a.align_x='CENTER';a.align_y='CENTER';a.size=sz;a.offset=.00075
    o=data.objects.new(s,a);o.location=pos;o.rotation_euler=rot;o.parent=base;o.data.materials.append(m)
    S.collection.objects.link(o);return o
def deck(z,w,d,h,r,b,m,x=0,y=0):return panel((x,y,z),(w,h,d),r,b,m,(pi/2,0,0))
def scanner(x,y,z,k=1):
    for a,r,h,m in ((.016,.073,.032,nylon),(.035,.069,.010,steel),(.062,.063,.055,laser),(.073,.0635,.006,on),(.095,.066,.019,powder),(.112,.066,.024,amberPaint),(.13,.052,.013,nylon)):
        cyl((x,y,z+a*k),r*k,h*k,.003*k,m)
def stop(x,y,z,k=1):
    for a,r,h,m in ((.005,.051,.01,amberPaint),(.017,.026,.014,black),(.033,.034,.026,red)):
        cyl((x,y,z+k*a),r*k,h*k,.004*k,m)
def bolt(x,y,z,r=.008):
    cyl((x,y,z),r,.005,.0015,steel,'z',12)
    cyl((x,y,z+.003),r*.53,.003,.0005,black,'z',6)
def drive(w,l,m):
    half=w*.5;end=l*.5
    deck(.137,w-.134,l-.10,.171,.085,.013,black)
    deck(.082,w-.058,l-.054,.054,.079,.011,rubber)
    deck(.125,w-.031,l-.011,.041,.101,.008,nylon)
    deck(.171,w-.131,l-.166,.110,.053,.019,dark)
    deck(.231,w-.019,l-.041,.099,.094,.017,m)
    deck(.276,w,l,.037,.095,.009,m)
    deck(.303,w-.009,l-.009,.026,.086,.007,black)
    deck(.331,w-.012,l-.014,.044,.089,.013,powder if w<.9 else safety)
    deck(.352,w-.094,l-.1,.009,.059,.002,steel)
    for side in [-1,1]:
        # Four non-marking casters, differential drive wheels and hub caps
        for j in [-1,1]:
            cyl((side*(half-.116),j*(end-.127),.060),.060,.058,.007,nylon,'x')
            cyl((side*(half-.09),j*(end-.127),.06),.036,.016,.002,steel,'x')
            scanner(side*(half-.086),j*(end-.084),.132,.57)
            cyl((side*(half-.086),j*(end-.084),.175),.052,.008,.001,laser)
            block((side*(half-.076),j*(end-.134),.3),(.103,.121,.009),.003,on if j<0 else signal)
            bolt(side*(half-.068),j*(end-.133),.357)
        cyl((side*(half-.073),0,.101),.101,.089,.009,rubber,'x')
        for delta,r,d,mt in [(.036,.072,.02,steel),(.047,.059,.017,grey),(.059,.039,.009,metal),(.062,.021,.011,dark)]:
            cyl((side*(half-.073+delta),0,.101),r,d,.003,mt,'x')
        for j in range(6):
            a=j*pi/3
            cyl((side*(half-.012),.05*cos(a),.101+.05*sin(a)),.005,.009,.001,metal,'x',8)
        # Service panels along either side
        block((side*(half-.009),0,.234),(.013,l*.52,.087),.005,nylon)
        for i in range(9):
            block((side*(half-.002),.12-.011*i,.234),(.005,.005,.048),.001,steel)
        txt('B S  -  0 2' if w<.9 else 'X I O  -  0 4',(side*(half+.00035),-.077,.234),.029,white,(pi/2,0,side*pi/2))
        block((side*(half-.0001),0,.302),(.007,l*.475,.012),.002,on)
    for j in [-1,1]:
        block((0,j*(end-.055),.163),(w*.49,.082,.125),.011,black)
        block((0,j*(end-.022),.212),(w*.56,.018,.106),.007,nylon)
        block((0,j*(end-.009),.211),(w*.302,.014,.075),.006,black)
        block((0,j*(end-.002),.212),(w*.253,.005,.048),.002,laser)
        for i in [-1,1]:
            cyl((i*.059,j*(end-.001),.216),.015,.004,.001,steel,'y',24)
            cyl((i*.059,j*end,.216),.012,.005,.001,blue,'y',24)
            block((i*(w*.219),j*(end-.01),.219),(w*.087,.018,.025),.006,glow if j<0 else off)
            block((i*(w*.29),j*(end-.005),.302),(w*.094,.009,.016),.003,on if j<0 else off)
            for k in range(4):
                block((i*(.083+k*.032),j*(end-.003),.121),(.019,.008,.034),.001,amberPaint,(0,radians(29*i),0))
        block((0,j*(end-.006),.302),(w*.323,.006,.012),.003,on if j<0 else signal)
def rover():
    drive(.78,.86,amberPaint)
    # Cargo deck and high-visibility modular bins
    cy=.074
    deck(.38,.64,.585,.042,.04,.009,nylon,0,cy)
    deck(.417,.608,.552,.051,.034,.005,alu,0,cy)
    deck(.562,.575,.516,.25,.02,.006,powder,0,cy)
    deck(.59,.582,.527,.147,.02,.007,amberPaint,0,cy)
    for side in [-1,1]:
        block((side*.294,cy,.6),(.01,.145,.042),.004,black)
        for j in [-1,1]:
            block((side*.292,cy+j*.214,.566),(.019,.045,.248),.004,steel)
            block((j*.245,cy+side*.261,.565),(.047,.013,.241),.004,alu)
            for k in range(3):block((side*.298,cy+j*(.102+k*.033),.519),(.009,.017,.134),.002,yellow)
        block((0,cy+side*.26,.59),(.143,.015,.041),.005,black)
    deck(.692,.619,.557,.044,.028,.008,nylon,0,cy)
    deck(.724,.615,.553,.051,.028,.006,amberPaint,0,cy)
    deck(.751,.49,.431,.008,.017,.002,yellow,0,cy)
    deck(.757,.463,.408,.009,.017,.003,amberPaint,0,cy)
    for i in [-1,1]:
        block((i*.092,cy,.764),(.025,.393,.007),.003,yellow)
        block((i*.304,cy,.694),(.02,.108,.069),.006,grey)
        block((i*.315,cy,.693),(.006,.076,.049),.002,metal)
    txt('XIO',(0,cy,.762),.076,black)
    # Vision tower, depth cameras and high range lidar
    y=-.284
    deck(.393,.536,.161,.066,.022,.007,dark,0,y)
    for x in [-.137,.137]:
        block((x,y,.618),(.051,.071,.437),.009,nylon)
        block((x,y-.036,.638),(.036,.008,.38),.002,steel)
        for v in (-1,1):block((x+v*.016,y-.04,.638),(.005,.004,.38),.002,black)
        block((x,y,.464),(.06,.08,.097),.008,alu)
    block((0,y,.557),(.233,.057,.17),.012,steel)
    panel((0,y-.037,.552),(.217,.029,.151),.018,.005,black)
    panel((0,y-.055,.555),(.178,.014,.103),.009,.004,laser)
    txt('01',(0,y-.063,.556),.083,white,(pi/2,0,0))
    deck(.868,.393,.154,.138,.029,.013,powder,0,y)
    panel((0,y-.084,.884),(.348,.021,.091),.021,.007,nylon)
    panel((0,y-.094,.88),(.329,.017,.065),.017,.005,laser)
    for x in [-.126,.126]:
        cyl((x,y-.104,.883),.021,.012,.003,grey,'y')
        cyl((x,y-.11,.883),.017,.006,.001,blue,'y')
        cyl((x,y-.115,.883),.012,.005,.001,black,'y')
    block((0,y-.103,.881),(.11,.008,.0155),.003,on)
    deck(.939,.378,.15,.027,.022,.005,nylon,0,y)
    scanner(0,y,.952,1.035)
    for side in [-1,1]:
        cyl((side*.144,y,.984),.025,.069,.004,black)
        cyl((side*.144,y,1.022),.024,.03,.005,signal)
        stop(side*.256,y,.424,.72)
        for j in (-1,1):
            bolt(side*.307,cy+j*.23,.399)
def atlas():
    drive(1.04,1.12,safety)
    # Orange structural clamp rails and load cells
    deck(.376,.94,.93,.047,.041,.009,steel)
    deck(.405,.92,.91,.044,.041,.005,black)
    for side in [-1,1]:
        block((side*.472,0,.435),(.059,.875,.143),.008,safety)
        for i in range(-4,5):
            block((side*.503,i*.074,.425),(.005,.041,.082),.001,black,(side*.43,0,0))
        for i in [-1,1]:
            block((side*.475,i*.37,.463),(.067,.11,.127),.006,nylon)
            cyl((side*.509,i*.37,.469),.018,.008,.003,steel,'x')
            cyl((side*.514,i*.37,.469),.009,.007,.001,black,'x',8)
            stop(side*.292,i*.482,.36,.86)
        block((0,side*.503,.377),(.353,.051,.047),.006,nylon)
        block((0,side*.511,.399),(.323,.018,.006),.002,glow if side<0 else signal)
    # Three-stringer pallet, plywood battens and corrugated box
    for i in [-1,0,1]:
        block((i*.34,0,.449),(.131,.804,.044),.005,oak)
        for j in [-1,0,1]:
            block((i*.34,j*.327,.517),(.115,.132,.104),.004,pine)
    for j in range(-3,4):
        block((0,j*.117,.579),(.823,.11,.038),.004,oak if j%2 else pine)
    cargo=material('Kraft','b88356',.63,.01)
    cover=material('Kraft paper','d9a877',.65,.0)
    block((0,0,.859),(.784,.764,.522),.012,cargo)
    block((0,0,1.108),(.79,.768,.066),.005,cover)
    block((0,0,1.141),(.050,.764,.002),.0005,tape)
    for side in (-1,1):
        block((0,side*.386,.964),(.142,.008,.124),.002,black)
        txt('04',(0,side*.391,.963),.097,white,(pi/2,0,0 if side<0 else pi))
        block((side*.394,0,.901),(.01,.218,.207),.002,ivory)
        for i in range(-6,7):
            block((side*.401,i*.013,.874),(.003,.006 if i%4 else .012,.102 if i%3 else .113),.0007,black)
        txt('XIO LOGISTICS',(side*.403,0,.966),.024,black,(pi/2,0,side*pi/2))
        for j in (-1,1):
            # Plywood vertical edges and top caps
            block((side*.377,j*.385,.866),(.061,.022,.54),.005,pine)
            block((side*.395,j*.348,.866),(.021,.079,.54),.005,pine)
            block((side*.376,j*.37,1.111),(.071,.061,.069),.005,steel)
            bolt(side*.375,j*.37,1.15,.008)
        # Polyester straps loop below top deck
        block((side*.223,0,1.148),(.043,.787,.011),.004,nylon)
        block((0,side*.223,1.158),(.806,.043,.009),.003,nylon)
        for j in (-1,1):
            block((side*.398,j*.223,.871),(.014,.043,.576),.003,nylon)
            block((side*.223,j*.389,.87),(.043,.015,.566),.004,nylon)
            block((side*.223,j*.398,.725),(.055,.009,.071),.003,metal)
            block((side*.223,j*.404,.725),(.045,.005,.042),.002,nylon)
            block((side*.223,j*.409,.722),(.054,.005,.021),.002,alu)
    block((.092,.022,1.144),(.134,.205,.003),.001,ivory)
    for i in range(15):block((.091,.022+i*.005,1.146),(.109,.002 if i%2 else .004,.002),0,black)
    txt('04',(.093,-.027,1.147),.061,black)
def pip():
    for side in (-1,1):
        cyl((side*.134,0,.033),.033,.036,.002,rubber,'x')
    for z,r,h,b,material in [(.032,.183,.029,.006,rubber),(.054,.193,.027,.005,nylon),(.078,.199,.037,.005,sea),(.095,.199,.009,.002,led),(.114,.2,.033,.007,white),(.135,.186,.01,.004,black),(.141,.177,.012,.003,powder)]:
        cyl((0,0,z),r,h,b,material,N=64)
    # Camera well, chamfered cap, three fan slots and status lights
    panel((0,-.19,.100),(.139,.021,.063),.018,.004,nylon)
    panel((0,-.199,.1),(.127,.006,.048),.014,.002,laser)
    cyl((0,-.203,.099),.017,.005,.001,blue,'y')
    cyl((0,-.207,.099),.012,.004,.001,black,'y')
    for side in [-1,1]:
        block((side*.041,-.203,.102),(.024,.004,.012),.001,on)
        block((side*.112,.001,.147),(.035,.119,.012),.005,grey)
        block((side*.112,.001,.154),(.013,.1,.004),.002,on)
        for i in range(4):block((side*(.041+i*.012),.105,.148),(.006,.039,.005),.001,grey)
    stop(0,.124,.148,.53)
    txt('XIO',(0,-.131,.149),.033,tealDark)
    for i in range(6):
        a=pi*i/3+.25
        bolt(.158*cos(a),.158*sin(a),.147,.004)
    for z,r,h,b,material in [(.16,.082,.034,.004,nylon),(.181,.076,.018,.004,sea),(.197,.068,.024,.004,steel),(.219,.062,.021,.003,white),(.24,.059,.033,.003,laser),(.244,.06,.007,.002,led),(.264,.066,.02,.005,sea),(.277,.062,.01,.003,nylon),(.283,.045,.006,.002,steel)]:
        cyl((0,-.017,z),r,h,b,material)
    txt('02',(0,-.017,.286),.033,black)

def render(name):
    S.render.filepath=os.path.join(ROOT,name+'.png')
    bpy.ops.render.render(write_still=True)
def run(name):
    global base
    base=data.objects.new('AMR',None)
    S.collection.objects.link(base)
    {'rover':rover, 'atlas':atlas, 'pip':pip}[name]()
    for n in views:
        if n=='p':
            base.rotation_euler.z=radians(4)
            camera(21)
            target,scale={'rover':(.48,1.35),'atlas':(.56,1.75),'pip':(.137,.48)}[name]
            cam.location.z+=target-.55
            lens.ortho_scale=scale
            S.render.resolution_x=S.render.resolution_y=640
            S.cycles.samples=36
            render(name)
        else:
            lens.ortho_scale=2.6
            base.rotation_euler.z=radians(90-22.5*int(n))
            camera(36)
            S.render.resolution_x=S.render.resolution_y=384
            S.cycles.samples=22
            render(name+str(n))
    for ob in list(base.children)+[base]:data.objects.remove(ob,do_unlink=True)
if __name__=='__main__':
    types,views=(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else
                 ('rover,atlas,pip', ','.join(map(str, range(16))) + ',p'))
    views=views.split(',')
    for name in types.split(','):run(name)
