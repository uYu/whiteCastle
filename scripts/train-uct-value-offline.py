"""Fresh, antisymmetric value head. Tests are opened only after model selection."""
import gzip
import hashlib
import json
import pathlib
import sys
import time
import numpy as np


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':'))+'\n')


def forward(params, x):
    # x: [positions, 2 perspectives, features]. Shared scalar head, no output
    # bias (it would cancel), so exchanging perspectives negates the residual.
    n = x.shape[0]
    hidden = np.tanh(x.reshape(2*n, -1) @ params['w1'] + params['b1']).reshape(n, 2, -1)
    prediction = (hidden[:, 0]-hidden[:, 1]) @ params['w2']
    return prediction, hidden


def gradient(params, x, y, weights, l2=0.):
    prediction, hidden = forward(params, x)
    error = prediction-y
    loss = float(np.sum(weights*error**2)/weights.sum())
    derivative = (2*weights*error/weights.sum())[:, None]
    d0 = derivative*params['w2']*(1-hidden[:, 0]**2)
    d1 = -derivative*params['w2']*(1-hidden[:, 1]**2)
    dz = np.stack((d0, d1), axis=1).reshape(2*len(x), -1)
    grads = {'w1': x.reshape(2*len(x), -1).T @ dz + l2*params['w1'],
             'b1': dz.sum(axis=0),
             'w2': ((hidden[:, 0]-hidden[:, 1])*derivative).sum(axis=0)+l2*params['w2']}
    return loss, grads


def predict(params, x):
    return np.concatenate([forward(params, x[i:i+512])[0] for i in range(0, len(x), 512)])


def load_split(root, manifest, split, for_training=False):
    if for_training and split != 'train':
        raise ValueError('Only train split can enter gradient fitting')
    selected = [game for game in manifest['games'] if game['split'] == split]
    count = sum(game['states'] for game in selected)
    x = np.zeros((count, 2, 4096), dtype=np.float32)
    y = np.zeros(count, dtype=np.float32)
    current = np.zeros(count, dtype=np.float32)
    weights = np.zeros(count, dtype=np.float32)
    metadata = []
    offset = 0
    for game in selected:
        raw = (root/game['data']).read_bytes()
        if sha(raw) != game['dataSha256']:
            raise ValueError('Feature archive checksum changed')
        data = json.loads(gzip.decompress(raw))
        if data['split'] != split or data['seed'] != game['seed']:
            raise ValueError('Feature archive split/seed mismatch')
        if for_training and data['family'] != 'historical-selfplay':
            raise ValueError('External evaluation games cannot enter training')
        final = sum(data['target'][0])-sum(data['target'][1])
        for row in data['states']:
            if row['phase'] == 'over':
                raise ValueError('Terminal snapshots cannot inflate prediction metrics')
            for p in range(2):
                indices, values = zip(*row['features'][p])
                if len(set(indices)) != len(indices) or min(indices)<0 or max(indices)>=4096:
                    raise ValueError('Malformed C++ public sparse features')
                x[offset, p, list(indices)] = values
            current[offset] = sum(row['current'][0])-sum(row['current'][1])
            y[offset] = (final-current[offset])/50
            weights[offset] = 1/len(data['states'])
            metadata.append({'id':game['id'], 'seed':game['seed'], 'step':row['step'], 'round':row['round'],
                             'stage':row['stage'], 'phase':row['phase'], 'target':final, 'generation':game['generation']})
            offset += 1
    weights /= weights.mean()
    return {'x':x, 'y':y, 'current':current, 'weights':weights, 'metadata':metadata}


