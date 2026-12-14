import bpy,math,os,random,sys
from mathutils import Vector
from math import sin,cos,radians,pi
bpy.ops.wm.read_factory_settings(use_empty=True)
S=bpy.context.scene
C=S.collection
random.seed(42)
def srgb(col):
    return tuple(((int(col[i:i+2],16)/255+.055)/1.055)**2.4 for i in range(0,6,2))
mats={}
def mat(hex,emit=0,metal=.05):
    if type(hex)!=str:return hex
    k=(hex,emit,metal)
    if k in mats:return mats[k]
    m=bpy.data.materials.new(hex)
    m.use_nodes=True
    p=m.node_tree.nodes.get('Principled BSDF')
    p.inputs['Base Color'].default_value=(*srgb(hex),1)
    p.inputs['Roughness'].default_value=.54
    p.inputs['Metallic'].default_value=metal
    if emit:
        p.inputs['Emission Color'].default_value=(*srgb(hex),1)
        p.inputs['Emission Strength'].default_value=emit
    mats[k]=m
    return m
def add(o,m,b=0):
    o.data.materials.append(mat(m))
    if b:
        mod=o.modifiers.new('Round','BEVEL')
        mod.width=b;mod.segments=3;mod.harden_normals=True
        o.modifiers.new('Normals','WEIGHTED_NORMAL')
    return o
def box(x,z,h,w,d,t,m,b=.014,rot=0):
    mesh=bpy.data.meshes.new("Panel")
    a=w/2;c=d/2;v=t/2
    mesh.from_pydata([(-a,-c,-v),(a,-c,-v),(a,c,-v),(-a,c,-v),(-a,-c,v),(a,-c,v),(a,c,v),(-a,c,v)],[],[(3,2,1,0),(4,5,6,7),(0,1,5,4),(1,2,6,5),(2,3,7,6),(3,0,4,7)])
    o=bpy.data.objects.new('Panel',mesh);C.objects.link(o)
    o.location=(x,-z,h);o.rotation_euler[2]=radians(rot)
    return add(o,m,b)
def tube(a,b,r,m,bevel=.007,N=24):
    st=Vector((a[0],-a[1],a[2]));end=Vector((b[0],-b[1],b[2]));dv=end-st
    bpy.ops.mesh.primitive_cylinder_add(vertices=N, radius=r,depth=dv.length,location=(st+end)/2)
    o=bpy.context.object
    o.rotation_euler=dv.to_track_quat("Z","Y").to_euler()
    return add(o,m,bevel)
def light(pt,tgt,p,s,c,wide=None):
    l=bpy.data.lights.new('studio','AREA');l.energy=p;l.color=srgb(c);l.shape='DISK';l.size=s
    if wide:l.shape='RECTANGLE';l.size_y=wide
    ob=bpy.data.objects.new("light",l);C.objects.link(ob);ob.location=(pt[0],-pt[1],pt[2])
    ob.rotation_euler=(Vector((tgt[0],-tgt[1],tgt[2]))-ob.location).to_track_quat('-Z','Y').to_euler()
font=bpy.data.fonts.load('/usr/share/fonts/truetype/artifacts/barlow-condensed/BarlowCondensed_700Bold.ttf')
def txt(x,z,h,msg,size,m,wall=True):
    t=bpy.data.curves.new('text','FONT');t.body=msg;t.align_x='CENTER';t.align_y='CENTER';t.font=font;t.size=size;t.space_character=1.04
    o=bpy.data.objects.new('text',t);C.objects.link(o);o.location=(x,-z,h);o.rotation_euler=(pi/2 if wall else 0,0,0);return add(o,m)
dark='1A2B40';black='0E1A27';navy='283F5A';steel='617991';mid='425B77';rim='607C92';pale='93ABC2';lightgrey='CEDBE3'
amber='FF9816';orange='F06512';gold='FFB623';yellow='FBC452'
ice=mat('88EFFF',4.5);white=mat('DEFCFF',5);blue=mat('16CDFF',3);hot=mat('FF9629',3)
# hull
box(6.5,4,-.42,13.34,8.34,.44,black,.12)
box(6.5,4,-.245,13.44,8.44,.31,navy,.085)
box(6.5,4,-.114,13.37,8.37,.145,steel,.032)
box(6.5,4,-.065,13.28,8.28,.07,dark,.02)
for X in [True,False]:
    N=13 if X else 8
    def edge(u,q,h,a,c,t,m,b=.012):
        return box(u if X else -q,8+q if X else u,h,a if X else c,c if X else a,t,m,b)
    for i in range(N):
        edge(i+.5,.20,-.35,.976,.1,.355,mid if i%3 else navy,.026)
        edge(i+.5,.256,-.346,.78,.016,.158,dark,.008)
        if i in [1,N-2,6 if X else 4]:
            edge(i+.5,.276,-.326,.71,.025,.065,ice,.008)
        else:
            for k in range(5):edge(i+.3+k*.10,.266,-.346,.046,.014,.112,black,.004)
        edge(i+.5,.07,-.015,.98,.17,.09,rim,.014)
    for u in [0,N]:
        edge(u,.17,-.295,.42,.23,.45,dark,.04);edge(u,.154,-.041,.44,.218,.127,amber,.02)
    for x1 in [.75,N-.75]:
        for k in range(4):
            center=x1+(k-1.5)*.19
            box(center if X else -.066,8.066 if X else center,.035,.107,.221,.008,yellow,.001,32 if X else 122)
