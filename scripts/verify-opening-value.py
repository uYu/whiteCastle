"""Independent archive/hash, float64 inference, split, and metric audit; no training."""
import gzip,hashlib,json,pathlib,sys
import numpy as np
root=pathlib.Path(sys.argv[1] if len(sys.argv)>1 else 'outputs/value-opening-retrain-20261115-v2').resolve()
read=lambda path:json.loads(path.read_text())
sha=lambda x:hashlib.sha256(x).hexdigest()
protocol=read(root/'protocol.json');dataset=read(root/'dataset-manifest.json');model=read(root/'model.json');metrics=read(root/'metrics.json');pred=read(root/'predictions.json');fit=read(root/'fitting-code-manifest.json')
assert sha((root/'dataset-manifest.json').read_bytes())==model['datasetSha256']==fit['datasetSha256']
assert sha((root/'model.json').read_bytes())==metrics['modelSha256']==pred['modelSha256']
assert model['architecture']==[4096,16,1] and model['activation']=='tanh' and model['featureVersion']==3 and model['scale']==50
assert model['objective']=='antisymmetric-terminal-margin-residual-v1'
assert set(model['trainSeeds'])=={g['seed'] for g in dataset['games'] if g['split']=='train'}
assert len(model['trainSeeds'])==692
assert fit['externalGamesInGradient']==0 and fit['testBasedCheckpointSelection'] is False
assert sha(pathlib.Path('native/white_castle.cpp').read_bytes())==protocol['rulesSourceSha256']
assert sha(pathlib.Path('outputs/uct-value-offline-20261107/model.json').read_bytes())==protocol['frozenModelSha256']
curve=read(root/'training-curve.json');assert len(curve)==40
assert min(curve,key=lambda r:r['validationRmse'])['epoch']==model['selectedEpoch']==metrics['selectedEpoch']
w1=np.asarray(model['w1'],np.float64);b1=np.asarray(model['b1'],np.float64);w2=np.asarray(model['w2'],np.float64)
indexed={split:{(r['id'],r['step']):r for r in rows} for split,rows in pred['splits'].items()}
seen={};maxerr=0;states=0;games=0
source={g['id']:g for g in protocol['records']}
for g in dataset['games']:
 assert g['seed'] not in seen or seen[g['seed']]==g['split'];seen[g['seed']]=g['split']
 assert sha(pathlib.Path(source[g['id']]['sourceReplay']).read_bytes())==g['sourceReplaySha256']==source[g['id']]['sourceReplaySha256']
 assert sha((root/g['replay']).read_bytes())==g['replaySha256']
 raw=(root/g['data']).read_bytes();assert sha(raw)==g['dataSha256'];data=json.loads(gzip.decompress(raw))
 assert data['target']==g['target'] and [sum(row) for row in g['target']]==g['scores']
 rows=data['states'];assert len({r['step'] for r in rows})==len(rows)
 roots=[r for r in rows if r['macroStart']];assert len(roots)==18 and len({(r['round'],r['turn']) for r in roots})==18
 assert all(r['phase']=='turn' for r in roots)
 assert sum(r['round']==1 for r in roots)==6 and sum(r['draftRoot'] for r in rows)==2
 x=np.zeros((len(rows),2,4096),np.float64)
 for i,r in enumerate(rows):
  expected=indexed[g['split']][(g['id'],r['step'])]
  assert expected['target']==data['finalMargin']==g['scores'][0]-g['scores'][1]
  assert expected['current']==sum(r['current'][0])-sum(r['current'][1])
  for p in range(2):
   ix,values=zip(*r['features'][p]);assert len(ix)==len(set(ix));x[i,p,list(ix)]=values
 h=np.tanh(x.reshape(-1,4096)@w1+b1).reshape(len(x),2,16);residual=50*((h[:,0]-h[:,1])@w2)
 for i,r in enumerate(rows):
  actual=indexed[g['split']][(g['id'],r['step'])];err=abs(actual['new']-(actual['current']+residual[i]));maxerr=max(maxerr,err);assert err<.001
 states+=len(rows);games+=1
masks={'opening_round1_starts':lambda r:r['macroStart'] and r['round']==1,'first_own_move_starts':lambda r:r['macroStart'] and r['round']==1 and r['turn']<2,
'later_opening_starts':lambda r:r['macroStart'] and r['round']==1 and r['turn']>=2,'draft_roots':lambda r:r['draftRoot'],
'round2_starts':lambda r:r['macroStart'] and r['round']==2,'round3_starts':lambda r:r['macroStart'] and r['round']==3,
'round3_initial_cutoff':lambda r:r['macroStart'] and r['round']==3 and r['turn']==0,'all_samples':lambda r:True}
checked=0
for split,rows in pred['splits'].items():
 for name,mask in masks.items():
  chosen=[r for r in rows if mask(r)]
  if not chosen:continue
  games_by_key={}
  for r in chosen:games_by_key.setdefault((r['seed'],r['id']),[]).append(r)
  for column in ['new','old','manual','current']:
   cluster={}
   for (seed,_),rs in games_by_key.items():
    errors=np.asarray([r[column]-r['target'] for r in rs]);cluster.setdefault(seed,[]).append([np.mean(errors**2),np.mean(np.abs(errors)),np.mean(errors)])
   per_seed=np.asarray([np.mean(gs,axis=0) for gs in cluster.values()]);report=metrics['reports'][split][name]['metrics'][column]
   for field,value in zip(['rmse','mae','bias'],[np.sqrt(np.mean(per_seed[:,0])),np.mean(per_seed[:,1]),np.mean(per_seed[:,2])]):assert abs(report[field]-value)<1e-8
   assert report['seeds']==len(cluster) and report['positions']==len(chosen);checked+=1
cpp=read(root/'cpp-checks.json');assert cpp['status']=='passed' and cpp['games']==70 and cpp['cases']==1400
assert cpp['modelSha256']==metrics['modelSha256'] and cpp['maxAbsolutePredictionError']<1e-4
report={'status':'passed','games':games,'states':states,'trainSeeds':692,'scoreChecksumAndTargetChecks':games,'independentlyCheckedMetrics':checked,
'maxIndependentFloat64PredictionError':maxerr,'cppPredictionCases':cpp['cases'],'cppCurrentRuleReplayGames':cpp['games'],'noNewGames':True,'noProductionChange':True}
(root/'verification.json').write_text(json.dumps(report,ensure_ascii=False,indent=2));print(json.dumps(report))
