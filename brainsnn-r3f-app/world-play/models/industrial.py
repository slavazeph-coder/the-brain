"""Build the original 13 m × 8 m industrial training stage in Blender 4.x.

Run from this directory with Blender (NumPy included) and ImageMagick:
    blender -b -t 4 -P industrial.py -- 100 48
    convert stage100.png -quality 92 sector.webp
The last two arguments control output scale in percent and Cycles samples.
Set STAGE_FONT to a Barlow Condensed Bold TTF to reproduce the lettering
on other machines. Blender's built-in font is used when unavailable.
"""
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
        path=m.node_tree.nodes.new("ShaderNodeLightPath")
        control=m.node_tree.nodes.new("ShaderNodeMath");control.operation="MULTIPLY"
        control.inputs[1].default_value=emit
        m.node_tree.links.new(path.outputs["Is Camera Ray"],control.inputs[0])
        m.node_tree.links.new(control.outputs[0],p.inputs['Emission Strength'])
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
fontfile=os.getenv('STAGE_FONT','/usr/share/fonts/truetype/artifacts/barlow-condensed/BarlowCondensed_700Bold.ttf')
font=bpy.data.fonts.load(fontfile) if os.path.isfile(fontfile) else None
def txt(x,z,h,msg,size,m,wall=True):
    t=bpy.data.curves.new('text','FONT');t.body=msg;t.align_x='CENTER';t.align_y='CENTER';t.size=size;t.space_character=1.04
    if font:t.font=font
    o=bpy.data.objects.new('text',t);C.objects.link(o);o.location=(x,-z,h);o.rotation_euler=(pi/2 if wall else 0,0,0);return add(o,m)
