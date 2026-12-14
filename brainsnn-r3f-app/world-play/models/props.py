import bpy, math, sys, os, random, functools
from mathutils import Vector, Euler
from math import cos,sin,pi,radians,sqrt,atan2,hypot
random.seed(428)
P = os.path.abspath(os.path.dirname(__file__))
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.device='CPU'
scene.render.threads_mode='FIXED'
scene.render.threads=3
scene.cycles.samples=int(os.environ.get('SAMPLES','40'))
scene.cycles.use_denoising=False
scene.cycles.max_bounces=4
scene.cycles.diffuse_bounces=2
scene.cycles.glossy_bounces=2
scene.cycles.use_adaptive_sampling=True
scene.cycles.adaptive_threshold=.05
scene.render.resolution_percentage=100
scene.render.resolution_x=scene.render.resolution_y=512
scene.render.image_settings.file_format='PNG'
scene.render.image_settings.color_mode='RGBA'
scene.render.film_transparent=True
scene.render.image_settings.color_depth='8'
scene.render.use_file_extension=True
scene.view_settings.view_transform='Khronos PBR Neutral'
scene.view_settings.look='None'
scene.view_settings.exposure=-.55

def rgb(v):
    def ch(c):
        return ((c+.055)/1.055)**2.4 if c>.04045 else c/12.92
    return tuple(ch(int(v[i:i+2],16)/255) for i in [0,2,4])+(1.,)
scene.world.use_nodes=True
scene.world.node_tree.nodes.get("Background").inputs[0].default_value=rgb('c2dbff')
scene.world.node_tree.nodes.get("Background").inputs[1].default_value=.55
def light(loc,strength,r,color,aim=(0,0,.65)):
    b=bpy.data.lights.new('area','AREA')
    b.energy=strength
    b.shape='DISK'; b.size=r; b.color=rgb(color)[:3]
    o=bpy.data.objects.new("area",b)
    scene.collection.objects.link(o)
    o.location=loc
    o.rotation_euler=(Vector(aim)-Vector(loc)).to_track_quat('-Z','Y').to_euler()
def reset():
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)
    eye=Vector((-sin(radians(32)),-cos(radians(32)),math.tan(radians(36))))
    c=bpy.data.cameras.new("Lens")
    c.type="ORTHO"; c.ortho_scale=3.6
    cam=bpy.data.objects.new("Camera",c)
    scene.collection.objects.link(cam)
    scene.camera=cam
    cam.location=Vector((0,0,.7))+10*eye
    cam.rotation_euler=(-eye).to_track_quat('-Z','Y').to_euler()
    light((-4,-1.35,6),585,3.1,'ffe1bd')
    light((3.6,-3,4.3),230,3.7,'c7e2ff')
    light((1.3,3,4.8),720,2.6,'bde4ff')
    light((2.8,1.4,.6),100,2,'639fff')
@functools.lru_cache(None)
def mat(code):
    # Hex, metallic, roughness, emission
    if isinstance(code,str):
        if ' ' in code: return mat(tuple([code[:6]]+list(map(float,code.split(' ')[1:]))))
        code=(code,)
    col = rgb(code[0]);m=bpy.data.materials.new(code[0]);m.use_nodes=True
    p=m.node_tree.nodes.get("Principled BSDF")
    p.inputs['Base Color'].default_value=col
    p.inputs['Metallic'].default_value=code[1] if len(code)>1 else 0
    p.inputs['Roughness'].default_value=code[2] if len(code)>2 else .51
    if len(code)>3:
        p.inputs['Emission Color'].default_value=col
        p.inputs['Emission Strength'].default_value=code[3]
    return m
def finish(o,c,b=0,r=(0,0,0),sides=3):
    if b:
        m=o.modifiers.new('Fillet','BEVEL')
        m.width=b; m.segments=sides
        m.limit_method='ANGLE';m.harden_normals=True
        m=o.modifiers.new('Normals','WEIGHTED_NORMAL');m.keep_sharp=True
        for poly in o.data.polygons: poly.use_smooth=True
    o.data.materials.append(mat(c));o.rotation_euler=r;return o
