"""One listwise conditional ranker fit, using only archived MCTS visits."""
import gc,gzip,hashlib,json,pathlib,sys,time
import numpy as np
root=pathlib.Path(sys.argv[1] if len(sys.argv)>1 else 'outputs/completed-chain-policy-20261116').resolve()
read=lambda p:json.loads(p.read_text())
sha=lambda b:hashlib.sha256(b).hexdigest()
def write(p,v):p.write_text(json.dumps(v,ensure_ascii=False,separators=(',',':'))+'\n')
protocol=read(root/'protocol.json');manifest=read(root/'dataset-manifest.json');assert not (root/'model.json').exists()
assert protocol['objective']=='conditional-completed-chain-policy-v1' and protocol['architecture']==[4096,16,1]
(root/'numeric').mkdir(exist_ok=True)
allroots=[];stores={};games=[];sourcechecks=0
# Per-game sparse storage avoids a multi-gigabyte dense feature bank. It is not new data.
for g in manifest['games']:
 raw=(root/g['path']).read_bytes();assert sha(raw)==g['sha256'];data=json.loads(gzip.decompress(raw));sourcechecks+=1
 pointers=[0];indices=[];values=[];row_count=0
 for r in data['roots']:
  cs=r['classes'];r['featureRowStart']=row_count;r['featureStore']=g['game']
  for c in cs:
   for perspective in c.pop('features'):
    ix,v=zip(*perspective);indices.extend(ix);values.extend(v);pointers.append(len(indices));row_count+=1
  allroots.append(r)
 ptr=np.asarray(pointers,np.int64);ix=np.asarray(indices,np.uint16);v=np.asarray(values,np.float32)
 target=root/'numeric'/f'game-{g["game"]}.npz';np.savez_compressed(target,ptr=ptr,indices=ix,values=v)
 stores[g['game']]={'ptr':ptr,'indices':ix,'values':v};games.append(g)
 del indices,values,pointers,data;gc.collect()
write(root/'root-metadata.json',{'roots':allroots})
train=[r for r in allroots if r['fitEligible'] and r['split']=='train'];valid=[r for r in allroots if r['fitEligible'] and r['split']=='validation']
assert set(r['seed'] for r in train)==set(protocol['splits']['train'])
assert not set(r['seed'] for r in train)&set(protocol['splits']['test'])
train_count={gid:sum(r['game']==gid for r in train) for gid in {r['game'] for r in train}}
weights={gid:len(train)/len(train_count)/n for gid,n in train_count.items()}

def features(rs):
 count=sum(len(r['classes']) for r in rs);x=np.zeros((count*2,4096),np.float32);segments=[];offset=0
 for r in rs:
  n=len(r['classes']);store=stores[r['featureStore']];row=r['featureRowStart'];ptr=store['ptr'];start,end=int(ptr[row]),int(ptr[row+n*2])
  lengths=np.diff(ptr[row:row+n*2+1]);row_ids=np.repeat(np.arange(offset*2,(offset+n)*2),lengths)
  x[row_ids,store['indices'][start:end]]=store['values'][start:end]
  target=np.asarray([c['target'] for c in r['classes']],np.float32);assert abs(float(target.sum())-1)<1e-5
  segments.append((r,offset,offset+n,target));offset+=n
 return x,segments

def forward(params,x):
 h=np.tanh(x@params['w1']+params['b1']).reshape(-1,2,16)
 z=(h[:,0]-h[:,1])@params['w2'];return z,h

def loss_gradient(params,x,segs,root_weights):
 z,h=forward(params,x);derivative=np.zeros_like(z);loss=0.
 for r,a,b,t in segs:
  logits=z[a:b];p=np.exp(logits-logits.max());p/=p.sum();w=root_weights[r['game']]/len(segs)
  derivative[a:b]=(p-t)*w;loss-=w*float(np.sum(t*np.log(np.maximum(p,1e-30))))
 d=derivative[:,None];d0=d*params['w2']*(1-h[:,0]**2);d1=-d*params['w2']*(1-h[:,1]**2);dz=np.stack((d0,d1),axis=1).reshape(-1,16)
 l2=protocol['training']['l2']
 grads={'w1':x.T@dz+l2*params['w1'],'b1':dz.sum(axis=0),'w2':((h[:,0]-h[:,1])*d).sum(axis=0)+l2*params['w2']}
 loss+=.5*l2*(float(np.sum(params['w1']**2))+float(np.sum(params['w2']**2)))
 return loss,grads

