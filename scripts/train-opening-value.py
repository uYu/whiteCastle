"""One unchanged-architecture archive-only retrain. External cohorts open after freezing."""
import gc
import gzip
import hashlib
import importlib.util
import json
import pathlib
import sys
import time
import numpy as np

repo = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('frozen_value_trainer', repo/'scripts/train-uct-value-offline.py')
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
sha = lambda raw: hashlib.sha256(raw).hexdigest()
def read(path): return json.loads(path.read_text())
def write(path, value): path.write_text(json.dumps(value, ensure_ascii=False, separators=(',', ':'))+'\n')

def load(root, manifest, split, training=False):
    if training and split != 'train': raise ValueError('External data cannot enter fitting')
    games=[g for g in manifest['games'] if g['split']==split]
    count=sum(g['states'] for g in games)
    x=np.zeros((count,2,4096),np.float32)
    current=np.zeros(count,np.float32);y=np.zeros(count,np.float32);weights=np.zeros(count,np.float32)
    old=np.zeros(count,np.float64);manual=np.zeros(count,np.float64);metadata=[];offset=0
    for g in games:
        raw=(root/g['data']).read_bytes();assert sha(raw)==g['dataSha256']
        d=json.loads(gzip.decompress(raw));assert d['split']==split and d['seed']==g['seed']
        if training: assert d['family']=='historical-selfplay'
        target=sum(d['target'][0])-sum(d['target'][1])
        for r in d['states']:
            assert r['phase']!='over'
            for p in range(2):
                ix,v=zip(*r['features'][p]);assert len(ix)==len(set(ix));assert min(ix)>=0 and max(ix)<4096
                x[offset,p,list(ix)]=v
            current[offset]=sum(r['current'][0])-sum(r['current'][1]);assert current[offset]==r['baselineCurrent']
            y[offset]=(target-current[offset])/50;weights[offset]=1/len(d['states'])
            old[offset]=r['baselineOld'];manual[offset]=r['baselineManual']
            metadata.append({'id':g['id'],'seed':g['seed'],'generation':g['generation'],'step':r['step'],'round':r['round'],'turn':r['turn'],
                'stage':r['stage'],'phase':r['phase'],'actor':r['actor'],'target':target,'macroStart':r['macroStart'],'draftRoot':r['draftRoot'],'retainedSample':r['retainedSample']})
            offset+=1
    weights/=weights.mean()
    return {'x':x,'y':y,'current':current,'weights':weights,'metadata':metadata,'old':old,'manual':manual}

MASKS={
 'opening_round1_starts':lambda r:r['macroStart'] and r['round']==1,
 'first_own_move_starts':lambda r:r['macroStart'] and r['round']==1 and r['turn']<2,
 'later_opening_starts':lambda r:r['macroStart'] and r['round']==1 and r['turn']>=2,
 'draft_roots':lambda r:r['draftRoot'],
 'round2_starts':lambda r:r['macroStart'] and r['round']==2,
 'round3_starts':lambda r:r['macroStart'] and r['round']==3,
 'round3_initial_cutoff':lambda r:r['macroStart'] and r['round']==3 and r['turn']==0,
 'all_samples':lambda r:True,
}

def bootstrap(stats, iterations=20000):
    keys=sorted(stats['new']['clusters'])
    assert all(sorted(s['clusters'])==keys for s in stats.values())
    rng=np.random.default_rng(20261115)
    ix=rng.integers(0,len(keys),size=(iterations,len(keys)))
    mses={name:np.asarray([s['clusters'][k]['mse'] for k in keys]) for name,s in stats.items()}
    new=np.sqrt(np.mean(mses['new'][ix],axis=1));out={}
    for name in ['manual','old','current']:
        delta=np.sqrt(np.mean(mses[name][ix],axis=1))-new
        out[name+'_minus_new_ci95']=np.quantile(delta,[.025,.975]).tolist()
    return out

def evaluate(data, prediction, uncertainty):
    preds={'new':prediction,'old':data['old'],'manual':data['manual'],'current':data['current']}
    out={}
    for name,mask in MASKS.items():
        ix=np.asarray([i for i,r in enumerate(data['metadata']) if mask(r)],dtype=np.int64)
        if len(ix)==0:continue
        stats={k:base.seed_metrics(data,v,ix) for k,v in preds.items()}
        row={'metrics':stats,'manual_minus_new_rmse':stats['manual']['rmse']-stats['new']['rmse'],
             'old_minus_new_rmse':stats['old']['rmse']-stats['new']['rmse']}
        if uncertainty:
            row.update(bootstrap(stats));row['beatsManualWithPositiveInterval']=row['manual_minus_new_rmse']>0 and row['manual_minus_new_ci95'][0]>0
        out[name]=row
    return out

