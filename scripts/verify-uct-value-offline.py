"""Independent float64 model/metric audit; no trainer import or search calls."""
import gzip
import hashlib
import json
import pathlib
import sys
import numpy as np

root=pathlib.Path(sys.argv[1] if len(sys.argv)>1 else 'outputs/uct-value-offline-20261107').resolve()
read=lambda name:json.loads((root/name).read_text())
sha=lambda raw:hashlib.sha256(raw).hexdigest()
runtime=read('extraction-runtime-manifest.json')
for file,expected in runtime['files'].items():
    assert sha((root/file).read_bytes())==expected,file
protocol=read('experiment-protocol.json');plan=read('data-plan.json');dataset=read('dataset-manifest.json')
fit=read('fitting-code-manifest.json');model=read('model.json');metrics=read('metrics.json');predictions=read('predictions.json');cpp=read('cpp-checks.json')
assert fit['trainerSha256']==sha((root/'executor/scripts/train-uct-value-offline.py').read_bytes())
assert fit['datasetSha256']==sha((root/'dataset-manifest.json').read_bytes())==model['datasetSha256']
assert fit['protocolSha256']==sha((root/'experiment-protocol.json').read_bytes())
assert sha((root/'model.json').read_bytes())==metrics['modelSha256']==predictions['modelSha256']==cpp['modelSha256']
assert model['architecture']==[4096,16,1] and model['scale']==50
assert model['objective']=='antisymmetric-terminal-margin-residual-v1'
assert len(dataset['games'])==len(plan['records'])==1030
assert set(model['trainSeeds'])=={g['seed'] for g in dataset['games'] if g['split']=='train'}
assert len(set(model['trainSeeds']))==692
seen={};all_rows={};maximum_error=0;source_checks=0;replay_checks=0;positions=0
w1=np.asarray(model['w1'],dtype=np.float64);b1=np.asarray(model['b1'],dtype=np.float64);w2=np.asarray(model['w2'],dtype=np.float64)
for game,source in zip(dataset['games'],plan['records']):
    assert game['id']==source['id'] and game['split']==source['split'] and game['seed']==source['seed']
    assert game['seed'] not in seen or seen[game['seed']]==game['split'];seen[game['seed']]=game['split']
    assert sha(pathlib.Path(source['replay']).read_bytes())==source['replaySha256']
    assert sha(pathlib.Path(source['summary']).read_bytes())==source['summarySha256'];source_checks+=2
    assert sha((root/game['replay']).read_bytes())==game['replaySha256'];replay_checks+=1
    raw=(root/game['data']).read_bytes();assert sha(raw)==game['dataSha256'];data=json.loads(gzip.decompress(raw))
    assert data['target']==game['target']==source['score7']
    assert [sum(row) for row in game['target']]==game['scores']==source['scores']
    assert data['sourceReplaySha256']==source['replaySha256']
    assert sum(row['stage']=='dice' for row in data['states'])==18
    assert len({row['step'] for row in data['states']})==len(data['states'])
    if source['sourcePurpose']=='evaluation':assert game['split']=='strong-test'
    expected=predictions['splits'][game['split']]
    # Indexing by immutable game ID and step; row order is not trusted.
    if game['split'] not in all_rows:
        all_rows[game['split']]={(row['id'],row['step']):row for row in expected}
    x=np.zeros((len(data['states']),2,4096),dtype=np.float64)
    for i,state in enumerate(data['states']):
        assert state['phase']!='over'
        for p in range(2):
            indices,values=zip(*state['features'][p]);assert len(indices)==len(set(indices))
            assert min(indices)>=0 and max(indices)<4096;x[i,p,list(indices)]=values
        current=sum(state['current'][0])-sum(state['current'][1])
        row=all_rows[game['split']][(game['id'],state['step'])]
        assert row['current']==current and row['target']==sum(game['target'][0])-sum(game['target'][1])
        assert row['seed']==game['seed'] and row['round']==state['round'] and row['stage']==state['stage']
    h=np.tanh(x.reshape(-1,4096)@w1+b1).reshape(len(x),2,16)
    delta=50*((h[:,0]-h[:,1])@w2)
    for i,state in enumerate(data['states']):
        row=all_rows[game['split']][(game['id'],state['step'])]
        error=abs(row['prediction']-(row['current']+delta[i]));maximum_error=max(maximum_error,error);assert error<.001
    positions+=len(x)


def check_metrics(rows,reported):
    # Independent aggregation: average snapshot errors per game, games per seed.
    groups={}
    for row in rows:groups.setdefault((row['seed'],row['id']),[]).append(row)
    for name,column in [('network','prediction'),('current','current'),('calibration','calibration')]:
        clusters={}
        for (seed,_),items in groups.items():
            error=np.asarray([item[column]-item['target'] for item in items])
            clusters.setdefault(seed,[]).append([np.mean(error**2),np.mean(np.abs(error)),np.mean(error)])
        array=np.asarray([np.mean(games,axis=0) for games in clusters.values()])
        result=[np.sqrt(np.mean(array[:,0])),np.mean(array[:,1]),np.mean(array[:,2])]
        for field,value in zip(['rmse','mae','bias'],result):assert abs(reported[name][field]-value)<1e-6,(name,field)
for split,rows in predictions['splits'].items():
    check_metrics(rows,metrics['reports'][split])
    for round in [1,2,3]:
        reports={name:metrics['reports'][split][name]['rounds'][str(round)] for name in ['network','current','calibration']}
        check_metrics([row for row in rows if row['round']==round],reports)
curve=read('training-curve.json');assert len(curve)==40
best=min(curve,key=lambda row:row['validationRmse']);assert best['epoch']==model['selectedEpoch']==metrics['selectedEpoch']
assert abs(best['validationRmse']-metrics['reports']['validation']['network']['rmse'])<1e-5
strong=metrics['reports']['strong-test'];heldout=metrics['reports']['selfplay-test']
gate={'strongPositiveInterval':strong['rmseImprovement95Interval'][0]>0,
      'strongBeatsCalibration':strong['network']['rmse']<strong['calibration']['rmse'],
      'earlyAndMidNotWorse':all(strong['network']['rounds'][str(r)]['rmse']<=strong['current']['rounds'][str(r)]['rmse'] for r in [1,2]),
      'selfplayTestImproves':heldout['network']['rmse']<heldout['current']['rmse']}
assert gate==metrics['gate'] and all(gate.values())==metrics['gatePassed']
assert cpp['status']=='pass' and len(cpp['cases'])==198 and len(cpp['terminalChecks'])==66
assert cpp['maxAbsolutePredictionError']<.001
project=pathlib.Path.cwd()
assert sha((project/'native/white_castle.cpp').read_bytes())==protocol['productionSourceSha256']
assert sha((project/'src/game/wasm/white-castle.wasm').read_bytes())==protocol['productionWasmSha256']
report={'status':'pass','games':1030,'positions':positions,'sourceChecksumChecks':source_checks,'replayChecksumChecks':replay_checks,
        'maxIndependentFloat64PredictionError':maximum_error,'cppPredictionCases':198,'cppIndependentReplayGames':66,
        'cppIndependentTransitions':cpp['transitions'],'allExtractionCppTransitions':dataset['cppTransitions'],
        'seedLeakage':False,'terminalRowsInMetrics':False,'modelSelectionUsesTests':False,
        'gatePassed':metrics['gatePassed'],'productionUnchanged':True,'searchIntegrated':False}
(root/'verification.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
print(json.dumps(report,ensure_ascii=False,indent=2))