def box(pos,size,c,b=.012,r=(0,0,0),sides=3):
    bpy.ops.mesh.primitive_cube_add(size=1,location=pos)
    o=bpy.context.object
    for v in o.data.vertices:
        v.co.x*=size[0]; v.co.y*=size[1]; v.co.z*=size[2]
    return finish(o,c,min(b,min(size)*.46),r,sides)
def cyl(pos,rad,h,c,b=.008,r=(0,0,0),verts=32,rt=None):
    bpy.ops.mesh.primitive_cone_add(radius1=rad,radius2=rad if rt is None else rt, depth=h,location=pos, vertices=verts)
    return finish(bpy.context.object,c,min(b,h*.46,rad*.46),r)
def pipe(p,q,rad,c,b=.002):
    p,q=Vector(p),Vector(q);d=q-p
    return cyl((p+q)/2,rad,d.length,c,b,d.to_track_quat('Z','Y').to_euler())
def mesh(v,f,c,b=0):
    m=bpy.data.meshes.new("shape")
    m.from_pydata(v,[],f);m.update()
    o=bpy.data.objects.new('shape',m)
    scene.collection.objects.link(o)
    return finish(o,c,b)
def yz(pri,side):
    x,y,z=pri
    return (x,y,z) if side==0 else (y,x,z)
def plate(pos,size,c,side=0,b=.002,tilt=0):
    return box(yz(pos,side),yz(size,side),c,b,(tilt,0,0) if side else (0,-tilt,0))
def tag(x,y,z,w,h,side=0):
    plate((x,y,z),(w,.008,h),white,side)
    for i in range(4):
        tw=w*(.37 if i==0 else (.25 if i==2 else .3))
        plate((x-w*.43+tw*.5,y-.005,z+h*(.315-i*.169)),(tw,.003,h*(.095 if i==0 else .047)),dark,side,0)
    for i,ww in enumerate([.03,.05,.015,.027,.015,.047,.03]):
        plate((x+w*(.032+i*.062),y-.005,z+h*.12),(w*ww,.003,h*.51),dark,side,0)
    plate((x,y-.005,z-h*.338),(w*.86,.003,h*.115),dark,side,0)
def warning(x,y,z,w,side=0):
    plate((x,y,z),(w,.006,w),orange,side)
    plate((x,y-.004,z-w*.305),(w*.73,.004,w*.104),dark,side,0)
    for d in [-1,1]:
        plate((x+w*.174*d,y-.004,z-w*.034),(w*.086,.004,w*.36),dark,side)
        for s in [-1,1]:
            plate((x+w*(.174*d+.056*s),y-.004,z+w*.198),(w*.24,.004,w*.075),dark,side,.001,-s*.9)
def bolts(x,y,z,side=0,rad=.022):
    for col,dy,r in [(dark,0,1.22),(silver,-.004,1)]:
        cyl(yz((x,y+dy,z),side),rad*r,.009,col,.002,(0,pi/2,0) if side else (pi/2,0,0),8)
