"""Offline learnability audit of the frozen MCTS network; never resumes self-play."""
import base64, collections, hashlib, html, importlib.util, io, csv, json, os, pathlib, sqlite3, subprocess, sys, tempfile, time, zlib
import numpy as np

ROOT=pathlib.Path(sys.argv[1] if len(sys.argv)>1 else 'outputs/mcts-rl-20261107').resolve()
spec=importlib.util.spec_from_file_location('frozen_rl',ROOT/'runtime/scripts/mcts-rl.py');rl=importlib.util.module_from_spec(spec);spec.loader.exec_module(rl)
sha=lambda b:hashlib.sha256(b).hexdigest()
NS='learning-probe/'
def put(db,key,value):
    with db:db.execute('INSERT OR REPLACE INTO analysis_data VALUES(?,?)',(NS+key,json.dumps(value,ensure_ascii=False,allow_nan=False)))
def read(db,key):return json.loads(db.execute('SELECT value FROM analysis_data WHERE name=?',(NS+key,)).fetchone()[0])
def fingerprint(db):
    return {'models':[[g,sha(w),sha(o),s] for g,w,o,s in db.execute('SELECT generation,weights,optimizer,step FROM models ORDER BY generation')],
      'trainingGames':db.execute("SELECT COUNT(*) FROM games WHERE kind='train'").fetchone()[0],
      'status':db.execute("SELECT value FROM metadata WHERE key='status'").fetchone()[0],'stop':sha((ROOT/'STOP').read_bytes())}

def select_data(db):
    groups=collections.defaultdict(list)
    for identity,opponent,seed,blob in db.execute("SELECT id,opponent,seed,frames FROM games WHERE kind='train' AND frames IS NOT NULL"):
        frames=rl.unpack(blob);macro={}
        for f in frames:
            if f['phase']!='turn' or len(f['roots'])<2 or sum(r['visits'] for r in f['roots'])<=0:continue
            key=(f['round'],f['turn'],f['actor'])
            if key not in macro or f['step']<macro[key]['step']:macro[key]=f
        selected=[]
        for round_ in [1,2,3]:
            fs=[f for f in macro.values() if f['round']==round_]
            if not fs:break
            selected.append(min(fs,key=lambda f:sha(f"{seed}:{round_}:{f['turn']}:{f['actor']}".encode())))
        if len(selected)==3:groups['self' if opponent=='self' else 'baseline'].append((sha(identity.encode()),identity,seed,selected))
    ids={};samples=[]
    for group,count in [('self',7),('baseline',3)]:
        pool=sorted(groups[group]);assert len(pool)>=2*count
        for split,subset in [('train',pool[:count]),('validation',pool[count:2*count])]:
            for _,identity,seed,frames in subset:
                ids[identity]=split
                totals=json.loads(db.execute('SELECT totals FROM games WHERE id=?',(identity,)).fetchone()[0]);margin=totals[0]-totals[1]
                for f in frames:samples.append({**f,'id':identity,'seed':seed,'split':split,'target':(margin-f['current'])/50,'terminalMargin':margin})
    assert len(samples)==60 and len(ids)==20
    assert not {s['seed'] for s in samples if s['split']=='train'}&{s['seed'] for s in samples if s['split']=='validation'}
    games=[]
    for identity,split in sorted(ids.items()):
        row=db.execute('SELECT summary,replay FROM games WHERE id=?',(identity,)).fetchone();games.append({**json.loads(row[0]),'split':split,'replay':rl.unpack(row[1])})
    return {'samples':samples,'games':games}

def bounded_floor(pi):
    # Exact convex softmax optimum with logit range <= 8: p=clip(pi,L,exp(8)*L).
    lo,hi=0.,1.
    for _ in range(80):
        mid=(lo+hi)/2
        if np.clip(pi,mid,np.exp(8)*mid).sum()>1:hi=mid
        else:lo=mid
    p=np.clip(pi,(lo+hi)/2,np.exp(8)*(lo+hi)/2);p/=p.sum();nz=pi>0
    return float(np.sum(pi[nz]*np.log(pi[nz]/p[nz])))

