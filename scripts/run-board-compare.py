#!/usr/bin/env python3
"""20h fixed-perspective afterstate comparison, current-model selfplay only.

One nonrecursive common-world A/B fork per primary game. Win/loss supervision:
terminal BCE anchors V; disagreeing branch outcomes add softplus(-y*(VA-VB)).
Training states, paths and pairs never touch disk. Sparse model archives and
one overwritten recovery snapshot share one SQLite database.
"""
import argparse,base64,contextlib,fcntl,hashlib,html,importlib.util,io,json,math,os,random
from pathlib import Path
import shutil,signal,sqlite3,subprocess,sys,threading,time,zlib
import torch
from torch.nn import functional as F
from douzero_model import boards_tensor

REPO=Path(__file__).resolve().parents[1]
def module(name,path):
    spec=importlib.util.spec_from_file_location(name,REPO/path);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
base=module('dmc_base','scripts/run-douzero-board.py')
BoardValue=module('board_value','scripts/board-compare-model.py').BoardValue
SOURCES=['scripts/run-board-compare.py','scripts/board-compare-model.py','scripts/board-compare-worker.ts','scripts/build-board-compare.mjs',*base.SOURCES]


class Run(base.Runner):
    def __init__(self,args):
        self.args=args;self.root=Path(args.directory).resolve();self.root.mkdir(parents=True,exist_ok=True)
        self.db=base.connect(self.root);self.db.execute('create table if not exists evaluations(id integer primary key,payload text)')
        self.lock=threading.RLock();self.inference_lock=threading.Lock();self.stop=threading.Event();self.monitor_done=threading.Event();self.children=set()
        torch.manual_seed(711092026);self.model=BoardValue();self.optimizer=torch.optim.RMSprop(self.model.parameters(),lr=1e-4,alpha=.99,eps=1e-5)
        self.rng=random.Random(711092026);self.version=0;self.games=0;self.failures=0;self.elapsed=0.;self.boot=time.monotonic()
        self.metric_step=self.db.execute('select coalesce(max(step),0) from metrics').fetchone()[0]
        self.last_recovery=0.;self.last_archive=0.;self.bad_batches=0
        self.config=base.meta(self.db,'config')
        if not self.config:
            parent=sqlite3.connect(f'file:{REPO}/outputs/douzero-action-links-20261109/run.sqlite3?mode=ro',uri=True)
            blob=parent.execute("select bytes from checkpoints where name='semantic-final'").fetchone()[0];parent.close()
            state=torch.load(io.BytesIO(blob),weights_only=False,map_location='cpu')['model']
            shared={k:v for k,v in state.items() if k.startswith(('fields.','numeric.','parent.','encoder.'))}
            missing,unexpected=self.model.load_state_dict(shared,strict=False);assert not unexpected and all(k.startswith('value.') for k in missing)
            self.config=dict(name='board-compare-selfplay-20261109',hours=20,workers=2,batchGames=8,minibatch=16,
                learningRate=1e-4,epsilonStart=.20,epsilonEnd=.02,epsilonDecayHours=10,
                modelParameters=sum(p.numel() for p in self.model.parameters()),
                architecture='shared 2x128 public-board Transformer + 128 scalar value head; sigmoid(V) for expected win probability; compare V(A)-V(B)',
                initialization='Reuse semantic-final board encoder only; fresh value head and RMSprop optimizer',parentCheckpointSha256=hashlib.sha256(blob).hexdigest(),
                opponents='100% current model selfplay; fixed weights within batch; no old AI training labels',
                branches='One nonrecursive A/B fork per primary game; uniformly sampled dice index; shared independent future world',
                targets='Terminal winner BCE for public afterstates + unit-weight pairwise logistic loss only when A/B winners differ; no score component targets',
                inferenceWorlds=2,extraCandidates=32,trainingBudgetMs=2000,evaluationBudgetMs=5000,
                evaluationGames=20,initialEvaluation=False,evaluationEverySeconds=18000,
                checkpointPolicy='Archive about every5h; overwrite one recovery every30min; at most5 models total',
                retention='RAM-only training games, afterstates, feature tensors and pairs. SQLite stores model/optimizer, aggregate metrics, code hashes and formal evaluation scores/replays only.',
                rules='C++ only; proposals stop at first reveal; independent hidden worlds; explicit fixed-player view and next-actor flag',
                diskBudgetGiB=1,minFreeGiB=6,activeTimeBudget='20h cumulative allocation including formal evaluations; reserve final15min for evaluation')
            manifest=json.loads((self.root/'core/manifest.json').read_text())
            assert base.sha(self.root/'core/after.wasm')==manifest['wasmSha256']
            assert base.sha(self.root/'core/compare.cpp')==manifest['sourceSha256']
            with self.db:
                base.meta(self.db,'config',self.config)
                for p in SOURCES+[str(p.relative_to(REPO)) for p in (self.root/'core').iterdir() if p.is_file()]:self.db.execute('insert into sources values(?,?)',(p,base.sha(REPO/p)))
            self.save()
        else:
            # Only preflight can reseal an untrained initial run. An active or
            # resumed training run always rejects changed sources.
            if args.check and not (base.meta(self.db,'progress') or {}).get('version',0) and (base.meta(self.db,'status') or {}).get('phase','prepared')=='prepared':
                with self.db:
                    for p,h in self.db.execute('select name,sha from sources').fetchall():self.db.execute('update sources set sha=? where name=?',(base.sha(REPO/p),p))
            for p,h in self.db.execute('select name,sha from sources'):assert base.sha(REPO/p)==h,f'Frozen runtime changed: {p}'
            self.restore()
            self.elapsed=max(self.elapsed,(base.meta(self.db,'status') or {}).get('activeHours',0)*3600)
        self.write_report()

    def restore(self):
        state=torch.load(io.BytesIO(self.db.execute("select bytes from checkpoints where name='recovery'").fetchone()[0]),weights_only=False,map_location='cpu')
        self.model.load_state_dict(state['model']);self.optimizer.load_state_dict(state['optimizer']);self.rng.setstate(state['rng']);torch.set_rng_state(state['torchRng'])
        self.version=state['version'];self.games=state['games'];self.failures=max(self.failures,state['failures']);self.elapsed=state['elapsed'];self.boot=time.monotonic()
        self.last_recovery=state['lastRecovery'];self.last_archive=state['lastArchive']

    def save(self,archive=False,final=False):
        with self.lock,self.db:
            self.elapsed=self.active();self.boot=time.monotonic();self.last_recovery=self.elapsed
            if archive:self.last_archive=self.elapsed
            buffer=io.BytesIO();torch.save(dict(model=self.model.state_dict(),optimizer=self.optimizer.state_dict(),rng=self.rng.getstate(),torchRng=torch.get_rng_state(),
                version=self.version,games=self.games,failures=self.failures,elapsed=self.elapsed,lastRecovery=self.last_recovery,lastArchive=self.last_archive),buffer)
            payload=buffer.getvalue();self.db.execute('insert or replace into checkpoints values(?,?,?)',('recovery',self.version,payload))
            if archive:self.db.execute('insert or replace into checkpoints values(?,?,?)',(f'v{self.version:08d}',self.version,payload))
            rows=self.db.execute("select name from checkpoints where name!='recovery' order by version desc").fetchall()
            for (name,) in rows[4:]:self.db.execute('delete from checkpoints where name=?',(name,))
            if final:
                self.db.execute('insert or replace into checkpoints values(?,?,?)',(f'v{self.version:08d}',self.version,payload))
                self.db.execute("delete from checkpoints where name='recovery'")
                rows=self.db.execute('select name from checkpoints order by version desc').fetchall()
                for (name,) in rows[5:]:self.db.execute('delete from checkpoints where name=?',(name,))

    def task(self,kind,index,eid=0):
        return dict(id=f'{kind}-{self.version}-{eid}-{index}',kind=kind,version=self.version,
            seed=830000000+self.version*8+index if kind=='train' else 850000000+index//2,
            seat=index%2,epsilon=max(.02,.2-.18*self.active()/36000) if kind=='train' else 0.)

    def score(self,message,task):
        groups=message['boards'];rng=random.Random(task['seed']^self.version^message['nonce'])
        if rng.random()<message['epsilon']:return dict(index=rng.randrange(len(groups)),version=self.version,fallback=False)
        with self.inference_lock:
            self.model.eval();order=list(range(len(groups)));rng.shuffle(order);scores={}
            # Budget follows the complete dice action, including IPC/queue time.
            # Uniformly shuffled traversal avoids favoring proposal ordering if
            # the real wall deadline prevents finishing every candidate.
            for start in range(0,len(order),4):
                if time.time()*1000>=message['deadlineMs']:break
                indices=order[start:start+4];boards=[b for i in indices for b in groups[i]]
                values=self.model.evaluate(boards,chunk=8);assert all(math.isfinite(v) for v in values)
                offset=0
                for i in indices:
                    n=len(groups[i]);scores[i]=sum(1/(1+math.exp(-max(-50,min(50,v)))) for v in values[offset:offset+n])/n;offset+=n
            if not scores:return dict(index=rng.randrange(len(groups)),version=self.version,fallback=True)
            return dict(index=max(scores,key=scores.get),version=self.version,fallback=len(scores)<len(groups))

    def play(self,task):
        for attempt in range(3):
            if self.stop.is_set():return None
            child=subprocess.Popen(['node','--experimental-strip-types','scripts/board-compare-worker.ts',str(self.root)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True)
            with self.lock:self.children.add(child)
            watchdog=threading.Timer(900,lambda:child.kill() if child.poll() is None else None);watchdog.start()
            try:
                actual={**task,'seed':task['seed']+(attempt*1000000 if task['kind']=='train' else 0)};child.stdin.write(json.dumps(actual)+'\n');child.stdin.flush()
                for line in child.stdout:
                    message=json.loads(line)
                    if message['type']=='act':
                        request=json.loads(zlib.decompress(base64.b64decode(message['payload'])))
                        child.stdin.write(json.dumps(self.score(request,actual))+'\n');child.stdin.flush()
                    elif message['type']=='result':
                        result=json.loads(zlib.decompress(base64.b64decode(message['payload'])))
                        assert result['version']==self.version and len(result['scores'])==2
                        if task['kind']=='train':assert 'replay' not in result and 'config' not in result
                        return result
                    else:raise RuntimeError('Isolated C++ worker failed')
            except Exception:
                if not self.stop.is_set():
                    with self.lock:self.failures+=1
            finally:
                watchdog.cancel()
                if child.poll() is None:child.kill()
                child.wait()
                with self.lock:self.children.discard(child)
        return None

    def learn(self,results,record=True):
        frames=[(f['board'],float(f['actor']==f['winner'])) for r in results for f in r['frames']]
        pairs=[p for r in results for p in r['pairs']];valid=[p for p in pairs if p['label']]
        if not frames:return None
        self.model.train();self.rng.shuffle(frames);losses=[];pair_losses=[]
        def step(loss):
            if not torch.isfinite(loss):raise RuntimeError('Nonfinite loss')
            self.optimizer.zero_grad();loss.backward();torch.nn.utils.clip_grad_norm_(self.model.parameters(),40.,error_if_nonfinite=True);self.optimizer.step()
        for start in range(0,len(frames),16):
            batch=frames[start:start+16];b,p=boards_tensor([x[0] for x in batch]);q=self.model(b,p);absolute=F.binary_cross_entropy_with_logits(q,torch.tensor([x[1] for x in batch]));loss=absolute
            if valid:
                pair_batch=[valid[(start//16+i)%len(valid)] for i in range(min(4,len(valid)))]
                b,p=boards_tensor([x[k] for x in pair_batch for k in ['a','b']]);v=self.model(b,p).reshape(-1,2);labels=torch.tensor([x['label'] for x in pair_batch]);preference=F.softplus(-labels*(v[:,0]-v[:,1])).mean();loss=loss+preference;pair_losses.append(float(preference.detach()))
            step(loss);losses.append(float(absolute.detach()))
        self.version+=1;self.games+=len(results)
        values={'训练/版本':self.version,'训练/累计主对局':self.games,'训练/终局胜负损失':sum(losses)/len(losses),
            '训练/偏好损失':sum(pair_losses)/len(pair_losses) if pair_losses else 0.,'采样/偏好对数':len(pairs),'采样/有效偏好对数':len(valid),
            '采样/有效偏好比例':len(valid)/max(1,len(pairs)),'采样/价值局面数':len(frames),'采样/分支完成数':sum(r['branches'] for r in results),
            '采样/预算回退数':sum(r['fallbacks'] for r in results),'采样/最大骰子行动毫秒':max(r['maxMacroMs'] for r in results),
            '自我对弈/己方总分':sum(t for r in results for t in r['totals'])/(2*len(results)),
            '运行/失败尝试数':self.failures,'运行/有效小时':self.active()/3600}
        if record:self.record_metrics(values)
        return values

    def evaluate(self,eid):
        self.status('evaluating',evaluation=eid);results=self.batch([self.task('eval',i,eid) for i in range(20)])
        if self.stop.is_set():return
        if len(results)!=20:
            completed={r['id'] for r in results};missing=[self.task('eval',i,eid) for i in range(20) if self.task('eval',i,eid)['id'] not in completed]
            results.extend(self.batch(missing))
            if self.stop.is_set():return
        rows=[{k:r[k] for k in ['seed','seat','scores','totals','winner','config','replay']} for r in results]
        wins=sum(r['winner']==r['seat'] for r in rows);margin=sum(r['totals'][r['seat']]-r['totals'][1-r['seat']] for r in rows)/max(1,len(rows))
        value=dict(id=eid,version=self.version,activeHours=self.active()/3600,wins=wins,margin=margin,rows=rows)
        with self.db:self.db.execute('insert or replace into evaluations values(?,?)',(eid,json.dumps(value)));base.meta(self.db,'lastEvaluation',dict(id=eid,active=self.active(),wins=wins,margin=margin))
        self.record_metrics({'评测/胜率':wins/max(1,len(rows)),'评测/平均分差':margin,'评测/完整局数':len(rows),'评测/缺失对局':20-len(rows)});self.save(archive=True);self.write_report()

    def write_report(self):
        with self.lock:
            status=base.meta(self.db,'status') or {};last=self.db.execute('select payload from metrics order by step desc limit 1').fetchone()
            summary=dict(status=status,config=self.config,latestMetrics=json.loads(last[0]) if last else {},swanlab=base.meta(self.db,'swanlab'),validation=base.meta(self.db,'validation'),models=self.db.execute('select name,version,length(bytes) from checkpoints').fetchall())
            page='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="refresh" content="60"><title>双局面比较 · 20小时自我对弈</title><style>body{font:16px/1.7 system-ui;max-width:1100px;margin:32px auto;padding:0 20px;background:#101a2a;color:#dfebff}pre{white-space:pre-wrap;background:#1b2c46;padding:20px;border-radius:12px}table{width:100%;border-collapse:collapse;font-size:14px}td,th{padding:7px;text-align:right;border-bottom:1px solid #40516b}a{color:#8acaff}</style><h1>双局面比较 · 20小时纯自我对弈</h1><p>公开棋盘 → 共享 Transformer → V；两个动作后的局面比较 V(A)−V(B)。每条候选使用相同的2个独立随机情景，按平均 sigmoid(V) 选动作。截止首次揭牌，不搜索未来行动。旧AI只参与正式评测。</p><p>每个主对局最多分叉一次；两个分支由同一当前模型走到终局。终局胜负监督局面价值，分支胜负不同时额外学习相对偏好。没有钱币、资源、职业等分项预测目标。复用旧棋盘编码器，价值头和优化器重新初始化。</p><p>累计运行20小时（含评测），不做开头评测，约每5小时及结束时对旧最强AI打20局。训练对局、特征和偏好对只在内存中；每5小时归档，单份恢复模型每30分钟覆盖，总共最多5份。异常单局独立重试；监督进程自动续跑。防休眠随任务运行。停止：创建本目录 STOP 文件。</p>'
            page+='<pre>'+html.escape(json.dumps(summary,ensure_ascii=False,indent=2))+'</pre>'
            for (payload,) in self.db.execute('select payload from evaluations order by id desc'):
                ev=json.loads(payload);page+=f'<h2>评测 {ev["id"]+1}：完成{len(ev["rows"])}/20局，{ev["wins"]}∶{len(ev["rows"])-ev["wins"]}，平均分差{ev["margin"]:+.2f}</h2><table><tr><th>局</th><th>模型座位</th><th>一方</th>'+''.join('<th>'+x+'</th>' for x in base.LABELS)+'<th>总分</th></tr>'
                for i,g in enumerate(sorted(ev['rows'],key=lambda x:(x['seed'],x['seat'])),1):
                    for p,label in [(g['seat'],'局面模型'),(1-g['seat'],'旧最强')]:page+='<tr>'+''.join('<td>'+str(x)+'</td>' for x in [i,g['seat'],label,*g['scores'][p],g['totals'][p]])+'</tr>'
                page+='</table>'
            page+='</html>';temp=self.root/'index.html.tmp';temp.write_text(page);temp.replace(self.root/'index.html')

    def run(self):
        signal.signal(signal.SIGTERM,self.halt);signal.signal(signal.SIGINT,self.halt)
        guard=subprocess.Popen(['/usr/bin/caffeinate','-ims','-w',str(os.getpid())],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        deadline=self.config['hours']*3600;transport=None;self.status('running',caffeinatePid=guard.pid)
        monitor=threading.Thread(target=self.monitor,args=(deadline,),daemon=True);monitor.start()
        if not self.args.offline:transport=subprocess.Popen([sys.executable,str(REPO/'scripts/run-douzero-board.py'),'--directory',str(self.root),'--telemetry'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        try:
            while self.active()<deadline-900 and not self.stop.is_set():
                previous=base.meta(self.db,'lastEvaluation') or {'id':-1,'active':0}
                if self.active()-previous['active']>=18000:self.evaluate(previous['id']+1)
                if self.stop.is_set():break
                self.status('collecting');results=self.batch([self.task('train',i) for i in range(8)])
                if not results:
                    if not self.stop.is_set():self.record_metrics({'运行/空批次重试':1});self.stop.wait(10)
                    continue
                try:self.learn(results)
                except Exception:
                    active=self.active();self.restore();self.elapsed=active;self.boot=time.monotonic();self.record_metrics({'运行/学习回滚':1})
                results.clear()
                if self.active()-self.last_recovery>=1800:self.save()
            if not self.stop.is_set() and self.active()<deadline-60:
                previous=base.meta(self.db,'lastEvaluation') or {'id':-1};self.evaluate(previous['id']+1)
            self.status('stopped' if self.stop.is_set() else 'complete',caffeinatePid=None);self.save(archive=True,final=not self.stop.is_set())
        except Exception as error:
            self.status('recovering',reason=type(error).__name__);raise
        finally:
            self.monitor_done.set();monitor.join(timeout=20);self.halt()
            if (base.meta(self.db,'status') or {}).get('phase')=='stopped':self.save()
            self.write_report()
            if transport:
                try:transport.wait(timeout=20)
                except subprocess.TimeoutExpired:transport.terminate();transport.wait(timeout=5)
            guard.terminate();guard.wait();self.db.execute('pragma wal_checkpoint(TRUNCATE)');self.db.close()


def main():
    p=argparse.ArgumentParser();p.add_argument('--directory',default='outputs/board-compare-20261109');p.add_argument('--check',action='store_true');p.add_argument('--offline',action='store_true');p.add_argument('--supervise',action='store_true');args=p.parse_args();os.chdir(REPO)
    torch.set_num_threads(2);torch.set_num_interop_threads(1)
    root=Path(args.directory).resolve();root.mkdir(parents=True,exist_ok=True)
    if args.supervise:
        with open(root/'.supervisor.lock','w') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            guard=subprocess.Popen(['/usr/bin/caffeinate','-ims','-w',str(os.getpid())],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            try:
                while not (root/'STOP').exists():
                    child=subprocess.Popen([sys.executable,__file__,'--directory',str(root)]+(['--offline'] if args.offline else []));code=child.wait()
                    d=sqlite3.connect(root/'run.sqlite3');status=base.meta(d,'status') or {};d.close()
                    if status.get('phase') in ['complete','stopped'] or status.get('activeHours',0)>=20:break
                    time.sleep(15)
            finally:guard.terminate();guard.wait()
        return
    with open(root/'.controller.lock','w') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB);run=Run(args)
        if args.check:
            start=time.monotonic();results=run.batch([run.task('train',i) for i in range(8)])
            assert len(results)==8,'All smoke roots must finish'
            values=run.learn(results,record=False);assert values and all(math.isfinite(v) for v in values.values())
            validation=dict(roots=8,branches=sum(r['branches'] for r in results),frames=sum(len(r['frames']) for r in results),pairs=sum(len(r['pairs']) for r in results),validPairs=sum(bool(p['label']) for r in results for p in r['pairs']),maxMacroMs=max(r['maxMacroMs'] for r in results),seconds=time.monotonic()-start,optimizerStepVerified=True,preferenceGradientVerified=bool(values['训练/偏好损失']))
            assert validation['preferenceGradientVerified'],'Smoke must exercise a real disagreeing branch pair'
            results.clear();run.restore();run.elapsed=0;run.boot=time.monotonic();run.failures=0
            with run.db:base.meta(run.db,'validation',validation)
            run.status('prepared',reason='Smoke complete; model/optimizer restored before20h run')
            print(json.dumps(validation),flush=True);run.db.close()
        else:run.run()

if __name__=='__main__':main()
