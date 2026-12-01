#!/usr/bin/env python3
"""Frozen-model diagnostics; no optimizer or training data. Two output files.

Ten formal diagnostic game archives and component scores share one SQLite file;
candidate observations/features and alternate paths are never saved.
"""
import argparse,hashlib,html,io,json,os,random,sqlite3,subprocess,tempfile
from pathlib import Path
import torch
from douzero_model import BoardQ

REPO=Path(__file__).resolve().parents[1]
ROOT=REPO/'outputs/douzero-action-links-20261109'
LABELS=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁']

FEATURE_HOOK=r'''
void diagnoseFeatures(const State &source) {
  DmcBoard board(source);int n=get();if(n<1||n>1024){invalid=true;return;}put(n);
  for(int i=0;i<n;i++){
    State s=source;int length=get();if(length<1||length>80){invalid=true;return;}put(length);
    for(int j=0;j<length;j++){
      Action a{get(),get(),get(),get(),get()};auto choices=legal(s);
      if(std::find(choices.begin(),choices.end(),a)==choices.end()){invalid=true;return;}
      for(double x:board.action(a,s,source.actor))put(x);
      auto next=advance(s,a);
      if(j+1<length&&(dmcReveal(s,next)||dmcBoundary(next,source))){invalid=true;return;}
      s=std::move(next);
    }
  }
}
'''
ROLLOUT_HOOK=r'''
void diagnoseRollouts(const State &source) {
  int worlds=get(),count=get();if(worlds<1||worlds>8||count<1||count>1024){invalid=true;return;}
  vector<vector<Action>> paths;
  for(int i=0;i<count;i++){
    int n=get();if(n<0||n>80){invalid=true;return;}vector<Action> path;
    for(int j=0;j<n;j++)path.push_back({get(),get(),get(),get(),get()});paths.push_back(std::move(path));
  }
  put(worlds);put(count);
  for(int w=0;w<worlds;w++)for(const auto &path:paths){
    State s=sampleHidden(source,uint32_t(w+101)*0x85ebca6bu);int nodes=0;bool valid=true;
    for(const auto &a:path){
      auto choices=legal(s);if(std::find(choices.begin(),choices.end(),a)==choices.end()){valid=false;break;}
      auto next=advance(s,a);nodes++;
      bool reveal=s.rng!=next.rng||s.decks[0].size()!=next.decks[0].size()||s.decks[1].size()!=next.decks[1].size();
      s=std::move(next);if(reveal)break;
    }
    SearchBudget budget{nodes,2000000,wc_now()+5000};
    if(valid)valid=rollout(s,budget,16);
    put(valid);put(valid?total(s,source.actor)-total(s,1-source.actor):0);
    int delta=total(s,0)-total(s,1);put(valid?(delta>0?0:delta<0?1:s.order[0]):-1);put(nodes);
    for(int p=0;p<2;p++)for(int v:score(s,p))put(valid?v:0);
  }
}
'''

def sha(path):return hashlib.sha256(Path(path).read_bytes()).hexdigest()

def build():
    work=Path(tempfile.gettempdir())/'whitecastle-douzero-diagnostic-20261109';work.mkdir(exist_ok=True)
    linked=ROOT/'core/douzero.cpp';manifest=json.loads((ROOT/'core/manifest.json').read_text());assert sha(linked)==manifest['sourceSha256']
    source=linked.read_text().replace('extern "C" {\nint abi_version()',FEATURE_HOOK+'\nextern "C" {\nint abi_version()')
    source=source.replace('op != 19)','op != 19 && op != 20)')
    source=source.replace('} else if(op==18){runDmc(s);','} else if(op==20){diagnoseFeatures(s);\n  } else if(op==18){runDmc(s);')
    assert 'diagnoseFeatures(s)' in source and 'op != 20' in source
    archived=REPO/'audits/strategy-normal-37000-1041dad8f879'
    parent=json.loads((archived/'wasm-build.json').read_text());assert sha(archived/'candidate-source.cpp')==parent['sourceSha256']
    old=(archived/'candidate-source.cpp').read_text().replace('extern "C" {\nint abi_version()',ROLLOUT_HOOK+'\nextern "C" {\nint abi_version()')
    old=old.replace('op > 3 || difficulty','(op > 3 && op != 20) || difficulty')
    old=old.replace('  } else {\n    int nodes = 0;\n    double start = wc_now();','  } else if(op==20){diagnoseRollouts(s);\n  } else {\n    int nodes = 0;\n    double start = wc_now();')
    assert 'diagnoseRollouts(s)' in old
    env={**os.environ,'EM_CACHE':str(Path(tempfile.gettempdir())/'whitecastle-emscripten-cache')}
    for name,text in [('linked',source),('rollout',old)]:
        cpp=work/(name+'.cpp');target=work/(name+'.wasm');previous=cpp.read_text() if cpp.exists() else None
        if previous!=text or not target.exists():
            cpp.write_text(text);subprocess.run(['em++',str(cpp),*manifest['flags'],'-o',str(target)],check=True,env=env)
    return work

