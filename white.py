import bpy,math,sys
from mathutils import Vector
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools.pens.recordingPen import RecordingPen
import pathops
from shapely.geometry import Polygon,LineString,Point
from shapely.ops import unary_union
RES=int(sys.argv[1]);SPP=int(sys.argv[2]);OUT=sys.argv[3]
bpy.ops.wm.read_factory_settings(use_empty=True)
GAIN=float(sys.argv[4]);AMB=float(sys.argv[5]);SUN=float(sys.argv[6])
S=bpy.context.scene; C=bpy.context.collection
def P(x,y,z=0): return Vector(((x-540)/100,(540-y)/100,z/100))
# ---------- materials
def mat(name,base,rough=.4,metal=0,coat=0):
    m=bpy.data.materials.new(name); m.use_nodes=True; b=m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value=(*base,1); b.inputs['Roughness'].default_value=rough; b.inputs['Metallic'].default_value=metal; b.inputs['Coat Weight'].default_value=coat; b.inputs['Coat Roughness'].default_value=.05
    return m
def neon(name,edge,core,strength):
    m=bpy.data.materials.new(name); m.use_nodes=True; t=m.node_tree; b=t.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value=(*[c*.25 for c in edge],1); b.inputs['Roughness'].default_value=.12; b.inputs['Coat Weight'].default_value=1; b.inputs['Coat Roughness'].default_value=.03
    lw=t.nodes.new('ShaderNodeLayerWeight'); lw.inputs['Blend'].default_value=.5
    r=t.nodes.new('ShaderNodeValToRGB'); e=r.color_ramp.elements
    e[0].position=.03; e[0].color=(*core,1); e[1].position=.70; e[1].color=(*[c*.34 for c in edge],1)
    k=e.new(.17); k.color=(*edge,1)
    t.links.new(lw.outputs['Facing'],r.inputs['Fac']); 
    # what the eye sees stays rich in colour, what lights the wall is stronger
    lp=t.nodes.new('ShaderNodeLightPath'); mx=t.nodes.new('ShaderNodeMix'); mx.data_type='FLOAT'
    mx.inputs[2].default_value=strength*GAIN; mx.inputs[3].default_value=1.0
    cm=t.nodes.new('ShaderNodeMix'); cm.data_type='RGBA'; cm.inputs[6].default_value=(*edge,1); t.links.new(lp.outputs['Is Camera Ray'],cm.inputs[0]); t.links.new(r.outputs['Color'],cm.inputs[7]); t.links.new(cm.outputs[2],b.inputs['Emission Color'])
    t.links.new(lp.outputs['Is Camera Ray'],mx.inputs[0]); t.links.new(mx.outputs[0],b.inputs['Emission Strength'])
    return m
TURQ=neon('turq',(0.0,.50,.62),(.35,1,.97),11)
PINK=neon('pink',(.95,.008,.30),(1,.42,.72),9)
CAP=mat('cap',(.012,.012,.014),.28,0,.6); METAL=mat('rail',(.05,.052,.06),.32,1); FACE=mat('face',(.004,.005,.006),.22,0,.5)
# wall with the MOXX stripes
W=bpy.data.materials.new('wall'); W.use_nodes=True; t=W.node_tree; b=t.nodes['Principled BSDF']
tc=t.nodes.new('ShaderNodeTexCoord'); sx=t.nodes.new('ShaderNodeSeparateXYZ'); t.links.new(tc.outputs['Object'],sx.inputs[0])
def M(op,a,bv=None):
    n=t.nodes.new('ShaderNodeMath'); n.operation=op
    for i,v in enumerate((a,bv)):
        if v is None: continue
        if isinstance(v,(int,float)): n.inputs[i].default_value=v
        else: t.links.new(v,n.inputs[i])
    return n.outputs[0]
