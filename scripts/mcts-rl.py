"""Finite from-zero MCTS policy/value iteration; packed SQLite artifacts only."""
import argparse
import base64
import concurrent.futures
import contextlib
import csv
import hashlib
import html
import io
import json
import math
import os
import pathlib
import queue
import select
import signal
import sqlite3
import subprocess
import sys
import time
import zlib
import numpy as np

D,H,A=4096,16,512
SIZE=D*H+H+H+A*H
LABELS=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁']
PYTHON=sys.executable

def packed(x):return zlib.compress(json.dumps(x,separators=(',',':'),ensure_ascii=False,allow_nan=False).encode(),6)
def unpack(x):return json.loads(zlib.decompress(x))
def sha(x):return hashlib.sha256(x).hexdigest()
def atomic(path,raw):
    tmp=path.with_name(path.name+'.tmp');tmp.write_bytes(raw if isinstance(raw,bytes) else raw.encode());tmp.replace(path)
def connect(root):
    db=sqlite3.connect(root/'run.sqlite3',timeout=30)
    db.execute('PRAGMA journal_mode=WAL');db.execute('PRAGMA synchronous=FULL')
    return db
def meta(db,key,default=None):
    row=db.execute('SELECT value FROM metadata WHERE key=?',(key,)).fetchone()
    return json.loads(row[0]) if row else default
def put_meta(db,key,value):db.execute('INSERT OR REPLACE INTO metadata VALUES(?,?)',(key,json.dumps(value,ensure_ascii=False,allow_nan=False)))
def params(w):return w[:65536].reshape(D,H),w[65536:65552],w[65552:65568],w[65568:].reshape(A,H)
def initialize(seed):
    rng=np.random.default_rng(seed);w=np.zeros(SIZE,np.float32);ws,b,v,wa=params(w)
    ws[:]=rng.normal(0,.025,ws.shape);v[:]=rng.normal(0,.01,v.shape);wa[:]=rng.normal(0,.05,wa.shape)
    return w
def dense(features,dimension):
    result=np.zeros(dimension,np.float32)
    for i,v in features:
        assert 0<=i<dimension and math.isfinite(v);result[i]=v
    return result

def loss_gradient(w,rows,l2=1e-5):
    ws,b,v,wa=params(w);n=len(rows)
    x=np.asarray([[dense(r['x'][p],D) for p in [0,1]] for r in rows])
    hidden=np.tanh(x.reshape(-1,D)@ws+b).reshape(n,2,H)
    target=np.asarray([r['target'] for r in rows],np.float32)
    residual=(hidden[:,0]-hidden[:,1])@v;error=residual-target
    value_loss=float(np.mean(error**2));dv=2*error/n
    dh=np.zeros_like(hidden);dh[:,0]=dv[:,None]*v;dh[:,1]=-dv[:,None]*v
    grad=np.zeros_like(w);gw,gb,gv,ga=params(grad);gv[:]=(hidden[:,0]-hidden[:,1]).T@dv
    af=[];owners=[];actors=[];targets=[];ranges=[]
    for i,row in enumerate(rows):
        roots=row['roots'];count=sum(r['visits'] for r in roots)
        start=len(af)
        if count>0 and len(roots)>1:
            for root in roots:
                af.append(dense(root['f'],A));owners.append(i);actors.append(row['actor']);targets.append(root['visits']/count)
        ranges.append((start,len(af)))
    policy_loss=0.;entropy=0.
    if af:
        af=np.asarray(af);owners=np.asarray(owners);actors=np.asarray(actors)
        ah=np.tanh(af@wa);sh=hidden[owners,actors];logits=np.sum(ah*sh,axis=1)/4
        probability=np.zeros(len(af),np.float32)
        for lo,hi in ranges:
            if hi>lo:
                values=np.exp(logits[lo:hi]-max(logits[lo:hi]));probability[lo:hi]=values/sum(values)
        targets=np.asarray(targets,np.float32)
        policy_loss=float(-np.sum(targets*np.log(np.maximum(probability,1e-30)))/n)
        entropy=float(-np.sum(probability*np.log(np.maximum(probability,1e-30)))/n)
        dz=(probability-targets)/n
        np.add.at(dh,(owners,actors),dz[:,None]*ah/4)
        ga[:]=af.T@(dz[:,None]*sh*(1-ah**2)/4)
    pre=dh*(1-hidden**2)
    gw[:]=x.reshape(-1,D).T@pre.reshape(-1,H);gb[:]=pre.sum(axis=(0,1))
    if l2:
        gw+=l2*ws;gv+=l2*v;ga+=l2*wa
    return value_loss+policy_loss,grad,{'valueLoss':value_loss,'policyLoss':policy_loss,'policyEntropy':entropy,'residualRmsePoints':math.sqrt(value_loss)*50}