def evaluate(params,rs,save=False):
 out=[]
 for begin in range(0,len(rs),8):
  batch=rs[begin:begin+8];x,segs=features(batch);z,_=forward(params,x)
  for r,a,b,t in segs:
   logits=z[a:b].astype(np.float64);logits-=logits.max();p=np.exp(logits);p/=p.sum();loss=-float(np.sum(t*np.log(np.maximum(p,1e-30))))
   chosen=int(np.argmax(logits));counts=np.asarray([c['visits'] for c in r['classes']]);top=int(counts.max());h=np.asarray([c['hand'] for c in r['classes']]);hi=int(np.argmax(h));raw=np.asarray([c['raw'] for c in r['classes']]);ri=int(np.argmax(raw));teacher=r['conditionalTeacherClass']
   record={'key':r['key'],'game':r['game'],'seed':r['seed'],'split':r['split'],'round':r['round'],'turn':r['turn'],'classes':len(t),'nll':loss,'uniformNll':float(np.log(len(t))),
    'modelHit':float(counts[chosen]==top),'handHit':float(counts[hi]==top),'rawHit':float(counts[ri]==top),'uniformHit':float(np.sum(counts==top)/len(t)),
    'modelStrictHit':float(chosen==teacher),'handStrictHit':float(hi==teacher),
    'modelTeacherMass':float(t[chosen]),'handTeacherMass':float(t[hi]),'optimalTeacherMass':float(t.max()),
    'modelClass':chosen,'handClass':hi,'teacherClass':teacher,'globalTeacherRepresented':r['globalTeacherRepresented'],'completeVisitMass':r['completeVisitMass']}
   if save:record['logits']=logits.tolist();record['probabilities']=p.tolist()
   out.append(record)
 return out

def aggregate(rows,field):
 gs={}
 for r in rows:gs.setdefault((r['seed'],r['game']),[]).append(r[field])
 by_seed={}
 for (seed,g),vs in gs.items():by_seed.setdefault(seed,[]).append(float(np.mean(vs)))
 cluster={str(seed):float(np.mean(vs)) for seed,vs in by_seed.items()}
 return float(np.mean(list(cluster.values()))),cluster

def metrics(rows,ci=False):
 fields=['nll','uniformNll','modelHit','handHit','rawHit','uniformHit','modelStrictHit','handStrictHit','modelTeacherMass','handTeacherMass','optimalTeacherMass','completeVisitMass','globalTeacherRepresented']
 out={k:aggregate(rows,k)[0] for k in fields};out.update(roots=len(rows),games=len({r['game'] for r in rows}),seeds=len({r['seed'] for r in rows}))
 if ci:
  _,a=aggregate(rows,'modelHit');_,b=aggregate(rows,'handHit');keys=sorted(a);delta=np.asarray([a[k]-b[k] for k in keys]);rng=np.random.default_rng(20261116)
  idx=rng.integers(0,len(keys),size=(20000,len(keys)));out['modelMinusHandHit']=float(delta.mean());out['modelMinusHandHitCI95']=np.quantile(np.mean(delta[idx],axis=1),[.025,.975]).tolist()
 return out

settings=protocol['training'];assert settings['epochs']==20 and settings['batchRoots']==8
rng=np.random.default_rng(settings['seed']);params={'w1':(rng.standard_normal((4096,16))*.025).astype(np.float32),'b1':np.zeros(16,np.float32),'w2':(rng.standard_normal(16)*.06).astype(np.float32)}
first={k:np.zeros_like(v) for k,v in params.items()};second={k:np.zeros_like(v) for k,v in params.items()};step=0;best=None;best_loss=float('inf');selected=0;curve=[];start=time.time()
write(root/'fitting-manifest.json',{'sourceSha256':sha(pathlib.Path(__file__).read_bytes()),'protocolSha256':sha((root/'protocol.json').read_bytes()),'datasetSha256':sha((root/'dataset-manifest.json').read_bytes()),
 'python':sys.version,'numpy':np.__version__,'trainingSeeds':sorted({r['seed'] for r in train}),'validationSeeds':sorted({r['seed'] for r in valid}),'testLabelsUsedForFitting':False,'architecture':[4096,16,1]})
