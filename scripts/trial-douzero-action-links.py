#!/usr/bin/env python3
"""Single-variable encoding trial, warm-started from the same stopped model.

6144 selfplay games per arm, sequentially; same seeds, optimizer and exploration.
No training games/examples/trajectories are persisted. Two final model snapshots,
one overwritten progress snapshot, scalar metrics and 20 score tables per arm.
"""
import argparse,base64,contextlib,fcntl,hashlib,html,importlib.util,io,json,os
from pathlib import Path
import random,signal,sqlite3,subprocess,sys,threading,time,zlib
import torch
from douzero_model import BoardQ

REPO=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('dmc_base',REPO/'scripts/run-douzero-board.py')
base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
PARENT=REPO/'outputs/douzero-board-20261108/run.sqlite3'
ARM_NAMES={'control':'原编码','semantic':'语义引用'}


def observation(entities,actions,arm):
    if arm=='semantic': return entities,actions
    assert arm=='control' and len(entities)>12
    # The extension appends precisely 6 resources for each player. Removing
    # these rows and masking only the new links reproduces frozen v0 inputs.
    assert all(row[0]==1 and row[4]==1 for row in entities[-12:])
    return entities[:-12],[[row[:5]+[-1,-1] if int(row[0]) in (2,8,11) else row for row in plan] for plan in actions]