def setup(root,node):
    root.mkdir(parents=True,exist_ok=True);db=connect(root)
    db.executescript('''
      CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS models(generation INTEGER PRIMARY KEY,weights BLOB NOT NULL,optimizer BLOB NOT NULL,step INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS games(id TEXT PRIMARY KEY,kind TEXT NOT NULL,batch INTEGER NOT NULL,seed INTEGER NOT NULL,generation INTEGER NOT NULL,opponent TEXT NOT NULL,current_seat INTEGER NOT NULL,scores TEXT NOT NULL,totals TEXT NOT NULL,replay BLOB NOT NULL,frames BLOB,details BLOB,summary TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS batches(generation INTEGER PRIMARY KEY,metrics TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS evaluations(slot INTEGER PRIMARY KEY,generation INTEGER NOT NULL,metrics TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS attempts(number INTEGER PRIMARY KEY AUTOINCREMENT,game_id TEXT NOT NULL,record BLOB NOT NULL);
    ''')
    if meta(db,'config') is None:
        now=time.time();w=initialize(20261107)
        config={'schemaVersion':1,'name':'mcts-rl-from-zero-20261107','startedAt':now,'deadlineAt':now+24*3600,
          'hours':24,'workers':4,'batchGames':10,'trainingActionBudgetMs':2000,'evaluationActionBudgetMs':5000,
          'opponentMix':'alternating 2/10 and 3/10 default baseline; remaining current-model selfplay',
          'initializationSeed':20261107,'initialWeightsSha256':sha(w.tobytes()),'initialization':'Fresh random weights; no pretrained model or teacher labels',
          'replayGames':256,'gradientStepsPerBatch':32,'minibatchSize':64,'learningRate':.001,'gradientClip':1.,
          'evaluationHours':[0,6,12,18,23.8],'maximumDatabaseBytes':2*2**30,'minimumFreeBytes':8*2**30,
          'node':node,'python':PYTHON,'storage':'Packed SQLite: all scores and all complete replays; rolling 256-game training window; initial/latest/previous/best model only',
          'runtimeManifestSha256':sha((root/'runtime/manifest.json').read_bytes())}
        put_meta(db,'config',config);put_meta(db,'status',{'status':'ready','generation':0,'completedTrainingGames':0})
        db.execute('INSERT INTO models VALUES(?,?,?,?)',(0,zlib.compress(w.tobytes()),zlib.compress(np.zeros(SIZE*2,np.float32).tobytes()),0));db.commit()
    config=meta(db,'config');atomic(root/'config.json',json.dumps(config,ensure_ascii=False,indent=2)+'\n')
    return db,config

def verify_runtime(root,config):
    raw=(root/'runtime/manifest.json').read_bytes();assert sha(raw)==config['runtimeManifestSha256']
    for name,value in json.loads(raw)['files'].items():assert sha((root/'runtime'/name).read_bytes())==value,name

def current_model(db):
    generation,w,optimizer,step=db.execute('SELECT generation,weights,optimizer,step FROM models ORDER BY generation DESC LIMIT 1').fetchone()
    return generation,np.frombuffer(zlib.decompress(w),np.float32).copy(),np.frombuffer(zlib.decompress(optimizer),np.float32).copy(),step

def train(db,config,generation):
    start=time.time();previous,w,optimizer,step=current_model(db);assert previous+1==generation
    records=db.execute("SELECT frames,totals FROM games WHERE kind='train' AND frames IS NOT NULL ORDER BY batch DESC,id DESC LIMIT ?",(config['replayGames'],)).fetchall()
    games=[]
    for blob,totals in records:
        rows=unpack(blob);total=json.loads(totals);margin=total[0]-total[1]
        for row in rows:row['target']=(margin-row['current'])/50
        if rows:games.append(rows)
    assert len(games)>=10
    rng=np.random.default_rng(20261107+generation);m=optimizer[:SIZE];v=optimizer[SIZE:]
    before=w.copy();values=[];norms=[]
    for _ in range(config['gradientStepsPerBatch']):
        rows=[]
        for _ in range(config['minibatchSize']):
            game=games[int(rng.integers(len(games)))];rows.append(game[int(rng.integers(len(game)))])
        _,grad,metrics=loss_gradient(w,rows);norm=float(np.linalg.norm(grad));norms.append(norm)
        grad*=min(1.,config['gradientClip']/max(norm,1e-12));step+=1
        m*=.9;m+=.1*grad;v*=.999;v+=.001*grad**2
        w-=config['learningRate']*(m/(1-.9**step))/(np.sqrt(v/(1-.999**step))+1e-8)
        assert np.isfinite(w).all();values.append(metrics)
    change=float(np.linalg.norm(w-before));assert change>0
    result={name:float(np.mean([x[name] for x in values])) for name in values[0]}
    result.update({'generation':generation,'optimizerStep':step,'gradientNorm':float(np.mean(norms)),'parameterDeltaL2':change,
       'trainingSeconds':time.time()-start,'bufferGames':len(games),'bufferFrames':sum(map(len,games)),
       'sampledTrainingPositions':config['gradientStepsPerBatch']*config['minibatchSize'],'weightsSha256':sha(w.tobytes())})
    rows=db.execute("SELECT summary,totals FROM games WHERE kind='train' AND batch=?",(generation,)).fetchall();assert len(rows)==10
    summaries=[json.loads(r[0]) for r in rows];durations=[s['durationSeconds'] for s in summaries]
    result.update({'batchMeanGameSeconds':float(np.mean(durations)),'batchFrames':sum(s['frames'] for s in summaries),
      'batchMeanScore':float(np.mean([score for _,totals in rows for score in json.loads(totals)])),
      'batchLeafEvaluations':sum(s['stats']['leafEvaluations'] for s in summaries),
      'batchTradeActions':sum(s['stats']['tradeActions'] for s in summaries),
      'batchFallbacks':sum(s['stats']['fallbacks'] for s in summaries),
      'batchTimingWarningCount':sum(len(s.get('timingWarnings',[])) for s in summaries),
      'batchMaximumDiceWallMs':max(s['maxWallMs'] for s in summaries)})
    with db:
        db.execute('INSERT INTO models VALUES(?,?,?,?)',(generation,zlib.compress(w.tobytes()),zlib.compress(optimizer.tobytes()),step))
        db.execute('INSERT INTO batches VALUES(?,?)',(generation,json.dumps(result,allow_nan=False)))
        best=meta(db,'bestGeneration',0)
        db.execute('DELETE FROM models WHERE generation NOT IN (?,?,?,?)',(0,generation,generation-1,best))
        db.execute("UPDATE games SET frames=NULL WHERE kind='train' AND id NOT IN (SELECT id FROM games WHERE kind='train' ORDER BY batch DESC,id DESC LIMIT ?)",(config['replayGames'],))
        db.execute("UPDATE games SET details=NULL WHERE kind='train' AND batch<?",(generation-1,))
    return result