br=t.nodes.new('ShaderNodeTexBrick'); br.offset=.5
for k,v in {'Scale':1,'Mortar Size':.018,'Mortar Smooth':.35,'Bias':0,'Brick Width':.98,'Row Height':.36}.items(): br.inputs[k].default_value=v
br.inputs['Color1'].default_value=(.78,.78,.79,1); br.inputs['Color2'].default_value=(.86,.86,.87,1); br.inputs['Mortar'].default_value=(.50,.50,.52,1)
t.links.new(tc.outputs['Object'],br.inputs['Vector']); t.links.new(br.outputs['Color'],b.inputs['Base Color'])
nz=t.nodes.new('ShaderNodeTexNoise'); nz.inputs['Scale'].default_value=9; nz.inputs['Detail'].default_value=9; nz.inputs['Roughness'].default_value=.68; t.links.new(tc.outputs['Object'],nz.inputs['Vector'])
hh=M('ADD',M('MULTIPLY',M('SUBTRACT',1.0,br.outputs['Fac']),1.0),M('MULTIPLY',nz.outputs[0],.45))
bp=t.nodes.new('ShaderNodeBump'); bp.inputs['Strength'].default_value=.75; bp.inputs['Distance'].default_value=.045
t.links.new(hh,bp.inputs['Height']); t.links.new(bp.outputs[0],b.inputs['Normal']); b.inputs['Roughness'].default_value=.5
bpy.ops.mesh.primitive_plane_add(size=40); bpy.context.object.data.materials.append(W)
# ---------- builders
def tube(pts,r,m,closed=False):
    cu=bpy.data.curves.new('t','CURVE'); cu.dimensions='3D'; cu.bevel_depth=r/100; cu.bevel_resolution=16; cu.use_fill_caps=True
    s=cu.splines.new('POLY'); s.points.add(len(pts)-1)
    for q,p in zip(s.points,pts): q.co=(*p,1)
    s.use_cyclic_u=closed; s.use_smooth=True; o=bpy.data.objects.new('t',cu); C.objects.link(o); cu.materials.append(m); return o
def cyl(a,b_,r,m): return tube([a,b_],r,m)
def wallpost(x,y,z,r=4.2):
    cyl(P(x,y,0),P(x,y,z),r,CAP); cyl(P(x,y,0),P(x,y,4),r*2.1,CAP)
from fontTools.pens.basePen import BasePen
class Flat(BasePen):
    def __init__(self): super().__init__(None); self.rings=[]
    def _moveTo(self,p): self.rings.append([p])
    def _lineTo(self,p): self.rings[-1].append(p)
    def _curveToOne(self,a,b,c):
        p=self.rings[-1][-1]
        for j in range(1,49):
            u=j/48; self.rings[-1].append(tuple((1-u)**3*p[i]+3*u*(1-u)**2*a[i]+3*u*u*(1-u)*b[i]+u**3*c[i] for i in(0,1)))
def glyphpolys(text,size,cx,base,gap):
    F=instantiateVariableFont(TTFont('m.ttf'),{'wght':900}); G=F.getGlyphSet(); cm=F.getBestCmap(); k=size/F['head'].unitsPerEm
    out=[];x=0
    for ch in text:
        p=pathops.Path(); G[cm[ord(ch)]].draw(p.getPen(glyphSet=G)); p.simplify(fix_winding=True); b0=p.bounds
        fp=Flat(); p.draw(fp); rings=[r for r in fp.rings if len(r)>2]
        polys=sorted([Polygon([((px-b0[0])*k+x,base-py*k) for px,py in r]).buffer(0) for r in rings],key=lambda q:-q.area)
        g=polys[0]
        for q in polys[1:]: g=g.difference(q)
        out.append(g); x+=(b0[2]-b0[0])*k+gap
    from shapely.affinity import translate
    return [translate(g,cx-(x-gap)/2,0) for g in out]
def rnd(g,r): return g.buffer(-r,quad_segs=48).buffer(2*r,quad_segs=48).buffer(-r,quad_segs=48)
Z=36;R=10.6
def loop(ring,startpt,r,m,z,gap,posts):
    L=LineString(ring.coords); n=L.length; s0=L.project(Point(startpt))
    N=int(n/1.1); pts=[]
    for i in range(N+1):
        s=gap/2+(n-gap)*i/N; q=L.interpolate((s0+s)%n); pts.append(P(q.x,q.y,z))
    def bend(p,q,sgn):  # turn the end of the glass back into the wall
        d=(p-q).normalized(); rr=.09; o=[]
        for i in range(1,25):
            a=i/24*math.pi/2; o.append(p+d*rr*math.sin(a)+Vector((0,0,-rr*(1-math.cos(a)))))
        return o
    a=bend(pts[0],pts[1],1); b_=bend(pts[-1],pts[-2],1)
    tube(list(reversed(a))+pts+b_,r,m)
    for e in(a[-1],b_[-1]):
        tube([e+Vector((0,0,.015)),Vector((e.x,e.y,0))],r*1.32,CAP); tube([Vector((e.x,e.y,0)),Vector((e.x,e.y,.05))],r*1.9,CAP)
    for f_ in posts:
        s=gap/2+(n-gap)*f_; q=L.interpolate((s0+s)%n); q2=L.interpolate((s0+s+2)%n); d=(P(q2.x,q2.y)-P(q.x,q.y)).normalized()
        c=P(q.x,q.y,z); tube([c-d*.055,c+d*.055],r*1.28,CAP); cyl(P(q.x,q.y,0),P(q.x,q.y,z),3.2,CAP)