dark='1a2534 .35 .37'
navy='254067 .35 .42'
steel='485f75 .44 .42'
silver='a4b7c1 .65 .33'
white='fffaf0'
orange='ff6b0a'
yellow='ffc336'
wood=['c17632','d08236','d68d48','e19b56','cf8544','de9842']
def crate():
    box((0,0,.57),(1.035,1.035,1.04),'7d3c1f',.02)
    for side in [0,1]:
        for i in range(5):
            plate((0,-.524,.57+(i-2)*.194),(1.015,.045,.187),wood[(i+2*side)%6],side,.009)
        for sign in [-1,1]:
            plate((sign*.533,-.527,.57),(.132,.134,1.12),'e39842',side,.011)
            plate((0,-.562,.57+sign*.496),(.94,.086,.125),'e6a44a',side,.01)
            for v in [-1,1]:
                plate((sign*.505,-.604,.57+v*.476),(.211,.019,.167),steel,side,.007)
                plate((sign*.588,-.605,.57+v*.384),(.037,.019,.072),steel,side,.005)
                bolts(sign*.542,-.617,.57+v*.484,side,.024)
                bolts(sign*.458,-.617,.57+v*.484,side,.018)
            plate((sign*.413,-.607,.57-.497),(.054,.01,.115),orange,side)
        # Underbraces split halfway to retain crossed joinery
        a=atan2(.775,.846)
        for sign in [-1,1]:
            plate((sign*.243,-.569,.57-sign*.221),(.476,.071,.127),'e9a245',side,.009,-a)
        plate((0,-.57,.57),(1.149,.075,.134),'ffbc58',side,.009,a)
        for sign in [-1,1]:
            for sign2 in [-1,1]:
                bolts(sign*.363,-.608,.57+sign2*.337,side,.013)
        if side==0:
            tag(.223,-.618,.746,.265,.159)
            warning(-.018,-.556,.302,.15)
        else:
            warning(-.052,-.623,.57,.155,1)
        for sign in [-1,1]:
            plate((sign*.533,-.601,.387),(.13,.008,.072),orange,side)
            plate((sign*.533,-.601,.449),(.13,.008,.03),orange,side)
    for i in range(5):
        box(((i-2)*.192,0,1.08),(.187,1.03,.05),wood[(i+1)%6],.008)
    for s in [-1,1]:
        box((s*.535,0,1.069),(.122,.931,.1),'f0aa4c',.012)
        box((0,s*.532,1.069),(.928,.126,.1),'eca24b',.012)
        box((s*.215,0,1.107),(.063,.924,.012),'99531f',.002)
        box((s*.215,0,1.115),(.056,.93,.011),'f78b18',.002)
        for t in [-1,1]:
            box((s*.506,t*.506,1.125),(.2,.2,.024),steel,.007)
            cyl((s*.54,t*.54,1.14),.024,.01,silver,.004,verts=8)
    box((0,.15,1.11),(.295,.227,.017),white,.002)
    for i in range(10):
        box((-.12+i*.026,.161,1.12),(.009 if i%3 else .018,.15,.006),dark,.001)
    box((0,.065,1.12),(.255,.011,.006),dark,0)
def pallet(width):
    for i in [-1,0,1]:
        x=i*(width/2-.105)
        box((x,0,.022),(.19,width,.044),'be7439',.007)
        for j in [-1,0,1]:
            box((x,j*(width/2-.095),.10),(.17,.17,.115),wood[(i+j)%6],.009)
    for i in range(7):
        y=(i-3)*width/7
        box((0,y,.184),(width,width*.128,.061),wood[(i+3)%6],.009)
        for s in [-1,1]:
            cyl((s*(width/2-.095),y,.215),.013,.006,steel,.001,verts=10)
def carton(x,y,b,w,d,h,col,tape='ba7135',lab=True,up=False,tw=.16):
    z=b+h/2
    box((x,y,z),(w,d,h),col,.014)
    box((x,y,z+.004),(w*tw,d+.009,h+.006),tape,.007)
    box((x,y,b+h+.008),(w*.012,d-.012,.005),'774729',.001)
    if lab:
        tag(x+w*.242,y-d/2-.006,b+h*.69,w*.33,min(h*.38,w*.22))
    if up: warning(y-d*.227,x-w/2-.006,b+h*.59,min(d*.34,h*.47),1)
    else:
        tag(y-d*.141,x-w/2-.006,b+h*.61,d*.4,min(h*.33,d*.3),1)
