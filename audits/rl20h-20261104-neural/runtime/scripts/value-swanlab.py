"""Live observability for the isolated run; reads real game/checkpoint artifacts only."""
import json, os, pathlib, sys, time, math
root=pathlib.Path(sys.argv[1]).resolve();config=json.loads((root/'config.json').read_text())
sys.path.insert(0,config['swanlabVendor']);os.environ['SWANLAB_ROOT']=str(root/'swanlab-settings')
for name in ['OMP_NUM_THREADS','OPENBLAS_NUM_THREADS','VECLIB_MAXIMUM_THREADS']:os.environ[name]='1'
import swanlab
import numpy as np
key=pathlib.Path(config['credentialFile']).read_text().strip();state_file=root/'swanlab.json'
LABELS=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁']
COLORS=['#7561bb','#cf9751','#7da36c','#647cbd','#4b9c98','#c77279','#93b57b']
def read(p):return json.loads(p.read_text())
def save(data):
    data['updatedAt']=time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime())
    p=state_file.with_suffix('.tmp');p.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n');p.replace(state_file)
class Chart:
    def __init__(self,options):self.options=options
    def dump_options(self):return json.dumps(self.options,ensure_ascii=False)
def chart(title,series,x=None,y=None):
    return swanlab.ECharts(Chart({'title':{'text':title,'textStyle':{'fontSize':16}},'tooltip':{'trigger':'axis'},'legend':{'top':32,'type':'scroll'},'grid':{'left':64,'right':30,'top':82,'bottom':65},'xAxis':x or {'type':'value'},'yAxis':y or {'type':'value'},'series':series,'animation':False}),caption=title)
def line(title,names,lines):
    return chart(title,[{'name':n,'type':'line','data':v,'showSymbol':False} for n,v in lines.items()],{'type':'category','data':names})
def components(games):
    games=games[-20:];cats=[];series=[]
    for g in games:cats.extend([f"{g['seed']} 己方",f"{g['seed']} 对手"])
    for j,label in enumerate(LABELS):
        values=[]
        for g in games:values.extend([g['breakdown'][g['currentSeat']][label],g['breakdown'][1-g['currentSeat']][label]])
        series.append({'name':label,'type':'bar','stack':'总分','data':values,'itemStyle':{'color':COLORS[j]}})
    return chart('最近20局训练对局：双方七项得分（不是固定基线胜率）',series,{'type':'category','data':cats,'axisLabel':{'rotate':40}}, {'type':'value','name':'分'})
def all_games(group):
    out=[]
    for path in sorted((root/group).glob('*/games/game-*.json')):
        try:g=read(path);g['_file']=str(path);out.append(g)
        except (json.JSONDecodeError,FileNotFoundError):continue
    return out

def game_metrics(g,evaluation=False):
    seat=g['currentSeat'];own=g['scores'][seat];opp=g['scores'][1-seat];prefix='固定基线对战' if evaluation else '自我对弈'
    v={f'{prefix}/己方总分':own,f'{prefix}/对手总分':opp,f'{prefix}/分差':own-opp,f'{prefix}/种子':g['seed']}
    if 'winnerVersion' in g:v[f'{prefix}/本局获胜']=int(g['winnerVersion']=='after')
    for i,label in enumerate(LABELS):v[f'{prefix}七项得分/己方_{label}']=g['breakdown'][seat][label];v[f'{prefix}七项得分/对手_{label}']=g['breakdown'][1-seat][label]
    timings=g.get('timings',[]);macros={};started=False;roots=[]
    for t in timings:
        if t.get('phase')=='turn':started=True
        if started and t.get('turn',6)<6:
            k=f"{t['round']}/{t['turn']}/{t['actor']}";macros[k]=macros.get(k,0)+t.get('elapsedMs',t.get('coreMs',0))
        if t.get('phase')=='turn' and t.get('nodes',0)>0 and t.get('diagnostics'):roots.append(t['diagnostics'])
    if macros:
        v['搜索/完整行动平均毫秒']=sum(macros.values())/len(macros);v['搜索/完整行动最大毫秒']=max(macros.values());v['搜索/超预算50毫秒的行动数']=sum(x>5050 for x in macros.values())
    if roots:
        legal=sum(d.get('legalActions',0) for d in roots);comp=sum(d.get('comparedRoots',0) for d in roots)
        v['搜索/首动作终局比较覆盖率']=comp/max(1,legal);v['搜索/合法首动作总数']=legal;v['搜索/平均完成情景批次']=sum(d.get('worlds',0) for d in roots)/len(roots)
    return v