# A procedurally generated loading bay. Global slab texture coordinates in metres.
import numpy as np
rng=np.random.default_rng(32)
def concrete():
    per=164
    w=per*13;d=per*8
    x=np.arange(w,dtype='f')[None,:]/per;z=np.arange(d,dtype='f')[:,None]/per
    def noise(grid):
        a=rng.normal(size=(2+int(d/grid),2+int(w/grid))).astype('f')
        def interpolate(p):
            co=p*per/grid
            i=co.astype('i')
            v=co-i;v=(v*v*(3-2*v)).astype('f')
            return i,v
        i,s=interpolate(x);j,t=interpolate(z)
        return (a[j,i]*(1-s)+a[j,i+1]*s)*(1-t)+(a[j+1,i]*(1-s)+a[j+1,i+1]*s)*t
    grit=noise(1)
    fleck=noise(2)
    mung=noise(11)
    splash=noise(45)
    patch=noise(132)
    tone=0.95+grit*.086+fleck*.03+mung*.03+splash*.037+patch*.037
    # Broom finish / aggregates / pitting and control joints.
    tone-=np.maximum(grit-1.6,0)*.25
    for i,seam in [(x,3.25),(z,8/3)]:
        delta=np.abs((i+fleck*.002+seam/2)%seam-seam/2)
        tone-=.51*(delta<.008)+.092*(delta<.016)+.05*(delta<.031)
        tone+=.074*((i+fleck*.003)%seam<.02)
    def edge(m,r):return np.clip(m/r,0,1)
    wear=np.minimum(np.minimum(x,13-x),np.minimum(z,8-z))
    tone-=.31*(1-edge(wear+fleck*.026+mung*.055,.55))
    color=tone[:,:,None]*np.array([.165,.184,.205],dtype='f')
    def paint(mask,swatch,opacity=.98):
        ratio=np.clip(.92+.20*grit+.17*fleck+.09*splash+.12*mung,0,1) * mask * opacity
        color[:]+=ratio[:,:,None]*(tone[:,:,None]*np.array(srgb(swatch),dtype='f')-color)
    def dash(x,z,wide,deep):return (abs(x)<wide/2)&(abs(z)<deep/2)
    # loading lane
    for side in (-1,1):
        paint(dash(x-7.24+1.7*side,z-3.28,.089,6.12),'FFBF19')
        paint(dash(x-7.24+1.58*side,z-3.28,.025,6.12),'FFBF19')
        paint(dash(x-7.24+1.34*side,z-6.28,.80,.075),'FFBF19')
        paint(dash(x-7.24+1.25*side,z-3,.066,4.4)&((z%.58)<.27),'FFF5DE')
    for x0,z0,a,b in [(2.11,1.27,3.58,1.74),(11.16,1.39,2.96,2),(11.34,6.6,2.64,2),(2.17,6.74,3.44,1.85)]:
        for sign in (-1,1):
            paint(dash(x-x0+sign*a/2,z-z0,.078,b),'FFF6DF')
            paint(dash(x-x0,z-z0+sign*b/2,a,.078),'FFF6DF')
            for s in (-1,1):
                paint(dash(x-x0+sign*a/2,z-z0+s*(b/2-.2),.115,.51),'FFB510')
                paint(dash(x-x0+sign*(a/2-.2),z-z0+s*b/2,.51,.115),'FFB510')
    paint(dash(x-7.25,z-.44,3.27,.49),'22272A')
    paint(dash(x-7.25,z-.44,3.27,.49)&(((x+z*.58)%.43)<.23),'FFBF12')
    for i in [0,1,2,3,4,5,6,7]:
        paint(dash(x-12.67,z-i-.5,.072,.94),'E6D9C6')
    for i in [0,1,2,3]:
        paint(dash(x-7.26,z-7.42+i*.19,.77,.076),'FFBC25')
    # tire scuffs
    def track(r,L,axis,weight=.265):
        q=r+.006*fleck+.009*mung
        streak=(abs(q)<.089)&(abs(q)>.006)&(L)
        strength=streak*edge(.64+grit*.08+.1*mung+.13*splash+.13*patch,.82)*weight
        strength*=1-.37*((axis+q*.25)%.075<.01)
        color[:]*=1-strength[:,:,None]
    for m in [-.61,.61]:
        track(x-7.22-m,z<4.77,z,.245)
        track(np.sqrt((x-4.3)**2+(z-2.52)**2)-2.92-m,(x>=4.3)&(z>=2.52),np.arctan2(z-2.52,x-4.3)*3)
        track(z-5.44-m,x<4.32,x)
        track(z-4.23-m,x>7.55,x,.245)
        track(np.sqrt((x-9.72)**2+(z-1.8)**2)-2.5-m,(x<=9.72)&(z>=1.8),np.arctan2(z-1.8,x-9.72)*2.5,.21)
    # Marks left by rubber on the polished epoxy
    for n in range(78):
        position=rng.uniform(.8,12.2);depth=rng.uniform(.6,7.4)
        phi=rng.uniform(0,math.pi)
        j0=int(max(0,depth-.7)*per);j1=int(min(8,depth+.7)*per)
        i0=int(max(0,position-.7)*per);i1=int(min(13,position+.7)*per)
        dx=x[:,i0:i1]-position;dz=z[j0:j1,:]-depth
        v=dx*math.cos(phi)+dz*math.sin(phi);r=-dx*math.sin(phi)+dz*math.cos(phi)
        margin=np.abs(r+v*v*.23+fleck[j0:j1,i0:i1]*.0018)
        skid=(margin<rng.uniform(.006,.017))*(abs(v)<rng.uniform(.06,.42))*(.17+.09*grit[j0:j1,i0:i1])
        color[j0:j1,i0:i1]*=1-skid[:,:,None]
    # Sun patches cast by the window bays and overhead clerestory
    def window(lateral,distance):
        def limit(a,r):return edge(r-abs(a),.072)
        t=limit(lateral,1.44)*limit(distance,1.17)
        t*=1-.89*limit((lateral+.36)%.72-.36,.079)
        t*=1-.9*limit(distance,.097)
        return t
    for off in [1.93,5.19]:
        beam=window(z-(13-x)*.32-off,(13-x)-2.59)
        color[:]*=1+beam[:,:,None]*np.array([1.89,1.76,1.29],dtype='f')
    rgba=np.ones((d,w,4),dtype='f');rgba[:,:,:3]=color
    slab=bpy.data.images.new('loading-bay',width=w,height=d,float_buffer=True)
    slab.colorspace_settings.name='Non-Color'
    slab.pixels.foreach_set(rgba.ravel());slab.update()
    m=mat('777779',0,.095)
    n=m.node_tree.nodes;link=m.node_tree.links.new
    geom=n.new('ShaderNodeNewGeometry')
    mult=n.new('ShaderNodeVectorMath');mult.operation='MULTIPLY'
    mult.inputs[1].default_value=(1/13,-1/8,1)
    link(geom.outputs['Position'],mult.inputs[0])
    tt=n.new('ShaderNodeTexImage');tt.image=slab;tt.extension='EXTEND'
    link(mult.outputs[0],tt.inputs[0])
    p=n.get('Principled BSDF');p.inputs['Roughness'].default_value=.58
    link(tt.outputs[0],p.inputs['Base Color'])
    return m