def stack():
    pallet(1.54)
    carton(-.349,-.351,.218,.711,.683,.641,'e3a04c','a4632b',True,True)
    carton(.36,-.354,.218,.655,.667,.604,'d28c48','ffd77f')
    carton(.266,.328,.218,.825,.662,.604,'f1c16d','d69947')
    carton(-.435,.342,.218,.524,.686,.64,'dd924e','f7c176')
    carton(-.298,.108,.862,.689,.953,.628,'c47c39','f4b85f')
    carton(.362,-.152,.83,.55,.872,.424,'efad55','ad6230',True,True)
    tag(.25,.313,.566,.204,.112,1)
    box((-.467,.34,1.501),(.205,.26,.008),white,.003)
    for i in range(6):
        box((-.49,.237+i*.021,1.506),(.104,.009,.004),dark,.001)
    for i in range(7):
        box((-.533+i*.021,.417,1.506),(.015 if i%2 else .009,.065,.004),dark,.001)
    warning(-.499,-.701,.60,.160)
    plate((.505,-.689,.316),(.125,.01,.048),'f54728',0)
    plate((-.495,-.375,1.064),(.147,.01,.07),'f54728',0)
def cone():
    box((0,0,.037),(.6,.6,.074),dark,.035,sides=5)
    box((0,0,.078),(.545,.545,.045),orange,.022,sides=5)
    cyl((0,0,.104),.249,.051,orange,.015,verts=48)
    def cr(z):return .247-.242*(z-.108)
    orc='ff5002 .1 .35';wo='fff9fa 0 .35 .18'
    for l,h,col in [(.116,.34,orc),(.34,.461,wo),(.461,.575,orc),(.575,.678,wo),(.678,.81,orc)]:
        cyl((0,0,(l+h)/2),cr(l),h-l,col,.001,rt=cr(h),verts=48)
    cyl((0,0,.806),.083,.03,orc,.008)
    cyl((0,0,.816),.05,.013,dark,.001)
    for d in [-1,1]:
        for t in [-1,1]:cyl((d*.229,t*.229,.1),.018,.008,steel,.002,verts=10)
def cargo():
    blue='136bd1 .22 .3'; bright='229afa .2 .32'; deep='074086 .28 .39'
    box((0,0,.51),(1.216,1.216,.934),deep,.064)
    box((0,0,.46),(1.234,1.234,.721),blue,.045)
    box((0,0,.769),(1.244,1.244,.056),dark,.012)
    box((0,0,.874),(1.257,1.257,.145),bright,.025)
    box((0,0,.949),(1.096,1.096,.08),blue,.024)
    for axis in [0,1]:
        plate((0,-.614,.39),(.855,.043,.503),deep,axis,.021)
        for k in range(5):
            plate(((k-2)*.158,-.63,.392),(.08,.04,.39),blue,axis,.018)
        plate((0,-.642,.689),(.432,.041,.14),dark,axis,.017)
        plate((0,-.66,.712),(.339,.038,.05),steel,axis,.009)
        plate((0,-.666,.719),(.209,.03,.037),silver,axis,.007)
        for s in [-1,1]:
            plate((s*.491,-.614,.459),(.104,.068,.724),navy,axis,.014)
            plate((s*.49,-.65,.637),(.111,.019,.171),silver,axis,.007)
            plate((s*.49,-.655,.71),(.13,.022,.042),dark,axis,.009)
            plate((s*.49,-.647,.451),(.067,.022,.087),yellow,axis,.004)
            plate((s*.49,-.647,.358),(.067,.022,.046),yellow,axis,.004)
            plate((s*.49,-.647,.296),(.067,.022,.022),yellow,axis,.003)
            for h in [.105,.891]:
                plate((s*.541,-.62,h),(.2,.063,.188),steel,axis,.024)
                bolts(s*.553,-.657,h,axis,.023)
        plate((0,-.657,.400),(.32,.035,.234),navy,axis,.016)
        for k in [-1,0,1]:
            plate((k*.086,-.676,.413),(.045,.012,.111),('71fafe',.1,.3,1.2) if axis==0 else silver,axis,.003,1.005)
        for s in [-1,1]:
            plate((s*.307,-.642,.875),(.22,.023,.066),blue,axis,.009)
            plate((s*.307,-.657,.875),(.147,.01,.029),'46e8ff .1 .3 1.6',axis)
    for i in [-1,1]:
        for j in [-1,1]:
            box((i*.539,j*.539,.09),(.218,.218,.175),dark,.023)
            box((i*.539,j*.539,.89),(.218,.218,.22),steel,.023)
            cyl((i*.539,j*.539,1.001),.037,.016,silver,.005,verts=8)
        box((i*.34,0,.978),(.105,.957,.061),bright,.024)
    box((0,0,.989),(.571,.795,.027),deep,.012)
    box((0,0,1.003),(.416,.554,.024),navy,.009)
    for k in [-1,0,1]:
        box((0,k*.14,1.017),(.294,.069,.019),yellow,.007,(0,0,.61))