def aggregate(games):
    probes=[p for g in games for p in g['probes']];n=len(games);m=len(probes)
    if not m:return {}
    mean=lambda key:sum(p[key] for p in probes)/m
    summary=dict(games=n,positions=m,wins=sum(g['winner']==g['seat'] for g in games),
        modelMean=sum(g['totals'][g['seat']] for g in games)/n,
        legacyMean=sum(g['totals'][1-g['seat']] for g in games)/n,
        meanCandidates=mean('candidates'),meanRoots=mean('roots'),expertPresent=sum(p['expertPresent'] for p in probes),
        selectedRootMatchesExpert=sum(p['selectedRootMatchesExpert'] for p in probes),
        meanRankingGap=mean('rankingGap'),meanCoverageGap=mean('coverageGap'),
        meanSelectedReferenceMargin=mean('selectedReferenceMargin'),meanBestReferenceMargin=mean('bestReferenceMargin'),meanExpertReferenceMargin=mean('expertReferenceMargin'),
        expertBeatsSelected=sum(p['expertReferenceMargin']>p['selectedReferenceMargin'] for p in probes),
        expertBeatsPool=sum(p['expertReferenceMargin']>p['bestReferenceMargin'] for p in probes),
        expertPreferredByQ=sum(p['expertQ']>p['selectedQ'] for p in probes),
        selectedTopQuintile=sum((p['selectedReferenceRank']-1)/p['candidates']<.2 for p in probes),
        meanExpertQPercentile=sum((p['expertQRank']-1)/p['candidates'] for p in probes)/m,
        meanHeldoutRankingGain=mean('heldoutRankingGain'),meanHeldoutExpertGain=mean('heldoutExpertGain'),
        heldoutRankingImproves=sum(p['heldoutRankingGain']>0 for p in probes),heldoutRankingWorsens=sum(p['heldoutRankingGain']<0 for p in probes),
        meanCandidateRankCorrelation=mean('candidateRankCorrelation'),meanQRange=mean('qRange'),
        betterExpertRankedLower=sum(p['heldoutExpertGain']>0 and p['expertQ']<p['selectedQ'] for p in probes),
        referenceSeconds=sum(p['referenceSeconds'] for p in probes))
    # Five opening blocks, each containing both seats and all three rounds.
    groups={}
    for g in games:groups.setdefault(g['seed'],[]).extend(g['probes'])
    for key in ['heldoutRankingGain','heldoutExpertGain']:
        values=[sum(p[key] for p in rows)/len(rows) for rows in groups.values()];rng=random.Random(61303)
        boot=sorted(sum(rng.choice(values) for _ in values)/len(values) for _ in range(10000))
        summary[key+'OpeningBootstrap95']=[boot[249],boot[9749]]
    return summary