class WorkerFailure(RuntimeError):
    def __init__(self,record):super().__init__(record.get('error','Worker failure'));self.record=record
class WorkerBatchError(RuntimeError):pass

def with_retries(task,acquire,release,replace,maximum=3):
    attempts=[]
    for attempt in range(maximum):
        worker=acquire()
        try:
            payload=worker.run(task)
            if payload.get('samplingAccepted',True):return {'payload':payload,'attempts':attempts}
            attempts.append({'attempt':attempt+1,'reason':'core-budget-overrun','completed':True,'payload':payload})
        except Exception as exc:
            record=getattr(exc,'record',{'error':str(exc),'errorType':type(exc).__name__})
            attempts.append({'attempt':attempt+1,'reason':'worker-failure','record':record,'completed':False})
            worker=replace(worker)
        finally:release(worker)
    return {'payload':None,'attempts':attempts,'error':f"{task['id']}: failed after {maximum} attempts"}

def finish_state(status,supervision=None):
    if status=='complete':return 'success'
    if status=='stopped':return 'aborted'
    if (supervision or {}).get('status')=='failed':return 'crashed'
    if status=='failed' and (supervision or {}).get('status') not in ['running','recovering']:return 'crashed'
    return None

class Worker:
    def __init__(self,root,config):
        self.process=subprocess.Popen([config['node'],'--experimental-strip-types',str(root/'runtime/scripts/mcts-rl-worker.ts'),str(root/'runtime')],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,bufsize=1)
    def run(self,task):
        self.process.stdin.write(json.dumps(task)+'\n');self.process.stdin.flush()
        ready,_,_=select.select([self.process.stdout],[],[],360)
        if not ready:raise TimeoutError('Game worker exceeded six-minute watchdog')
        line=self.process.stdout.readline()
        if not line:raise RuntimeError('Game worker stopped: '+self.process.stderr.read()[-3000:])
        result=json.loads(line)
        if result.get('fatal'):raise WorkerFailure(result)
        assert result['id']==task['id'];payload=unpack(base64.b64decode(result['payload']))
        assert payload['id']==task['id'] and payload['completed'] and payload['generation']==task['generation']
        assert payload['modelSha256']==task['modelSha256']
        assert len(payload['scores'])==2 and all(len(x)==7 for x in payload['scores'])
        assert [sum(x) for x in payload['scores']]==payload['totals']
        assert sum(a['type']=='place' for a in payload['replay']['actions'])==18
        return payload
    def close(self):
        if self.process.poll() is None:
            self.process.terminate()
            try:self.process.wait(5)
            except subprocess.TimeoutExpired:self.process.kill();self.process.wait()
        for stream in [self.process.stdin,self.process.stdout,self.process.stderr]:
            if stream and not stream.closed:stream.close()

def save_game(db,p):
    summary={key:p[key] for key in ['id','kind','batch','seed','generation','opponent','currentSeat','totals','scores','stats','maxCoreMs','maxWallMs','durationSeconds','cppTransitions','modelSha256']}
    summary['frames']=len(p['frames']);details={key:p[key] for key in ['macros','decisions']}
    summary['timingWarnings']=p.get('timingWarnings',[])
    with db:db.execute('INSERT INTO games VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',(p['id'],p['kind'],p['batch'],p['seed'],p['generation'],p['opponent'],p['currentSeat'],json.dumps(p['scores']),json.dumps(p['totals']),packed(p['replay']),packed(p['frames']) if p['kind']=='train' else None,packed(details),json.dumps(summary)))
    return summary