# ---------- MOXX
glyphs=glyphpolys('MOXX',256,540,452,25)
CL={0:(.13,.87),1:(.25,.5,.75),2:(.20,.70),3:(.20,.70)}
for i,g in enumerate(glyphs):
    g=rnd(g,9)
    # black letter body behind the glass
    cu=bpy.data.curves.new('f','CURVE'); cu.dimensions='2D'; cu.fill_mode='BOTH'; cu.extrude=.05; cu.bevel_depth=.012
    for ring in [g.buffer(-2,quad_segs=48).exterior,*g.buffer(-2,quad_segs=48).interiors]:
        co=list(ring.coords)[:-1]; s=cu.splines.new('POLY'); s.points.add(len(co)-1); s.use_cyclic_u=True
        for q,(x,y) in zip(s.points,co): v=P(x,y); q.co=(v.x,v.y,0,1)
    o=bpy.data.objects.new('f',cu); o.location.z=.06; C.objects.link(o); cu.materials.append(FACE)
    bx=g.bounds; 
    start={0:(bx[0]+20,bx[3]),1:((bx[0]+bx[2])/2,bx[3])}.get(i,(bx[0]+28,bx[3]))
    loop(g.exterior,start,R,TURQ,Z,45,CL[i])
    for h in g.interiors: loop(h,((bx[0]+bx[2])/2,bx[3]),R*.92,TURQ,Z,42,(.5,))
# ---------- sound bars: straight tubes with black end caps on two rails
H=[52,88,93,50,115,154,101,100,169,133,50,103,105,62,54]
base=690
for y in ():
    cyl(P(232,y,13),P(848,y,13),4.6,METAL)
    for x in(236,844): cyl(P(x-9,y,13),P(x+9,y,13),8.5,CAP); wallpost(x,y,13)
for i,h in enumerate(H):
    x=274+i*38; top=base-h
    tube([P(x,base-9,30),P(x,top+9,30)],10.6,PINK)
    for y0,y1 in((base+4,base-11),(top-4,top+11)): tube([P(x,y0,30),P(x,y1,30)],12.8,CAP)
    cyl(P(x,base+1,0),P(x,base+1,30),3.4,CAP); cyl(P(x,top,0),P(x,top,30),3.4,CAP)
# ---------- RADIO: one bent glass tube per letter
def arc(cx,cy,rx,ry,a0,a1,n=90): return [(cx+rx*math.cos(math.radians(a0+(a1-a0)*i/n)),cy+ry*math.sin(math.radians(a0+(a1-a0)*i/n))) for i in range(n+1)]
def soft(pts,r=7):
    out=[pts[0]]
    for i in range(1,len(pts)-1):
        a,b0,c=map(Vector,(pts[i-1],pts[i],pts[i+1])); u=(a-b0);v=(c-b0); k=min(r,u.length/2.2,v.length/2.2); p=b0+u.normalized()*k;q=b0+v.normalized()*k
        out+=[tuple((1-t)**2*p+2*t*(1-t)*b0+t*t*q) for t in [j/24 for j in range(25)]]
    return out+[pts[-1]]
T0,B0=764,862; xs=[286,418,556,672,752]
def stroke(pts,r=11.4,z=28,caps=True):
    v=[P(x,y,z) for x,y in pts]; tube(v,r,TURQ)
    if caps:
        for a,b0 in((v[0],v[1]),(v[-1],v[-2])):
            d=(a-b0).normalized(); tube([a-d*.02,a+d*.055],r*1.22,CAP); q=a+d*.02; tube([Vector((q.x,q.y,0)),q],3,CAP)