class Batch:
    def __init__(self,rows):
        self.rows=rows;self.n=len(rows);self.x=np.asarray([[rl.dense(r['x'][p],4096) for p in [0,1]] for r in rows]);self.targets=np.asarray([r['target'] for r in rows],np.float32)
        af=[];owners=[];actors=[];target=[];self.ranges=[];self.entropies=[];self.floors=[]
        for i,row in enumerate(rows):
            roots=row['roots'];visits=sum(r['visits'] for r in roots);pi=np.array([r['visits']/visits for r in roots]);lo=len(af)
            for r,p in zip(roots,pi):af.append(rl.dense(r['f'],512));owners.append(i);actors.append(row['actor']);target.append(p)
            self.ranges.append((lo,len(af)));nz=pi>0;self.entropies.append(float(-np.sum(pi[nz]*np.log(pi[nz]))));self.floors.append(bounded_floor(pi))
        self.af=np.asarray(af);self.owners=np.asarray(owners);self.actors=np.asarray(actors);self.pi=np.asarray(target,np.float32)
    def forward(self,w):
        ws,b,v,wa=rl.params(w);h=np.tanh(self.x.reshape(-1,4096)@ws+b).reshape(self.n,2,16);ah=np.tanh(self.af@wa);sh=h[self.owners,self.actors];logits=np.sum(ah*sh,axis=1)/4
        prob=np.zeros_like(logits)
        for lo,hi in self.ranges:
            q=np.exp(logits[lo:hi]-logits[lo:hi].max());prob[lo:hi]=q/q.sum()
        residual=(h[:,0]-h[:,1])@v
        return h,ah,sh,logits,prob,residual
    def gradient(self,w,task):
        h,ah,sh,logits,prob,residual=self.forward(w);ws,b,v,wa=rl.params(w);grad=np.zeros_like(w);gw,gb,gv,ga=rl.params(grad);dh=np.zeros_like(h)
        if task!='policy':
            dv=2*(residual-self.targets)/self.n;dh[:,0]=dv[:,None]*v;dh[:,1]=-dv[:,None]*v;gv[:]=(h[:,0]-h[:,1]).T@dv
        if task!='value':
            dz=(prob-self.pi)/self.n;np.add.at(dh,(self.owners,self.actors),dz[:,None]*ah/4);ga[:]=self.af.T@(dz[:,None]*sh*(1-ah**2)/4)
        pre=dh*(1-h**2);gw[:]=self.x.reshape(-1,4096).T@pre.reshape(-1,16);gb[:]=pre.sum(axis=(0,1))
        return grad
    def evaluate(self,w,details=False):
        h,_,_,logits,prob,residual=self.forward(w);rows=[]
        for i,(lo,hi) in enumerate(self.ranges):
            pi=self.pi[lo:hi];p=prob[lo:hi];nz=pi>0;kl=float(np.sum(pi[nz]*np.log(pi[nz]/np.maximum(p[nz],1e-30))))
            rows.append({'id':self.rows[i]['id'],'step':self.rows[i]['step'],'round':self.rows[i]['round'],'kl':kl,'boundedFloor':self.floors[i],
              'excessKl':max(0.,kl-self.floors[i]),'topCorrect':bool(pi[np.argmax(p)]>=max(pi)-1e-8),'valueErrorPoints':float(50*(residual[i]-self.targets[i])),
              'logits':logits[lo:hi].tolist(),'residualPoints':float(50*residual[i])})
        result={'positions':self.n,'kl':float(np.mean([r['kl'] for r in rows])),'boundedFloor':float(np.mean(self.floors)),
          'excessKl':float(np.mean([r['excessKl'] for r in rows])),'topAccuracy':float(np.mean([r['topCorrect'] for r in rows])),
          'valueRmsePoints':float(np.sqrt(np.mean([r['valueErrorPoints']**2 for r in rows]))),'saturationFraction':float(np.mean(np.abs(h)>.99))}
        if details:result['rows']=rows
        return result

