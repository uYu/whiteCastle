"""Independent sparse-data, teacher-target, numeric inference and metric audit."""
import gzip,hashlib,json,pathlib,sys,math,collections,copy
import numpy as np
root=pathlib.Path(sys.argv[1] if len(sys.argv)>1 else 'outputs/completed-chain-policy-20261116').resolve()
read=lambda n:json.loads((root/n).read_text())
sha=lambda b:hashlib.sha256(b).hexdigest()
protocol=read('protocol.json');manifest=read('dataset-manifest.json');model=read('model.json');metrics=read('metrics.json');pred=read('predictions.json');fitting=read('fitting-manifest.json');curve=read('training-curve.json');cpp=read('cpp-checks.json')
assert sha((root/'model.json').read_bytes())==metrics['modelSha256']==pred['modelSha256']==cpp['modelSha256']
assert sha((root/'dataset-manifest.json').read_bytes())==model['datasetSha256']==fitting['datasetSha256']
assert sha((root/'executor/train-as-run.py').read_bytes())==fitting['sourceSha256']
assert model['objective']=='conditional-completed-chain-policy-v1' and model['outputUnit']=='logit' and not model['valueModelCompatible'] and not model['currentScoreResidual']
assert model['architecture']==[4096,16,1] and model['featureVersion']==3
assert sorted(model['trainingSeeds'])==sorted(protocol['splits']['train'])==fitting['trainingSeeds']
assert not set(model['trainingSeeds'])&set(protocol['splits']['test'])
assert min(curve,key=lambda x:x['validationOpeningNll'])['epoch']==model['selectedEpoch']==metrics['selectedEpoch']
assert read('gradient-check.json')['status']=='passed'
w1=np.asarray(model['w1'],np.float64);b1=np.asarray(model['b1'],np.float64);w2=np.asarray(model['w2'],np.float64)
bykey={r['key']:r for rows in pred['splits'].values() for r in rows};corrected=copy.deepcopy(pred);fixed={r['key']:r for rows in corrected['splits'].values() for r in rows}
maxerror=0.;root_count=classes=0;errata=[];teacher_entropy=[];top_gap=[];roles={};scores=[]
for g in manifest['games']:
 assert g['seed'] not in roles or roles[g['seed']]==g['split'];roles[g['seed']]=g['split']
 assert sha((root/g['path']).read_bytes())==g['sha256'];data=json.loads(gzip.decompress((root/g['path']).read_bytes()))
 assert [sum(s) for s in data['scores']]==g['totals']==data['totals'];assert data['scores']==g['scores'];scores.append({'game':g['game'],'scores':g['scores'],'totals':g['totals']})
 for r in data['roots']:
  cs=r['classes']
  for c in cs:
   es=[r['branches'][i] for i in c['edges']];assert all(e['class']==c['index'] and e['boundary']==1 for e in es);assert c['visits']==max(e['visits'] for e in es)
   rep=max(es,key=lambda e:(e['visits'],e['sum']/e['visits'],-e['index']));assert rep['index']==c['representative'];assert sum(e['visits'] for e in es)==c['totalVisits']
  total=sum(c['visits'] for c in cs)
  for c in cs:assert abs(c['target']-c['visits']/total)<1e-14
  assert r['fitEligible']==(r['eligibleRoot'] and len(cs)>=2 and not r['terminalOnly'])
  if not r['fitEligible']:continue
  assert r['firstActions']==r['visitedFirstActions'];root_count+=1;classes+=len(cs)
  bs=[e for e in r['branches'] if e['class'] is not None];winner=max(bs,key=lambda e:(e['visits'],e['sum']/e['visits'],-e['index']))['class']
  row=bykey[r['key']];out=fixed[r['key']]
  if winner!=r['conditionalTeacherClass']:errata.append({'root':r['key'],'split':r['split'],'recordedClass':r['conditionalTeacherClass'],'exactEdgeTieBreakClass':winner,'affected':'strict-winner reporting metadata only; visit targets, fitted gradients, validation NLL and held-out results unchanged'})
  out['teacherClass']=winner;out['modelStrictHit']=float(out['modelClass']==winner);out['handStrictHit']=float(out['handClass']==winner)
  x=np.zeros((len(cs)*2,4096),np.float64)
  for i,c in enumerate(cs):
   for p in range(2):
    ix,v=zip(*c['features'][p]);assert len(ix)==len(set(ix));x[2*i+p,list(ix)]=v
  h=np.tanh(x@w1+b1).reshape(-1,2,16);z=(h[:,0]-h[:,1])@w2;z-=z.max();error=float(np.max(np.abs(z-np.asarray(row['logits']))));maxerror=max(maxerror,error);assert error<1e-4
  logits=np.asarray(row['logits']);prob=np.exp(logits-logits.max());prob/=prob.sum();assert np.max(np.abs(prob-row['probabilities']))<1e-10
  t=np.asarray([c['target'] for c in cs]);assert abs(row['nll']+float(np.sum(t*np.log(prob))))<1e-5
  choice=row['modelClass'];hand=row['handClass'];assert abs(logits[choice]-logits.max())<1e-9;assert cs[hand]['hand']==max(c['hand'] for c in cs)
  maximum=max(c['visits'] for c in cs);assert row['modelHit']==float(cs[choice]['visits']==maximum);assert row['handHit']==float(cs[hand]['visits']==maximum)
  assert abs(row['modelTeacherMass']-cs[choice]['target'])<1e-7;assert abs(row['handTeacherMass']-cs[hand]['target'])<1e-7
  if g['split']=='test' and r['round']==1:
   teacher_entropy.append(-float(np.sum(t*np.log(t))));ts=sorted(t,reverse=True);top_gap.append(ts[0]-ts[1])