try:
    old=read(state_file) if state_file.exists() else {}
    swanlab.login(api_key=key,save=False,relogin=True,timeout=20)
    settings=swanlab.Settings(interactive=False,probe=swanlab.Settings.Probe(monitor=False,hardware=False,runtime=False,requirements=False,git=False,swanlab=False))
    run=swanlab.init(project='white-castle-rl',name=root.name,public=False,id=old.get('runId'),resume='allow' if old.get('runId') else 'never',log_dir=str(root/'swanlog'),mode='online',on_online_error='raise',settings=settings,
        config={'training_hours':20,'evaluation_interval_hours':2,'evaluation_games':20,'complete_action_budget_ms':5000,'architecture':[4096,16,7],'model':'pure learned MLP; continual self-play fitted TD(lambda)','baseline_sha256':config['baselineSha256']})
    data={**old,'status':'online','runId':run.id,'url':run.url,'eventsUploaded':old.get('eventsUploaded',0),'logStep':max(old.get('logStep',0),old.get('eventsUploaded',0)),'gameFiles':old.get('gameFiles',[]),'trainerLines':old.get('trainerLines',{}),'modelFiles':old.get('modelFiles',{}),'observabilityVersion':2}
    data.pop('error',None);save(data)
    def emit(values):
        values={k:v for k,v in values.items() if not isinstance(v,(int,float)) or math.isfinite(v)}
        if not values:return
        swanlab.log(values,step=data['logStep']);data['logStep']+=1;data['lastMetricNames']=list(values);save(data)
    if not data.get('architectureUploaded'):
        emit({'模型/中文结构图':swanlab.Image(str(root/'figures/neural-value-architecture.png'),caption='纯学习价值网络，公开版图与个人信息；不使用手写估值。'),
          '说明/观测指标':swanlab.Text('每局同步双方总分、七项得分、搜索耗时与覆盖率；每次真实参数更新记录训练损失、验证误差和梯度。预训练只能回填已保存的真实验证曲线，不补造未记录的损失。训练对局混合了自我对弈和历史对手，不能当作固定基线胜率。每2小时另做20局交换座位评测。')})
        data['architectureUploaded']=True;save(data)
    last_status=0
    while True:
        events=(root/'events.jsonl').read_text().splitlines() if (root/'events.jsonl').exists() else []
        for index in range(data['eventsUploaded'],len(events)):
            e=json.loads(events[index]);prefix='评测检查点' if e['type'].startswith('evaluation') else '训练检查点'
            vals={f'{prefix}/{k}':v for k,v in e.get('metrics',{}).items() if isinstance(v,(int,float))};vals['运行/已运行小时']=e.get('elapsedHours',0)
            emit(vals);data['eventsUploaded']=index+1;save(data)
        training=all_games('selfplay');evaluation=all_games('evaluations');new_training=False
        for g in training+evaluation:
            if g['_file'] in data['gameFiles']:continue
            is_eval='/evaluations/' in g['_file'];emit(game_metrics(g,is_eval));data['gameFiles'].append(g['_file']);new_training|=not is_eval;save(data)
        if new_training:
            emit({'图表/训练对局七项得分':components(training),'图表/训练逐局总分':line('训练逐局总分：对手混合，不代表基线胜率',[str(g['seed']) for g in training],{'己方':[g['scores'][g['currentSeat']] for g in training],'对手':[g['scores'][1-g['currentSeat']] for g in training]})})
        # Initial model retains real per-epoch validation history. No initial loss was saved.
        for model_path in [root/'model.json']+sorted((root/'checkpoints').glob('*/model.json')):
            stamp=str(model_path.stat().st_mtime_ns);name=str(model_path)
            if data['modelFiles'].get(name)==stamp:continue
            model=read(model_path);hist=model.get('history',[]);label='初始预训练' if model_path.parent==root else model_path.parent.name
            if hist:
                emit({f'模型诊断/{label}_验证曲线':line(f'{label}：已保存的真实验证分差RMSE',[str(i+1) for i in range(len(hist))],{'验证分差RMSE（分）':[h['validationMarginRMSE'] for h in hist]})})
            # Tiny array reductions only; no extra inference or self-play is launched.
            dist=[]
            for layer in ['w1','w2']:
                a=np.array(model[layer],dtype='f');counts,edges=np.histogram(a,bins=40);centers=((edges[:-1]+edges[1:])/2).tolist()
                emit({f'模型参数/{label}_{layer}范数':float(np.linalg.norm(a)),f'模型参数/{label}_{layer}标准差':float(a.std()),f'图表/{label}_{layer}权重分布':chart(f'{label}：{layer} 权重分布',[{'name':'参数数量','type':'bar','data':[[float(x),int(y)] for x,y in zip(centers,counts)]}],{'type':'value','name':'权重值'},{'type':'value','name':'参数数量'})})
            data['modelFiles'][name]=stamp;save(data)
        # Live per-epoch metrics are written by the next scheduled optimizer update.
        for telemetry in sorted((root/'checkpoints').glob('*/metrics.jsonl')):
            name=str(telemetry);rows=telemetry.read_text().splitlines();cursor=data['trainerLines'].get(name,0)
            for index in range(cursor,len(rows)):
                try:record=json.loads(rows[index])
                except json.JSONDecodeError:break
                emit(record['metrics']);data['trainerLines'][name]=index+1;save(data)
        if time.time()-last_status>=60:
            status=read(root/'status.json') if (root/'status.json').exists() else {};elapsed=(time.time()*1000-status.get('startedAtMs',time.time()*1000))/3600000
            values={'运行/已运行小时':elapsed,'运行/距离20小时剩余小时':max(0,20-elapsed),'运行/已完成训练对局':len(training),'运行/已完成评测对局':len(evaluation),'运行/已完成模型更新':status.get('generations',0),'运行/控制心跳距今秒':max(0,time.time()-__import__('datetime').datetime.fromisoformat(status.get('heartbeatAt','1970-01-01T00:00:00Z').replace('Z','+00:00')).timestamp())}
            progresses=sorted((root/'selfplay').glob('*/progress.json'))
            if progresses:
                try:p=read(progresses[-1]);values.update({'当前对局/种子':p['seed'],'当前对局/轮次':p['round'],'当前对局/轮内行动':p['turn']})
                except (json.JSONDecodeError,KeyError):pass
            emit(values);last_status=time.time();data['completedTrainingGames']=len(training);data['completedEvaluationGames']=len(evaluation);data['lastPhase']=status.get('phase');save(data)
        status=read(root/'status.json') if (root/'status.json').exists() else {}
        if status.get('status') in ['complete','failed','stopped']:
            swanlab.finish();data['status']='finished';save(data);break
        time.sleep(10)
except Exception as exc:
    save({**locals().get('data',locals().get('old',{})),'status':'error','error':str(exc).replace(key,'[redacted]'),'type':type(exc).__name__})
    print('SwanLab uploader failed:',type(exc).__name__,str(exc).replace(key,'[redacted]'),flush=True);sys.exit(1)