def barrier():
    for x in [-.686,.686]:
        box((x,0,.052),(.256,.5,.104),dark,.022)
        box((x,0,.125),(.187,.346,.073),steel,.014)
        box((x,0,.306),(.101,.134,.438),steel,.008)
        box((x,0,.751),(.141,.136,.284),dark,.011)
        cyl((x,0,.825),.091,.041,dark,.01)
        cyl((x,0,.886),.074,.125,'ff6700 .18 .26 1.15',.019,rt=.062)
    box((0,0,.311),(1.707,.096,.087),orange,.01)
    box((0,0,.601),(1.8,.187,.399),dark,.021)
    box((0,-.001,.609),(1.764,.215,.336),'ff4806',.014)
    for s in [-1,1]:
        for i in range(5):
            x=(i-2)*.336;z=.608;a=.082;b=.16;k=.106
            mesh([(x-a-k,s*.109,z-b),(x+a-k,s*.109,z-b),(x+a+k,s*.109,z+b),(x-a+k,s*.109,z+b)],[(0,1,2,3)],'fffef4 .16 .41 .12')
        box((s*.866,-.014,.6),(.068,.233,.404),dark,.012)
        for h in [.476,.73]:bolts(s*.866,-.133,h,0,.015)
def plant():
    random.seed(617)
    porcelain='e8faff .06 .3'
    cyl((0,0,.047),.212,.094,steel,.02,verts=48)
    cyl((0,0,.247),.229,.427,porcelain,.023,verts=48,rt=.305)
    cyl((0,0,.409),.304,.031,'f3952c',.006,verts=48)
    cyl((0,0,.455),.317,.069,white,.014,verts=48)
    cyl((0,0,.487),.269,.018,'512b1c',.003,verts=48)
    for i in range(15):
        a=random.random()*2*pi
        r=random.uniform(.138,.247)
        cyl((cos(a)*r,sin(a)*r,.506),random.uniform(.012,.029),.028,random.choice(['634122','976741','412414']),.008,verts=7)
    colors=['197b43','2e9a47','78bc31','5ab842','219359','087d54','58b648','479938','6fc646']
    for i in range(23):
        a=i*2.4
        c=random.choice(colors[1:]) if i>8 else random.choice(colors[:6])
        p=Vector((cos(a),sin(a),0));s=Vector((-sin(a),cos(a),0));z=Vector((0,0,1))
        ll=i/23
        h=.54+.34*ll+random.uniform(-.04,.04)
        length=.307-.197*ll+random.uniform(-.03,.03)
        wd=.091+random.uniform(-.02,.043)
        arch=.23-.135*ll
        base=p*(.075+random.uniform(-.05,.03))+z*.482
        joint=base+p*(.044-.026*ll)+z*(h*.32)
        pipe(base,joint,.015,'4c8c33')
        v=[];f=[];line=[]
        count=9
        for k in range(count):
            t=k/(count-1)
            size=.01+sin(t*pi)**.68
            mid=joint+p*length*t+z*(h*.68*t+arch*4*t*(1-t)-.29*(1-ll)*t)
            line.append(mid+z*.003)
            for y in [-1,0,1]:
                v.append(mid+s*y*wd*size+z*abs(y)*size*.038-p*size*abs(y)*.041)
            if k>0:
                for j in [0,1]:
                    idx=(k-1)*3+j
                    f.append((idx,idx+3,idx+4,idx+1))
        o=mesh(v,f,c)
        for face in o.data.polygons:face.use_smooth=True
        mod=o.modifiers.new('Thickness','SOLIDIFY');mod.thickness=.006
        vv=[]
        for a,b in enumerate(line):
            v0=s*(.002+.006*(1-a/len(line)))
            vv.extend([b-v0,b+v0])
        mesh(vv,[(i,i+2,i+3,i+1) for i in range(0,len(vv)-2,2)],'99ce4f')