def agg(rows,key):
 games={}
 for r in rows:games.setdefault((r['seed'],r['game']),[]).append(r[key])
 seeds={}
 for (seed,_),vs in games.items():seeds.setdefault(seed,[]).append(float(np.mean(vs)))
 return {seed:float(np.mean(vs)) for seed,vs in seeds.items()}
verified=copy.deepcopy(metrics)
for split,rows in corrected['splits'].items():
 masks={'opening':lambda r:r['round']==1,'firstOwnMove':lambda r:r['round']==1 and r['turn']<2,'round2':lambda r:r['round']==2,'round3':lambda r:r['round']==3,'all':lambda r:True}
 for name,mask in masks.items():
  selected=[r for r in rows if mask(r)];reported=verified['reports'][split][name]
  for key in ['nll','uniformNll','modelHit','handHit','rawHit','uniformHit','modelTeacherMass','handTeacherMass','optimalTeacherMass','completeVisitMass','globalTeacherRepresented']:
   value=float(np.mean(list(agg(selected,key).values())));assert abs(value-reported[key])<1e-10
  for key in ['modelStrictHit','handStrictHit']:reported[key]=float(np.mean(list(agg(selected,key).values())))
  if split=='test':
   a=agg(selected,'modelHit');b=agg(selected,'handHit');keys=sorted(a);delta=np.asarray([a[k]-b[k] for k in keys]);rng=np.random.default_rng(20261116);ix=rng.integers(0,len(keys),size=(20000,len(keys)));ci=np.quantile(delta[ix].mean(axis=1),[.025,.975]);assert np.max(np.abs(ci-reported['modelMinusHandHitCI95']))<1e-12
op=verified['reports']['test']['opening'];gate=op['modelHit']>op['handHit'] and op['modelMinusHandHitCI95'][0]>0;assert gate==metrics['retrospectiveImitationGatePassed']==False
assert cpp['status']=='passed' and cpp['roots']==170 and cpp['blockedPolicyChecks']==1 and cpp['maxCenteredLogitError']<1e-4
assert sha(pathlib.Path('native/white_castle.cpp').read_bytes())==protocol['rulesSha256']
verified['metadataTieErrata']=errata;verified['verificationSource']='Independent exact edge-order tie break; original fit artifacts remain immutable.'
(root/'verified-metrics.json').write_text(json.dumps(verified,ensure_ascii=False,indent=2));(root/'metadata-errata.json').write_text(json.dumps(errata,ensure_ascii=False,indent=2))
report={'status':'passed','games':len(manifest['games']),'eligibleRoots':root_count,'candidateClassesAudited':classes,'maxIndependentFloat64CenteredLogitError':maxerror,
 'cppCandidateClasses':cpp['candidateClasses'],'cppExactTerminalChecks':cpp['terminalChecks'],'cppGateRefusalVerified':True,'gradientCheck':'passed',
 'trainSeeds':len(protocol['splits']['train']),'validationSeeds':len(protocol['splits']['validation']),'testSeeds':len(protocol['splits']['test']),
 'testOpeningTeacherEntropy':float(np.mean(teacher_entropy)),'testOpeningTopTwoTargetGapMean':float(np.mean(top_gap)),'testOpeningTopTwoTargetGapMedian':float(np.median(top_gap)),
 'strictWinnerMetadataErrata':len(errata),'errataAffectTrainingTargets':False,'errataAffectHeldoutResults':False,'newCompleteGames':0,'newTrainingRuns':1,'productionChanged':False}
(root/'verification.json').write_text(json.dumps(report,ensure_ascii=False,indent=2));print(json.dumps(report))
