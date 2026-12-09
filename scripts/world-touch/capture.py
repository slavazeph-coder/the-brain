#!/usr/bin/env python3
"""Capture generic ROS 2 Float32MultiArray ADC frames or USB JSONL to a BrainSNN file.
No robot-control publishers. Clock for ROS is host monotonic elapsed ms; do not mix it
with another device clock unless independently synchronized."""
import argparse, json, math, time, pathlib, sys

MAX_FRAMES=10000
def valid_frame(frame, profile, last=None):
    if frame.get("schema")!="brainsnn-tactile-frame/v1" or frame.get("origin")!="recorded" or frame.get("deviceId")!=profile["deviceId"]:
        raise ValueError("Frame source mismatch")
    seq,t=frame.get("seq"),frame.get("tMs")
    if type(seq) is not int or type(t) is not int or not 0<=seq<=2**53-1 or not 0<=t<=2**53-1:
        raise ValueError("Invalid sequence/time")
    if last and (seq<=last["seq"] or t<=last["tMs"]):
        raise ValueError("Reordered or reset clock")
    raw=frame.get("raw")
    if not isinstance(raw,list) or len(raw)!=len(profile["taxels"]):
        raise ValueError("Wrong channel count")
    for value,taxel in zip(raw,profile["taxels"]):
        if value is not None and (type(value) not in (int,float) or not math.isfinite(value) or not taxel["rawMin"]<=value<=taxel["rawMax"]):
            raise ValueError("Invalid ADC")
    temp=frame.get("tempC")
    if temp is not None and (type(temp) not in (int,float) or not math.isfinite(temp) or not -80<=temp<=200):raise ValueError("Invalid temperature")
    return dict(schema=frame["schema"],origin="recorded",deviceId=frame["deviceId"],seq=seq,tMs=t,raw=raw,tempC=temp)

def main():
    p=argparse.ArgumentParser()
    p.add_argument("profile",type=pathlib.Path);p.add_argument("output",type=pathlib.Path)
    p.add_argument("--clock-id",required=True);p.add_argument("--source",choices=("serial","ros2"),required=True)
    p.add_argument("--port");p.add_argument("--topic",default="/touch/raw");p.add_argument("--seconds",type=float,default=10)
    a=p.parse_args();profile=json.loads(a.profile.read_text())
    if profile.get("schema")!="brainsnn-tactile-profile/v1" or profile.get("origin")!="recorded" or not 1<=len(profile.get("taxels",[]))<=128 or not 0<a.seconds<=120:
        p.error("Recorded profile and 0–120 second capture required")
    frames=[];start=time.monotonic_ns(); deadline=start+int(a.seconds*1e9)
    def add(frame):
        if len(frames)>=MAX_FRAMES:return
        try:frames.append(valid_frame(frame,profile,frames[-1] if frames else None))
        except (ValueError,TypeError,KeyError) as e:print("Rejected frame:",e,file=sys.stderr)
    if a.source=="serial":
        if not a.port:p.error("--port required for serial")
        import serial
        with serial.Serial(a.port,115200,timeout=.2) as port:
            while time.monotonic_ns()<deadline and len(frames)<MAX_FRAMES:
                line=port.readline(16385)
                if not line:continue
                if len(line)>16384 or not line.endswith(b"\n"):
                    if not line.endswith(b"\n"):
                        # Discard the rest of an oversized/partial line.
                        while time.monotonic_ns()<deadline:
                            tail=port.readline(16385)
                            if tail.endswith(b"\n"):break
                    continue
                try:add(json.loads(line))
                except (ValueError,UnicodeError) as e:print("Rejected JSON:",e,file=sys.stderr)
    else:
        import rclpy
        from std_msgs.msg import Float32MultiArray
        rclpy.init();node=rclpy.create_node("brainsnn_touch_capture")
        seq=0
        def callback(msg):
            nonlocal seq
            seq+=1
            add(dict(schema="brainsnn-tactile-frame/v1",origin="recorded",deviceId=profile["deviceId"],seq=seq,tMs=(time.monotonic_ns()-start)//1000000,raw=list(msg.data)))
        node.create_subscription(Float32MultiArray,a.topic,callback,10)
        try:
            while rclpy.ok() and time.monotonic_ns()<deadline and len(frames)<MAX_FRAMES:rclpy.spin_once(node,timeout_sec=.1)
        finally:node.destroy_node();rclpy.shutdown()
    if not frames:raise SystemExit("No valid frames; no evidence written")
    result=dict(schema="brainsnn-tactile-capture/v1",origin="recorded",sourceKind=a.source,clockId=a.clock_id,profile=profile,unloaded=None,context=None,frames=frames)
    with a.output.open("x") as f:json.dump(result,f,allow_nan=False,separators=(",",":"))
    print("Captured",len(frames),"frames; no unloaded check or hardware qualification claimed.")
if __name__=="__main__":main()