def barrels():
    pallet(1.38)
    for i in [-1,1]:
        for j in [-1,1]:
            x,y,b=i*.327,j*.327,.213
            color='fbb514 .22 .32' if i*j>0 else '1368b5 .33 .31'
            rim='f9981d .28 .39' if i*j>0 else '205798 .39 .31'
            cyl((x,y,b+.50),.304,.987,color,.027,verts=48)
            for z in [.053,.346,.658,.951]:
                cyl((x,y,z+b),.318,.052,rim,.014,verts=48)
            for z in [.025,.989]:
                cyl((x,y,z+b),.313,.044,steel,.01,verts=48)
            cyl((x,y,b+1.004),.288,.023,rim,.009,verts=48)
            cyl((x,y,b+1.018),.264,.009,color,.001,verts=48)
            for t in [-1,1]:
                rr=.05 if t==1 else .034
                cyl((x+.158*t,y+.13*t,b+1.027),rr,.029,silver,.01,verts=8)
                cyl((x+.158*t,y+.13*t,b+1.039),rr*.57,.023,dark,.006,verts=8)
            if j<0:
                for n in [0,1]:
                    bb=.302 if n==0 else .308
                    box((x,y-bb,b+.503),(.159-.023*n,.013,.159-.023*n),dark if n==0 else white,.004,(0,pi/4,0))
                cyl((x,y-.317,b+.508),.05,.012,dark,.002,(pi/2,0,0),6)
                box((x,y-.318,b+.506),(.046,.012,.037),orange,.003,(0,pi/4,0))
            if i<0:
                tag(y,x-.305,b+.51,.177,.112,1)
def rack():
    bright='ff6e03 .14 .34';ink='164486 .41 .35';mid='245b98 .24 .33'
    for i in [-1,1]:
        for j in [-1,1]:
            x,y=i*.916,j*.419
            box((x,y,.048),(.167,.159,.096),dark,.018)
            box((x,y,.88),(.115,.108,1.736),ink,.014)
            box((x,y,1.722),(.122,.121,.058),steel,.011)
            box((x,y,.14),(.132,.133,.112),bright,.011)
            if j<0:
                for k in range(14):
                    box((x,y-.055,.239+k*.106),(.032,.009,.05),dark,.003)
            if i<0:
                for k in range(14):
                    box((x-.061,y,.239+k*.106),(.006,.036,.053),dark,.002)
        for z in [.17,.92,1.629]:
            box((i*.918,0,z),(.088,.816,.087),mid,.009)
        for k in range(2):
            box((i*.916,0,.544+k*.721),(.062,.956,.063),mid,.009,((1-k*2)*.717,0,0))
    for k,z in enumerate([.186,.917,1.641]):
        box((0,0,z),(1.86,.819,.05),steel,.008)
        for j in [-1,1]:
            box((0,j*.427,z), (1.881,.099,.111),bright,.012)
            if j<0:
                for i in [-1,1]:
                    box((i*.859,j*.447,z),(.162,.099,.117),bright,.009)
                    bolts(i*.872,-.503,z,0,.017)
                tag(.4,-.482,z,.179,.075)
        if k==2:
            for j in range(6):box((0,-.314+j*.125,1.669),(1.763,.034,.017),silver,.005)
    carton(-.413,-.046,.213,.781,.627,.532,'d59b59','eaaf54',True,True)
    carton(.403,-.063,.213,.789,.667,.612,'e19047','b66834')
    carton(-.559,-.079,.944,.52,.581,.571,'f2b867','f8d492')
    carton(.037,-.091,.944,.585,.618,.38,'d38532','ffbf60',True,True)
    carton(.575,-.086,.944,.416,.694,.488,'dba360','ca7d42',False)
    plate((.594,-.438,1.234),(.119,.012,.082),'ff4200')