dark='1E272D';black='101A22';navy='263845';steel=mat('758186',0,.48);mid='53646C';rim='AFB9BA';pale='C8CECD';lightgrey='DFE5E4'
amber='FFAD16';orange='C03716';gold='FFB323';yellow='F9B81E'
ice=mat('A2E9F9',2);white=mat('FFFFDD',6);hot=mat('FFA71C',3)
box(6.5,4,-.074,13.06,8.06,.147,concrete(),.004)
# Foundation
box(6.5,4,-.36,13.45,8.45,.48,'151F29',.036)
box(6.5,4,-.247,13.46,8.46,.24,navy,.025)
box(6.5,4,-.105,13.42,8.42,.126,mid,.011)
for long in [True,False]:
    N=13 if long else 8
    def edge(u,q,h,w,d,t,m,b=.003):
        return box(u if long else -q,8+q if long else u,h,w if long else d,d if long else w,t,m,b)
    edge(N/2,.109,-.018,N+.42,.18,.04,steel)
    edge(N/2,.222,-.08,N+.43,.046,.084,'56676C')
    edge(N/2,.222,-.525,N+.43,.046,.04,'56676C')
    for i in range(N):
        edge(i+.5,.24,-.327,.976,.035,.31,'283641',.005)
        for k in [-.408,.408]:
            edge(i+.5+k,.265,-.255,.037,.021,.037,steel)
            edge(i+.5+k,.265,-.407,.037,.021,.037,steel)
        if i in [1,N-2]:
            edge(i+.5,.262,-.315,.642,.04,.115,black)
            edge(i+.5,.289,-.315,.574,.025,.055,ice)
        edge(i+.5,.108,.001,.93,.022,.009,dark)
    for i in [0,N]:
        edge(i,.22,-.289,.31,.105,.554,dark)
        edge(i,.216,-.059,.317,.115,.11,gold)
        edge(i,.086,.006,.317,.25,.019,gold)
# Structural steel girts and corrugated siding
box(6.5,-.201,1.188,13.55,.36,2.37,'B7C0C1',.008)
box(13.19,4,1.188,.36,8.51,2.37,'B7C0C1',.008)
for i in range(97):
    x=i*.133
    if x<3.72 or x>8.97:box(x,.003,1.38,.056,.076,1.79,'CFD3D2',.006)
for i in range(50):box(12.996,.156*i,1.38,.064,.066,1.79,'CDD3D2',.006)
for h,a,b,m in [(0.25,.456,.50,'435462'),(.518,.46,.09,'344955'),(.574,.455,.04,amber),(2.25,.48,.183,navy),(2.372,.52,.051,steel)]:
    box(6.5,-.11,h,13.55,a,b,m,.012)
    box(13.11,4,h,a,8.49,b,m,.012)
for k in range(5):
    x=[.01,3.57,5.53,8.983,12.965][k]
    box(x,.02,1.18,.139,.41,2.38,steel)
    box(x,.233,1.18,.278,.069,2.37,'344956')
    box(x,.232,.415,.298,.106,.758,dark)
    for j in range(3):
        box(x,.29,.192+j*.211,.289,.009,.108,gold,.001)
    for h in [1.95,2.091]:
        for s in [-1,1]:box(x+.086*s,.271,h,.033,.02,.036,steel,.004)
    box(x,-.103,2.417,.333,.556,.039,'8A979A')
    box(x,.29,.041,.401,.29,.074,dark,.011)