M0=(T0+B0)/2+4
x=xs[0]; rr=(M0-T0)/2; stroke(soft([(x,B0),(x,T0),(x+38,T0)],11)[:-1]+arc(x+38,T0+rr,rr*1.15,rr,-90,90)+soft([(x+38,M0),(x+20,M0),(x+66,B0)],7)[1:])
x=xs[1]; stroke(soft([(x-4,B0),(x+41,T0-4),(x+86,B0)],15)); stroke([(x+17,B0-29),(x+65,B0-29)],r=9.8,caps=False)
x=xs[2]; ry=(B0-T0)/2; stroke(soft([(x+2,B0-24),(x+2,T0),(x+30,T0)],11)[:-1]+arc(x+34,T0+ry,46,ry,-90,90,110)+[(x+14,B0)])
x=xs[3]; stroke([(x+18,B0),(x+18,T0)])
x=xs[4]; stroke(arc(x+46,(T0+B0)/2,48,ry,102,438,200))
# ---------- the frame: two glass tubes round the sign, turquoise into pink, clamped on steel pipes
CX,CY=540,566
def rrect(h,r,n=60):
    p=[]
    for cx,cy,a0 in((CX+h-r,CY-h+r,-90),(CX+h-r,CY+h-r,0),(CX-h+r,CY+h-r,90),(CX-h+r,CY-h+r,180)): p+=arc(cx,cy,r,r,a0,a0+90,n)
    return p+[p[0]]
def cut(L,s0,s1,n=500): return [tuple(L.interpolate((s0+(s1-s0)*i/n)%L.length).coords[0]) for i in range(n+1)]
def seg(L,s0,s1,m,r,z):
    v=[P(x,y,z) for x,y in cut(L,s0,s1)]; tube(v,r,m)
    for a,b0 in((v[0],v[1]),(v[-1],v[-2])):
        d=(a-b0).normalized(); tube([a-d*.10,a+d*.07],r*1.3,CAP); tube([Vector((a.x,a.y,0)),a],3.6,CAP)
for h,rad,r in((548,118,13.5),(500,82,12.0)):
    L=LineString(rrect(h,rad)); A=L.project(Point(CX-h*.62,CY-h)); B_=L.project(Point(CX+h,CY+h*.46)); g=9
    if A<B_: A+=L.length
    seg(L,B_+g,A-g,PINK,r,46); seg(L,A+g,B_+L.length-g,TURQ,r,46)
for y in (CY-330,base-16,CY+400):
    cyl(P(CX-640,y,20),P(CX+640,y,20),11,METAL)
    for x in(CX-632,CX+632): cyl(P(x-10,y,20),P(x+10,y,20),17,CAP); wallpost(x,y,20,7)
    for sx_ in(-1,1):
        for h in(548,500): x=CX+sx_*h; cyl(P(x,y-15,46),P(x,y+15,46),17.5,CAP); cyl(P(x,y,20),P(x,y,46),6,CAP)
# ---------- light, camera, render
wd=bpy.data.worlds.new('w'); S.world=wd; wd.use_nodes=True; wd.node_tree.nodes['Background'].inputs[0].default_value=(.95,.96,1,1); wd.node_tree.nodes['Background'].inputs[1].default_value=AMB
al=bpy.data.lights.new('a','AREA'); al.energy=SUN; al.size=6; ao=bpy.data.objects.new('a',al); ao.location=(-5,7,7); ao.rotation_euler=(Vector((0,0,0))-ao.location).to_track_quat('-Z','Y').to_euler(); C.objects.link(ao)
cam=bpy.data.cameras.new('c'); co=bpy.data.objects.new('c',cam); C.objects.link(co); S.camera=co; dist=20; co.location=(0,-1.1,dist); tgt=Vector((0,-.26,.15)); co.rotation_euler=(tgt-co.location).to_track_quat('-Z','Y').to_euler(); cam.sensor_width=36; cam.lens=36*dist*0.955/13.0
S.render.engine='CYCLES'; S.cycles.device='CPU'; S.cycles.samples=SPP; S.cycles.use_denoising=True; S.cycles.max_bounces=5; S.cycles.use_adaptive_sampling=True; S.cycles.adaptive_threshold=.04; S.cycles.sample_clamp_indirect=4
S.render.resolution_x=S.render.resolution_y=RES; S.view_settings.view_transform='Standard'; S.render.image_settings.file_format='PNG'; S.render.filepath=OUT


k=int(sys.argv[7]);N=4;T=RES//N;OV=32;r,c=divmod(k,N)
x0,x1=max(0,c*T-OV),min(RES,(c+1)*T+OV);y0,y1=max(0,r*T-OV),min(RES,(r+1)*T+OV)
S.render.use_border=True;S.render.use_crop_to_border=True;S.render.image_settings.color_mode='RGB';S.render.image_settings.color_depth='16'
S.render.border_min_x=x0/RES;S.render.border_max_x=x1/RES;S.render.border_max_y=1-y0/RES;S.render.border_min_y=1-y1/RES
bpy.ops.render.render(write_still=True)
