#!/usr/bin/env python3
"""Opt-in native MuJoCo trial for a BrainSNN geometric study. No network or hardware I/O.
All inertial, control and friction parameters are authored assumptions, not OEM qualification.
Run only on a separate simulation machine with a reviewed, pinned MuJoCo environment.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import xml.etree.ElementTree as ET

MAX_BYTES = 8 * 1024 * 1024
DT = .002
KP = 60
KV = 8
FORCE = 25
MASS = .25
INERTIA = .01


def digest(s):
    return hashlib.sha256(s.encode('utf-8')).hexdigest()


def number(value, lo, hi):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not lo <= value <= hi:
        raise ValueError('Invalid bounded numeric value')
    return float(value)


def xyz(v):
    values = [v[k] for k in ('x', 'y', 'z')] if isinstance(v, dict) else v
    if not isinstance(values, list) or len(values) != 3:
        raise ValueError('Expected XYZ vector')
    return [number(x, -100, 100) for x in values]


def quat(v):
    a = [v[k] for k in ('w', 'x', 'y', 'z')]
    a = [number(x, -1, 1) for x in a]
    if abs(math.hypot(*a)-1) > 1e-6:
        raise ValueError('Expected normalized XYZW rotation')
    return a


def fmt(a):
    return ' '.join(format(x, '.15g') for x in a)


def checked_bundle(b):
    if b.get('schema') != 'brainsnn.motion-lab-bundle.v1' or not isinstance(b.get('sourceText'), str) or not isinstance(b.get('reportText'), str):
        raise ValueError('Expected motion review bundle')
    if digest(b['sourceText']) != b.get('sourceSha256') or digest(b['reportText']) != b.get('reportSha256'):
        raise ValueError('Review bundle hash mismatch')
    scene, report = json.loads(b['sourceText']), json.loads(b['reportText'])
    if report != b.get('report') or report.get('schema') != 'brainsnn.motion-lab-report.v1' or report.get('status') != 'geometric-schedule-found' or report.get('simulationOnly') is not True or report.get('hardwareCommandsEnabled') is not False or report.get('physicalValidated') is not False:
        raise ValueError('Requires accepted, simulation-only geometric result')
    if scene.get('schema') != 'brainsnn.motion-lab-scene.v1' or report.get('tickS') != .25 or scene['world'].get('mapReviewed') is not True or scene['world'].get('scaleReviewed') is not True or scene['world'].get('provenance') not in ('authored','observed'):
        raise ValueError('Requires reviewed authored/observed metric scene')
    if not 2 <= len(report['arms']) <= 4 or not 0 < number(report['schedule']['makespanS'], .25, 30) <= 30:
        raise ValueError('Invalid schedule bounds')
    return scene, report


def mjcf(scene, report):
    root = ET.Element('mujoco', model='brainsnn-motion-study')
    ET.SubElement(root, 'compiler', angle='radian')
    ET.SubElement(root, 'option', timestep=str(DT), gravity='0 0 -9.81', integrator='implicitfast')
    world = ET.SubElement(root, 'worldbody')
    ET.SubElement(world, 'geom', name='floor', type='plane', size='100 100 .1')
    w, d = number(scene['world']['width'],1,80), number(scene['world']['depth'],1,80)
    def box(name, lo, hi):
        center = [(a+b)/2 for a,b in zip(lo,hi)]
        half = [(b-a)/2 for a,b in zip(lo,hi)]
        if min(half) <= 0: raise ValueError('Invalid box volume')
        ET.SubElement(world, 'geom', name=name, type='box', pos=fmt(center), size=fmt(half))
    objects = scene['world']['objects']
    if len(objects)>128: raise ValueError('Too many objects')
    for i,o in enumerate(objects):
        x,z=number(o['x'],0,w),number(o['z'],0,d)
        width,depth=number(o['w'],.02,w),number(o['d'],.02,d)
        if x+width>w+1e-8 or z+depth>d+1e-8 or o.get('kind','obstacle') not in ('obstacle','no-go','unknown'):raise ValueError('Invalid obstacle')
        height=max(.001,number(o.get('h',1),0,20)) if o.get('kind','obstacle')=='obstacle' else 100
        box(f'obstacle_{i}',[x,-z-depth,0],[x+width,-z,height])
    box('wall_w',[-.1,-d,0],[0,0,100]);box('wall_e',[w,-d,0],[w+.1,0,100]);box('wall_n',[0,0,0],[w,.1,100]);box('wall_s',[0,-d-.1,0],[w,-d,100])
    actuators=ET.SubElement(root,'actuator')
    identities=[]
    for i,arm in enumerate(report['arms']):
        profile=arm['profile']; aid=arm['id']
        if not re.fullmatch(r'[A-Za-z][A-Za-z0-9_-]{0,63}',aid) or aid in [v[0] for v in identities]:raise ValueError('Invalid arm ID')
        base=profile['basePose']; joints=profile['joints']; radius=number(profile['linkRadiusM'],.001,.5)
        if base['frameId']!='map' or base['childFrameId']!=aid or not 2<=len(joints)<=8:raise ValueError('Invalid arm model')
        rows=arm['jointsByTick'];delay=arm['delayTicks']
        if type(delay) is not int or not 0<=delay<=24 or not 2<=len(rows)<=97 or any(len(q)!=len(joints) for q in rows):raise ValueError('Invalid trajectory')
        body=ET.SubElement(world,'body',name=f'a{i}_base',pos=fmt(xyz(base['position'])),quat=fmt(quat(base['orientation'])))
        def capsule(parent,name,end):
            if math.hypot(*end)>1e-9: ET.SubElement(parent,'geom',name=name,type='capsule',fromto=fmt([0,0,0]+end),size=str(radius),mass=str(MASS))
        names=[]
        for j,joint in enumerate(joints):
            origin=joint['origin']; pos=xyz(origin['position']);capsule(body,f'a{i}_link{j}',pos)
            body=ET.SubElement(body,'body',name=f'a{i}_body{j}',pos=fmt(pos),quat=fmt(quat(origin['orientation'])))
            # Authored inertial model, including zero-offset joint bodies; no OEM data implied.
            ET.SubElement(body,'inertial',pos='0 0 0',mass=str(MASS),diaginertia=fmt([INERTIA]*3))
            lower=number(joint['limits']['lower'],-4*math.pi,4*math.pi);upper=number(joint['limits']['upper'],-4*math.pi,4*math.pi)
            if lower>=upper:raise ValueError('Invalid joint limits')
            axis=xyz(joint['axis'])
            if abs(math.hypot(*axis)-1)>1e-6:raise ValueError('Expected normalized axis')
            for q in rows:number(q[j],lower-1e-8,upper+1e-8)
            name=f'a{i}_j{j}'; names.append(name)
            ET.SubElement(body,'joint',name=name,type='hinge',axis=fmt(axis),range=fmt([lower,upper]),limited='true',damping='1')
            ET.SubElement(actuators,'position',name=f'{name}_motor',joint=name,kp=str(KP),kv=str(KV),ctrlrange=fmt([lower,upper]),ctrllimited='true',forcerange=fmt([-FORCE,FORCE]),forcelimited='true')
        capsule(body,f'a{i}_tool',xyz(profile['tool']['position']));identities.append((aid,names))
    return ET.tostring(root,encoding='unicode'), identities


def target(arm, t):
    rows=arm['jointsByTick'];tick=max(0,min(len(rows)-1,t/.25-arm['delayTicks']));i=int(tick);f=tick-i
    return [v+(rows[min(i+1,len(rows)-1)][j]-v)*f for j,v in enumerate(rows[i])]


def run(bundle, xml, ids, report):
    import mujoco  # no fallback or fake run; import/compile errors terminate qualification
    m=mujoco.MjModel.from_xml_string(xml);d=mujoco.MjData(m)
    addresses=[]
    for arm,(_,names) in zip(report['arms'],ids):
        jids=[mujoco.mj_name2id(m,mujoco.mjtObj.mjOBJ_JOINT,n) for n in names]
        motors=[mujoco.mj_name2id(m,mujoco.mjtObj.mjOBJ_ACTUATOR,n+'_motor') for n in names]
        qpos=[int(m.jnt_qposadr[j]) for j in jids]
        for addr,motor,value in zip(qpos,motors,arm['jointsByTick'][0]):d.qpos[addr]=value;d.ctrl[motor]=value
        addresses.append((qpos,motors))
    mujoco.mj_forward(m,d)
    contact_steps=0; max_error=0.;final_error=0.;pairs=set();steps=math.ceil(report['schedule']['makespanS']/DT)+math.ceil(.5/DT)
    def contacts():
        nonlocal contact_steps
        active=[c for c in d.contact[:d.ncon] if c.dist<=0]
        if active:contact_steps+=1
        for c in active:
            names=[mujoco.mj_id2name(m,mujoco.mjtObj.mjOBJ_GEOM,int(x)) for x in (c.geom1,c.geom2)]
            pairs.add(tuple(sorted(names)))
    contacts()
    for _ in range(steps):
        for arm,(qpos,motors) in zip(report['arms'],addresses):
            for motor,value in zip(motors,target(arm,d.time+DT)):d.ctrl[motor]=value
        mujoco.mj_step(m,d);contacts()
        errors=[abs(float(d.qpos[q])-goal) for arm,(qpos,_) in zip(report['arms'],addresses) for q,goal in zip(qpos,target(arm,d.time))]
        if any(not math.isfinite(x) for x in errors):raise RuntimeError('Nonfinite simulation state')
        final_error=max(errors);max_error=max(max_error,final_error)
    return {'schema':'brainsnn.motion-lab-physics-study.v1','sourceSha256':bundle['sourceSha256'],'reportSha256':bundle['reportSha256'],'mjcfSha256':digest(xml),'mujocoVersion':mujoco.__version__,'physicsExecuted':True,'physicalValidated':False,'hardwareCommandsEnabled':False,'steps':steps,'contactSamples':contact_steps,'contactPairs':sorted(pairs),'maximumTrackingErrorRad':max_error,'finalTrackingErrorRad':final_error,'assumptions':{'timeStepS':DT,'massKg':MASS,'diagonalInertiaKgM2':INERTIA,'kp':KP,'kv':KV,'actuatorLimitNm':FORCE},'qualification':'authored-dynamics-study-only'}


def main():
    p=argparse.ArgumentParser();p.add_argument('bundle',type=Path);p.add_argument('--output-dir',type=Path,required=True);p.add_argument('--xml-only',action='store_true');args=p.parse_args()
    if args.bundle.stat().st_size>MAX_BYTES:raise ValueError('Bundle too large')
    b=json.loads(args.bundle.read_text(encoding='utf-8'));scene,report=checked_bundle(b);xml,ids=mjcf(scene,report)
    # Unique output directory. No silent overwrite of a prior run.
    args.output_dir.mkdir(parents=True,exist_ok=False);(args.output_dir/'scene.xml').write_text(xml,encoding='utf-8')
    if not args.xml_only:
        result=run(b,xml,ids,report);(args.output_dir/'physics-study.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8')
    else:(args.output_dir/'export.json').write_text(json.dumps({'physicsExecuted':False,'physicalValidated':False,'mjcfSha256':digest(xml),'reportSha256':b['reportSha256']},indent=2)+'\n',encoding='utf-8')

if __name__=='__main__':main()