for z in [2.987,5.943,8]:
    box(12.984,z,1.18,.42,.151,2.38,steel)
    box(12.77,z,1.18,.066,.282,2.35,'344956')
    box(12.77,z,.431,.099,.311,.872,amber,.008)
    for h in [.213,.582]:box(12.714,z,h,.018,.304,.132,dark,.005)
    box(13.118,z,2.417,.541,.326,.039,'8A979A')
# Roller shutter
box(7.26,.046,1.055,3.34,.12,2.11,dark,.012)
for i in range(24):
    box(7.26,.113,.119+.08*i,2.966,.047,.076,'7B868B',.006)
    if i%4==0:box(7.26,.137,.096+i*.08,2.945,.031,.011,'9BA4AA',.003)
for x in [5.738,8.772]:
    box(x,.142,1.053,.105,.153,2.136,steel,.006)
    for y in [.041,.748,1.827]:box(x,.223,y,.078,.018,.053,mid,.003)
for i in range(4):
    x=6.171+.722*i
    box(x,.157,1.229,.674,.065,.27,dark,.021)
    box(x,.194,1.229,.62,.006,.195,mat('577483',.43),.008)
    box(x,.203,1.294,.605,.009,.017,'BCC1B2',.001)
box(7.26,.151,.085,2.974,.097,.156,black,.018)
box(7.26,.205,.129,2.93,.023,.048,amber,.004)
box(7.26,.148,2.075,3.177,.287,.233,'31414B',.018)
box(7.26,.301,2.076,3.127,.029,.122,mid)
for x in [5.963,8.531]:
    tube((x,.446,0),(x,.446,.789),.076,gold,.013)
    for a in [.464,.657]:tube((x,.446,a),(x,.446,a+.073),.078,black)
    box(x,.447,.022,.246,.246,.042,'303936')
    tube((x,.283,2.02),(x,.283,2.169),.063,hot)
# Bay marking and switch
box(4.552,.037,1.409,1.642,.12,1.583,'162936')
box(4.552,.1,1.414,1.557,.017,1.498,'F2AD16')
box(4.552,.122,1.404,1.512,.025,1.455,'233B45')
txt(4.551,.14,1.516,'01',1.579,'F9FCED')
txt(4.551,.14,.955,'D O C K',.277,'FFC33F')
for i in [0,1]:
    x=5.199-.213*i
    box(x,.184,.739,.165,.13,.304,steel)
    box(x,.25,.739,.145,.034,.276,'E7D9AE')
    for j in [-1,1]:tube((x,.27,.731+j*.059),(x,.296,.731+j*.059),.035,mat('CA3442' if j<0 else '4CE56C',.54))
# Side facade with double sash window mullions
for cen in [1.528,4.453]:
    box(12.932,cen,1.417,.186,2.59,1.41,dark,.014)
    for i in range(5):
        q=cen+(i-2)*.499
        for j in range(3):
            col=['72949D','A6BFC8','C4E1E9'][j]
            box(12.824,q,.978+j*.429,.057,.456,.382,mat(col,1.41),.003)
            if j==0:box(12.789,q,.945,.018,.45,.027,'47646E',.003)
    box(12.795,cen,.698,.219,2.681,.058,'8B9698')
    light((12.608,cen,1.484),(10,cen+.52,.3),54,2.4,'CCE7FF',1.11)
# Air handlers
for z in [6.484,7.384]:
    box(12.892,z,1.396,.152,.865,1.479,'75858C',.018)
    tube((12.81,z,1.567),(12.727,z,1.567),.382,'31454B')
    tube((12.721,z,1.567),(12.708,z,1.567),.347,'192530')
    for k in range(7):
        a=k*2*pi/7
        b=box(12.694,z+sin(a)*.191,1.567+cos(a)*.191,.026,.081,.221,mid,.021)
        b.rotation_euler[0]=a+.431
    tube((12.689,z,1.567),(12.652,z,1.567),.086,steel)
    for i in range(-5,6):
        run=2*math.sqrt(.35**2-(.061*i)**2)
        box(12.633,z,1.567+i*.061,.015,run,.012,'576468',.001)
    for i in range(5):box(12.796,z,.774+.067*i,.061,.683,.038,'263742',.005)
