"""Small offline fitted TD(lambda) experiment. Rules/features come exclusively from C++."""
import json, pathlib, sys
import numpy as np
root=pathlib.Path(sys.argv[1] if len(sys.argv)>1 else 'audits/rl-value-20261104')
data=json.loads((root/'trajectories.json').read_text())
games=data['trajectories']
# Seed-level split, fixed before fitting. Every position of a seed stays together.
train=[g for g in games if g['seed']%5!=0]
valid=[g for g in games if g['seed']%5==0]
def arrays(gs):
    xx=[];bb=[];zz=[];ww=[]
    for g in gs:
        ss=g['states'][:-1]; n=len(ss)
        xx.extend(s['x'] for s in ss);bb.extend(s['base'] for s in ss)
        zz.extend([g['z']]*n);ww.extend([1/n]*n)
    return np.array(xx),np.array(bb),np.array(zz),np.array(ww)
x,b,z,w=arrays(train); vx,vb,vz,vw=arrays(valid)
# Normalize weights to mean 1, but give each game the same total influence.
w=w/w.mean();vw=vw/vw.mean()
def mse(pred,target,weights):return float(np.average((pred-target)**2,weights=weights))
results=[];models=[]
for ridge in [1.,10.,100.,500.]:
    a=x.T@(x*w[:,None])+ridge*np.eye(x.shape[1])
    def fit(y):return np.linalg.solve(a,x.T@(w*y))
    theta=fit(z-b) # Monte Carlo supervised warm start
    for iteration in range(8):
        targets=[]
        for g in train:
            ss=g['states'];values=np.array([s['base']+np.dot(s['x'],theta) for s in ss])
            ret=float(g['z']); returns=[ret]
            for i in range(len(ss)-2,-1,-1):
                # Linked atomic choices share one trace. Lambda decays only at
                # a complete-action boundary, never once per payment/reward.
                lam=.9 if ss[i+1]['boundary'] else 1.
                ret=(1-lam)*values[i+1]+lam*ret
                returns.append(ret)
            targets.extend(returns[::-1][:-1])
        theta=.5*theta+.5*fit(np.array(targets)-b)
    for strength in [.25,.5,1.]:
        err=mse(vb+strength*vx@theta,vz,vw)
        results.append({'ridge':ridge,'strength':strength,'validationRMSE':err**.5})
        models.append(theta.copy())
baseline=mse(vb,vz,vw)**.5
best=min(range(len(results)),key=lambda i:results[i]['validationRMSE'])
chosen=results[best]
model={'method':'offline fitted TD(lambda) residual linear value','lambda':.9,'iterations':8,'relaxation':.5,
       'featureCount':48,'ridge':chosen['ridge'],'strength':chosen['strength'],'weights':models[best].tolist(),
       'trainSeeds':[g['seed'] for g in train],'validationSeeds':[g['seed'] for g in valid],
       'baselineValidationRMSE':baseline,'validationRMSE':chosen['validationRMSE'],
       'grid':results,'seedSplit':'seed % 5 == 0 held out; never split positions from one game',
       'note':'Offline policy evaluation on historical policies, not online self-play improvement. Validation selects hyperparameters and is not an unbiased test. Fresh paired games are the test.'}
(root/'model.json').write_text(json.dumps(model,ensure_ascii=False,indent=2)+'\n')
print(json.dumps({k:v for k,v in model.items() if k not in ['weights','grid','trainSeeds','validationSeeds']},ensure_ascii=False))