# cast tiles
for i in range(13):
    for j in range(8):
        col=random.choice(['61758A','62778E','5F7388','5E738B','667A8E','66798F','61758A'])
        box(i+.5,j+.5,-.044,.988,.988,.088,col,.012)
        for a,b in [(.075,.075),(.925,.925)]:
            box(i+a,j+b,.001,.028,.028,.003,mid,.001)
        if i in [0,12] or j in [0,7]:
            if i==0 or i==12:box(i+(.16 if i==0 else .84),j+.5,.003,.045,.93,.005,'B6C5CC',.001)
            if j==0 or j==7:box(i+.5,j+(.16 if j==0 else .84),.003,.93,.045,.005,'B6C5CC',.001)
for x,z,w,d in [(2.04,1.15,3.25,1.69),(11.74,6.48,1.86,2.2),(11.27,1.35,2.65,2)]:
    for i in [-1,1]:
        for j in [-1,1]:
            box(x+i*(w/2-.235),z+j*d/2,.008,.54,.07,.008,yellow,.001)
            box(x+i*w/2,z+j*(d/2-.197),.008,.07,.39,.007,yellow,.001)
for k in range(11):box(5.94+k*.26,.49,.008,.135,.47,.006,gold,.001,28)
for i in range(8):
    box(5.61,1.02+i*.68,.007,.062,.35,.008,'B4C6CF',.001)
    box(8.93,1.02+i*.68,.007,.062,.35,.008,'B4C6CF',.001)
for x in [1,4,9,12]:
    for k in range(5):box(x-.4+k*.2,7.69,.005,.119,.15,.005,gold,.001,30)
# back wall
box(6.5,-.21,1.12,13.5,.38,2.31,navy,.055)
box(13.21,4,1.12,.38,8.42,2.31,navy,.055)
for i in range(13):
    box(.5+i,-.002,1.13,.973,.083,2.017,mid,.023)
    for zz in [.33,1.95]:box(i+.5,.042,zz,.86,.025,.035,steel,.004)
for i in range(8):
    box(13.015,i+.5,1.13,.085,.975,2.05,mid,.026)
for H in [.135,2.22]:
    box(6.5,-.141,H,13.6,.57,.19,dark,.04); box(13.144,4,H,.57,8.52,.19,dark,.04)
box(6.5,-.141,2.353,13.61,.58,.088,rim,.021);box(13.145,4,2.353,.58,8.55,.088,rim,.021)
for x in [0,3.59,5.53,8.98,12.96]:
    box(x,.035,1.17,.245,.45,2.45,dark,.032);box(x,.266,1.23,.129,.033,1.95,rim)
    box(x,.019,2.384,.38,.62,.096,steel);box(x,.147,.36,.344,.446,.762,navy,.039)
    box(x,.157,.67,.36,.46,.22,amber,.022);box(x,.157,.42,.36,.46,.075,orange,.016)
for j in [2.68,5.825,7.97]:
    box(12.98,j,1.17,.48,.25,2.45,dark,.04);box(12.737,j,1.2,.042,.129,1.95,rim)
    box(13.02,j,2.384,.58,.38,.099,steel)
    box(12.856,j,.36,.444,.355,.72,navy,.039);box(12.843,j,.67,.46,.36,.22,amber,.015)
    box(12.843,j,.42,.46,.36,.075,orange,.015)
# stenciling
box(4.551,.046,1.17,1.55,.04,1.876,navy,.01)
txt(4.55,.071,1.26,'01',1.61,'EFF7F7')
txt(4.55,.071,.643,'S E C T O R',.238,'9FB8D4')
box(4.55,.074,1.874,1.08,.016,.051,amber)
# shutter
box(7.256,.041,1.001,3.238,.162,2.094,black,.027)
for i in range(11):
    box(7.26,.15,.111+i*.171,2.86,.081,.152,steel if i%3 else '566E86',.02)
box(7.26,.202,.139,2.91,.067,.135,'243348')
box(7.26,.227,.213,2.91,.05,.047,amber)
for x in [5.772,8.74]:
    box(x,.15,1.029,.15,.21,2.043,steel,.024)
    box(x,.288,.728,.184,.155,1.445,dark,.03)
    for h in [.345,.617,.889,1.161]:box(x,.299,h,.194,.165,.163,gold,.015)
