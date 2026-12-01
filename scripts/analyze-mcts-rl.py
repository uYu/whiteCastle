"""Paused-run diagnostics, with matched-opening tests and packed artifacts."""
import base64
import concurrent.futures
import importlib.util
import json
import pathlib
import queue
import sqlite3
import subprocess
import sys
import tempfile
import time
import zlib
import hashlib
import statistics
import numpy as np

root=pathlib.Path(sys.argv[1] if len(sys.argv)>1 else 'outputs/mcts-rl-20261107').resolve()
spec=importlib.util.spec_from_file_location('frozen_rl',root/'runtime/scripts/mcts-rl.py');rl=importlib.util.module_from_spec(spec);spec.loader.exec_module(rl)
sha=lambda b:hashlib.sha256(b).hexdigest()
def dbopen():return sqlite3.connect(root/'run.sqlite3',timeout=30)
def store(db,name,value):
    with db:db.execute('INSERT OR REPLACE INTO analysis_data VALUES(?,?)',(name,json.dumps(value,ensure_ascii=False,allow_nan=False)))

def paired(value_ablation=False,extend=False,scale=False):
    db=dbopen();status=rl.meta(db,'status');assert status['status']=='stopped';config=rl.meta(db,'config')
    rl.verify_runtime(root,config)
    db.executescript('CREATE TABLE IF NOT EXISTS analysis_data(name TEXT PRIMARY KEY,value); CREATE TABLE IF NOT EXISTS analysis_games(id TEXT PRIMARY KEY,arm TEXT NOT NULL,payload BLOB NOT NULL);')
    rows=db.execute('SELECT generation,weights FROM models ORDER BY generation').fetchall();last=rows[-1][0]
    selected={'initial':rows[0],'trained':rows[-1]}
    prefix='paired';namespace=''
    if value_ablation:
        generation,blob=rows[-1];full=zlib.decompress(blob);w=np.frombuffer(full,np.float32).copy();rl.params(w)[2][:]=0
        zero=w.tobytes();assert full[:65552*4]==zero[:65552*4] and full[65568*4:]==zero[65568*4:]
        assert np.all(rl.params(w)[2]==0) and np.any(rl.params(np.frombuffer(full,np.float32))[2]!=0)
        selected={'full':rows[-1],'zero':(generation,zlib.compress(zero))};prefix='value-ablation';namespace='value-ablation/'
        if scale:
            quarter=np.frombuffer(full,np.float32).copy();rl.params(quarter)[2][:]*=.25;quarter=quarter.tobytes()
            assert quarter[:65552*4]==full[:65552*4] and quarter[65568*4:]==full[65568*4:]
            selected={'quarter':(generation,zlib.compress(quarter)),'zero':(generation,zlib.compress(zero))};prefix='value-scale';namespace='value-scale/'
    arms=list(selected)
    protocol={'seeds':[(120002000 if scale else 120001000 if value_ablation else 120000000)+i for i in range(5)],'arms':{arm:{'generation':g,'weightsSha256':sha(zlib.decompress(w))} for arm,(g,w) in selected.items()},
      'budgetMs':5000,'workers':4,'gamesPerArm':10,'comparison':'Each model versus identical frozen strongest 1041, same five new openings with seat swaps; no fitting or model selection',
      'candidateSha256':sha((root/'runtime/mcts.wasm').read_bytes()),'baselineSha256':sha((root/'runtime/strongest-5s.wasm').read_bytes()),'frozenSourceSha256':sha((root/'runtime/mcts.cpp').read_bytes()),'registeredAt':time.time()}
    if value_ablation:protocol.update(comparison='Trained generation 350 full value versus identical prior with V[65552:65568] zeroed; each versus frozen strongest 1041 on five new paired openings and both seats; fixed 5s full dice action; no fitting',changedParameterSlice=[65552,65568],baseWeightsSha256=sha(full))
    if scale:
        protocol.update(comparison='Frozen generation 350 future residual coefficient 0.25 versus 0; each versus identical strongest 1041; five new openings with seat swaps, 5s shared full-action budget; no fitting',residualCoefficients={'quarter':.25,'zero':0})
        oldseeds={json.loads(s)['seed'] for s, in db.execute('SELECT summary FROM games')}
        for identity,payload in db.execute('SELECT id,payload FROM analysis_games'):
            if not identity.startswith(prefix+'-'):oldseeds.add(rl.unpack(payload)['seed'])
        assert not set(protocol['seeds'])&oldseeds
        frozen=json.loads(db.execute("SELECT value FROM analysis_data WHERE name='value-ablation/frozen-run'").fetchone()[0])
        assert [[g,sha(w),sha(o),step] for g,w,o,step in db.execute('SELECT generation,weights,optimizer,step FROM models ORDER BY generation')]==frozen['models']
        store(db,namespace+'frozen-run',frozen)
    prior=db.execute('SELECT value FROM analysis_data WHERE name=?',(namespace+'protocol',)).fetchone()
    if prior:assert json.loads(prior[0])['arms']==protocol['arms'];protocol=json.loads(prior[0])
    else:store(db,namespace+'protocol',protocol)
    progress_key=namespace+'progress'
    if extend:
        assert value_ablation and protocol['seeds']==list(range(120001000,120001005))
        assert json.loads(db.execute('SELECT value FROM analysis_data WHERE name=?',(namespace+'progress',)).fetchone()[0])['status']=='complete'
        assert db.execute("SELECT COUNT(*) FROM analysis_games WHERE id LIKE 'value-ablation-%'").fetchone()[0]>=20
        parent=protocol
        planned={**parent,'seeds':list(range(120001000,120001015)),'newSeeds':list(range(120001005,120001015)),
          'gamesPerArm':30,'newGamesPerArm':20,'parentProtocol':namespace+'protocol','parentProtocolSha256':sha(json.dumps(parent,sort_keys=True).encode()),
          'registeredAt':time.time(),'comparison':'Same frozen value-head ablation; add ten pre-registered new openings and both seats, for thirty games per arm; no tuning or fitting'}
        prior=db.execute('SELECT value FROM analysis_data WHERE name=?',(namespace+'expanded-protocol',)).fetchone()
        if prior:
            protocol=json.loads(prior[0]);assert protocol['arms']==planned['arms'] and protocol['seeds']==planned['seeds'] and protocol['parentProtocolSha256']==planned['parentProtocolSha256']
        else:protocol=planned;store(db,namespace+'expanded-protocol',protocol)
        progress_key=namespace+'expanded-progress'
    expected=protocol['gamesPerArm']*len(arms)
    guard=subprocess.Popen(['/usr/bin/caffeinate','-ims','-w',str(__import__('os').getpid())],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    workers=[];available=queue.Queue()
    try:
        with tempfile.TemporaryDirectory(prefix='whitecastle-analysis-') as temporary:
            models={}
            for arm,(generation,blob) in selected.items():
                path=pathlib.Path(temporary)/(arm+'.bin');path.write_bytes(zlib.decompress(blob));models[arm]=str(path)
            if value_ablation:
                fullpath=models.get('full')
                if scale:
                    fullpath=str(pathlib.Path(temporary)/'full-preflight.bin');pathlib.Path(fullpath).write_bytes(full)
                check=subprocess.run([config['node'],'--experimental-strip-types','--input-type=module','-',fullpath,models['zero'],str(root),*([models['quarter']] if scale else [])],input=VALUE_PREFLIGHT,text=True,capture_output=True,check=True)
                preflight=json.loads(check.stdout);store(db,namespace+'preflight',preflight);print(json.dumps({'preflight':preflight}),flush=True)
            for _ in range(4):
                worker=rl.Worker(root,config);workers.append(worker);available.put(worker)
            tasks=[]
            for seed in protocol['seeds']:
                for seat in [0,1]:
                    for arm in arms:
                        identity=f'{prefix}-{arm}-{seed}-{seat}'
                        if db.execute('SELECT 1 FROM analysis_games WHERE id=?',(identity,)).fetchone():continue
                        tasks.append({'id':identity,'kind':'eval','batch':9000,'generation':protocol['arms'][arm]['generation'],'seed':seed,'opponent':'strongest-1041',
                          'currentSeat':seat,'model':models[arm],'modelSha256':protocol['arms'][arm]['weightsSha256'],'analysisArm':arm})
            def replace(w):
                w.close();fresh=rl.Worker(root,config);workers.append(fresh);return fresh
            def job(task):return task,rl.with_retries(task,available.get,available.put,replace)
            count_games=lambda:db.execute('SELECT COUNT(*) FROM analysis_games WHERE id LIKE ?',(prefix+'-%',)).fetchone()[0]
            store(db,progress_key,{'status':'running','completed':count_games(),'expected':expected,'startedAt':time.time()})
            with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
                errors=[]
                for future in concurrent.futures.as_completed([pool.submit(job,t) for t in tasks]):
                    task,outcome=future.result()
                    for attempt in outcome['attempts']:
                        with db:db.execute('INSERT INTO attempts(game_id,record) VALUES(?,?)',(task['id'],rl.packed({**attempt,'task':{**task,'model':None}})))
                    if outcome['payload'] is not None:
                        with db:db.execute('INSERT INTO analysis_games VALUES(?,?,?)',(task['id'],task['analysisArm'],rl.packed(outcome['payload'])))
                        count=count_games();store(db,progress_key,{'status':'running','completed':count,'expected':expected,'updatedAt':time.time()})
                        print(json.dumps({'completed':count,'id':task['id'],'scores':outcome['payload']['totals']}),flush=True)
                    else:errors.append(outcome['error'])
                if errors:raise RuntimeError('; '.join(errors))
            assert count_games()==expected
            store(db,progress_key,{'status':'complete','completed':expected,'finishedAt':time.time()})
    except Exception as exc:
        store(db,progress_key,{'status':'failed','error':str(exc),'updatedAt':time.time()})
        raise
    finally:
        for worker in workers:worker.close()
        guard.terminate();guard.wait();db.close()

VALUE_PREFLIGHT=r'''
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {instantiateCore} from './src/game/wasm/bridge.ts';
import {offlineValue} from './scripts/uct-value-offline.ts';
const [full,zero,root,quarter]=process.argv.slice(2),bytes=readFileSync(root+'/runtime/mcts.wasm');
const cores=await Promise.all([full,zero,...(quarter?[quarter]:[])].map(async p=>{const c=await instantiateCore(bytes),e=c.exports,w=readFileSync(p);new Float32Array(e.memory.buffer,e.rl_weights_ptr(),73760).set(new Float32Array(w.buffer,w.byteOffset,73760));e.rl_reset(0,123);return c;}));
const probes=JSON.parse(readFileSync('outputs/policy-search-gap-20261106/position-manifest.json','utf8')).probes;
let count=0,nonzero=0;
for(const {state:s} of probes){if(s.phase==='over')continue;
 assert.deepEqual(cores[0].run(s,20).reader.values,cores[1].run(s,20).reader.values);
 assert.deepEqual(cores[0].actions(s),cores[1].actions(s));
 const a=offlineValue(cores[0],s),b=offlineValue(cores[1],s);
 assert.equal(b.residual,0);assert.equal(b.prediction0,b.current);nonzero+=Number(Math.abs(a.residual)>1e-6);count++;
 if(quarter){assert.deepEqual(cores[0].run(s,20).reader.values,cores[2].run(s,20).reader.values);assert.deepEqual(cores[0].actions(s),cores[2].actions(s));const c=offlineValue(cores[2],s);assert.ok(Math.abs(c.residual-.25*a.residual)<1e-5);assert.equal(c.current,a.current);}
}
assert.ok(count>0&&nonzero>0);
console.log(JSON.stringify({positions:count,nonzeroOriginalValues:nonzero,priorIdentical:true,legalActionsIdentical:true,zeroResidual:true,cppCoreUnchanged:true,...(quarter?{quarterResidualVerified:true}:{} )}));
'''

def metrics(rows,prediction):
    games={}
    for row,p in zip(rows,prediction):games.setdefault((row['seed'],row['id']),[]).append(float(p-row['target']))
    seeds={}
    for (seed,_),errors in games.items():
        e=np.asarray(errors);seeds.setdefault(seed,[]).append([np.mean(e**2),np.mean(np.abs(e)),np.mean(e)])
    a=np.asarray([np.mean(g,axis=0) for g in seeds.values()])
    return {'rmse':float(np.sqrt(a[:,0].mean())),'mae':float(a[:,1].mean()),'bias':float(a[:,2].mean()),'seeds':len(seeds),'games':len(games),'positions':len(rows)}

def offline():
    db=dbopen();data=json.loads(zlib.decompress(db.execute("SELECT value FROM analysis_data WHERE name='heldout-states'").fetchone()[0]));rows=data['samples']
    result={'scope':data['scope'],'heldoutStates':len(rows),'games':data['games'],'independentSeeds':data['seeds'],'cppTransitions':data['cppTransitions'],'models':{}}
    for generation,blob in db.execute('SELECT generation,weights FROM models WHERE generation IN (0,(SELECT MAX(generation) FROM models),170)').fetchall():
        w=np.frombuffer(zlib.decompress(blob),np.float32);ws,b,v,wa=rl.params(w);pred=[];saturated=[]
        for start in range(0,len(rows),128):
            subset=rows[start:start+128];x=np.asarray([[rl.dense(r['x'][p],4096) for p in [0,1]] for r in subset]);h=np.tanh(x.reshape(-1,4096)@ws+b).reshape(len(subset),2,16)
            pred.extend(np.asarray([r['current'] for r in subset])+50*((h[:,0]-h[:,1])@v));saturated.append(float(np.mean(np.abs(h)>.99)))
        pred=np.asarray(pred);model={'overall':metrics(rows,pred),'saturatedHiddenFraction':float(np.mean(saturated)),
          'rounds':{str(r):metrics([x for x in rows if x['round']==r],pred[[i for i,x in enumerate(rows) if x['round']==r]]) for r in [1,2,3]},
          'sourceStages':{str(s):metrics([x for x in rows if x['slot']==s],pred[[i for i,x in enumerate(rows) if x['slot']==s]]) for s in [0,1,2]}}
        model['candidateViewBias']=float(np.mean([(p-r['target'])*(1 if r['currentSeat']==0 else -1) for r,p in zip(rows,pred)]))
        result['models'][str(generation)]=model
    current=np.asarray([r['current'] for r in rows]);result['currentScoreBaseline']={'overall':metrics(rows,current),'rounds':{str(r):metrics([x for x in rows if x['round']==r],current[[i for i,x in enumerate(rows) if x['round']==r]]) for r in [1,2,3]}}
    result['policyTargets']={};all_stats=[];game_stats=[]
    for identity,blob in db.execute("SELECT id,frames FROM games WHERE kind='train' AND frames IS NOT NULL ORDER BY id"):
        frames=rl.unpack(blob);stats=[]
        for f in frames:
            roots=f['roots'];count=sum(r['visits'] for r in roots)
            if count<=0 or len(roots)<2:continue
            logits=np.asarray([r['logit'] for r in roots]);prior=np.exp(logits-logits.max());prior/=prior.sum();pi=np.asarray([r['visits']/count for r in roots]);nz=pi>0
            stats.append({'phase':f['phase'],'cache':bool(f['cacheHit']),'visits':count,'k':len(roots),'visited':int(sum(nz)),
              'kl':float(sum(pi[nz]*np.log(pi[nz]/prior[nz]))),'targetEntropy':float(-sum(pi[nz]*np.log(pi[nz]))),'priorEntropy':float(-sum(prior*np.log(prior))),
              'sameTop':bool(np.argmax(pi)==np.argmax(prior)),'maxTarget':float(max(pi))})
        all_stats.extend(stats);game_stats.append(stats)
    for label,condition in [('all',lambda s:True),('turn',lambda s:s['phase']=='turn'),('resolve',lambda s:s['phase']=='resolve'),('cached',lambda s:s['cache']),('searched',lambda s:not s['cache'])]:
        ss=[s for s in all_stats if condition(s)];result['policyTargets'][label]={'positions':len(ss),'medianVisits':float(np.median([s['visits'] for s in ss])),'medianLegal':float(np.median([s['k'] for s in ss])),
          'fractionSingleVisit':float(np.mean([s['visits']==1 for s in ss])),'fractionUnder10Visits':float(np.mean([s['visits']<10 for s in ss])),
          'meanKlTargetToPrior':float(np.mean([s['kl'] for s in ss])),'fractionSameTop':float(np.mean([s['sameTop'] for s in ss])),
          'meanMaxTarget':float(np.mean([s['maxTarget'] for s in ss])),'meanNormalizedTargetEntropy':float(np.mean([s['targetEntropy']/np.log(s['k']) for s in ss]))}
    result['policyTargets']['games']=len(game_stats)
    store(db,'offline-diagnostics',result);db.close();print(json.dumps(result,ensure_ascii=False,indent=2))

if __name__=='__main__':
    if len(sys.argv)>2 and sys.argv[2]=='offline':offline()
    else:
        mode=sys.argv[2] if len(sys.argv)>2 else 'paired'
        assert mode in ['paired','value-ablation','value-ablation-extend','value-scale'],mode
        paired(value_ablation=mode.startswith('value-'),extend=mode=='value-ablation-extend',scale=mode=='value-scale')