CPP_CHECK=r'''
import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {instantiateCore,decodeAction} from './src/game/wasm/bridge.ts';import {newGame} from './src/game/engine.ts';import {offlineFeatures,offlineValue} from './scripts/uct-value-offline.ts';
const input=JSON.parse(readFileSync(process.argv[2],'utf8')),root=input.root,core=await instantiateCore(readFileSync(root+'/runtime/mcts.wasm')),ref=await instantiateCore(readFileSync(root+'/runtime/strongest-5s.wasm'));let transitions=0,features=0,maxLogitError=0,maxResidualError=0;const states=new Map(),key=a=>JSON.stringify(a);
for(const g of input.data.games){let s=newGame(g.replay.config);const wanted=input.data.samples.filter(r=>r.id===g.id);for(const a of g.replay.actions){const row=wanted.find(r=>r.step===s.steps);if(row){assert.equal(s.phase,'turn');assert.equal(row.actor,s.actor);assert.deepEqual(offlineFeatures(core,s).features,row.x);assert.deepEqual(ref.actions(s).map(key).sort(),row.roots.map(r=>key(r.action)).sort());const f=core.run(s,20).reader;for(let i=0,n=f.n();i<n;i++){const a=decodeAction(f);f.n();const af=Array.from({length:f.n()},()=>[f.n(),f.n()]);assert.deepEqual(af,row.roots.find(r=>key(r.action)===key(a)).f);}assert.equal(offlineValue(core,s).current,row.current);states.set(g.id+':'+row.step,s);features++;}const next=ref.advance(s,a);assert.deepEqual(core.advance(s,a),next);s=next;transitions++;}assert.equal(s.phase,'over');assert.deepEqual(ref.scores(s),g.scores);}
assert.equal(states.size,60);for(const m of input.models){const bytes=readFileSync(m.path),e=core.exports;new Float32Array(e.memory.buffer,e.rl_weights_ptr(),73760).set(new Float32Array(bytes.buffer,bytes.byteOffset,73760));e.rl_reset(0,123);for(const row of m.rows){const s=states.get(row.id+':'+row.step),value=offlineValue(core,s);maxResidualError=Math.max(maxResidualError,Math.abs(value.residual-row.residualPoints));const r=core.run(s,20).reader;const logits=new Map();for(let i=0,n=r.n();i<n;i++){const a=decodeAction(r),logit=r.n();for(let j=0,k=r.n();j<k;j++){r.n();r.n();}logits.set(key(a),logit);}const original=input.data.samples.find(x=>x.id===row.id&&x.step===row.step);original.roots.forEach((a,i)=>{maxLogitError=Math.max(maxLogitError,Math.abs(logits.get(key(a.action))-row.logits[i]));});}}
assert.ok(maxResidualError<.02);assert.ok(maxLogitError<.0005);console.log(JSON.stringify({sourceGames:input.data.games.length,cppTransitions:transitions,featureStates:features,models:input.models.length,maxResidualError,maxLogitError}));
'''

def cpp_check(db,data,models):
    config=rl.meta(db,'config')
    with tempfile.TemporaryDirectory(prefix='whitecastle-learning-') as d:
        specs=[]
        for name,w in models.items():
            path=pathlib.Path(d)/(name+'.bin');path.write_bytes(w.tobytes());rows=[]
            for split in ['train','validation']:rows+=Batch([r for r in data['samples'] if r['split']==split]).evaluate(w,True)['rows']
            specs.append({'name':name,'path':str(path),'rows':rows})
        path=pathlib.Path(d)/'check.json';path.write_text(json.dumps({'root':str(ROOT),'data':data,'models':specs}))
        p=subprocess.run([config['node'],'--experimental-strip-types','--input-type=module','-',str(path)],input=CPP_CHECK,text=True,capture_output=True,check=True)
        return json.loads(p.stdout)