def seed_metrics(data, prediction, indices=None):
    if indices is None:
        indices = np.arange(len(prediction))
    # Equal game weight within each seed; equal whole seed weight overall.
    games = {}
    for i in indices:
        item=data['metadata'][int(i)]
        games.setdefault((item['seed'], item['id']), []).append(int(i))
    seeds = {}
    for (seed, _), ids in games.items():
        target=np.asarray([data['metadata'][i]['target'] for i in ids])
        error=prediction[ids]-target
        seeds.setdefault(seed, []).append({'mse':float(np.mean(error**2)), 'mae':float(np.mean(np.abs(error))),
            'sign':float(np.mean(np.sign(prediction[ids]) == np.sign(target))), 'bias':float(np.mean(error))})
    cluster={str(seed):{metric:float(np.mean([game[metric] for game in rows])) for metric in ['mse','mae','sign','bias']}
             for seed, rows in seeds.items()}
    return {'rmse':float(np.sqrt(np.mean([row['mse'] for row in cluster.values()]))),
            'mae':float(np.mean([row['mae'] for row in cluster.values()])),
            'signAccuracy':float(np.mean([row['sign'] for row in cluster.values()])),
            'bias':float(np.mean([row['bias'] for row in cluster.values()])),
            'positions':len(indices),'seeds':len(cluster),'clusters':cluster}


def evaluate(data, prediction):
    report=seed_metrics(data,prediction)
    report['rounds']={str(round):seed_metrics(data,prediction,np.asarray([i for i,row in enumerate(data['metadata']) if row['round']==round]))
                      for round in [1,2,3]}
    return report


def calibration_fit(data):
    slopes=[]
    for round in [1,2,3]:
        idx=np.asarray([i for i,row in enumerate(data['metadata']) if row['round']==round])
        base=data['current'][idx].astype(np.float64)
        target=np.asarray([data['metadata'][i]['target'] for i in idx])
        weight=data['weights'][idx]
        slopes.append(float(np.sum(weight*base*target)/(np.sum(weight*base**2)+.001)))
    return slopes


def calibration_predict(data, slopes):
    return np.asarray([slopes[row['round']-1]*data['current'][i] for i,row in enumerate(data['metadata'])])


def bootstrap_improvement(network, baseline, iterations=2000):
    keys=sorted(network['clusters'])
    if keys != sorted(baseline['clusters']):
        raise ValueError('Bootstrap units do not match')
    a=np.asarray([network['clusters'][key]['mse'] for key in keys])
    b=np.asarray([baseline['clusters'][key]['mse'] for key in keys])
    rng=np.random.default_rng(20261108)
    indices=rng.integers(0,len(keys),size=(iterations,len(keys)))
    gains=np.sqrt(np.mean(b[indices],axis=1))-np.sqrt(np.mean(a[indices],axis=1))
    return [float(v) for v in np.quantile(gains,[.025,.975])]


