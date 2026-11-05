"""Pure learned seven-head value network. Only C++ provides rule/state features and targets."""
import gzip,json,pathlib,sys,time
import numpy as np
root=pathlib.Path(sys.argv[1]);manifest=json.loads((root/'data-manifest.json').read_text())
def read(p):
    with gzip.open(p,'rt') as f:return json.load(f)
FEATURE_VERSION = 3
historical = read(manifest['historical'])
if historical.get('featureVersion') != FEATURE_VERSION:
    raise ValueError('Re-extract historical trajectories with the version 3 encoder')
def compact(game):
    for state in game['states']:
        state['x'] = np.asarray(state['x'], dtype='f')
    return game
games = [compact(g) for g in historical['trajectories']]
games.extend(compact(read(p)) for p in manifest.get('replayFiles', []))
if any(g.get('featureVersion') != FEATURE_VERSION for g in games):
    raise ValueError('Re-extract incompatible replay trajectories before training')
assert all(sum(s['boundary'] for s in g['states'])==18 for g in games)
train=[g for g in games if g['seed']%5!=0];valid=[g for g in games if g['seed']%5==0]
D,H,O=4096,16,7;rng=np.random.default_rng(20261104)
telemetry_path=root/'metrics.jsonl'
metric_epoch=0
current_phase='terminal-fit'
validation_extras={}
validation_preview={}
def record_metrics(metrics):
    with telemetry_path.open('a') as f:
        f.write(json.dumps({'time':time.time(),'phase':current_phase,'metrics':metrics},ensure_ascii=False)+'\n')

params={'w1':(rng.standard_normal((D,H))*.025).astype('f'),'b1':np.zeros(H,'f'),'w2':(rng.standard_normal((H,O))*.06).astype('f'),'b2':np.zeros(O,'f')}
previous=manifest.get('previousModel');resume=bool(previous)
if previous:
    old=json.loads(pathlib.Path(previous).read_text())
    if old.get('featureVersion') != FEATURE_VERSION:
        raise ValueError('Start with fresh weights for the version 3 encoder')
    for k in params:params[k]=np.array(old[k],dtype='f')
mm={k:np.zeros_like(v) for k,v in params.items()};vv={k:np.zeros_like(v) for k,v in params.items()};step=0
optimizer=pathlib.Path(previous).with_name('optimizer.npz') if previous else None
if optimizer and optimizer.exists():
    saved=np.load(optimizer);step=int(saved['step'])
    for k in params:mm[k]=saved['m_'+k];vv[k]=saved['v_'+k]
def pack(gs):
    xx=[];yy=[];ww=[];slices=[];offset=0
    for g in gs:
        n=len(g['states']);xx.extend(x for s in g['states'] for x in s['x']);yy.extend(np.array(g['target'],dtype='f')/50 for _ in range(n));ww.extend([1/n]*(2*n));slices.append((offset,offset+2*n,g));offset+=2*n
    x=np.array(xx,dtype='f');y=np.array(yy,dtype='f').reshape(-1,7);w=np.array(ww,dtype='f');w/=w.mean();return x,y,w,slices
x,y,w,slices=pack(train);vx,vy,vw,vslices=pack(valid)
del games

def forward(a):
    hidden=np.maximum(a@params['w1']+params['b1'],0);return hidden,hidden@params['w2']+params['b2']
def margin_rmse():
    pred=np.concatenate([forward(vx[i:i+512])[1] for i in range(0,len(vx),512)])
    margins=(pred.reshape(-1,2,7).sum(2)[:,0]-pred.reshape(-1,2,7).sum(2)[:,1])*50
    truth=(vy.reshape(-1,2,7).sum(2)[:,0]-vy.reshape(-1,2,7).sum(2)[:,1])*50
    global validation_extras,validation_preview
    err=(pred-vy)*50
    head_rmse=np.sqrt(np.average(err*err,axis=0,weights=vw))
    total_err=err.sum(1)
    validation_extras={'验证/总分RMSE_分':float(np.average(total_err**2,weights=vw)**.5),'验证/总分MAE_分':float(np.average(np.abs(total_err),weights=vw))}
    labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁']
    validation_extras.update({f'验证七项得分/{label}_RMSE':float(head_rmse[i]) for i,label in enumerate(labels)})
    indices=np.linspace(0,len(margins)-1,min(128,len(margins)),dtype=int)
    validation_preview={'actual':truth[indices].tolist(),'predicted':margins[indices].tolist(),'headRMSE':head_rmse.tolist(),'sampleMethod':'128 evenly spaced validation positions; no outcome filtering'}
    return float(np.average((margins-truth)**2,weights=vw[::2])**.5)