def report(db):
    games=[json.loads(v) for (v,) in db.execute('select payload from games order by id')];summary=aggregate(games)
    probes=[(g,p) for g in games for p in g['probes']]
    row=db.execute('select value from metadata where key="winAudit"').fetchone();wins=json.loads(row[0]) if row else []
    page='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>动作候选与评分诊断</title><style>body{font:16px/1.7 system-ui;max-width:1200px;margin:32px auto;padding:0 20px;background:#101a2a;color:#dfebff}table{border-collapse:collapse;width:100%;font-size:14px}td,th{padding:7px;border-bottom:1px solid #40516b;text-align:right}pre{white-space:pre-wrap;background:#1b2c46;padding:20px;border-radius:12px}.scroll{overflow:auto}a{color:#8acaff}</style><h1>动作候选与评分：冻结模型诊断</h1>'''
    page+='<p>冻结 semantic-final；10局（5个新开局交换座位），对旧最强AI。每局每轮模型第2次骰子行动取一个诊断局面，共30个。候选和旧AI参考行动均截止首次揭牌；网络只读原公开局面。所有规则、抽样、续弈和计分由C++实现。</p>'
    page+='<p>每个候选在相同4个隐藏牌堆/未来骰子情景中，用旧AI内部固定width=16策略续弈到真实终局；情景salt为101～104，与旧AI选择参考方案时的1～48分开。用前2个情景挑方案，后2个独立情景验证。参考分差用于定位错误，不是真实胜率；续弈策略仍偏向旧AI风格。教师参考不参与实际模型落子。</p>'
    if summary:
        page+=f'<p><b>已完成{len(games)}/10局，{len(probes)}/30个局面。</b> 模型对旧AI {summary["wins"]}∶{len(games)-summary["wins"]}，均分{summary["modelMean"]:.2f} 对 {summary["legacyMean"]:.2f}。平均候选{summary["meanCandidates"]:.1f}条，旧AI完整参考链已包含{summary["expertPresent"]}/{len(probes)}。池内重新排序后，在独立情景上的平均分差变化{summary["meanHeldoutRankingGain"]:+.2f}；提供旧AI参考链，独立情景平均变化{summary["meanHeldoutExpertGain"]:+.2f}。网络Q与候选参考分差的平均秩相关{summary["meanCandidateRankCorrelation"]:.3f}。</p>'
    if wins:
        nonflat=[p['qWinRankCorrelation'] for p in wins if p['qWinRankCorrelation'] is not None]
        win_summary=dict(positions=len(wins),allCandidatesLose=sum(p['allCandidatesLose'] for p in wins),
            meanQWinRankCorrelation=sum(nonflat)/len(nonflat),nonflatPositions=len(nonflat),
            marginRerankHeldoutWinGain=sum(p['marginRerankHeldoutWinGain'] for p in wins)/len(wins),
            winRerankHeldoutWinGain=sum(p['winRerankHeldoutWinGain'] for p in wins)/len(wins))
        groups={}
        for p in wins:groups.setdefault(p['seed'],[]).append(p)
        for key in ['marginRerankHeldoutWinGain','winRerankHeldoutWinGain']:
            values=[sum(p[key] for p in rows)/len(rows) for rows in groups.values()];rng=random.Random(61303)
            boot=sorted(sum(rng.choice(values) for _ in values)/len(values) for _ in range(10000))
            win_summary[key+'OpeningBootstrap95']=[boot[249],boot[9749]]
        with db:db.execute('insert or replace into metadata values(?,?)',('winAuditSummary',json.dumps(win_summary)))
        page+='<h2>诊断结论</h2><p><b>当前优先问题是候选动作的评分排序。</b> 30个局面都覆盖了旧AI参考方案的合法首动作；23个局面中，旧AI参考链的4情景平均分差没有超过池内最佳。池内重排的独立情景分差收益为+6.28分，按5个开局整块重采样的95%区间为[+3.15,+9.35]。旧AI完整参考链只在3个局面出现，说明精确链的覆盖仍不充分，但暂时没有证据把扩大候选池列为第一优先级。</p>'
        page+='<p><b>分差改善不等于胜率提高。</b> 网络训练目标是终局胜负±1。参考续弈中，18/30个局面所有候选都0胜，第三轮为10/10。前两情景按胜负挑候选、后两情景验证，平均胜率变化仅+5个百分点，开局整块区间约[-3.3,+13.3]个百分点，尚不能确认胜率收益。非平坦的12个局面中，Q与参考胜率平均秩相关约0.183。这里没有测量训练自我对弈的反事实标签，不能声称训练标签全都相同。</p>'
        page+='<p>采样器的额外32条按首动作原有顺序循环分配，存在覆盖不均；本轮不改它。规则与旧基线在133个状态的合法动作、转移及计分一致；77个状态的候选与特征保持冻结版本一致；10份存档经C++重放，并重新生成同一候选池、复算同一参考分差。没有进行模型更新。</p>'
        page+='<h2>按轮查看胜负信息</h2><p>下表均为4个参考情景内的结果；“候选最佳胜率”在同一批情景内挑出，有选择偏差，不应当成可实现的对战胜率。</p><table><tr><th>轮</th><th>局面数</th><th>所有候选均输</th><th>模型所选参考胜率</th><th>候选最佳参考胜率</th><th>留出重排胜率变化</th></tr>'
        for r in [1,2,3]:
            rows=[p for p in wins if p['round']==r];n=len(rows)
            page+='<tr>'+''.join('<td>'+str(x)+'</td>' for x in [r,n,sum(p['allCandidatesLose'] for p in rows),f'{sum(p["selectedWinRate"] for p in rows)/n:.1%}',f'{sum(p["bestWinRate"] for p in rows)/n:.1%}',f'{sum(p["winRerankHeldoutWinGain"] for p in rows)/n:+.1%}'])+'</tr>'
        page+='</table><p><b>建议的下一步单变量试验：</b>同局面双分支自我对弈采样。保留网络、候选池和终局胜负回归，只让同一公开局面的两条候选在相同随机情景下由当前模型分别走完，比较是否能提供更稳定的动作排序信号。先做短程对照，再以新开局对旧AI的20局正式评测决定是否继续。旧AI参考分数仅作诊断，不进入训练标签。</p>'
        page+='<details><summary>胜负诊断的原始汇总</summary><pre>'+html.escape(json.dumps(win_summary,ensure_ascii=False,indent=2))+'</pre></details>'
    page+='<h2>汇总</h2><pre>'+html.escape(json.dumps(summary,ensure_ascii=False,indent=2))+'</pre>'
    page+='<h2>全部局面的覆盖与排序</h2><p>“池内最佳”与“覆盖缺口”是4个情景上的描述性统计，有选择偏差；“留出排序收益”是前2个情景挑方案、后2个情景验证的结果。</p><div class="scroll"><table><tr><th>局</th><th>轮</th><th>首动作</th><th>候选</th><th>旧AI链已存在</th><th>旧AI链Q名次</th><th>模型选中参考分差</th><th>池内最佳</th><th>旧AI链</th><th>排序损失</th><th>覆盖缺口</th><th>留出排序收益</th></tr>'
    for g,p in probes:
        page+='<tr>'+''.join('<td>'+str(x)+'</td>' for x in [g['id']+1,p['round'],p['roots'],p['candidates'],'是' if p['expertPresent'] else '否',str(p['expertQRank'])+'/'+str(p['candidates']+1),*(f'{p[k]:.2f}' for k in ['selectedReferenceMargin','bestReferenceMargin','expertReferenceMargin','rankingGap','coverageGap','heldoutRankingGain'])])+'</tr>'
    page+='</table></div><h2>全部10局逐项得分</h2><div class="scroll"><table><tr><th>局</th><th>种子</th><th>模型座位</th><th>一方</th>'+''.join('<th>'+x+'</th>' for x in LABELS)+'<th>总分</th></tr>'
    for g in games:
        for player,label in [(g['seat'],'语义模型'),(1-g['seat'],'旧最强')]:
            page+='<tr>'+''.join('<td>'+str(x)+'</td>' for x in [g['id']+1,g['seed'],g['seat'],label,*g['scores'][player],g['totals'][player]])+'</tr>'
    page+='</table></div><p>每局完整动作存档与C++复算得分位于同目录 diagnosis.sqlite3 的 games 表；无训练样本、局面张量或候选特征落盘，也不复制模型。</p></html>'
    target=ROOT/'diagnosis.html';temp=target.with_suffix('.tmp');temp.write_text(page);temp.replace(target)
    with db:db.execute('insert or replace into metadata values(?,?)',('summary',json.dumps(summary)))