def dashboard(root,db,config,status):
    games=[json.loads(r[0]) for r in db.execute('SELECT summary FROM games ORDER BY rowid')]
    batches=[json.loads(r[0]) for r in db.execute('SELECT metrics FROM batches ORDER BY generation')]
    evaluations=[json.loads(r[0]) for r in db.execute('SELECT metrics FROM evaluations ORDER BY slot')]
    excluded=[];attempt_rows=[]
    for number,game_id,blob in db.execute('SELECT number,game_id,record FROM attempts ORDER BY number'):
        attempt=unpack(blob);task=attempt.get('task',{});payload=attempt.get('payload')
        checkpoint=attempt.get('record',{}).get('checkpoint')
        attempt_rows.append([number,game_id,attempt['reason'],'完整对局，未入训练' if attempt.get('completed') else '未完成，未入训练'])
        evidence=payload or checkpoint
        if evidence and evidence.get('scores'):
            scores=evidence['scores'];excluded.append({'id':f'{game_id}-attempt-{number}','kind':'排除的完整对局' if payload else '未完成尝试的当前分数（非终局）',
              'batch':task.get('batch',0),'seed':task.get('seed',evidence.get('config',{}).get('seed',0)),'generation':task.get('generation',0),
              'opponent':task.get('opponent',''),'scores':scores,'totals':[sum(row) for row in scores],'_replay':evidence['replay']})
    out=io.StringIO();writer=csv.writer(out);writer.writerow(['对局ID','类别','批次','种子','模型代数','对手','座位',*LABELS,'总分'])
    for g in games+excluded:
        for p in [0,1]:writer.writerow([g['id'],g['kind'],g['batch'],g['seed'],g['generation'],g['opponent'],p,*g['scores'][p],g['totals'][p]])
    atomic(root/'scores.csv','\ufeff'+out.getvalue())
    e=html.escape
    def table(headers,rows):return '<div class="scroll"><table><tr>'+''.join('<th>'+e(str(v))+'</th>' for v in headers)+'</tr>'+''.join('<tr>'+''.join('<td>'+e(str(v))+'</td>' for v in row)+'</tr>' for row in rows)+'</table></div>'
    def score(g):
        raw=json.dumps(g['_replay'],ensure_ascii=False).encode() if '_replay' in g else zlib.decompress(db.execute('SELECT replay FROM games WHERE id=?',(g['id'],)).fetchone()[0])
        replay=base64.b64encode(raw).decode()
        return '<details><summary>'+e(g['id'])+' · '+str(g['seed'])+' · '+str(g['totals'])+'</summary>'+table(['座位',*LABELS,'合计'],[[p,*g['scores'][p],g['totals'][p]] for p in [0,1]])+f'<p><a download="{e(g["id"])}.json" href="data:application/json;base64,{replay}">下载完整重放</a></p></details>'
    train_games=[g for g in games if g['kind']=='train'];latest_batch=max([g['batch'] for g in train_games],default=0)
    shown=[g for g in train_games if g['batch']==latest_batch]+[g for g in games if g['kind']=='eval']
    latest=batches[-1] if batches else {}
    local=lambda t:time.strftime('%Y-%m-%d %H:%M:%S',time.gmtime(t+8*3600))
    duration=max(time.time()-config['startedAt'],1);throughput=len(train_games)*3600/duration
    curves=json.dumps([{'generation':b['generation'],'score':b['batchMeanScore'],'value':b['residualRmsePoints'],'policy':b['policyLoss']} for b in batches],separators=(',',':'))
    page=f'''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="60"><title>从零开始 MCTS 强化学习 · 24 小时</title><style>:root{{color-scheme:dark}}body{{background:#0b1223;color:#dae7ff;max-width:1180px;margin:auto;padding:32px;font:15px/1.8 system-ui}}h1,h2{{color:#acd8ff}}a{{color:#80e4cc}}.scroll{{overflow:auto}}table{{border-collapse:collapse;white-space:nowrap;width:100%}}td,th{{padding:8px;text-align:right;border-bottom:1px solid #2b3d58}}td:first-child,th:first-child{{text-align:left}}details{{padding:12px;background:#11223a;margin:8px 0;border-radius:10px}}summary{{cursor:pointer}}.cards{{display:flex;gap:16px;flex-wrap:wrap}}.cards p{{background:#16314b;padding:16px;border-radius:12px}}canvas{{width:100%;height:230px;background:#101e34}}code{{overflow-wrap:anywhere}}</style><h1>从零开始的 MCTS 强化学习</h1><p>{e(status.get('status',''))} · {e(status.get('phase',''))} · 每分钟刷新</p><p>北京时间：{local(config['startedAt'])} 开始，{local(config['deadlineAt'])} 到期；到期前停止开新训练批次，保留收尾评测时间。</p><div class="cards"><p>模型代数：{status.get('generation',0)}</p><p>训练：{len(train_games)} 局</p><p>评测：{len(games)-len(train_games)} 局</p><p>端到端训练吞吐：{throughput:.1f} 局/小时（包含评测和启动开销）</p></div><p>防休眠进程：{status.get('caffeinatePid','未运行')}；运行 PID：{status.get('pid','')}。电脑须保持开机与接电；合盖休眠不能由该进程保证避免。</p><h2>完整训练流程</h2><p>随机初始化 73,760 个参数 → C++ 公共状态编码 → 全部合法动作 PUCT（探索常数 20，先访问所有合法边）→ 叶子价值评估，终局用七项真实计分 → 访问分布温度 1 采样行动 → 完整对局 → 终局分差训练价值、根访问分布训练策略 → 每 10 局更新 → 新网络继续搜索。</p><p>共享 4096→16 tanh 编码；动作 512→16 tanh，双线性策略头；价值 = 当前真实计分差 + 50×双方共享标量头之差。没有载入旧策略或旧价值模型，当前计分差是 C++ 精确计分。隐藏牌与未来随机数不输入网络；每次搜索重新采样隐藏世界，按公共观察分树，不声称完整一般 ISMCTS。</p><p>训练每次完整骰子行动 2 秒，兑换、放骰、支付、资源和奖励连锁共享预算；记录全部有分支的己方真实决策，含兑换前后。训练对手每两批累计约 25% 默认基线、75% 当前模型自弈。默认基线仅作训练对手，旧最强 1041 作双方 5 秒评测对手；没有冻结初始模型对手。</p><p>每批 10 局；Adam 学习率 0.001、梯度裁剪 1；最近 256 局重放窗口，每次从对局等概率抽样，再从该局决策等概率抽样，32×64 个训练样本。价值目标为真实终局分差的未来残差（尺度 50），策略交叉熵目标为实际访问分布；缓存统计可用时记录，无访问统计时只训练价值。所有局，包括输局，都可入训练。</p><h2>训练曲线</h2><p>蓝：每批平均总分；绿：价值训练 RMSE（分）。自弈总分和训练误差不能单独证明棋力。</p><canvas id="curve" width="1100" height="230"></canvas><script>const data={curves},c=document.getElementById('curve'),ctx=c.getContext('2d');ctx.font='14px system-ui';if(data.length<2){{ctx.fillStyle='#a8bedf';ctx.fillText('等待至少两次模型更新',20,40)}}else{{for(const [key,color] of [['score','#78b9ff'],['value','#79dfbe']]){{const top=Math.max(1,...data.map(x=>x[key]));ctx.strokeStyle=color;ctx.beginPath();data.forEach((r,i)=>{{let x=30+i/(data.length-1)*1040,y=210-r[key]/top*180;i?ctx.lineTo(x,y):ctx.moveTo(x,y)}});ctx.stroke();ctx.fillStyle=color;ctx.fillText(key+' 最新 '+data.at(-1)[key].toFixed(2),30,key==='score'?20:40)}}}}</script><h2>最近一次训练更新</h2>{table(['指标','值'],[[k,round(v,5) if isinstance(v,float) else v] for k,v in latest.items()])}<h2>固定 5 秒对旧最强评测</h2><p>初始及约 6、12、18 小时和收尾各 10 局，同种子换座。各阶段开局互不重叠、与训练分离；评测不入训练。样本小，仅作探索性比较。最好模型按此探索性评测平均分差保留，不宣称独立确认。</p>{table(['时段','代数','胜 / 平 / 负','己方均分','旧最强均分','平均分差'],[[r['slot'],r['generation'],f"{r['wins']} / {r['draws']} / {r['losses']}",round(r['score'],2),round(r['opponentScore'],2),round(r['margin'],2)] for r in evaluations])}<h2>存储与恢复</h2><p>所有计分、完整重放与运行指标集中在 run.sqlite3；训练特征只保留最近 256 局，旧特征页循环复用。仅保留初始、最新、上一版和评测最好模型；两份日志各最多约 2 MiB。数据库达到 2 GiB 或可用空间低于 8 GiB 时安全停止。不是预先分配 2 GiB。</p><p>原子事务提交每局与每次更新；恢复时以数据库模型为准，不重复更新，未完成对局用同种子重跑。STOP 文件在批次边界停止；运行结束释放防休眠。没有自动部署或替换游戏默认 AI。</p><p><a href="scores.csv">全部对局双方逐项得分 CSV</a> · <a href="config.json">固定配置</a> · <a href="status.json">实时状态</a> · <a href="runtime/manifest.json">冻结代码与核心哈希</a> · <code>run.sqlite3</code>（集中数据库）。历史单局重放可用冻结脚本 export 子命令导出；仅按需产生文件。</p><h2>最新训练批次的全部对局与历次全部评测</h2><p>每局双方完整七项计分；所有其它历史局同样保存在数据库和 CSV 中。</p>{''.join(map(score,shown))}</html>'''
    recovery=meta(db,'recovery',{})
    appendix='<h2>容错与恢复</h2><p>单局异常最多尝试三次；先保存其余已完成对局，再决定是否暂停当前更新。失败现场集中保存在数据库 attempts 表，完整失败对局的七项计分与重放同样保留，且不进入训练。轻微的桥接或调度耗时偏高单列记录，不改变 C++ 搜索预算。独立守护进程对可恢复的控制器故障最多重启三次，重启期间仍防休眠；规则或数据校验错误不能冒充成功。</p>'
    if recovery:appendix+='<p>本次意外停机补时 '+str(round(recovery.get('compensatedSeconds',0)/60,1))+' 分钟，保留模型与优化器。<a href="validation.json">独立验证记录</a></p>'
    if attempt_rows:appendix+=table(['尝试','对局','原因','处理'],attempt_rows)+''.join(map(score,excluded))
    atomic(root/'index.html',page.replace('</html>',appendix+'</html>'))

