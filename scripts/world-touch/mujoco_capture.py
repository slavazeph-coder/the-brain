#!/usr/bin/env python3
"""Optional MuJoCo contact-force capture from a simple authored drop fixture.
Simulated only. No policy training, physical accuracy claim or hardware commands."""
import argparse,json,pathlib
import mujoco
import numpy as np

def main():
    ap=argparse.ArgumentParser();ap.add_argument("output",type=pathlib.Path);args=ap.parse_args()
    model=mujoco.MjModel.from_xml_string('''<mujoco><option timestep="0.002"/><worldbody>
    <geom name="floor" type="plane" size="1 1 .1" pos="0 0 -.03"/>
    <geom name="pad-left" type="box" size=".035 .035 .01" pos="-.05 0 .01"/>
    <geom name="pad-right" type="box" size=".035 .035 .01" pos=".05 0 .01"/>
    <body pos="-.05 0 .12"><freejoint/><geom type="sphere" size=".024" mass=".04"/></body>
    <body pos=".05 0 .15"><freejoint/><geom type="sphere" size=".024" mass=".04"/></body>
    </worldbody></mujoco>''')
    data=mujoco.MjData(model)
    ids=[mujoco.mj_name2id(model,mujoco.mjtObj.mjOBJ_GEOM,name) for name in ("pad-left","pad-right")]
    taxels=[dict(id=f"T{i+1}",xyzM=[x,0,.02],rawMin=0,rawMax=4095,baseline=1000,loaded=2000,noiseRaw=1,referenceN=20,maxDriftRaw=10,areaM2=None) for i,x in enumerate((-.05,.05))]
    profile=dict(schema="brainsnn-tactile-profile/v1",origin="simulated",id="mujoco-two-pad",robotId="fixture",deviceId="mujoco-pad",frameId="fixture-world",calibrationReference="authored-force-to-adc",neighborM=.04,contactN=.05,maxGapMs=30,taxels=taxels)
    frames=[]
    for step in range(1000):
        mujoco.mj_step(model,data)
        if step%10:continue
        forces=[0.,0.]
        for index in range(data.ncon):
            contact=data.contact[index];wrench=np.zeros(6);mujoco.mj_contactForce(model,data,index,wrench)
            for i,g in enumerate(ids):
                if g in (contact.geom1,contact.geom2):forces[i]+=max(0.,float(wrench[0]))
        raw=[min(4095,1000+f/20*1000) for f in forces]
        frames.append(dict(schema="brainsnn-tactile-frame/v1",origin="simulated",deviceId=profile["deviceId"],seq=len(frames)+1,tMs=round(data.time*1000),raw=raw))
    result=dict(schema="brainsnn-tactile-capture/v1",origin="simulated",sourceKind="mujoco",clockId="fixture-clock",profile=profile,unloaded=None,frames=frames,context=None)
    with args.output.open("x") as f:json.dump(result,f,allow_nan=False)
if __name__=="__main__":main()
