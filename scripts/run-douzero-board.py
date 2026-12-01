#!/usr/bin/env python3
"""20h pure self-play DMC. Training games/examples never touch disk.

SQLite contains only checkpoint/optimizer state, code hashes, aggregate scalars
and the latest formal evaluation's twenty score tables. No games/replays/frames,
candidate dumps, partial positions, per-game logs or replay buffer are stored.
"""
import argparse
import base64
from concurrent.futures import ThreadPoolExecutor, as_completed
import contextlib
import fcntl
import hashlib
import html
import io
import json
import os
from pathlib import Path
import random
import shutil
import signal
import sqlite3
import subprocess
import sys
import threading
import time
import zlib

import torch
from douzero_model import BoardQ, boards_tensor, actions_tensor

REPO = Path(__file__).resolve().parents[1]
LABELS = ['家族分', '钱币与印章', '剩余资源', '岁时影响力', '家臣', '武士', '园丁']
STRONG = 'outputs/uct-uniform-20261107/frozen/strongest-legacy.wasm'
SOURCES = ['scripts/douzero_model.py', 'scripts/douzero-worker.ts', 'scripts/run-douzero-board.py',
    'scripts/douzero-core.hpp', 'scripts/build-douzero-core.mjs', 'scripts/launch-douzero-board.mjs',
    'src/game/wasm/bridge.ts', 'src/game/engine.ts', 'src/game/data.ts', 'src/game/yards.ts', 'src/game/types.ts', STRONG]