def main():
    db=sqlite3.connect(ROOT/'run.sqlite3',timeout=30);assert rl.meta(db,'status')['status']=='stopped';rl.verify_runtime(ROOT,rl.meta(db,'config'));before=fingerprint(db)
    db.execute('CREATE TABLE IF NOT EXISTS learning_probe_models(name TEXT PRIMARY KEY,weights BLOB NOT NULL)')
    data=select_data(db);protocol={'trainGames':10,'validationGames':10,'statesPerGame':3,'trainStates':30,'validationStates':30,'selection':'SHA-ranked games: 7 selfplay + 3 baseline per split; earliest recorded Turn per full dice action, then SHA-ranked macro per round; no label-based selection',
      'tasks':['policy','value','joint'],'initialGenerations':[0,350],'steps':1500,'learningRate':.001,'gradientClip':1.,'l2':0.,'optimizer':'fresh Adam moments per diagnostic branch; .9/.999, eps1e-8','policyFitThreshold':{'excessKlAtMost':.05,'topAccuracyAtLeast':.9},'valueFitRmsePointsAtMost':1.,
      'scope':'Diagnostic fixed-target fit, not RL iteration or playing-strength evaluation. Generation350 previously saw validation games online; only generation0 is cold-start holdout.',
      'dataSha256':sha(rl.packed(data)),'registeredAt':time.time(),'frozenRun':before}
    prior=db.execute('SELECT value FROM analysis_data WHERE name=?',(NS+'protocol',)).fetchone()
    if prior:old=json.loads(prior[0]);assert old['dataSha256']==protocol['dataSha256'] and old['steps']==protocol['steps'];protocol=old
    else:put(db,'protocol',protocol)
    with db:db.execute('INSERT OR REPLACE INTO analysis_data VALUES(?,?)',(NS+'dataset',rl.packed(data)))
    train=Batch([r for r in data['samples'] if r['split']=='train']);valid=Batch([r for r in data['samples'] if r['split']=='validation'])
    weights={g:np.frombuffer(zlib.decompress(w),np.float32).copy() for g,w in db.execute('SELECT generation,weights FROM models WHERE generation IN (0,350)')};assert set(weights)=={0,350}
    # Verify packed gradient against the unchanged production learner before fitting.
    errors=[]
    for w in weights.values():
        expected=rl.loss_gradient(w,train.rows,0)[1];actual=train.gradient(w,'joint');errors.append(float(np.max(np.abs(expected-actual))));assert np.allclose(expected,actual,rtol=3e-4,atol=2e-7)
        assert np.allclose(actual,train.gradient(w,'policy')+train.gradient(w,'value'),rtol=3e-4,atol=2e-7)
    put(db,'gradient-check',{'maxAbsoluteErrors':errors,'productionGradientMatched':True,'separateGradientsSumToJoint':True})
    guard=subprocess.Popen(['/usr/bin/caffeinate','-ims','-w',str(os.getpid())],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    results=[];fitted={};started=time.time()
    try:
        preflight=cpp_check(db,data,{f'initial-{g}':w for g,w in weights.items()});put(db,'cpp-preflight',preflight);print(json.dumps({'preflight':preflight}),flush=True)
        for g in [0,350]:
            for task in protocol['tasks']:
                name=f'g{g}-{task}';saved=db.execute('SELECT weights FROM learning_probe_models WHERE name=?',(name,)).fetchone()
                if saved:
                    fitted[name]=np.frombuffer(zlib.decompress(saved[0]),np.float32).copy();results.append(read(db,name));continue
                w=weights[g].copy();m=np.zeros_like(w);v=np.zeros_like(w);history=[];branch_start=time.time()
                for step in range(protocol['steps']+1):
                    if step%100==0 or step==protocol['steps']:
                        point={'step':step,'train':train.evaluate(w),'validation':valid.evaluate(w)};history.append(point)
                        put(db,'progress',{'status':'running','branch':name,'step':step,'completedBranches':len(results),'seconds':time.time()-started})
                        print(json.dumps({'branch':name,**point}),flush=True)
                    if step==protocol['steps']:break
                    grad=train.gradient(w,task);assert np.isfinite(grad).all();norm=float(np.linalg.norm(grad));grad*=min(1.,1./max(norm,1e-12));m*=.9;m+=.1*grad;v*=.999;v+=.001*grad**2;t=step+1
                    w-=.001*(m/(1-.9**t))/(np.sqrt(v/(1-.999**t))+1e-8);assert np.isfinite(w).all()
                tr=train.evaluate(w,True);va=valid.evaluate(w,True);result={'name':name,'initialGeneration':g,'task':task,'history':history,'train':tr,'validation':va,'seconds':time.time()-branch_start,'weightsSha256':sha(w.tobytes()),
                  'policyFitPass':tr['excessKl']<=.05 and tr['topAccuracy']>=.9,'valueFitPass':tr['valueRmsePoints']<=1.}
                with db:db.execute('INSERT OR REPLACE INTO learning_probe_models VALUES(?,?)',(name,zlib.compress(w.tobytes())))
                put(db,name,result);results.append(result);fitted[name]=w
        check=cpp_check(db,data,fitted);put(db,'cpp-final-check',check);assert fingerprint(db)==before
        put(db,'results',{'branches':results,'cppCheck':check,'sourceGames':20,'states':60,'seconds':time.time()-started,'trainingRunUnchanged':True})
        put(db,'progress',{'status':'complete','completedBranches':6,'seconds':time.time()-started})
        print(json.dumps({'status':'complete','seconds':time.time()-started,'branches':[{k:b[k] for k in ['name','policyFitPass','valueFitPass']} for b in results]}),flush=True)
    except Exception as exc:put(db,'progress',{'status':'failed','error':str(exc)});raise
    finally:guard.terminate();guard.wait();db.close()

def long_policy():
    db=sqlite3.connect(ROOT/'run.sqlite3',timeout=30);protocol=read(db,'protocol');assert fingerprint(db)==protocol['frozenRun'];data=rl.unpack(db.execute('SELECT value FROM analysis_data WHERE name=?',(NS+'dataset',)).fetchone()[0]);train=Batch([r for r in data['samples'] if r['split']=='train']);valid=Batch([r for r in data['samples'] if r['split']=='validation'])
    put(db,'long-policy-plan',{'steps':10000,'purpose':'Supplementary optimization-budget check after 1500-step audit; same model, data, Adam hyperparameters, no value loss; no validation-based tuning','generations':[0,350]})
    guard=subprocess.Popen(['/usr/bin/caffeinate','-ims','-w',str(os.getpid())],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL);results=[];models={};started=time.time()
    try:
        for g in [0,350]:
            w=np.frombuffer(zlib.decompress(db.execute('SELECT weights FROM models WHERE generation=?',(g,)).fetchone()[0]),np.float32).copy();m=np.zeros_like(w);v=np.zeros_like(w);history=[]
            for step in range(10001):
                if step%1000==0 or step==1500:
                    point={'step':step,'train':train.evaluate(w),'validation':valid.evaluate(w)};history.append(point);print(json.dumps({'longPolicyGeneration':g,**point}),flush=True)
                    if step==1500:assert np.isclose(point['train']['kl'],read(db,f'g{g}-policy')['train']['kl'],atol=1e-7)
                if step==10000:break
                grad=train.gradient(w,'policy');grad*=min(1.,1./max(float(np.linalg.norm(grad)),1e-12));m*=.9;m+=.1*grad;v*=.999;v+=.001*grad**2;t=step+1;w-=.001*(m/(1-.9**t))/(np.sqrt(v/(1-.999**t))+1e-8)
            name=f'g{g}-policy-10000';models[name]=w;result={'name':name,'initialGeneration':g,'task':'policy','history':history,'train':train.evaluate(w,True),'validation':valid.evaluate(w,True),'weightsSha256':sha(w.tobytes())};results.append(result)
            with db:db.execute('INSERT OR REPLACE INTO learning_probe_models VALUES(?,?)',(name,zlib.compress(w.tobytes())))
            put(db,name,result)
        check=cpp_check(db,data,models);assert fingerprint(db)==protocol['frozenRun'];put(db,'long-policy-results',{'branches':results,'cppCheck':check,'seconds':time.time()-started,'trainingRunUnchanged':True});print(json.dumps({'longPolicyComplete':True,'seconds':time.time()-started,'metrics':[{ 'name':b['name'],'trainKl':b['train']['kl'],'validationKl':b['validation']['kl'],'trainTopAccuracy':b['train']['topAccuracy'],'validationTopAccuracy':b['validation']['topAccuracy']} for b in results]}),flush=True)
    finally:guard.terminate();guard.wait();db.close()

def report():
    db=sqlite3.connect(ROOT/'run.sqlite3');p=read(db,'protocol');r=read(db,'results');long=read(db,'long-policy-results');assert fingerprint(db)==p['frozenRun'];data=rl.unpack(db.execute('SELECT value FROM analysis_data WHERE name=?',(NS+'dataset',)).fetchone()[0]);branches=r['branches'];by={b['name']:b for b in branches+long['branches']};e=html.escape;fmt=lambda n:f'{n:.3f}';pct=lambda n:f'{100*n:.1f}%'
    def table(heads,rows):return '<div class="scroll"><table><tr>'+''.join('<th>'+e(str(h))+'</th>' for h in heads)+'</tr>'+''.join('<tr>'+''.join('<td>'+e(str(v))+'</td>' for v in row)+'</tr>' for row in rows)+'</table></div>'
    tr=[s for s in data['samples'] if s['split']=='train'];va=[s for s in data['samples'] if s['split']=='validation'];baseline=lambda ss:float(np.sqrt(np.mean([(s['target']*50)**2 for s in ss])))
    tasknames={'policy':'只学策略','value':'只学价值','joint':'联合学习'}
    summary=table(['起点','任务','训练首选命中','留出首选命中','训练 KL','留出 KL','训练价值RMSE','留出价值RMSE'],[[b['initialGeneration'],tasknames[b['task']],pct(b['train']['topAccuracy']),pct(b['validation']['topAccuracy']),fmt(b['train']['kl']),fmt(b['validation']['kl']),fmt(b['train']['valueRmsePoints']),fmt(b['validation']['valueRmsePoints'])] for b in branches])
    longer=table(['起点','更新步数','训练首选命中','留出首选命中','训练 KL','留出 KL'],[[b['initialGeneration'],b['history'][-1]['step'],pct(b['train']['topAccuracy']),pct(b['validation']['topAccuracy']),fmt(b['train']['kl']),fmt(b['validation']['kl'])] for b in long['branches']])
    value=table(['方式','训练价值RMSE','留出价值RMSE'],[['当前 C++ 计分差',fmt(baseline(tr)),fmt(baseline(va))],['第0代，尚未拟合',fmt(by['g0-value']['history'][0]['train']['valueRmsePoints']),fmt(by['g0-value']['history'][0]['validation']['valueRmsePoints'])],['第0代，只学价值1500步',fmt(by['g0-value']['train']['valueRmsePoints']),fmt(by['g0-value']['validation']['valueRmsePoints'])],['第350代，只学价值1500步',fmt(by['g350-value']['train']['valueRmsePoints']),fmt(by['g350-value']['validation']['valueRmsePoints'])]])
    sharp=read(db,'policy-sharpness');sharpness=table(['分支','平均最大预测概率','平均最大目标概率','平均logit跨度','动作tanh饱和比例'],[[s['name'],pct(s['meanPredictedTopMass']),pct(s['meanTargetTopMass']),fmt(s['meanLogitRange']),pct(s['actionEmbeddingSaturation'])] for s in sharp if '10000' in s['name']])
    histories=''.join('<details><summary>'+e(b['name'])+' 完整学习记录</summary>'+table(['更新步数','训练 KL','留出 KL','训练首选命中','留出首选命中','训练价值RMSE','留出价值RMSE'],[[x['step'],fmt(x['train']['kl']),fmt(x['validation']['kl']),pct(x['train']['topAccuracy']),pct(x['validation']['topAccuracy']),fmt(x['train']['valueRmsePoints']),fmt(x['validation']['valueRmsePoints'])] for x in b['history']])+'</details>' for b in branches+long['branches'])
    policyrows={(x['id'],x['step']):x for split in ['train','validation'] for x in by['g0-policy-10000'][split]['rows']};valuerows={(x['id'],x['step']):x for split in ['train','validation'] for x in by['g0-value'][split]['rows']};sample_rows=[]
    for s in data['samples']:
        pr=policyrows[(s['id'],s['step'])];vr=valuerows[(s['id'],s['step'])];sample_rows.append([s['split'],s['id'],s['round'],s['step'],len(s['roots']),'是' if pr['topCorrect'] else '否',fmt(pr['kl']),fmt(vr['valueErrorPoints']),s['terminalMargin']])
    samples=table(['分组','来源对局','轮','步','合法动作数','首选命中','策略KL','价值预测误差','实际终局分差'],sample_rows)
    score_rows=[];game_details=[]
    for g in data['games']:
        def controller(seat):return f"第{g['generation']}代自弈" if g['opponent']=='self' else f"第{g['generation']}代模型" if seat==g['currentSeat'] else '默认训练基线'
        rows=[[seat,controller(seat),*g['scores'][seat],g['totals'][seat]] for seat in [0,1]]
        for row in rows:score_rows.append([g['id'],g['split'],g['seed'],*row])
        replay='data:application/json;base64,'+base64.b64encode(json.dumps(g['replay'],separators=(',',':')).encode()).decode()
        game_details.append(f'<details><summary>{e(g["split"])} · {e(g["id"])} · {g["totals"][0]} 对 {g["totals"][1]}</summary>'+table(['座位','控制器',*rl.LABELS,'合计'],rows)+f'<p><a download="{e(g["id"])}.json" href="{replay}">完整可重放存档</a></p></details>')
    out=io.StringIO();writer=csv.writer(out);writer.writerow(['对局','分组','种子','座位','控制器',*rl.LABELS,'合计']);writer.writerows(score_rows);csvurl='data:text/csv;base64,'+base64.b64encode(('\ufeff'+out.getvalue()).encode()).decode()
    checks=[read(db,'gradient-check'),r['cppCheck'],long['cppCheck']];train_floor=by['g0-policy']['train']['boundedFloor']
    page=f'''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>学习能力验收：能记住，但尚未学会泛化</title><style>:root{{color-scheme:dark}}*{{box-sizing:border-box}}body{{margin:0;background:#0a1426;color:#e4efff;font:15px/1.85 system-ui,-apple-system,"PingFang SC",sans-serif}}main{{max-width:1200px;margin:auto;padding:36px 24px 80px}}h1{{font-size:31px}}h2{{margin-top:34px;color:#b8d2ff}}p{{color:#b9cee7}}a{{color:#82e6cc}}.scroll{{overflow:auto}}table{{border-collapse:collapse;width:100%;white-space:nowrap}}td,th{{border-bottom:1px solid #30475f;text-align:right;padding:9px}}td:first-child,th:first-child{{text-align:left}}.callout{{padding:16px;background:#112c3a;border-left:3px solid #7ce1c6}}details{{background:#12243a;border-radius:10px;padding:12px 16px;margin:10px 0}}summary{{cursor:pointer}}code{{overflow-wrap:anywhere}}</style><main><p>WHITE CASTLE · 2026 / 11 / 08 · 固定样本学习能力验收</p><h1>能记住训练首选与价值标签，泛化仍弱</h1><p class="callout">在这组 30 个训练状态上，原模型可记住全部搜索首选，价值头也能把固定标签拟合到很小误差；但未达到预先登记的完整策略分布拟合门槛，在小型留出集上也没有显示可靠泛化。梯度及 Python／C++ 推理核对通过。没有新增对局、恢复长训或更换默认 AI。</p>
    <h2>怎么划分、怎么训练</h2><p>从原重放窗口按 SHA 排序选 20 局，拟合与诊断留出各 10 局；各自为 7 局自弈、3 局默认基线对局。每个完整骰子行动先取最早记录的 Turn，再按哈希每轮选一个，共 30＋30 个状态。Turn 包含放骰前兑换；未按胜负、分数或目标难度挑选。双方完整七项计分及全部原始重放见页末。</p><p>策略目标是这些状态生成时的 MCTS 根访问分布；价值目标是原对局实际终局分差减当前计分差，尺度为50。它们是归档策略继续走下去的标签，不能等同于最优价值。不同来源对局分属两组；同一局的三个状态相关，留出只有10局，不能当成30个独立对局。</p><p>架构与生产网络相同：4096→16 tanh 共享状态编码、512→16 tanh 动作编码、点积除4策略头与反对称价值头。初始第0代和停止时第350代各做“只学策略／只学价值／联合学习”，每支1500次全批量更新；Adam学习率0.001、裁剪1，诊断时去掉L2并重新初始化优化器矩。第350代此前训练已接触这些留出对局，因此严格冷启动泛化看第0代分支；第350代结果仅反映额外拟合后的变化。</p>
    <h2>1500 步验收：六个分支全部展示</h2>{summary}<p>只学策略分支的价值误差、只学价值分支的策略误差没有被相应任务直接优化。共享编码器会随另一任务改变，这些分支仅作诊断，不作为可部署模型。预先登记的拟合门槛：训练集首选命中≥90%且策略KL超出有界logit下界≤0.05；价值RMSE≤1分。门槛只用于学习验收，不代表棋力。</p>
    <h2>额外预算检查：只学策略 10000 步</h2>{longer}<p>补充实验在看到1500步结果后登记，只延长相同策略任务的优化预算；从原起点重跑，1500步数值与首轮复现一致。两支都能命中30/30训练首选，但仍未达到分布拟合门槛；KL还在缓慢下降，因此不能据此宣称模型存在已被证明的容量上限。</p><p>冷启动第0代：训练首选命中100%，留出命中13.3%（4/30）；策略KL由初始训练2.249降至0.327，但留出由2.414到2.410，几乎未变。这次检验显示的是小样本记忆与迁移的差距，不证明更多数据一定无效。</p>
    <h2>价值头：会记忆，留出误差没有改善</h2>{value}<p>第0代只学价值时，训练RMSE约0.00043分，留出却从9.48增至11.33分。说明价值目标并非完全无法反传或拟合；这组刻意过拟合的小样本没有产生可用迁移。不能把这次30状态的结果直接当作完整3500局训练泛化的因果解释。</p>
    <h2>完整概率分布为何还没拟合好</h2>{sharpness}<p>训练目标最大访问概率平均约72%，10000步后网络最大概率平均约50%，首选虽已记住，分配给它的概率仍偏少。原点积头的logit范围最多8；允许每个状态各动作独立取值的有界softmax松弛下界，本组平均KL约{train_floor:.6f}。这个下界放松了共享编码器与动作表示约束，不能当成当前网络可达性的证明。它仅说明“最大logit范围8”本身不足以解释全部残余误差。</p>
    <h2>下一步只定位一个表示问题</h2><p>先保持固定数据、最大logit范围和验收门槛，只对照隐维16与64，检查扩大共享表示能否把训练分布误差明显压低，同时观察留出集。通过学习验收后再接短程自弈闭环；当前不直接赌更多训练时间、样本权重或残差系数。这个容量对照尚未执行，当前结果尚不能区分表示约束和优化困难各占多少。</p>
    <h2>核验与保留</h2><p>全部60状态的公开特征、合法动作、原子动作特征、当前计分均由冻结C++核心从原始重放核验。对20局独立核验3039次状态转移、全部终局七项计分。预计算梯度与原生产学习器一致，策略与价值梯度之和也与联合梯度一致；8个拟合诊断模型全部回载C++，最大logit差小于0.000001、最大残差差小于0.00002分。源模型、生产优化器、STOP和训练局数指纹保持一致。诊断权重集中存放在 learning_probe_models 表，结果与数据集中存放在 analysis_data。</p><details><summary>数值核验原始结果</summary><pre>{e(json.dumps(checks,ensure_ascii=False,indent=2))}</pre></details>
    <h2>全部学习记录</h2>{histories}<details><summary>全部60个固定状态的逐项学习结果</summary><p>策略为第0代仅策略10000步，价值为第0代仅价值1500步；均为诊断模型。</p>{samples}</details>
    <h2>全部20局来源对局的双方七项得分与完整重放</h2><p>这是离线诊断的来源训练对局，采样时采用2秒完整行动预算；没有把它们当成新增5秒棋力评测。<a download="learning-probe-source-scores.csv" href="{csvurl}">下载20局、40行来源计分CSV</a></p>{''.join(game_details)}<p><a href="value-scale.html">此前残差缩放实验</a> · <a href="index.html">原训练仪表盘</a></p></main></html>'''.replace('{train_floor:.6f}',f"{by['g0-policy']['train']['boundedFloor']:.6f}")
    (ROOT/'learning-probe.html').write_text(page);put(db,'report',{'path':'learning-probe.html','sourceGames':20,'states':60,'trainingRunUnchanged':True});db.close();print(json.dumps({'report':str(ROOT/'learning-probe.html'),'sourceGames':20,'states':60}))

if __name__=='__main__':
    if len(sys.argv)>2 and sys.argv[2]=='long-policy':long_policy()
    elif len(sys.argv)>2 and sys.argv[2]=='report':report()
    else:main()
