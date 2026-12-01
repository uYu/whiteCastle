import csv, hashlib, html, json, math, pathlib, statistics
ROOT=pathlib.Path(__file__).resolve().parent
OUT=ROOT/'strongest-legacy'
workers=[json.loads((OUT/f'results-worker-{w}.json').read_text()) for w in [0,1]]
assert all(x['status']=='complete' for x in workers)
games=sorted([g for w in workers for g in w['results']],key=lambda g:(g['seed'],g['policySeat']))
assert len(games)==10 and {(g['seed'],g['policySeat']) for g in games}=={(s,p) for s in range(6200000,6200005) for p in [0,1]}
labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁']
for g in games:
    assert [sum(x.values()) for x in g['breakdown']]==g['scores']
    assert hashlib.sha256((OUT/g['replay']).read_bytes()).hexdigest()==g['replaySha256']
pairs=[statistics.mean(g['margin'] for g in games if g['seed']==s) for s in range(6200000,6200005)]
margin=statistics.mean(pairs);half=2.776445105*statistics.stdev(pairs)/math.sqrt(5)
violations=[{'seed':g['seed'],'policySeat':g['policySeat'],'macro':m} for g in games for m in g['budgetViolations']]
r={**workers[0]['protocol'],'status':'complete','opponentAlgorithm':'Frozen 1041 replanning search: generic legal action chains with Monte Carlo terminal comparisons',
   'baselineSelection':'Previously strong legacy reference selected from historical comparisons; not the untrained policy and not abandoned UCT',
   'policyWins':sum(g['margin']>0 for g in games),'draws':sum(g['margin']==0 for g in games),'policyLosses':sum(g['margin']<0 for g in games),
   'policyMean':statistics.mean(g['policyScore'] for g in games),'opponentMean':statistics.mean(g['opponentScore'] for g in games),'meanMargin':margin,
   'pairedMeanMargins':pairs,'approximatePaired95Interval':[margin-half,margin+half],
   'policyMeanDiceCoreMs':statistics.mean(g['policyDiceCoreMeanMs'] for g in games),
   'opponentMeanDiceCoreMs':statistics.mean(g['searchDiceCoreMeanMs'] for g in games),
   'maximumDiceCoreMs':max(g['maximumDiceCoreMs'] for g in games),'maximumDiceWallMs':max(g['maximumDiceWallMs'] for g in games),
   'budgetViolations':violations,'cppReplayTransitions':sum(g['transitions'] for g in games),'allSevenScoreComponentsChecked':True,
   'allRuleTransitionsAgreeAcrossCores':True,'results':games,
   'limits':'Only five independent openings with swapped seats, fixed policy temperature T=1. Descriptive small-sample comparison, not a population win-rate estimate.'}
(OUT/'results.json').write_text(json.dumps(r,ensure_ascii=False,indent=2)+'\n')
with (OUT/'all-game-scores.csv').open('w',newline='',encoding='utf-8-sig') as f:
    w=csv.writer(f);w.writerow(['种子','夜训席位','版本',*labels,'总分'])
    for g in games:
        for seat in [g['policySeat'],1-g['policySeat']]:
            w.writerow([g['seed'],g['policySeat'],'夜训终版' if seat==g['policySeat'] else '旧AI1041',*[g['breakdown'][seat][k] for k in labels],g['scores'][seat]])
win,loss=r['policyWins'],r['policyLosses']
if margin<0:
    conclusion='这轮夜训终版未能跨过旧强基准。'
    next_step='先把这组结果作为独立基准，检查十局中的开局选择与低效完整行动链。下一项可单独测贪心推理 T=0，固定相同版本与评测规则；随后再决定是否调整训练对手分布或策略头。各项分开做，不按当前十局结果调参后混报。'
else:
    conclusion='这十局显示夜训终版有竞争力，仍需扩大独立开局验证。'
    next_step='增加未见开局并继续交换席位，再核验对不同旧搜索版本的泛化；保持当前模型和推理温度冻结。'
header='<tr><th>版本</th>'+''.join(f'<th>{k}</th>' for k in labels)+'<th>总分</th></tr>'
detail=''
for i,g in enumerate(games,1):
    detail+=f'<section><h3>第 {i} 局 · 种子 {g["seed"]} · 夜训席位 {g["policySeat"]} · 分差 {g["margin"]:+d}</h3><table>{header}'
    for seat in [g['policySeat'],1-g['policySeat']]:
        detail+='<tr><td>'+('夜训终版' if seat==g['policySeat'] else '旧AI 1041')+'</td>'+''.join(f'<td>{g["breakdown"][seat][k]}</td>' for k in labels)+f'<td>{g["scores"][seat]}</td></tr>'
    detail+=f'</table><p><a href="{g["replay"]}">完整重放</a> · <a href="{g["replay"].replace(".replay.json",".data.json.gz")}">全部策略与搜索诊断</a> · <a href="{g["replay"].replace(".replay.json",".json")}">本局计分与耗时</a></p></section>'