# Fire mains, galvanized conduit runs, support clamps
for a,b in [(.18,3.425),(9.138,12.779)]:
    for h,r,c in [(1.949,.054,'AD321C'),(2.081,.035,steel),(1.804,.023,mid)]:
        tube((a,.121,h),(b,.121,h),r,c)
        for x in [a+.142,a+1.08,b-.142,b-1.011]:tube((x-.032,.121,h),(x+.032,.121,h),r+.011,navy)
    tube((a+.579,.121,.611),(a+.579,.121,1.901),.048,'AD321C')
    for j in [.723,1.293,1.712]:tube((a+.579,.121,j),(a+.579,.121,j+.046),.063,steel)
    for x in [a+1.178,b-.262]:
        for dx in [-.076,0,.076]:tube((x+dx,.098,.538),(x+dx,.098,1.812),.017,steel,.002)
        box(x,.102,1.07,.353,.117,.401,'5A6A73')
        box(x,.168,1.077,.31,.027,.366,'9DA6A7')
        box(x,.187,1.112,.16,.01,.066,yellow,.002)
    for x in [b-.767]:
        box(x,.114,1.221,.384,.126,.514,dark)
        box(x,.185,1.221,.341,.012,.487,'D9C49B')
        box(x,.197,1.385,.304,.016,.081,'AD321C')
        for k in range(4):box(x,.193,1.056+k*.04,.227,.017,.017,mid,.001)
# Low-profile warm task lights
for x in [1.726,7.26,10.894]:
    box(x,.204,2.257,1.933,.25,.089,'182730')
    box(x,.309,2.217,1.848,.141,.088,white,.021)
    light((x,.371,2.133),(x,.62,.1),39,1.943,'FFF4D9',.34)
S.world=bpy.data.worlds.new('Sky');S.world.use_nodes=True
bg=S.world.node_tree.nodes.get('Background')
bg.inputs[0].default_value=(*srgb('A1C3DA'),1)
bg.inputs[1].default_value=.45
light((-4,6,9),(5,3,0),911,6,'FFF1DF')
light((6,4,10),(6,4,0),456,7,'E3F1FF')
light((13,-2,7),(6,3,0),550,6,'CAE9FF')
sun=bpy.data.lights.new('Sun','SUN');sun.energy=.806;sun.angle=.08;sun.color=srgb('FFEACE')
ob=bpy.data.objects.new("Sun",sun);C.objects.link(ob);ob.rotation_euler=Vector((-3,-1.7,-2.4)).to_track_quat('-Z','Y').to_euler()
cam=bpy.data.cameras.new('Ort');cam.type="ORTHO";cam.ortho_scale=17
ob=bpy.data.objects.new("Camera",cam);C.objects.link(ob);S.camera=ob
offset=Vector((-sin(radians(32)),-cos(radians(32)),math.tan(radians(36))))*21
ob.location=Vector((6.5,-4,.78))+offset;ob.rotation_euler=(-offset).to_track_quat("-Z","Y").to_euler()
S.render.engine='CYCLES';S.cycles.samples=int(sys.argv[-1]);S.cycles.use_denoising=False;S.cycles.max_bounces=3;S.cycles.sample_clamp_indirect=3;S.cycles.sample_clamp_direct=12;S.cycles.use_adaptive_sampling=True;S.cycles.adaptive_threshold=.052
S.view_settings.view_transform="AgX";S.view_settings.look='AgX - High Contrast'
S.render.resolution_x=2380;S.render.resolution_y=1610
S.render.resolution_percentage=int(sys.argv[-2]);S.render.film_transparent=True
S.render.image_settings.file_format='PNG';S.render.filepath=os.path.abspath('stage'+sys.argv[-2]+'.png')
bpy.ops.render.render(write_still=True)