# Numerical differentiation checks the actual fitted listwise loss before any update.
check_rng=np.random.default_rng(101);check_params={k:v.astype(np.float64).copy() for k,v in params.items()};cx=np.zeros((12,4096),np.float64);cx[:,:4]=check_rng.normal(size=(12,4))*.3
cs=[({'game':0},0,3,np.asarray([.2,.3,.5])),({'game':0},3,6,np.asarray([.6,.1,.3]))];_,cg=loss_gradient(check_params,cx,cs,{0:1.});max_gradient_error=0.
for key,index in [('w1',(0,0)),('w1',(1,3)),('w1',(3,15)),('b1',(0,)),('b1',(7,)),('w2',(2,)),('w2',(12,))]:
 old=check_params[key][index];eps=1e-5;check_params[key][index]=old+eps;plus,_=loss_gradient(check_params,cx,cs,{0:1.});check_params[key][index]=old-eps;minus,_=loss_gradient(check_params,cx,cs,{0:1.});check_params[key][index]=old
 error=abs((plus-minus)/(2*eps)-cg[key][index]);max_gradient_error=max(max_gradient_error,error);assert error<1e-6
z,_=forward(check_params,cx);flipped,_=forward(check_params,cx.reshape(-1,2,4096)[:,::-1].reshape(-1,4096));assert np.max(np.abs(z+flipped))<1e-12
write(root/'gradient-check.json',{'status':'passed','finiteDifferenceCoordinates':7,'maxAbsoluteGradientError':max_gradient_error,'antisymmetricScoreCheck':True})
for epoch in range(1,21):
 order=rng.permutation(len(train))
 for begin in range(0,len(order),8):
  rs=[train[int(i)] for i in order[begin:begin+8]];x,segs=features(rs);_,grads=loss_gradient(params,x,segs,weights);step+=1
  for k,grad in grads.items():
   first[k]=.9*first[k]+.1*grad;second[k]=.999*second[k]+.001*grad**2;params[k]-=settings['learningRate']*(first[k]/(1-.9**step))/(np.sqrt(second[k]/(1-.999**step))+1e-8);assert np.isfinite(params[k]).all()
 rows=evaluate(params,[r for r in valid if r['round']==1]);score=metrics(rows)
 if score['nll']<best_loss:best_loss=score['nll'];best={k:v.copy() for k,v in params.items()};selected=epoch
 item={'epoch':epoch,'validationOpeningNll':score['nll'],'validationOpeningTopHit':score['modelHit'],'handTopHit':score['handHit'],'selectedEpoch':selected,'elapsedSeconds':time.time()-start}
 curve.append(item);write(root/'training-curve.json',curve);print(json.dumps(item),flush=True)
model={'architecture':[4096,16,1],'featureVersion':3,'activation':'tanh','objective':protocol['objective'],'outputUnit':'logit','currentScoreResidual':False,'valueModelCompatible':False,
 'w1':best['w1'].tolist(),'b1':best['b1'].tolist(),'w2':best['w2'].tolist(),'selectedEpoch':selected,'trainingSeeds':protocol['splits']['train'],'datasetSha256':sha((root/'dataset-manifest.json').read_bytes()),
 'support':'Conditional ranking of completed nonrevealing candidate pools; terminal exact score bypass; otherwise retain H.'}
write(root/'model.json',model);model_hash=sha((root/'model.json').read_bytes())
# Only after freezing the checkpoint do held-out roots enter the evaluator.
predictions={};reports={}
for split in ['train','validation','test']:
 rows=evaluate(best,[r for r in allroots if r['fitEligible'] and r['split']==split],True);predictions[split]=rows
 groups={'opening':[r for r in rows if r['round']==1],'firstOwnMove':[r for r in rows if r['round']==1 and r['turn']<2],'round2':[r for r in rows if r['round']==2],'round3':[r for r in rows if r['round']==3],'all':rows}
 reports[split]={name:metrics(rs,split=='test') for name,rs in groups.items() if rs}
test=reports['test']['opening'];passed=test['modelHit']>test['handHit'] and test['modelMinusHandHitCI95'][0]>0
write(root/'predictions.json',{'modelSha256':model_hash,'splits':predictions});write(root/'metrics.json',{'modelSha256':model_hash,'selectedEpoch':selected,'reports':reports,'retrospectiveImitationGatePassed':passed,
 'runtimeExperimentalEnabled':False,'newCompleteGames':0,'newTrainingRuns':1,'elapsedSeconds':time.time()-start,'scope':'Teacher-visit imitation within complete public candidate subsets, not playing strength or a full policy over revealing routes.'})
print(json.dumps({'complete':True,'selectedEpoch':selected,'testOpening':test,'gatePassed':passed,'modelSha256':model_hash}),flush=True)