for x in [6.52,7.98]:
    box(x,.204,1.265,1.174,.074,.294,dark,.024);box(x,.249,1.265,1.085,.041,.207,mat('355977',.34),.016)
    box(x,.271,1.266,.043,.022,.211,dark,.006)
box(7.26,.148,2.05,3.18,.386,.272,dark,.046)
box(7.26,.355,2.047,2.64,.084,.113,white,.022)
light((7.26,.41,1.97),(7.26,.53,.23),75,2.4,'9BF6FF',.23)
for x in [5.86,8.66]:
    box(x,.375,2.061,.18,.084,.123,hot,.023)
    tube((x,.66,.04),(x,.66,.67),.082,amber)
    tube((x,.66,.43),(x,.66,.54),.086,dark)
    tube((x,.66,0),(x,.66,.087),.146,black)
# conduits
for x1,x2 in [(.12,3.43),(9.15,12.77)]:
    for h in [1.82,1.99]:
        tube((x1,.215,h),(x2,.215,h),.066,orange if h==1.82 else amber)
        for x in [x1+.13,x1+.65,x2-.75,x2-.18]:
            tube((x,.215,h),(x+.086,.215,h),.089,steel)
    midx=(x1+x2)/2
    box(midx,.23,2.205,1.87,.34,.165,black,.02);box(midx,.408,2.209,1.583,.03,.086,ice,.013)
    light((midx,.46,2.12),(midx,.9,.4),80,1.6,'68D6FF',.2)
for x in [.94,2.37,9.92,11.23]:
    box(x,.076,1.19,1.186,.116,.88,navy,.025)
    box(x,.138,1.19,1.005,.081,.749,black,.02)
    for i in range(7):box(x,.185,.9+i*.095,.97,.095,.038,steel,.01)
# right window and vents
for x0,a in [(1.35,2.25),(4.24,2.76)]:
    box(12.885,x0,1.36,.19,a,1.286,dark,.036)
    for i in range(4):
        z=x0+(i-1.5)*(a-.11)/4
        for j in range(2):
            box(12.765,z,1.125+j*.499,.074,(a-.11)/4-.046,.454,mat('579AC2' if j==0 else '94D7F7',.84),.008)
    box(12.747,x0,.728,.293,a+.1,.08,rim,.013)
    light((12.59,x0,1.54),(10,x0,.2),134,2.23,'68B8FF',1.15)
for i in [6.35,7.35]:
    box(12.89,i,1.106,.172,.97,1.554,navy,.033)
    tube((12.792,i,1.403),(12.70,i,1.403),.431,steel)
    tube((12.687,i,1.403),(12.66,i,1.403),.385,black)
    for n in range(6):
        j=pi*n/3
        b=box(12.63,i+.225*sin(j),1.404+.225*cos(j),.058,.109,.24,mid,.02);b.rotation_euler[0]=j+.34
    tube((12.64,i,1.404),(12.57,i,1.404),.102,rim)
    for k in range(4):box(12.748,i,.558+.085*k,.124,.761,.051,steel,.006)
tube((12.76,6.046,2.056),(12.76,7.82,2.056),.049,orange)
light((.4,1.8,2.9),(1,1,0),58,1.6,"FFAC60")
# light rig
S.world=bpy.data.worlds.new('Night sky');S.world.use_nodes=True
bg=S.world.node_tree.nodes.get("Background")
bg.inputs[0].default_value=(*srgb('BBDAFF'),1)
bg.inputs[1].default_value=.35
light((-5,6,10),(6,3,0),1300,6,'FFE0B9')
light((7,5,11),(6,4,0),465,7,'CCE0FF')
light((13,-1,8),(6,3,0),590,6,'7EA7FF')
cam=bpy.data.cameras.new('Ort');cam.type="ORTHO";cam.ortho_scale=17
ob=bpy.data.objects.new("Camera",cam);C.objects.link(ob);S.camera=ob
offset=Vector((-sin(radians(32)),-cos(radians(32)),math.tan(radians(36))))*21
ob.location=Vector((6.5,-4,.78))+offset;ob.rotation_euler=(-offset).to_track_quat("-Z","Y").to_euler()
S.render.engine='CYCLES';S.cycles.samples=int(sys.argv[-1]);S.cycles.use_denoising=False;S.cycles.max_bounces=4
S.view_settings.view_transform="AgX";S.view_settings.look='AgX - High Contrast'
S.render.resolution_x=2380;S.render.resolution_y=1610
S.render.resolution_percentage=int(sys.argv[-2]);S.render.film_transparent=True
S.render.image_settings.file_format='PNG';S.render.filepath=os.path.abspath('stage'+sys.argv[-2]+'.png')
bpy.ops.render.render(write_still=True)