def main(root):
    protocol=json.loads((root/'experiment-protocol.json').read_text())
    manifest_bytes=(root/'dataset-manifest.json').read_bytes()
    manifest=json.loads(manifest_bytes)
    assert protocol['training']['epochs']==40 and protocol['architecture']==[4096,16,1]
    seen={}
    for game in manifest['games']:
        if game['seed'] in seen and seen[game['seed']]!=game['split']:
            raise ValueError('A seed leaks across data splits')
        seen[game['seed']]=game['split']
    # Only train and validation are loaded while choosing weights / epoch.
    train=load_split(root,manifest,'train',True)
    valid=load_split(root,manifest,'validation')
    settings=protocol['training']
    rng=np.random.default_rng(settings['seed'])
    params={'w1':(rng.standard_normal((4096,16))*.025).astype(np.float32),
            'b1':np.zeros(16,np.float32),'w2':(rng.standard_normal(16)*.06).astype(np.float32)}
    first={key:np.zeros_like(value) for key,value in params.items()}
    second={key:np.zeros_like(value) for key,value in params.items()}
    best_loss=float('inf');best_epoch=0;best=None;step=0;curve=[]
    start=time.time()
    (root/'fitting-code-manifest.json').write_text(json.dumps({'trainerSha256':sha(pathlib.Path(__file__).read_bytes()),
        'datasetSha256':sha(manifest_bytes),'protocolSha256':sha((root/'experiment-protocol.json').read_bytes()),
        'python':sys.version,'numpy':np.__version__},indent=2)+'\n')
    for epoch in range(1,settings['epochs']+1):
        order=rng.permutation(len(train['y']))
        for begin in range(0,len(order),settings['batchSize']):
            ids=order[begin:begin+settings['batchSize']]
            _,grads=gradient(params,train['x'][ids],train['y'][ids],train['weights'][ids],settings['l2'])
            step+=1
            for key,grad in grads.items():
                first[key]=.9*first[key]+.1*grad
                second[key]=.999*second[key]+.001*grad**2
                params[key]-=settings['learningRate']*(first[key]/(1-.9**step))/(np.sqrt(second[key]/(1-.999**step))+1e-8)
                if not np.isfinite(params[key]).all():
                    raise ValueError('Nonfinite parameter update')
        val_prediction=valid['current']+50*predict(params,valid['x'])
        score=seed_metrics(valid,val_prediction)
        if score['rmse']<best_loss:
            best_loss=score['rmse'];best_epoch=epoch;best={key:value.copy() for key,value in params.items()}
        row={'epoch':epoch,'validationRmse':score['rmse'],'validationMae':score['mae'],
             'selectedEpoch':best_epoch,'elapsedSeconds':time.time()-start}
        curve.append(row);write_json(root/'training-curve.json',curve)
        print(json.dumps(row),flush=True)
    model={'architecture':[4096,16,1],'featureVersion':3,'activation':'tanh','objective':protocol['objective'],'scale':50,
           'w1':best['w1'].tolist(),'b1':best['b1'].tolist(),'w2':best['w2'].tolist(),
           'selectedEpoch':best_epoch,'selection':'validation RMSE only; tests unopened until this model was saved',
           'datasetSha256':sha(manifest_bytes),'trainSeeds':sorted(game['seed'] for game in manifest['games'] if game['split']=='train')}
    model_path=root/'model.json';write_json(model_path,model)
    model_hash=sha(model_path.read_bytes())
    # Freeze first, then open the two test sets exactly once for reporting.
    slopes=calibration_fit(train)
    reports={};predictions={}
    for split in ['train','validation','selfplay-test','strong-test']:
        data=train if split=='train' else valid if split=='validation' else load_split(root,manifest,split)
        net=data['current']+50*predict(best,data['x'])
        linear=calibration_predict(data,slopes)
        reports[split]={'network':evaluate(data,net),'current':evaluate(data,data['current']),
                        'calibration':evaluate(data,linear)}
        reports[split]['rmseImprovement95Interval']=bootstrap_improvement(reports[split]['network'],reports[split]['current'])
        predictions[split]=[{**row,'current':float(data['current'][i]),'prediction':float(net[i]),'calibration':float(linear[i])}
                            for i,row in enumerate(data['metadata'])]
    strong=reports['strong-test'];heldout=reports['selfplay-test']
    gate={'strongPositiveInterval':strong['rmseImprovement95Interval'][0]>0,
          'strongBeatsCalibration':strong['network']['rmse']<strong['calibration']['rmse'],
          'earlyAndMidNotWorse':all(strong['network']['rounds'][str(r)]['rmse']<=strong['current']['rounds'][str(r)]['rmse'] for r in [1,2]),
          'selfplayTestImproves':heldout['network']['rmse']<heldout['current']['rmse']}
    write_json(root/'predictions.json',{'modelSha256':model_hash,'splits':predictions})
    write_json(root/'metrics.json',{'modelSha256':model_hash,'selectedEpoch':best_epoch,'reports':reports,'gate':gate,
        'gatePassed':all(gate.values()),'calibrationSlopes':slopes,'elapsedSeconds':time.time()-start,
        'scope':'Realized continuation return prediction, not optimal game value or evidence of playing strength'})
    print(json.dumps({'completed':True,'selectedEpoch':best_epoch,'gate':gate,'gatePassed':all(gate.values())}),flush=True)


if __name__=='__main__':
    main(pathlib.Path(sys.argv[1]).resolve())