def run(root,node,one_batch=False):
    db,config=setup(root,node);verify_runtime(root,config)
    lock=(root/'controller.lock').open('a+')
    import fcntl
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB);lock.seek(0);lock.truncate();lock.write(str(os.getpid()));lock.flush()
    guard=subprocess.Popen(['/usr/bin/caffeinate','-ims','-w',str(os.getpid())],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    assert guard.poll() is None
    status=meta(db,'status',{});stopping=False;workers=[]
    def stop(_sig,_frame):
        nonlocal stopping;stopping=True
    signal.signal(signal.SIGTERM,stop);signal.signal(signal.SIGINT,stop)
    def save(**patch):
        status.update(patch);status.update({'pid':os.getpid(),'caffeinatePid':guard.pid,'sleepPreventionActive':guard.poll() is None,'updatedAt':time.time()})
        with db:put_meta(db,'status',status)
        atomic(root/'status.json',json.dumps(status,ensure_ascii=False,indent=2)+'\n');dashboard(root,db,config,status)
    def log(message):
        path=root/'controller.log'
        if path.exists() and path.stat().st_size>2*2**20:atomic(path,path.read_bytes()[-2**20:])
        with path.open('a') as stream:stream.write(time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime())+' '+message+'\n')
    available=queue.Queue()
    def replace_worker(worker):
        worker.close();fresh=Worker(root,config);workers.append(fresh);return fresh
    def job(task):return with_retries(task,available.get,available.put,replace_worker)
    def batch(kind,number,generation,w):
        atomic(root/'model.bin',w.tobytes());model_hash=sha(w.tobytes());tasks=[]
        for i in range(10):
            identity=f'{kind}-{number:05d}-{i:02d}'
            if db.execute('SELECT 1 FROM games WHERE id=?',(identity,)).fetchone():continue
            opponent='strongest-1041' if kind=='eval' else 'default-baseline' if i<(2 if number%2 else 3) else 'self'
            seed=110000000+number*100+(i//2) if kind=='eval' else 9000000+number*10+i
            tasks.append({'id':identity,'kind':kind,'batch':number,'generation':generation,'seed':seed,'opponent':opponent,
                'currentSeat':i%2,'model':str(root/'model.bin'),'modelSha256':model_hash})
        before=time.time();save(status='running',phase=f'{kind}:{number}',generation=generation,activeBatch=number)
        errors=[]
        with concurrent.futures.ThreadPoolExecutor(max_workers=config['workers']) as pool:
            futures={pool.submit(job,task):task for task in tasks}
            for future in concurrent.futures.as_completed(futures):
                task=futures[future]
                try:outcome=future.result()
                except Exception as exc:outcome={'payload':None,'attempts':[{'reason':'dispatcher-failure','error':str(exc),'completed':False}],'error':str(exc)}
                with db:
                    for attempt in outcome['attempts']:db.execute('INSERT INTO attempts(game_id,record) VALUES(?,?)',(task['id'],packed({**attempt,'task':{**task,'model':None}})))
                if outcome['payload'] is not None:
                    summary=save_game(db,outcome['payload'])
                    save(completedTrainingGames=db.execute("SELECT COUNT(*) FROM games WHERE kind='train'").fetchone()[0],lastGame=summary)
                else:errors.append(outcome.get('error',task['id']))
        if errors:raise WorkerBatchError('; '.join(errors))
        return time.time()-before
    def evaluate(slot,generation,w):
        if db.execute('SELECT 1 FROM evaluations WHERE slot=?',(slot,)).fetchone():return
        batch('eval',slot,generation,w)
        games=[json.loads(r[0]) for r in db.execute("SELECT summary FROM games WHERE kind='eval' AND batch=? ORDER BY id",(slot,))];assert len(games)==10
        own=[g['totals'][g['currentSeat']] for g in games];opp=[g['totals'][1-g['currentSeat']] for g in games]
        margins=np.asarray(own)-opp
        result={'slot':slot,'generation':generation,'wins':int(sum(margins>0)),'draws':int(sum(margins==0)),'losses':int(sum(margins<0)),
          'score':float(np.mean(own)),'opponentScore':float(np.mean(opp)),'margin':float(np.mean(margins)),'completedAt':time.time()}
        with db:
            db.execute('INSERT INTO evaluations VALUES(?,?,?)',(slot,generation,json.dumps(result)))
            if result['margin']>meta(db,'bestMargin',-1e30):put_meta(db,'bestMargin',result['margin']);put_meta(db,'bestGeneration',generation)
        log('evaluation '+json.dumps(result));save(phase='boundary')
    try:
        for _ in range(config['workers']):
            worker=Worker(root,config);workers.append(worker);available.put(worker)
        save(status='running',phase='initializing',generation=current_model(db)[0],errorType=None,error=None)
        generation,w,_,_=current_model(db)
        evaluate(0,generation,w)
        while not stopping and not (root/'STOP').exists():
            now=time.time();generation,w,_,_=current_model(db)
            free=os.statvfs(root).f_bavail*os.statvfs(root).f_frsize
            size=sum(p.stat().st_size for p in root.glob('run.sqlite3*'))
            if free<config['minimumFreeBytes'] or size>=config['maximumDatabaseBytes']:
                save(status='stopped',phase='storage-limit',freeBytes=free,databaseBytes=size);break
            if guard.poll() is not None:raise RuntimeError('Sleep prevention process exited')
            due=[(i,h) for i,h in enumerate(config['evaluationHours']) if i>0 and now>=config['startedAt']+config.get('pausedSeconds',0)+h*3600]
            for slot,_ in due:evaluate(slot,generation,w)
            # Reserve the last twelve minutes for final evaluation and shutdown.
            if time.time()>=config['deadlineAt']-12*60:
                evaluate(4,generation,w);save(status='complete',phase='finished',finishedAt=time.time());break
            number=generation+1;elapsed=batch('train',number,generation,w)
            save(phase='training');result=train(db,config,number)
            result['batchSamplingSeconds']=elapsed
            with db:db.execute('UPDATE batches SET metrics=? WHERE generation=?',(json.dumps(result),number))
            save(generation=number,phase='boundary',latestTraining=result,databaseBytes=size,freeBytes=free)
            log('update '+json.dumps(result))
            if one_batch:save(status='ready',phase='preflight-complete');break
        if stopping or (root/'STOP').exists():save(status='stopped',phase='requested-stop')
    except BaseException as exc:
        save(status='failed',phase='error',errorType=type(exc).__name__,error=str(exc));log('FAILED '+type(exc).__name__+' '+str(exc));raise
    finally:
        for worker in workers:worker.close()
        guard.terminate();guard.wait();status['sleepPreventionActive']=False
        with db:put_meta(db,'status',status)
        atomic(root/'status.json',json.dumps(status,ensure_ascii=False,indent=2)+'\n');dashboard(root,db,config,status)
        db.execute('PRAGMA wal_checkpoint(TRUNCATE)');db.close();lock.close()

def supervise(root,node):
    """Keep sleep prevention alive through bounded controller restarts."""
    import fcntl
    db,config=setup(root,node);verify_runtime(root,config)
    lock=(root/'supervisor.lock').open('a+');fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    lock.seek(0);lock.truncate();lock.write(str(os.getpid()));lock.flush()
    guard=subprocess.Popen(['/usr/bin/caffeinate','-ims','-w',str(os.getpid())],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    child=None;requested=False;restarts=0
    def save(state,**extra):
        value={'status':state,'pid':os.getpid(),'caffeinatePid':guard.pid,'restarts':restarts,'updatedAt':time.time(),**extra}
        with db:put_meta(db,'supervision',value)
    def stop(_signal,_frame):
        nonlocal requested;requested=True
        if child and child.poll() is None:child.send_signal(signal.SIGTERM)
    signal.signal(signal.SIGTERM,stop);signal.signal(signal.SIGINT,stop)
    try:
        save('recovering')
        while True:
            child=subprocess.Popen([PYTHON,str(pathlib.Path(__file__).resolve()),'run',str(root),'--node='+node],start_new_session=True)
            save('running',controllerPid=child.pid)
            while child.poll() is None:
                if guard.poll() is not None:
                    guard=subprocess.Popen(['/usr/bin/caffeinate','-ims','-w',str(os.getpid())],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
                current=meta(db,'status',{});stale=time.time()-current.get('updatedAt',time.time())
                if current.get('pid')==child.pid and stale>600:
                    os.killpg(child.pid,signal.SIGTERM)
                    try:child.wait(15)
                    except subprocess.TimeoutExpired:os.killpg(child.pid,signal.SIGKILL);child.wait()
                    with db:put_meta(db,'status',{**current,'status':'failed','phase':'watchdog','errorType':'TimeoutError','error':'No controller progress for ten minutes','updatedAt':time.time()})
                    break
                save('running',controllerPid=child.pid);time.sleep(5)
            current=meta(db,'status',{});state=current.get('status')
            if state in ['complete','stopped'] or requested:
                save(state if state in ['complete','stopped'] else 'stopped',controllerPid=child.pid);break
            if state!='failed':
                current={**current,'status':'failed','phase':'controller-exit','errorType':'ControllerExit','error':f'Unexpected controller exit {child.returncode}','updatedAt':time.time()}
                with db:put_meta(db,'status',current)
            retry=current.get('errorType') in ['WorkerBatchError','TimeoutError','BrokenPipeError','ControllerExit']
            if not retry or restarts>=3:
                save('failed',controllerPid=child.pid,errorType=current.get('errorType','ControllerExit'));break
            restarts+=1;save('recovering',controllerPid=child.pid,errorType=current.get('errorType'))
            time.sleep(min(10*restarts,30))
    finally:
        if child and child.poll() is None:
            child.send_signal(signal.SIGTERM)
            try:child.wait(15)
            except subprocess.TimeoutExpired:os.killpg(child.pid,signal.SIGKILL);child.wait()
        guard.terminate();guard.wait();db.close();lock.close()

def telemetry(root,vendor,credential):
    # Scalar-only separate process. Never copy or print the credential.
    sys.path.insert(0,str(vendor));db=connect(root);state_file=root/'swanlab.json'
    state=json.loads(state_file.read_text()) if state_file.exists() else {'runId':os.urandom(4).hex()}
    class Quiet:
        def write(self,_text):return 0
        def flush(self):pass
        def isatty(self):return False
    def alarm(_sig,_frame):raise TimeoutError()
    signal.signal(signal.SIGALRM,alarm);run_handle=None
    try:
        os.environ['SWANLAB_ROOT']=str(root/'telemetry/settings')
        (root/'telemetry/settings').mkdir(parents=True,exist_ok=True)
        signal.alarm(45)
        with contextlib.redirect_stdout(Quiet()),contextlib.redirect_stderr(Quiet()):
            import swanlab
            swanlab.login(api_key=credential.read_text().strip(),save=False,relogin=True,timeout=20)
            settings=swanlab.Settings(interactive=False,terminal=swanlab.Settings.Terminal(proxy_type='none'),probe=swanlab.Settings.Probe(monitor=False,hardware=False,runtime=False,requirements=False,conda=False,git=False,swanlab=False))
            run_handle=swanlab.init(project='white-castle-rl',name='mcts-rl-from-zero-20261107',id=state['runId'],resume='allow',public=False,log_dir=str(root/'telemetry/swanlog'),mode='online',on_online_error='raise',settings=settings,
              config={'algorithm':'MCTS-PUCT policy/value iteration','initialization':'random','hours':24,'action_ms':2000,'eval_action_ms':5000,'opponents':'25% default baseline;75% current selfplay','previous_policy_run':'https://swanlab.cn/@franzyu/white-castle-rl/runs/b4a077a6'})
        signal.alarm(0);state.update({'status':'connected','project':'white-castle-rl','url':'https://swanlab.cn/@franzyu/white-castle-rl/runs/'+state['runId']})
        atomic(state_file,json.dumps(state,indent=2)+'\n')
        def submit(values):
            step=state.get('nextStep',1);signal.alarm(30)
            with contextlib.redirect_stdout(Quiet()),contextlib.redirect_stderr(Quiet()):swanlab.log(values,step=step)
            signal.alarm(0);state['nextStep']=step+1
        while True:
            for table,column,prefix in [('batches','generation','mcts'),('evaluations','slot','evaluation')]:
                previous=state.get(table,-1)
                for identifier,raw in db.execute(f'SELECT {column},metrics FROM {table} WHERE {column}>? ORDER BY {column}',(previous,)).fetchall():
                    metrics=json.loads(raw);values={prefix+'/'+k:v for k,v in metrics.items() if isinstance(v,(int,float)) and math.isfinite(v)}
                    submit(values);state[table]=identifier;atomic(state_file,json.dumps(state,indent=2)+'\n')
            for rowid,raw in db.execute('SELECT rowid,summary FROM games WHERE rowid>? ORDER BY rowid',(state.get('lastGameRowid',0),)).fetchall():
                game=json.loads(raw);own=game['currentSeat'];prefix='评测' if game['kind']=='eval' else '自我对弈'
                values={'game/generation':game['generation'],'game/seed':game['seed'],'game/isEvaluation':int(game['kind']=='eval'),
                  'game/seconds':game['durationSeconds'],'game/frames':game['frames'],'game/tradeActions':game['stats']['tradeActions'],
                  prefix+'/己方总分':game['totals'][own],prefix+'/对手总分':game['totals'][1-own],prefix+'/分差':game['totals'][own]-game['totals'][1-own]}
                for p in [0,1]:
                    for label,value in zip(LABELS,game['scores'][p]):values[f'game/seat{p}_{label}']=value
                submit(values);state['lastGameRowid']=rowid;atomic(state_file,json.dumps(state,indent=2)+'\n')
            status=meta(db,'status',{}).get('status');supervision=meta(db,'supervision',{})
            final=finish_state(status,supervision)
            if final:
                signal.alarm(30)
                with contextlib.redirect_stdout(Quiet()),contextlib.redirect_stderr(Quiet()):run_handle.finish(state=final,error='Training controller failed; see local status' if final=='crashed' else None,async_log_timeout=20)
                signal.alarm(0);state.update({'status':'finished' if final=='success' else final,'trainingStatus':status});atomic(state_file,json.dumps(state,indent=2)+'\n');return
            time.sleep(10)
    except BaseException as exc:
        signal.alarm(0);state.update({'status':'offline','errorType':type(exc).__name__});atomic(state_file,json.dumps(state,indent=2)+'\n')
    finally:db.close()

def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('mode',choices=['run','supervise','init','export','telemetry'])
    parser.add_argument('root',type=pathlib.Path);parser.add_argument('--node',default='node');parser.add_argument('--one-batch',action='store_true')
    parser.add_argument('--game');parser.add_argument('--output',type=pathlib.Path);parser.add_argument('--vendor',type=pathlib.Path);parser.add_argument('--credential-file',type=pathlib.Path)
    args=parser.parse_args();root=args.root.resolve()
    if args.mode=='run':run(root,args.node,args.one_batch)
    elif args.mode=='supervise':supervise(root,args.node)
    elif args.mode=='init':
        db,config=setup(root,args.node);dashboard(root,db,config,meta(db,'status'));db.close()
    elif args.mode=='telemetry':
        while True:
            telemetry(root,args.vendor.resolve(),args.credential_file.resolve())
            db=connect(root);status=meta(db,'status',{}).get('status');supervision=meta(db,'supervision',{});db.close()
            if finish_state(status,supervision):break
            time.sleep(120)
    else:
        assert args.game and args.output;db=connect(root);row=db.execute('SELECT replay FROM games WHERE id=?',(args.game,)).fetchone();assert row
        args.output.write_bytes(zlib.decompress(row[0]));db.close()

if __name__=='__main__':main()