def sha(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def meta(db, key, value=None):
    if value is None:
        row = db.execute('SELECT value FROM metadata WHERE key=?', (key,)).fetchone()
        return json.loads(row[0]) if row else None
    db.execute('INSERT OR REPLACE INTO metadata VALUES(?,?)', (key, json.dumps(value)))


def connect(root):
    db = sqlite3.connect(root / 'run.sqlite3', timeout=60, check_same_thread=False)
    db.execute('PRAGMA journal_mode=WAL')
    db.execute('PRAGMA synchronous=FULL')
    db.executescript('''
      CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT);
      CREATE TABLE IF NOT EXISTS sources(name TEXT PRIMARY KEY,sha TEXT);
      CREATE TABLE IF NOT EXISTS checkpoints(name TEXT PRIMARY KEY,version INTEGER,bytes BLOB);
      CREATE TABLE IF NOT EXISTS metrics(step INTEGER PRIMARY KEY,payload TEXT,sent INTEGER DEFAULT 0);
    ''')
    return db


class Quiet:
    def write(self, _): return 0
    def flush(self): pass
    def isatty(self): return False


def telemetry(root):
    """Independent, retrying scalar-only transport. Suppress all SDK console text."""
    os.chdir(REPO)
    quiet = Quiet()
    with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
        import swanlab
    db = connect(root)
    config = meta(db, 'config')
    credential = REPO / 'outputs/policy-overnight-20261105/credentials/swanlab.key'
    os.environ['SWANLAB_ROOT'] = str(root / 'telemetry/settings')
    (root / 'telemetry/settings').mkdir(parents=True, exist_ok=True, mode=0o700)
    if not meta(db, 'swanlabId'):
        with db:
            meta(db, 'swanlabId', os.urandom(4).hex())
    run = None
    while True:
        try:
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                swanlab.login(api_key=credential.read_text().strip(), save=False, relogin=True, timeout=20)
                settings = swanlab.Settings(interactive=False,
                    terminal=swanlab.Settings.Terminal(proxy_type='none'),
                    probe=swanlab.Settings.Probe(monitor=False, hardware=False, runtime=False,
                        requirements=False, conda=False, git=False, swanlab=False))
                run = swanlab.init(project='white-castle-rl', name=config['name'],
                    id=meta(db, 'swanlabId'), resume='allow', public=False,
                    log_dir=str(root / 'telemetry/logs'), mode='online',
                    on_online_error='raise', settings=settings, config=config)
            with db:
                meta(db, 'swanlab', {'status': 'online', 'project': 'white-castle-rl', 'id': run.id})
            while True:
                for step, payload in db.execute('SELECT step,payload FROM metrics WHERE sent=0 ORDER BY step').fetchall():
                    with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                        swanlab.log(json.loads(payload), step=step)
                    with db:
                        db.execute('UPDATE metrics SET sent=1 WHERE step=?', (step,))
                phase = (meta(db, 'status') or {}).get('phase')
                if phase in ['complete', 'stopped', 'failed', 'prepared']:
                    with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                        run.finish(state='crashed' if phase == 'failed' else 'finished', async_log_timeout=15)
                    return
                time.sleep(3)
        except Exception as error:
            # Exception strings from network SDKs may contain credentials.
            with db:
                meta(db, 'swanlab', {'status': 'retrying', 'errorType': type(error).__name__, 'updated': time.time()})
            if (meta(db, 'status') or {}).get('phase') in ['complete', 'stopped', 'prepared', 'failed']:
                return
            if run:
                with contextlib.suppress(Exception), contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                    run.finish(async_log_timeout=1)
            time.sleep(30)


class Runner:
    def __init__(self, args):
        self.args, self.root = args, Path(args.directory).resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.db = connect(self.root)
        self.lock, self.inference_lock = threading.RLock(), threading.Lock()
        self.stop, self.monitor_done = threading.Event(), threading.Event()
        self.children = set()
        self.model = BoardQ()
        self.optimizer = torch.optim.RMSprop(self.model.parameters(), lr=1e-4, alpha=.99, eps=1e-5)
        self.rng = random.Random(711082026)
        self.version, self.elapsed, self.metric_step, self.games, self.failures = 0, 0., 0, 0, 0
        self.boot = time.monotonic()
        config = meta(self.db, 'config')
        if not config:
            manifest = json.loads((self.root / 'core/manifest.json').read_text())
            for filename, field in [('after.wasm', 'wasmSha256'), ('douzero.cpp', 'sourceSha256')]:
                assert sha(self.root / 'core' / filename) == manifest[field]
            assert sha(REPO / 'scripts/douzero-core.hpp') == manifest['headerSha256']
            assert sha(REPO / STRONG) == '1041dad8f879816afb93f1a3d95229d06a2629fc69df0db2e50aee7435913ba6'
            config = dict(name='douzero-board-20261108'+('-smoke' if args.smoke else ''), hours=20,
                opponents='100% current model selfplay; frozen model version within each batch',
                workers=2, batchGames=16, epochs=1, minibatch=32, extraCandidates=32,
                learningRate=1e-4, epsilonStart=.20, epsilonEnd=.02, epsilonDecayHours=10,
                torchVersion=str(torch.__version__), swanlabVersion='0.10.4', modelSeed=711082026,
                trainingBudgetMs=2000, evaluationBudgetMs=5000, evaluationGames=20, initialEvaluation=False,
                evaluationEverySeconds=18000, checkpointEveryHours=5, maxCheckpoints=5,
                evaluationOpponent='frozen strongest legacy1041; evaluation only',
                target='Full-match C++ winner +1/-1 incl initiative tiebreak; MSE; no TD/MCTS',
                architecture='2x128 board Transformer encoder + 1x128 action decoder + scalar Q',
                diskBudgetGiB=1, minFreeGiB=6,
                retention='No training games, actions, replay, examples, candidates, partial states or per-game logs on disk. RAM batch only. Checkpoint about every5h, at most5 including best; optimizer, hashes, aggregate metrics, latest formal20 score tables only.',
                rules='C++ only; proposals stop at first reveal; no hidden deck order or seed input')
            with self.db:
                meta(self.db, 'config', config)
                names = SOURCES + [str(p.relative_to(REPO)) for p in (self.root / 'core').glob('*') if p.is_file()]
                for name in names:
                    self.db.execute('INSERT INTO sources VALUES(?,?)', (name, sha(REPO / name)))
            self.save()
        else:
            for name, expected in self.db.execute('SELECT name,sha FROM sources'):
                if sha(REPO / name) != expected:
                    raise RuntimeError(f'Frozen runtime changed: {name}; use a new output directory')
            saved = torch.load(io.BytesIO(self.db.execute('SELECT bytes FROM checkpoints WHERE name=?', (meta(self.db,'latestCheckpoint'),)).fetchone()[0]),
                               map_location='cpu', weights_only=False)
            self.model.load_state_dict(saved['model'])
            self.optimizer.load_state_dict(saved['optimizer'])
            torch.set_rng_state(saved['torchRng'])
            self.rng.setstate(saved['rng'])
            self.version, self.elapsed, self.metric_step = saved['version'], saved['elapsed'], saved['metricStep']
            self.games, self.failures = saved['games'], saved['failures']
            self.elapsed = max(self.elapsed, (meta(self.db, 'status') or {}).get('activeHours', 0)*3600)
            self.metric_step = max(self.metric_step,self.db.execute('SELECT coalesce(max(step),0) FROM metrics').fetchone()[0])
            progress = meta(self.db,'progress') or {}
            self.games = max(self.games,progress.get('games',0))
            self.failures = max(self.failures,progress.get('failures',0))
        self.config = config
        self.write_report()

    def active(self):
        with self.lock:
            return self.elapsed + time.monotonic() - self.boot

    def record_metrics(self,metrics):
        with self.lock, self.db:
            self.metric_step += 1
            self.db.execute('INSERT INTO metrics(step,payload) VALUES(?,?)', (self.metric_step,json.dumps(metrics)))
            meta(self.db,'progress',dict(version=self.version,games=self.games,failures=self.failures))

    def save(self, metrics=None, best=False, best_evaluation=None):
        # Weight writes happen at ~5h evaluations or graceful stop, never per batch.
        name = f'v{self.version:08d}'
        with self.lock, self.db:
            if metrics is not None:
                self.record_metrics(metrics)
            self.elapsed = self.active()
            self.boot = time.monotonic()
            if not self.db.execute('SELECT 1 FROM checkpoints WHERE name=?',(name,)).fetchone():
                buffer = io.BytesIO()
                torch.save(dict(model=self.model.state_dict(), optimizer=self.optimizer.state_dict(),
                    rng=self.rng.getstate(), torchRng=torch.get_rng_state(), version=self.version,
                    elapsed=self.elapsed, metricStep=self.metric_step, games=self.games, failures=self.failures), buffer)
                self.db.execute('INSERT INTO checkpoints VALUES(?,?,?)',(name,self.version,buffer.getvalue()))
            meta(self.db,'latestCheckpoint',name)
            if best:
                meta(self.db,'bestEvaluation',dict(best_evaluation,checkpoint=name))
            keep = {name}
            previous = meta(self.db,'bestEvaluation') or {}
            if previous.get('checkpoint'): keep.add(previous['checkpoint'])
            for (candidate,) in self.db.execute('SELECT name FROM checkpoints ORDER BY version DESC'):
                if len(keep)<5: keep.add(candidate)
            for (candidate,) in self.db.execute('SELECT name FROM checkpoints').fetchall():
                if candidate not in keep: self.db.execute('DELETE FROM checkpoints WHERE name=?',(candidate,))

    def status(self, phase, **extra):
        with self.lock, self.db:
            previous = meta(self.db, 'status') or {}
            previous.pop('reason',None)
            meta(self.db, 'status', dict(previous, phase=phase, version=self.version, pid=os.getpid(),
                activeHours=self.active()/3600, games=self.games, failures=self.failures, updated=time.time(), **extra))
        self.write_report()

    def task(self, kind, index, eid=0):
        return dict(id=f'{kind}-{self.version}-{eid}-{index}', kind=kind, version=self.version,
            seed=310000000+self.version*16+index if kind=='train' else 710000000+eid*100+index//2,
            seat=index%2, opponent='self' if kind=='train' else 'legacy1041',
            epsilon=max(.02, .2-.18*self.active()/36000) if kind=='train' else 0,
            extra=self.config['extraCandidates'])

    def score(self, request, task):
        with self.inference_lock:
            self.model.eval()
            q = self.model.candidates(request['entities'], request['actions'])
            if not torch.isfinite(q).all():
                raise RuntimeError('Non-finite inference Q')
            index = self.rng.randrange(len(q)) if self.rng.random()<task['epsilon'] else int(q.argmax())
            return dict(index=index, q=float(q[index]), version=self.version)

    def play(self, task):
        for attempt in range(3):
            if self.stop.is_set():
                return None
            try:
                child = subprocess.Popen(['node','--experimental-strip-types','scripts/douzero-worker.ts',str(self.root)],
                    cwd=REPO, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
            except OSError:
                with self.lock: self.failures += 1
                continue
            with self.lock:
                self.children.add(child)
            watchdog = threading.Timer(420, lambda: child.kill() if child.poll() is None else None)
            watchdog.start()
            try:
                child.stdin.write(json.dumps(task)+'\n');child.stdin.flush()
                for line in child.stdout:
                    message = json.loads(line)
                    if message['type']=='act':
                        child.stdin.write(json.dumps(self.score(message,task))+'\n');child.stdin.flush()
                    elif message['type']=='result':
                        result = json.loads(zlib.decompress(base64.b64decode(message['payload'])))
                        assert result['version']==self.version
                        assert len(result['scores'])==2 and all(len(s)==7 for s in result['scores'])
                        assert 'replay' not in result and 'actions' not in result
                        dice = [m for m in result['macros'] if m['kind']=='dice']
                        assert len(dice)==18
                        result['maxMacroMs'] = max(m['wallMs'] for m in dice)
                        if result['maxMacroMs']>(2250 if task['kind']=='train' else 5250):
                            raise RuntimeError('Shared dice-action budget exceeded')
                        return result  # Selected examples stay in caller's RAM only.
                    else:
                        raise RuntimeError('C++ worker failed')
                raise RuntimeError('Worker exited early')
            except Exception:
                if not self.stop.is_set():
                    with self.lock:
                        self.failures += 1
            finally:
                watchdog.cancel()
                if child.poll() is None: child.kill()
                child.wait()
                with self.lock: self.children.discard(child)
        return None  # Skip only this game; never invent labels or cancel other games.

    def batch(self, tasks):
        with ThreadPoolExecutor(max_workers=self.config['workers']) as pool:
            return [r for f in as_completed([pool.submit(self.play,t) for t in tasks]) if (r:=f.result()) is not None]

    def learn(self, results):
        frames = [(f,1. if f['actor']==r['winner'] else -1.) for r in results for f in r['frames']]
        if not frames: return False
        self.model.train();self.rng.shuffle(frames)
        losses, absolute_q = [], []
        for start in range(0,len(frames),self.config['minibatch']):
            batch = frames[start:start+self.config['minibatch']]
            b,bp = boards_tensor([f['board'] for f,_ in batch])
            a,ap = actions_tensor([f['action'] for f,_ in batch])
            y = torch.tensor([target for _,target in batch])
            q = self.model(b,bp,a,ap);loss = (q-y).square().mean()
            if not torch.isfinite(loss): raise RuntimeError('Non-finite loss; latest committed checkpoint preserved')
            self.optimizer.zero_grad();loss.backward()
            torch.nn.utils.clip_grad_norm_(self.model.parameters(),40.,error_if_nonfinite=True)
            self.optimizer.step()
            losses.append(float(loss.detach()));absolute_q.extend(q.detach().abs().tolist())
        self.version += 1;self.games += len(results)
        totals = [v for r in results for v in r['totals']]
        metrics = {'训练/版本':self.version, '训练/回归损失':sum(losses)/len(losses),
            '训练/Q绝对值':sum(absolute_q)/len(absolute_q), '训练/批次样本数':len(frames),
            '训练/批次对局数':len(results), '训练/累计对局数':self.games,
            '训练/正标签比例':sum(target>0 for _,target in frames)/len(frames),
            '自我对弈/己方总分':sum(totals)/len(totals),
            '采样/每秒训练帧':len(frames)/max(.01,sum(r['duration'] for r in results)/self.config['workers']),
            '采样/最大骰子行动毫秒':max(r['maxMacroMs'] for r in results),
            '运行/失败尝试数':self.failures, '运行/有效小时':self.active()/3600}
        self.record_metrics(metrics)
        print(json.dumps(metrics,ensure_ascii=False),flush=True)
        # Caller clears results; no features, trajectories or replay buffer on disk.
        return True

    def evaluation_due(self):
        previous = meta(self.db,'lastEvaluation')
        # A random initial model goes directly into selfplay. First evaluation
        # occurs only after the normal training interval, including on resume.
        return self.active()-(previous['active'] if previous else 0)>=self.config['evaluationEverySeconds']

    def evaluate(self,eid):
        self.status('evaluating', evaluation=eid)
        count=self.config['evaluationGames']
        results = self.batch([self.task('eval',i,eid) for i in range(count)])
        if self.stop.is_set(): return
        rows = [dict(seed=r['seed'],seat=r['seat'],scores=r['scores'],totals=r['totals'],winner=r['winner']) for r in results]
        with self.lock,self.db:
            meta(self.db,'lastEvaluation',dict(id=eid,active=self.active(),version=self.version,rows=rows))
        if len(rows)!=count:
            self.save({'评测/缺失对局':count-len(rows)})
            return
        wins = sum(r['winner']==r['seat'] for r in rows)
        margins = [r['totals'][r['seat']]-r['totals'][1-r['seat']] for r in rows]
        previous = meta(self.db,'bestEvaluation')
        best = previous is None or (wins,sum(margins)/count)>(previous['wins'],previous['margin'])
        self.save({'评测/对旧最强胜率':wins/count,'评测/平均分差':sum(margins)/count,
                   '评测/原始同分局数':sum(m==0 for m in margins)},best=best,
                  best_evaluation=dict(version=self.version,wins=wins,games=count,margin=sum(margins)/count))
        self.write_report()

    def write_report(self):
        with self.lock:
            status,config = meta(self.db,'status'),meta(self.db,'config')
            validation = meta(self.db,'validation') or {}
            evaluation = meta(self.db,'lastEvaluation') or validation.get('lastEvaluation',{})
            sections = []
            for g in sorted(evaluation.get('rows',[]),key=lambda r:(r['seed'],r['seat'])):
                table = ''.join('<tr><th>'+label+'</th>'+''.join(f'<td>{g["scores"][p][i]}</td>' for p in [0,1])+'</tr>' for i,label in enumerate(LABELS))
                table += '<tr><th>总分</th>'+''.join(f'<td>{v}</td>' for v in g['totals'])+'</tr>'
                label='正式评测' if meta(self.db,'lastEvaluation') else '短程流程验证（4局自对弈更新后）'
                sections.append(f'<details><summary>{label} · 开局 {g["seed"]} · 模型座位 {g["seat"]} · {g["totals"]}</summary><table><tr><th>分项</th><th>玩家0</th><th>玩家1</th></tr>{table}</table></details>')
            page = '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="60"><title>白鹭城纯自我对弈</title><style>body{font:16px system-ui;max-width:1100px;margin:40px auto;background:#101722;color:#e9f3ff}pre{white-space:pre-wrap;background:#182438;padding:20px}table{border-collapse:collapse;width:100%}th,td{padding:8px;border:1px solid #45566a}details{margin:16px 0}</style><h1>白鹭城 · 20 小时纯自我对弈</h1><p>棋盘 Transformer + 当前行动解码器 → Q → ε-greedy；终局胜负回归，无 MCTS，训练对手全部为当前模型。</p><p>直接开始自我对弈，不做开场评测。约每5小时及结束时评测20局（10个开局交换座位），双方完整骰子行动各5秒。</p><p>训练对局、动作、特征与候选均不落盘。模型约每5小时保存一次，最多5份（包含最佳模型）；其余只保留恢复状态、汇总指标与最近正式评测的20局分项得分。旧 AI 只做评测，不提供训练数据。</p>'
            checks={k:v for k,v in validation.items() if k!='lastEvaluation'}
            page += '<p>启动或续跑：<code>node scripts/launch-douzero-board.mjs --start</code>。累计有效运行预算20小时，包含评测。停止：在本目录创建 <code>STOP</code> 文件；续跑先删除它。正常停止补存当前模型；异常退出从最近模型恢复，最多可能丢失约5小时的内存更新。防休眠随训练进程启停。</p>'
            page += '<pre>'+html.escape(json.dumps(dict(status=status,monitoring=meta(self.db,'swanlab'),bestEvaluation=meta(self.db,'bestEvaluation'),validation=checks,checkpoints=self.db.execute('SELECT name,version FROM checkpoints ORDER BY version').fetchall(),config=config),ensure_ascii=False,indent=2))+'</pre>'+''.join(sections)
            temporary = self.root/'index.html.tmp';temporary.write_text(page);temporary.replace(self.root/'index.html')

    def halt(self,*_):
        self.stop.set()
        with self.lock:
            for child in list(self.children):
                if child.poll() is None: child.kill()

    def monitor(self,deadline):
        while not self.monitor_done.wait(15):
            if (self.root/'STOP').exists() or self.active()>=deadline:
                self.halt()
            occupied = 0
            for p in self.root.rglob('*'):
                with contextlib.suppress(FileNotFoundError):
                    if p.is_file(): occupied += p.stat().st_size
            if occupied>1024**3 or shutil.disk_usage(self.root).free<6*1024**3:
                self.halt()
            with self.lock,self.db:
                status = meta(self.db,'status') or {}
                meta(self.db,'status',dict(status,activeHours=self.active()/3600,updated=time.time(),failures=self.failures))
            self.write_report()

    def run(self):
        guard = subprocess.Popen(['/usr/bin/caffeinate','-ims','-w',str(os.getpid())],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        transport = None
        deadline = (self.args.hours or self.config['hours'])*3600
        signal.signal(signal.SIGINT,self.halt);signal.signal(signal.SIGTERM,self.halt)
        self.status('running',caffeinatePid=guard.pid)
        monitor = threading.Thread(target=self.monitor,args=(deadline,),daemon=True);monitor.start()
        if not self.args.offline:
            transport = subprocess.Popen([sys.executable,__file__,'--directory',str(self.root),'--telemetry'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        try:
            if self.args.smoke:
                results = self.batch([self.task('train',i) for i in range(4)])
                if not self.learn(results): raise RuntimeError('No usable smoke examples')
                results.clear()
                self.evaluate(0)
                self.status('stopped',reason='Smoke completed; 20h main run has not started')
                return
            while self.active()<deadline-600 and not self.stop.is_set():
                previous = meta(self.db,'lastEvaluation') or {'id':-1}
                if self.evaluation_due():
                    self.evaluate(previous['id']+1)
                if self.stop.is_set(): break
                self.status('collecting')
                results = self.batch([self.task('train',i) for i in range(self.config['batchGames'])])
                if not results:
                    if self.stop.is_set(): break
                    raise RuntimeError('All games failed after individual retries; latest checkpoint retained')
                self.learn(results);results.clear()
            if not self.stop.is_set() and deadline-self.active()>120:
                previous = meta(self.db,'lastEvaluation') or {'id':-1}
                self.evaluate(previous['id']+1)
            self.status('stopped' if self.stop.is_set() else 'complete')
        except Exception as error:
            self.status('failed',reason=type(error).__name__)
            raise
        finally:
            self.monitor_done.set();monitor.join(timeout=20)
            self.halt()
            # A stop during sampling discards that RAM batch. A failed update must
            # keep the preceding committed model/optimizer, never a partial one.
            if (meta(self.db,'status') or {}).get('phase')!='failed': self.save()
            self.write_report()
            if transport:
                try: transport.wait(timeout=20)
                except subprocess.TimeoutExpired: transport.terminate();transport.wait(timeout=5)
            guard.terminate();guard.wait()
            self.db.execute('PRAGMA wal_checkpoint(TRUNCATE)');self.db.close()


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--directory',default='outputs/douzero-board-20261108')
    p.add_argument('--hours',type=float)
    p.add_argument('--prepare',action='store_true')
    p.add_argument('--smoke',action='store_true')
    p.add_argument('--offline',action='store_true')
    p.add_argument('--telemetry',action='store_true')
    args = p.parse_args();os.chdir(REPO)
    if args.hours is not None and not 0<args.hours<=168: p.error('--hours must be between0 and168')
    torch.set_num_threads(2);torch.set_num_interop_threads(1);torch.manual_seed(711082026)
    root = Path(args.directory).resolve();root.mkdir(parents=True,exist_ok=True)
    if args.telemetry: telemetry(root);return
    # Only one controller can write model state, including direct CLI invocation.
    with open(root/'.controller.lock','w') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        runner = Runner(args)
        if args.prepare:
            runner.status('prepared',reason='Code ready; 20h training has not started')
            print(json.dumps(dict(prepared=str(root),parameters=sum(p.numel() for p in runner.model.parameters()))))
            runner.db.close()
        else: runner.run()


if __name__=='__main__': main()
