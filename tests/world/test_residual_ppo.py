import importlib.util
from pathlib import Path
import unittest
import torch
from torch.distributions import Categorical

spec=importlib.util.spec_from_file_location('residual_train',Path(__file__).parents[2]/'scripts/world-residual/train.py')
train=importlib.util.module_from_spec(spec);spec.loader.exec_module(train)

class PPOTests(unittest.TestCase):
    def test_update_is_real_and_rejects_stale_policy(self):
        torch.manual_seed(4);torch.set_num_threads(1);m=train.Network();opt=torch.optim.Adam(m.parameters(),lr=.002)
        x=torch.randn(32,24);acts=torch.arange(32)%9
        with torch.no_grad():
            logits,values=m(x);logp=Categorical(logits=logits).log_prob(acts)
        transitions=[dict(obs=x[i].tolist(),action=int(acts[i]),logp=float(logp[i]),value=float(values[i]),reward=float(i%3-1),durationTicks=1) for i in range(32)]
        initial=m.fc.weight.detach().clone();result=train.update(m,opt,[{'transitions':transitions}],torch.device('cpu'))
        self.assertEqual(result['transitions'],32);self.assertFalse(torch.equal(initial,m.fc.weight));self.assertLess(result['inferenceParityMaxError'],.0002)
        with self.assertRaises(ValueError):train.update(m,opt,[{'transitions':transitions}],torch.device('cpu'))
        self.assertEqual(len(m.portable()['w1']),16)

if __name__=='__main__':unittest.main()
