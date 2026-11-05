"""Compare the frozen TD model with its Monte Carlo warm-start at the same ridge.
Run after timed games so this diagnostic cannot compete for search CPU time.
"""
import json, pathlib, sys
import numpy as np
root=pathlib.Path(sys.argv[1] if len(sys.argv)>1 else 'audits/rl-value-20261104')
m=json.loads((root/'model.json').read_text())
games=json.loads((root/'trajectories.json').read_text())['trajectories']
def arrays(seeds):
    x=[];b=[];z=[];w=[]
    for g in games:
        if g['seed'] not in seeds:continue
        ss=g['states'][:-1]
        x.extend(s['x'] for s in ss);b.extend(s['base'] for s in ss)
        z.extend([g['z']]*len(ss));w.extend([1/len(ss)]*len(ss))
    w=np.array(w);return np.array(x),np.array(b),np.array(z),w/w.mean()
x,b,z,w=arrays(m['trainSeeds']);vx,vb,vz,vw=arrays(m['validationSeeds'])
mc=np.linalg.solve(x.T@(w[:,None]*x)+m['ridge']*np.eye(48),x.T@(w*(z-b)))
td=np.array(m['weights'])
def rmse(pred):return float(np.average((pred-vz)**2,weights=vw)**.5)
result={'baselineValidationRMSE':rmse(vb),'mcWarmStartValidationRMSEAtChosenRidge':rmse(vb+m['strength']*vx@mc),
        'frozenTDValidationRMSE':rmse(vb+m['strength']*vx@td),
        'tdWeightChangeL2':float(np.linalg.norm(td-mc)),
        'allGamesHave18MacroBoundaries':all(sum(s['boundary'] for s in g['states'])==18 for g in games),
        'modelFrozenBeforeIndependentGames':True,
        'note':'Same-ridge warm-start diagnostic, not a separately tuned supervised baseline; validation was already used to choose hyperparameters.'}
assert abs(result['frozenTDValidationRMSE']-m['validationRMSE'])<1e-9
assert result['allGamesHave18MacroBoundaries']
(root/'training-analysis.json').write_text(json.dumps(result,indent=2)+'\n')
print(json.dumps(result))