comp='<table><tr><th>项目均分</th><th>夜训终版</th><th>旧AI 1041</th><th>分差</th></tr>'
for k in labels:
    x=statistics.mean(g['breakdown'][g['policySeat']][k] for g in games);y=statistics.mean(g['breakdown'][1-g['policySeat']][k] for g in games)
    comp+=f'<tr><td>{k}</td><td>{x:.1f}</td><td>{y:.1f}</td><td>{x-y:+.1f}</td></tr>'
comp+='</table>'
bars='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 320" role="img" aria-label="十局分差"><rect width="1000" height="320" fill="white"/><text x="28" y="28" font-size="19">夜训终版 − 旧AI1041：逐局总分差</text><path d="M60 160H980" stroke="#9aa"/>'
for i,g in enumerate(games):
    x=85+i*88;v=g['margin'];height=abs(v)*2;top=160-height if v>=0 else 160
    bars+=f'<rect x="{x}" y="{top}" width="45" height="{height}" rx="3" fill="{"#177e75" if v>=0 else "#bb6554"}"/><text x="{x+22}" y="{top-8 if v>=0 else top+height+18}" text-anchor="middle" font-size="15">{v:+d}</text><text x="{x+22}" y="302" text-anchor="middle" font-size="13">第{i+1}局</text>'
bars+='</svg>';(OUT/'margins.svg').write_text(bars)
text=f'''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>夜训终版对旧强基准 1041</title><style>body{{max-width:1100px;margin:36px auto;padding:20px;font:16px/1.75 system-ui;background:#f5f3ec;color:#273c39}}h1{{line-height:1.35}}section,.box{{background:white;padding:20px;margin:20px 0;border-radius:12px}}.lead{{font-size:23px;font-weight:650}}.note{{padding:14px;background:#fff0d1;border-left:4px solid #bd822d}}a{{color:#176d91}}table{{border-collapse:collapse;width:100%;font-size:14px}}td,th{{padding:7px;text-align:right;border-bottom:1px solid #e3e8e5}}td:first-child,th:first-child{{text-align:left}}svg{{width:100%}}code{{overflow-wrap:anywhere}}</style>
<h1>夜训终版，对战此前较强的旧 AI</h1><p class="lead">{conclusion}</p>
<div class="box"><p class="lead">夜训 {win} 胜 {r['draws']} 平 {loss} 负 · 均分 {r['policyMean']:.1f} : {r['opponentMean']:.1f} · 平均分差 {margin:+.1f}</p>{bars}</div>
<p>对手固定为重规划冻结版 <code>1041dad8f879</code>，不是夜训起点策略。此前它对默认 4c26 为 7 胜 3 负，对持续展开候选为 7 胜 3 负，是多个历史实验采用的强参照。历史样本有限，不宣称已经证明它在所有开局或所有版本里最强。</p>
<p>这份旧 AI 使用通用行动链搜索与蒙特卡洛终局模拟；项目真正的基本 UCT 试验此前未采纳，本轮不把该弱实验当作主要门槛。<a href="../target-selection.json">对照版本选择与历史证据</a></p>
<h2>预先固定的对照协议</h2><p>5 个新种子 6200000–6200004，每个开局交换模型席位，总计十局。夜训最终第 12694 代参数冻结，沿用 T=1、prefix-v1、flat-v1；每次完整骰子行动最多 5 秒，连锁选择共享剩余预算。双方实际耗时与工作量可以不同，策略版采用直接候选采样，未临时加入搜索或调温度。两条独立进程分别负责不同模型席位，结果完整合并，没有挑局。</p>
<p>完整骰子行动 C++ 工作耗时：夜训平均 {r['policyMeanDiceCoreMs']:.2f} 毫秒，旧 AI 平均 {r['opponentMeanDiceCoreMs']:.2f} 毫秒；全体最大 C++ 耗时 {r['maximumDiceCoreMs']:.2f} 毫秒，最大墙钟耗时 {r['maximumDiceWallMs']:.2f} 毫秒。预算检查异常 {len(violations)} 项（C++ 容差 50ms，墙钟容差 100ms，均按完整行动统计）。</p>
<p class="note">独立统计单位是 5 个开局，不是十局相互独立的胜负。五组换座平均分差：{', '.join(f'{v:+.1f}' for v in pairs)}；配对均值的近似 95% t 区间为 [{margin-half:.2f}, {margin+half:.2f}]。这仍是小样本初测。</p>
<h2>七项得分对照</h2>{comp}<h2>结果核验与下一步</h2><p>全部 {r['cppReplayTransitions']:,} 步都检查合法性，由两个冻结 C++ 核心逐步核对状态转移；存档再经 C++ 重放至真实终局，逐项计分与总分一致。全部十局的重放、七项得分和原始搜索诊断保留，不生成截图。</p><p>{next_step}</p>
<p><a href="results.json">完整结果 JSON</a> · <a href="all-game-scores.csv">十局双方七项得分 CSV</a> · <a href="protocol.json">原始协议</a> · <a href="../../policy-overnight-20261105/followup/index.html">训练过程报告</a></p><h2>全部十局逐项计分与重放</h2>{detail}</html>'''
(OUT/'index.html').write_text(text)
print(json.dumps({k:v for k,v in r.items() if k not in ['results']},ensure_ascii=False,indent=2))
