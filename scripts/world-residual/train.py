#!/usr/bin/env python3
"""Train a portable categorical PPO residual on recorded BrainSNN simulator episodes.
The Node collector is the actual autonomy loop; PyTorch trains its small actor/critic.
No hardware interface. CPU or explicit CUDA; no CUDA fallback. No automatic promotion.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import subprocess
import tempfile
import torch
from torch import nn
from torch.distributions import Categorical

FEATURES, HIDDEN, ACTIONS = 24, 16, 9
GAMMA, LAMBDA = .99, .95

class Network(nn.Module):
    def __init__(self):
        super().__init__()
        self.fc = nn.Linear(FEATURES, HIDDEN)
        self.actor = nn.Linear(HIDDEN, ACTIONS)
        self.critic = nn.Linear(HIDDEN, 1)
        # Prefer the unmodified baseline initially, but leave exploration available.
        with torch.no_grad():
            self.actor.weight.mul_(.05)
            self.actor.bias.zero_()
            self.actor.bias[0] = 1.5
    def forward(self, x):
        h = torch.tanh(self.fc(x))
        return self.actor(h), self.critic(h).squeeze(-1)
    def portable(self):
        def v(t): return t.detach().cpu().tolist()
        return {'schema':'brainsnn.residual-policy.v1','featureContract':'fused-grid-rays-v1',
                'trainingDomain':'brainsnn-autonomy-kinematic-v1','w1':v(self.fc.weight),'b1':v(self.fc.bias),
                'wa':v(self.actor.weight),'ba':v(self.actor.bias),'wv':v(self.critic.weight[0]),'bv':v(self.critic.bias[0])}

def batches(episodes, device):
    rows, advantages, targets = [], [], []
    for ep in episodes:
        seq = ep['transitions']
        if not seq: continue
        a = 0.; next_value = 0.; local_adv = []
        for r in reversed(seq):
            if len(r['obs']) != FEATURES or type(r['action']) is not int or not 0 <= r['action'] < ACTIONS or type(r['durationTicks']) is not int or not 1 <= r['durationTicks'] <= 600:
                raise ValueError('Invalid transition shape')
            vals = r['obs']+[r[k] for k in ('reward','logp','value')]
            if any(not math.isfinite(v) for v in vals): raise ValueError('Nonfinite transition')
            n=r['durationTicks']; discount=GAMMA**n
            delta=r['reward']+discount*next_value-r['value']
            a=delta+(GAMMA*LAMBDA)**n*a
            local_adv.append(a); next_value=r['value']
        local_adv.reverse(); rows.extend(seq); advantages.extend(local_adv)
        targets.extend(a+r['value'] for a,r in zip(local_adv,seq))
    if len(rows)<2: raise ValueError('Not enough real rollout transitions')
    def tensor(xs, dtype=torch.float32): return torch.tensor(xs,device=device,dtype=dtype)
    return (tensor([r['obs'] for r in rows]),tensor([r['action'] for r in rows],torch.long),
            tensor([r['logp'] for r in rows]),tensor([r['value'] for r in rows]),tensor(advantages),tensor(targets))

def update(model, optimizer, episodes, device, epochs=4):
    x, action, old_logp, old_value, adv, target=batches(episodes,device)
    with torch.no_grad():
        logits,values=model(x)
        parity=max(float((Categorical(logits=logits).log_prob(action)-old_logp).abs().max()),float((values-old_value).abs().max()))
        if parity>2e-4: raise ValueError(f'Node/Torch policy mismatch: {parity}')
    adv=(adv-adv.mean())/(adv.std(unbiased=False)+1e-8)
    losses=[]; kls=[]; clips=[]
    for _ in range(epochs):
        for idx in torch.randperm(len(x),device=device).split(256):
            logits,value=model(x[idx]);dist=Categorical(logits=logits);logp=dist.log_prob(action[idx]);ratio=(logp-old_logp[idx]).exp()
            a=adv[idx];actor=-torch.minimum(ratio*a,ratio.clamp(.8,1.2)*a).mean()
            critic=.5*(value-target[idx]).square().mean();loss=actor+.5*critic-.01*dist.entropy().mean()
            if not torch.isfinite(loss): raise RuntimeError('Nonfinite PPO loss')
            optimizer.zero_grad();loss.backward();nn.utils.clip_grad_norm_(model.parameters(),.5);optimizer.step()
            with torch.no_grad():
                losses.append(float(loss));kls.append(float(((ratio-1)-(logp-old_logp[idx])).mean()));clips.append(float(((ratio-1).abs()>.2).float().mean()))
        if sum(kls)/len(kls)>.03: break
    return {'transitions':len(x),'loss':sum(losses)/len(losses),'approxKL':sum(kls)/len(kls),'clipFraction':sum(clips)/len(clips),'inferenceParityMaxError':parity}

def request(payload):
    with tempfile.TemporaryDirectory() as tmp:
        inp=Path(tmp)/'request.json';out=Path(tmp)/'result.json'
        inp.write_text(json.dumps(payload,allow_nan=False),encoding='utf-8')
        subprocess.run(['node',str(Path(__file__).with_name('collect.mjs')),str(inp),str(out)],check=True,timeout=1800)
        return json.loads(out.read_text(encoding='utf-8'))

def main():
    p=argparse.ArgumentParser();p.add_argument('--device',choices=['cpu','cuda'],default='cpu');p.add_argument('--updates',type=int,default=4);p.add_argument('--episodes',type=int,default=4);p.add_argument('--seed',type=int,default=41);p.add_argument('--out',type=Path,required=True);p.add_argument('--skip-eval',action='store_true');a=p.parse_args()
    if not 1<=a.updates<=100 or not 2<=a.episodes<=16 or not 0<=a.seed<=2**31-1: p.error('Unsupported study budget')
    if a.device=='cuda' and not torch.cuda.is_available(): p.error('CUDA requested but unavailable; refusing silent fallback')
    torch.set_num_threads(1);torch.manual_seed(a.seed);device=torch.device(a.device);model=Network().to(device);optimizer=torch.optim.Adam(model.parameters(),lr=3e-4)
    a.out.mkdir(parents=True,exist_ok=False);history=[]
    for i in range(a.updates):
        seeds=list(range(1+i*a.episodes,1+(i+1)*a.episodes));policy=model.portable()
        data=request({'mode':'collect','policy':policy,'seeds':seeds,'authority':.25})
        report=update(model,optimizer,data['episodes'],device);report['seeds']=seeds;history.append(report)
        (a.out/f'rollout-{i:03d}.json').write_text(json.dumps(data,allow_nan=False),encoding='utf-8')
        print(json.dumps(report),flush=True)
    policy=model.portable();policy_text=json.dumps(policy,separators=(',',':'),allow_nan=False);(a.out/'policy.json').write_text(policy_text,encoding='utf-8')
    evaluation=None if a.skip_eval else request({'mode':'evaluate','policy':policy})
    result={'schema':'brainsnn.residual-ppo-run.v1','optimizerDevice':a.device,'torchVersion':torch.__version__,'seed':a.seed,'policySha256':hashlib.sha256(policy_text.encode()).hexdigest(),'updates':history,'evaluation':evaluation,'simulationOnly':True,'hardwareCommandsEnabled':False,'physicalValidated':False,'automaticPromotion':False,'limits':['Node kinematic simulation, not native physics; CUDA accelerates optimizer only','Authored map and perturbations, not robot or video training data','Candidate evaluation is not deployment approval']}
    (a.out/'training-report.json').write_text(json.dumps(result,indent=2,allow_nan=False),encoding='utf-8')

if __name__=='__main__': main()