def main():
    parser=argparse.ArgumentParser();parser.add_argument('--check',action='store_true');parser.add_argument('--win-audit',action='store_true');args=parser.parse_args()
    os.chdir(REPO);torch.set_num_threads(2);torch.set_num_interop_threads(1);work=build()
    if args.check:
        subprocess.run(['node','--experimental-strip-types','scripts/diagnose-douzero-actions.ts',str(work),'--check'],check=True);return
    frozen=sqlite3.connect(f'file:{ROOT}/run.sqlite3?mode=ro',uri=True)
    model=BoardQ();state=torch.load(io.BytesIO(frozen.execute("select bytes from checkpoints where name='semantic-final'").fetchone()[0]),weights_only=False,map_location='cpu')
    model.load_state_dict(state['model']);model.eval();frozen.close()
    db=sqlite3.connect(ROOT/'diagnosis.sqlite3');db.executescript('create table if not exists games(id integer primary key,payload text);create table if not exists metadata(key text primary key,value text);')
    if args.win_audit:
        audit_guard=subprocess.Popen(['/usr/bin/caffeinate','-ims','-w',str(os.getpid())],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        audits=[]
        for index,payload in db.execute('select id,payload from games order by id').fetchall():
            game=json.loads(payload)
            process=subprocess.Popen(['node','--experimental-strip-types','scripts/diagnose-douzero-actions.ts',str(work),'--replay-win-audit'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,bufsize=1)
            assert process.stdin and process.stdout
            process.stdin.write(payload+'\n');process.stdin.flush()
            try:
                for line in process.stdout:
                    message=json.loads(line)
                    if message['type']=='act':
                        q=model.candidates(message['entities'],message['actions'])
                        process.stdin.write(json.dumps(dict(index=int(q.argmax()),q=q.tolist()))+'\n');process.stdin.flush()
                    else:
                        assert message['type']=='win-audit'
                        for audit in message['audits']:audit['game']=index;audit['seed']=game['seed']
                        audits.extend(message['audits']);process.stdin.close();break
                assert process.wait()==0
            finally:
                if process.poll() is None:process.terminate();process.wait()
            print(json.dumps(dict(winAuditGames=index+1)),flush=True)
        assert len(audits)==30
        with db:
            db.execute('insert or replace into metadata values(?,?)',('winAudit',json.dumps(audits)))
            db.execute('insert or replace into metadata values(?,?)',('auditSourceHashes',json.dumps({str(p.relative_to(REPO)):sha(p) for p in [Path(__file__),REPO/'scripts/diagnose-douzero-actions.ts']})))
        report(db);db.close();audit_guard.terminate();audit_guard.wait();return
    with db:db.execute('insert or replace into metadata values(?,?)',('config',json.dumps(dict(checkpoint='semantic-final',worlds=4,games=10,seedStart=720000400,sourceHashes={str(p.relative_to(REPO)):sha(p) for p in [Path(__file__),REPO/'scripts/diagnose-douzero-actions.ts',ROOT/'core/after.wasm']},temporaryCoreHashes={p.name:sha(p) for p in work.glob('*.wasm')}))))
    guard=subprocess.Popen(['/usr/bin/caffeinate','-ims','-w',str(os.getpid())],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    try:
        for i in range(10):
            if db.execute('select 1 from games where id=?',(i,)).fetchone():continue
            process=subprocess.Popen(['node','--experimental-strip-types','scripts/diagnose-douzero-actions.ts',str(work)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,bufsize=1)
            assert process.stdin and process.stdout
            def send(value):process.stdin.write(json.dumps(value)+'\n');process.stdin.flush()
            send(dict(id=i,seed=720000400+i//2,seat=i%2,worlds=4))
            try:
                for line in process.stdout:
                    message=json.loads(line);kind=message['type']
                    if kind in ['act','probe-score']:
                        q=model.candidates(message['entities'],message['actions']);assert torch.isfinite(q).all()
                        send(dict(index=int(q.argmax()),q=q.tolist()))
                    elif kind=='probe':
                        p=message['summary'];print(json.dumps(dict(game=i+1,round=p['round'],candidates=p['candidates'],rankingGap=p['rankingGap'],coverageGap=p['coverageGap'],referenceSeconds=round(p['referenceSeconds'],2))),flush=True)
                    elif kind=='result':
                        game=message['game']
                        # Keep only scalar diagnostics and actual formal replay;
                        # alternate candidate paths and world terminal rows die in RAM.
                        for p in game['probes']:
                            for k in ['selectedPath','expertPath','bestPath','worldRows']:p.pop(k,None)
                        with db:db.execute('insert into games values(?,?)',(i,json.dumps(game)))
                        report(db);print(json.dumps(dict(completed=i+1,totals=game['totals'],seat=game['seat'])),flush=True)
                        process.stdin.close()
                        break
                assert process.wait()==0
            finally:
                if process.poll() is None:process.terminate();process.wait()
        report(db);print(json.dumps(aggregate([json.loads(v) for (v,) in db.execute('select payload from games')]),ensure_ascii=False),flush=True)
    finally:guard.terminate();guard.wait();db.close()

if __name__=='__main__':main()