class Trial(base.Runner):
    def __init__(self,args):
        self.args=args;self.root=Path(args.directory).resolve();self.root.mkdir(parents=True,exist_ok=True)
        self.db=base.connect(self.root);self.lock=threading.RLock();self.inference_lock=threading.Lock()
        self.stop=threading.Event();self.children=set();self.episode_rngs={}
        self.model=BoardQ();self.optimizer=torch.optim.RMSprop(self.model.parameters(),lr=1e-4,alpha=.99,eps=1e-5)
        assert sum(p.numel() for p in self.model.parameters())==690305
        self.rng=random.Random();self.version=0;self.games=0;self.failures=0;self.elapsed=0.;self.boot=time.monotonic()
        self.arm='control';self.arm_elapsed=0.;self.arm_boot=time.monotonic()
        self.metric_step=self.db.execute('SELECT coalesce(max(step),0) FROM metrics').fetchone()[0]
        self.completed=base.meta(self.db,'completedArms') or []
        with sqlite3.connect(PARENT) as parent:
            name=json.loads(parent.execute("SELECT value FROM metadata WHERE key='latestCheckpoint'").fetchone()[0])
            self.parent_bytes=parent.execute('SELECT bytes FROM checkpoints WHERE name=?',(name,)).fetchone()[0]
        parent_sha=hashlib.sha256(self.parent_bytes).hexdigest()
        files=base.SOURCES+['scripts/douzero-action-links.hpp','scripts/build-douzero-action-links.mjs','scripts/trial-douzero-action-links.py']
        files += [str(p.relative_to(REPO)) for p in (self.root/'core').glob('*') if p.is_file()]
        old_config=base.meta(self.db,'config')
        if old_config:
            assert old_config['parentCheckpointSha256']==parent_sha
            for name,expected in self.db.execute('SELECT name,sha FROM sources'):
                assert base.sha(REPO/name)==expected,f'Frozen trial source changed: {name}'
            self.config=old_config
        else:
            manifest=json.loads((self.root/'core/manifest.json').read_text())
            assert base.sha(self.root/'core/after.wasm')==manifest['wasmSha256']
            self.config=dict(name='douzero-action-links-20261109',gamesPerArm=args.games,workers=2,
                batchGames=16,minibatch=32,extraCandidates=32,epochs=1,learningRate=1e-4,
                epsilon=.02,parentCheckpoint=name,parentCheckpointSha256=parent_sha,
                changedVariable='Public observation/action encoding: resource entities and explicit selected-effect/resource references only',
                arms=['control','semantic'],modelParameters=690305,opponents='100% current-model selfplay',
                evaluationGames=20,evaluationSeeds=[710000300+i for i in range(10)],
                trainingBudgetMs=2000,evaluationBudgetMs=5000,
                checkpointPolicy='Final checkpoint per arm; overwrite one progress checkpoint per arm at midpoint; at most3 snapshots',
                retention='No training games/actions/replays/examples/candidate logs; in-memory batches only',
                elapsedComparison='Equal games and updates; sequential arms; identical parent model/optimizer/RNG and per-game exploration seeds')
            with self.db:
                base.meta(self.db,'config',self.config)
                for name in files:self.db.execute('INSERT INTO sources VALUES(?,?)',(name,base.sha(REPO/name)))
        self.reset_parent()

    def reset_parent(self):
        state=torch.load(io.BytesIO(self.parent_bytes),map_location='cpu',weights_only=False)
        self.model.load_state_dict(state['model']);self.optimizer.load_state_dict(state['optimizer'])
        self.rng.setstate(state['rng']);torch.set_rng_state(state['torchRng'])
        self.version=state['version'];self.games=0;self.arm_elapsed=0.;self.arm_boot=time.monotonic();self.episode_rngs.clear()

    def restore_arm(self,arm):
        self.arm=arm;self.reset_parent()
        row=self.db.execute('SELECT bytes FROM checkpoints WHERE name=?',(arm+'-progress',)).fetchone()
        if row:
            state=torch.load(io.BytesIO(row[0]),map_location='cpu',weights_only=False)
            self.model.load_state_dict(state['model']);self.optimizer.load_state_dict(state['optimizer'])
            self.rng.setstate(state['rng']);torch.set_rng_state(state['torchRng'])
            self.version=state['version'];self.games=state['games'];self.arm_elapsed=state['armSeconds'];self.arm_boot=time.monotonic()

    def task(self,kind,index,eid=0):
        batch=self.games//16
        return dict(id=f'{kind}-{batch}-{index}',kind=kind,version=self.version,
            seed=610000000+batch*16+index if kind=='train' else self.config['evaluationSeeds'][index//2],
            seat=index%2,opponent='self' if kind=='train' else 'legacy1041',epsilon=.02 if kind=='train' else 0.,extra=32)

    def score(self,request,task):
        board,actions=observation(request['entities'],request['actions'],self.arm)
        with self.inference_lock:
            self.model.eval();q=self.model.candidates(board,actions)
            if not torch.isfinite(q).all():raise RuntimeError('Nonfinite Q')
            rng=self.episode_rngs.setdefault(task['id'],random.Random(task['seed']^0x2b7ae103))
            index=rng.randrange(len(q)) if rng.random()<task['epsilon'] else int(q.argmax())
            return dict(index=index,q=float(q[index]),version=self.version)

    def play(self,task):
        result=super().play(task)
        if result and self.arm=='control':
            for frame in result['frames']:
                frame['board'],wrapped=observation(frame['board'],[frame['action']],self.arm)
                frame['action']=wrapped[0]
        return result

    def record_metrics(self,metrics):
        values={ARM_NAMES[self.arm]+'/'+key:value for key,value in metrics.items()}
        values['试验/当前分组']=int(self.arm=='semantic')
        values['试验/分组训练局数']=self.games
        with self.lock,self.db:
            self.metric_step+=1
            self.db.execute('INSERT INTO metrics(step,payload) VALUES(?,?)',(self.metric_step,json.dumps(values)))
            base.meta(self.db,'progress',dict(arm=self.arm,version=self.version,games=self.games,failures=self.failures))

    def save_arm(self,final=False):
        name=self.arm+('-final' if final else '-progress');buffer=io.BytesIO()
        torch.save(dict(model=self.model.state_dict(),optimizer=self.optimizer.state_dict(),rng=self.rng.getstate(),
            torchRng=torch.get_rng_state(),version=self.version,games=self.games,
            armSeconds=self.arm_elapsed+time.monotonic()-self.arm_boot),buffer)
        with self.db:
            self.db.execute('INSERT OR REPLACE INTO checkpoints VALUES(?,?,?)',(name,self.version,buffer.getvalue()))
            if final:self.db.execute('DELETE FROM checkpoints WHERE name=?',(self.arm+'-progress',))

    def status(self,phase,**extra):
        with self.lock,self.db:
            base.meta(self.db,'status',dict(phase=phase,arm=self.arm,pid=os.getpid(),version=self.version,
                games=self.games,expected=self.config['gamesPerArm'],failures=self.failures,updated=time.time(),**extra))
        self.write_report()

    def write_report(self):
        status=base.meta(self.db,'status') or {};evaluations=base.meta(self.db,'evaluations') or {}
        cards=[];tables=[]
        for arm,r in evaluations.items():
            title=ARM_NAMES[arm];cards.append(f'<tr><th>{title}</th><td>{r["wins"]}∶{r["games"]-r["wins"]}</td><td>{r["modelMean"]:.2f}</td><td>{r["legacyMean"]:.2f}</td><td>{r["margin"]:+.2f}</td></tr>')
            rows=[]
            for i,g in enumerate(sorted(r['rows'],key=lambda x:(x['seed'],x['seat'])),1):
                for p,label in [(g['seat'],title),(1-g['seat'],'旧最强')]:
                    rows.append(f'<tr><td>{i}</td><td>{g["seed"]}</td><td>{g["seat"]}</td><th>{label}</th>'+''.join(f'<td>{v}</td>' for v in g['scores'][p])+f'<th>{g["totals"][p]}</th></tr>')
            tables.append('<h2>'+title+'：全部逐项得分</h2><div class="scroll"><table><tr><th>局</th><th>开局</th><th>模型座位</th><th>一方</th>'+''.join('<th>'+s+'</th>' for s in base.LABELS)+'<th>总分</th></tr>'+''.join(rows)+'</table></div>')
        comparison=base.meta(self.db,'comparison')
        page='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="refresh" content="60"><title>动作语义引用单变量试验</title><style>body{font:16px/1.6 system-ui;max-width:1200px;margin:32px auto;padding:0 20px;color:#dbe9ff;background:#0d1727}pre{white-space:pre-wrap;background:#16263e;padding:20px;border-radius:12px}table{border-collapse:collapse;width:100%;font-size:14px}th,td{padding:8px;border-bottom:1px solid #3a4d69;text-align:right}.scroll{overflow:auto}a{color:#7bcaff}</style><h1>动作语义引用 · 单变量对照</h1>'
        page+='<p>从相同的19.85小时模型、优化器与随机状态出发。每组6,144局纯自我对弈、384次批更新；控制组恢复原始输入，语义组增加资源实体和奖励/资源动作引用。模型均为690,305参数。两组分别对同一组10开局交换座位，各评测20局旧最强 AI。训练数据仅在内存中，原20小时实验保持停止。</p>'
        page+='<pre>'+html.escape(json.dumps(dict(status=status,completed=self.completed,validation=base.meta(self.db,'validation'),comparison=comparison,swanlab=base.meta(self.db,'swanlab')),ensure_ascii=False,indent=2))+'</pre>'
        if cards:page+='<table><tr><th>组</th><th>胜负</th><th>模型均分</th><th>旧最强均分</th><th>平均分差</th></tr>'+''.join(cards)+'</table>'
        page+=''.join(tables)+'<p>仅改变输入表示；不加入旧 AI 训练样本、不改奖励、不增加搜索、不合并 worker 提速。最终每组只保留1份模型，必要时单独覆盖进度快照。</p></html>'
        temporary=self.root/'index.html.tmp';temporary.write_text(page);temporary.replace(self.root/'index.html')

    def evaluate_arm(self):
        self.episode_rngs.clear();self.status('evaluating')
        results=self.batch([self.task('eval',i) for i in range(20)])
        if self.stop.is_set():return False
        rows=[{k:r[k] for k in ['seed','seat','scores','totals','winner']} for r in results]
        wins=sum(r['winner']==r['seat'] for r in rows);n=len(rows)
        result=dict(games=n,wins=wins,modelMean=sum(r['totals'][r['seat']] for r in rows)/max(1,n),
            legacyMean=sum(r['totals'][1-r['seat']] for r in rows)/max(1,n),
            margin=sum(r['totals'][r['seat']]-r['totals'][1-r['seat']] for r in rows)/max(1,n),rows=rows)
        with self.db:
            evaluations=base.meta(self.db,'evaluations') or {};evaluations[self.arm]=result;base.meta(self.db,'evaluations',evaluations)
        self.record_metrics({'评测/胜率':wins/max(1,n),'评测/分差':result['margin'],'评测/完整局数':n})
        self.write_report();return n==20

    def training_batch(self,tasks):
        accepted={};pending={t['id']:t for t in tasks};stalled=0
        while pending and not self.stop.is_set():
            results=self.batch(list(pending.values()))
            for result in results:
                accepted[result['id']]=result;pending.pop(result['id'],None)
            stalled=stalled+1 if not results else 0
            if stalled>=3:
                raise RuntimeError('No valid game in three retry rounds; progress retained')
            # Keep successful games in RAM and replace only failed seeds. The
            # usual three-attempt retry already happened inside play().
            if pending:
                with self.db:
                    count=base.meta(self.db,'replacementGames') or 0
                    base.meta(self.db,'replacementGames',count+len(pending))
                for task in pending.values():task['seed']+=10000000
        return [accepted[key] for key in sorted(accepted)]

    def validate(self):
        outcomes={}
        original_record=self.record_metrics
        try:
            for arm in ['control','semantic']:
                self.arm=arm;self.reset_parent();measure=[];self.record_metrics=lambda values:measure.append(values)
                start=time.monotonic();results=self.batch([self.task('train',i) for i in range(10)])
                assert len(results)==10
                assert self.learn(results)
                outcomes[arm]=dict(games=10,frames=measure[-1]['训练/批次样本数'],seconds=time.monotonic()-start,
                    loss=measure[-1]['训练/回归损失'],maxMacroMs=max(r['maxMacroMs'] for r in results),optimizerStepVerified=True)
                results.clear()
        finally:self.record_metrics=original_record;self.reset_parent()
        with self.db:base.meta(self.db,'validation',outcomes)
        self.status('prepared',reason='Smoke only; both model/optimizer states reset to identical parent')
        print(json.dumps(outcomes),flush=True)

    def compare(self):
        evaluations=base.meta(self.db,'evaluations') or {}
        if set(evaluations)!=set(ARM_NAMES):return
        a={(r['seed'],r['seat']):r for r in evaluations['control']['rows']}
        b={(r['seed'],r['seat']):r for r in evaluations['semantic']['rows']}
        if len(a)!=20 or set(a)!=set(b):return
        differences=[]
        for key in sorted(a):
            first,second=a[key],b[key];p=key[1]
            differences.append(dict(seed=key[0],seat=p,
                difference=(second['totals'][p]-second['totals'][1-p])-(first['totals'][p]-first['totals'][1-p])))
        comparison=dict(semanticMinusControlMeanMargin=sum(r['difference'] for r in differences)/20,
            pairedGames=differences,positiveGames=sum(r['difference']>0 for r in differences),negativeGames=sum(r['difference']<0 for r in differences),
            interpretation='Same20 paired openings; one short training replication only; score gap alone does not establish improved true win rate')
        pair_means=[sum(r['difference'] for r in differences if r['seed']==seed)/2 for seed in sorted({r['seed'] for r in differences})]
        rng=random.Random(20261109)
        boot=sorted(sum(rng.choices(pair_means,k=10))/10 for _ in range(10000))
        comparison['pairedOpeningBootstrap95']=[boot[249],boot[9749]]
        comparison['trainingSeedReplacements']=base.meta(self.db,'replacementGames') or 0
        with self.db:base.meta(self.db,'comparison',comparison)

    def run_trial(self):
        guard=subprocess.Popen(['/usr/bin/caffeinate','-ims','-w',str(os.getpid())],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        transport=None;current=None
        signal.signal(signal.SIGTERM,self.halt);signal.signal(signal.SIGINT,self.halt)
        self.status('starting',caffeinatePid=guard.pid)
        if not self.args.offline:
            transport=subprocess.Popen([sys.executable,str(REPO/'scripts/run-douzero-board.py'),'--directory',str(self.root),'--telemetry'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        try:
            for arm in ['control','semantic']:
                if arm in self.completed:continue
                current=arm;self.restore_arm(arm);self.status('collecting',caffeinatePid=guard.pid)
                while self.games<self.config['gamesPerArm'] and not self.stop.is_set():
                    if (self.root/'STOP').exists():self.halt();break
                    self.episode_rngs.clear();results=self.training_batch([self.task('train',i) for i in range(16)])
                    if self.stop.is_set():results.clear();break
                    if len(results)!=16:raise RuntimeError('Incomplete fixed-work batch after isolated retries; stop rather than change arm workload')
                    self.learn(results);results.clear()
                    if self.games==self.config['gamesPerArm']//2:self.save_arm()
                    self.status('collecting',caffeinatePid=guard.pid)
                if self.stop.is_set():break
                self.save_arm(final=True)
                if not self.evaluate_arm():
                    if self.stop.is_set():break
                    raise RuntimeError('Incomplete20-game evaluation')
                self.completed.append(arm)
                with self.db:base.meta(self.db,'completedArms',self.completed)
            self.compare();self.status('stopped' if self.stop.is_set() else 'complete',caffeinatePid=None)
        except Exception as error:
            self.status('failed',reason=str(error)[:300]);raise
        finally:
            if self.stop.is_set() and current and current not in self.completed:self.save_arm()
            self.halt();self.write_report()
            if transport:
                try:transport.wait(timeout=20)
                except subprocess.TimeoutExpired:transport.terminate();transport.wait(timeout=5)
            guard.terminate();guard.wait();self.db.execute('PRAGMA wal_checkpoint(TRUNCATE)');self.db.close()


def main():
    p=argparse.ArgumentParser();p.add_argument('--directory',default='outputs/douzero-action-links-20261109')
    p.add_argument('--games',type=int,default=6144);p.add_argument('--check',action='store_true');p.add_argument('--offline',action='store_true')
    args=p.parse_args();assert args.games>0 and args.games%32==0
    os.chdir(REPO);torch.set_num_threads(2);torch.set_num_interop_threads(1)
    root=Path(args.directory).resolve();root.mkdir(parents=True,exist_ok=True)
    with open(root/'.controller.lock','w') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        trial=Trial(args)
        if args.check:trial.validate();trial.db.close()
        else:trial.run_trial()


if __name__=='__main__':main()