best_error=float('inf');best=None;history=[]
def epoch(target,lr=.0007):
    global step,metric_epoch
    loss_sum=0.;weight_sum=0.;active_sum=0.;batches=0;gradient_norms={}
    for indices in np.array_split(rng.permutation(len(x)),max(1,int(np.ceil(len(x)/256)))):
        a=x[indices];h,p=forward(a);delta=(p-target[indices]);grad=np.clip(delta,-.3,.3)*(w[indices,None]/len(indices))
        absolute=np.abs(delta)
        loss_sum+=float(np.sum(np.where(absolute<=.3,.5*delta*delta,.3*(absolute-.15))*w[indices,None]))
        weight_sum+=float(w[indices].sum())*7
        active_sum+=float(np.mean(h>0));batches+=1
        grads={'w2':h.T@grad+1e-5*params['w2'],'b2':grad.sum(0)}
        back=(grad@params['w2'].T)*(h>0);grads.update(w1=a.T@back+1e-5*params['w1'],b1=back.sum(0));step+=1
        for k in params:
            g=grads[k];norm=float(np.linalg.norm(g));gradient_norms[k]=norm;g=g*min(1.,5/(norm+1e-9));mm[k]=.9*mm[k]+.1*g;vv[k]=.999*vv[k]+.001*g*g
            params[k]-=lr*(mm[k]/(1-.9**step))/(np.sqrt(vv[k]/(1-.999**step))+1e-8)
    metric_epoch+=1
    phase_label='终局拟合' if current_phase=='terminal-fit' else 'TD目标'
    record_metrics({f'训练/{phase_label}_Huber损失':loss_sum/max(1e-12,weight_sum),'训练/已完成轮数':metric_epoch,'训练/优化步':step,'训练/学习率':lr,'模型诊断/隐藏单元激活比例':active_sum/max(1,batches),**{f'梯度范数/{k}':v for k,v in gradient_norms.items()},**{f'权重范数/{k}':float(np.linalg.norm(v)) for k,v in params.items()}})
def consider(phase):
    global best_error,best
    error=margin_rmse();history.append({'phase':phase,'validationMarginRMSE':error})
    record_metrics({'验证/分差RMSE_分':error,'验证/当前最优分差RMSE_分':min(best_error,error),'训练/已完成轮数':metric_epoch,**validation_extras})
    if error<best_error:
        best_error=error;best={k:v.copy() for k,v in params.items()}
        preview=root/'selected-validation-preview.json'
        tmp=preview.with_suffix('.tmp');tmp.write_text(json.dumps({**validation_preview,'validationMarginRMSE':error,'epoch':metric_epoch}));tmp.replace(preview)
# Actual terminal-score warm start. No handcrafted estimates are labels or inputs.
for e in range(8 if resume else 35):epoch(y);consider('terminal-fit')
current_phase='TD-lambda'
for iteration in range(5):
    target=np.empty_like(y)
    for start,end,g in slices:
        rows=x[start:end];values=np.concatenate([forward(rows[i:i+512])[1] for i in range(0,len(rows),512)]).reshape(-1,2,7)
        values[-1]=np.array(g['target'],dtype='f')/50;ret=values[-1].copy();returns=[ret.copy()]
        for i in range(len(values)-2,-1,-1):
            lam=.9 if g['states'][i+1]['boundary'] else 1.
            ret=(1-lam)*values[i+1]+lam*ret;returns.append(ret.copy())
        target[start:end]=np.array(returns[::-1]).reshape(-1,7)
    for _ in range(3):epoch(target,lr=.0004)
    consider('TD-lambda')
# Hyperparameter selection is exclusively on training/validation seeds, never battle results.
model={'method':'pure learned MLP value; continual self-play fitted TD(lambda)','architecture':[D,H,O],'featureVersion':FEATURE_VERSION,'activation':'ReLU','outputScale':50,'lambda':.9,'weightsSelectedBy':'seed-grouped validation margin RMSE','validationRMSE':best_error,'trainSeeds':[g['seed'] for g in train],'validationSeeds':[g['seed'] for g in valid],'history':history,'handcraftedEvaluation':False,**{k:v.tolist() for k,v in best.items()}}
(root/'model.json').write_text(json.dumps(model,separators=(',',':'))+'\n')
# Moment estimates correspond to final optimizer iteration, not best validation epoch;
# resume the selected network with clean moments to avoid mismatched optimizer state.
np.savez_compressed(root/'optimizer.npz',step=0,**{'m_'+k:np.zeros_like(v) for k,v in best.items()},**{'v_'+k:np.zeros_like(v) for k,v in best.items()})
print(json.dumps({'games':len(train)+len(valid),'trainRows':len(x),'validationRMSE':best_error,'architecture':[D,H,O],'pureLearned':True}),flush=True)