def main(root):
    assert not (root/'model.json').exists(),'Preserve frozen fit'
    protocol=read(root/'protocol.json');raw=(root/'dataset-manifest.json').read_bytes();manifest=json.loads(raw)
    assert protocol['architecture']==[4096,16,1] and protocol['scale']==50
    expected={'epochs':40,'batchSize':256,'learningRate':.001,'l2':1e-5,'seed':20261107}
    for k,v in expected.items():assert protocol['training'][k]==v
    seen={}
    for g in manifest['games']:
        assert g['seed'] not in seen or seen[g['seed']]==g['split'];seen[g['seed']]=g['split']
    start=time.time();train=load(root,manifest,'train',True);valid=load(root,manifest,'validation')
    settings=protocol['training'];rng=np.random.default_rng(settings['seed'])
    params={'w1':(rng.standard_normal((4096,16))*.025).astype(np.float32),'b1':np.zeros(16,np.float32),'w2':(rng.standard_normal(16)*.06).astype(np.float32)}
    first={k:np.zeros_like(v) for k,v in params.items()};second={k:np.zeros_like(v) for k,v in params.items()}
    best_loss=float('inf');best_epoch=0;best=None;step=0;curve=[]
    write(root/'fitting-code-manifest.json',{'trainerSha256':sha(pathlib.Path(__file__).read_bytes()),'baseTrainerSha256':sha((repo/'scripts/train-uct-value-offline.py').read_bytes()),
        'datasetSha256':sha(raw),'protocolSha256':sha((root/'protocol.json').read_bytes()),'python':sys.version,'numpy':np.__version__,
        'trainGames':len({r['id'] for r in train['metadata']}),'externalGamesInGradient':0,'testBasedCheckpointSelection':False})
    for epoch in range(1,41):
        order=rng.permutation(len(train['y']))
        for begin in range(0,len(order),256):
            ids=order[begin:begin+256]
            _,grads=base.gradient(params,train['x'][ids],train['y'][ids],train['weights'][ids],settings['l2']);step+=1
            for key,grad in grads.items():
                first[key]=.9*first[key]+.1*grad;second[key]=.999*second[key]+.001*grad**2
                params[key]-=settings['learningRate']*(first[key]/(1-.9**step))/(np.sqrt(second[key]/(1-.999**step))+1e-8)
                assert np.isfinite(params[key]).all()
        prediction=valid['current']+50*base.predict(params,valid['x']);score=base.seed_metrics(valid,prediction)
        if score['rmse']<best_loss:best_loss=score['rmse'];best_epoch=epoch;best={k:v.copy() for k,v in params.items()}
        row={'epoch':epoch,'validationRmse':score['rmse'],'selectedEpoch':best_epoch,'elapsedSeconds':time.time()-start}
        curve.append(row);write(root/'training-curve.json',curve);print(json.dumps(row),flush=True)
    model={'architecture':[4096,16,1],'featureVersion':3,'activation':'tanh','objective':protocol['objective'],'scale':50,
        'w1':best['w1'].tolist(),'b1':best['b1'].tolist(),'w2':best['w2'].tolist(),'selectedEpoch':best_epoch,'selection':protocol['training']['selection'],
        'datasetSha256':sha(raw),'trainSeeds':sorted(g['seed'] for g in manifest['games'] if g['split']=='train'),'unchangedNetworkAndOptimizer':True}
    write(root/'model.json',model);model_hash=sha((root/'model.json').read_bytes())
    del train,valid;gc.collect()
    # The checkpoint and hash are frozen before external benchmark labels enter this process.
    reports={};predictions={};old_model=read(repo/'outputs/uct-value-offline-20261107/model.json')
    old_params={'w1':np.asarray(old_model['w1'],np.float32),'b1':np.asarray(old_model['b1'],np.float32),'w2':np.asarray(old_model['w2'],np.float32)}
    parity=0.
    for split in manifest['counts']:
        data=load(root,manifest,split,split=='train');prediction=data['current']+50*base.predict(best,data['x'])
        old_numpy=data['current']+50*base.predict(old_params,data['x']);parity=max(parity,float(np.max(np.abs(old_numpy-data['old']))));assert parity<1e-3
        reports[split]=evaluate(data,prediction,split not in ['train','validation'])
        predictions[split]=[{**r,'current':float(data['current'][i]),'manual':float(data['manual'][i]),'old':float(data['old'][i]),'new':float(prediction[i])} for i,r in enumerate(data['metadata'])]
        del data;gc.collect()
    write(root/'predictions.json',{'modelSha256':model_hash,'splits':predictions})
    write(root/'metrics.json',{'modelSha256':model_hash,'selectedEpoch':best_epoch,'reports':reports,'maxOldCppVsNumpyError':parity,
        'scope':'Retrospective held-out prediction benchmarks; no new games and no evidence of playing-strength improvement','elapsedSeconds':time.time()-start})
    print(json.dumps({'completed':True,'modelSha256':model_hash,'selectedEpoch':best_epoch,'maxOldCppVsNumpyError':parity,
        'opening':{s:{k:v['rmse'] for k,v in r['opening_round1_starts']['metrics'].items()} for s,r in reports.items()}}),flush=True)

if __name__=='__main__':main(pathlib.Path(sys.argv[1] if len(sys.argv)>1 else 'outputs/value-opening-retrain-20261115-v2').resolve())
