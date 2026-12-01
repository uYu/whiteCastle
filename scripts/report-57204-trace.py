"""Recover clock checkpoints, score paired holdout worlds, and audit all eliminations."""
import csv
import json
import math
from html import escape
from pathlib import Path
from statistics import mean, stdev, NormalDist
from itertools import combinations
from collections import Counter

out=Path('outputs/search-57204-20261119')
def read(p):return json.loads((out/p).read_text())
def writecsv(p,cols,rows):
    with (out/p).open('w',encoding='utf-8-sig',newline='') as f:
        w=csv.writer(f);w.writerow(cols);w.writerows(rows)
def table(cols,rows):
    def line(xs,t):return '<tr>'+''.join(f'<{t}>{escape(str(x))}</{t}>' for x in xs)+'</tr>'
    return '<div class="scroll"><table>'+line(cols,'th')+''.join(line(r,'td') for r in rows)+'</table></div>'
def val(s):
    net=sum(s[:7])-sum(s[7:14])
    return net if net else .25 if s[14] else -.25
def stats(x,z=1.96):
    avg=mean(x);se=stdev(x)/math.sqrt(len(x))
    return dict(n=len(x),mean=avg,low=avg-se*z,high=avg+se*z)
def fmt(x):return f'{x:.2f}'
def interval(s):return f'{s["mean"]:+.2f} [{s["low"]:+.2f}, {s["high"]:+.2f}]'
d=read('search.json');pool=d['pool'];steps=d['stamps'];cuts=d['snapshots']
assert all(w['active'][0]==w['best'] for w in steps)
assert len(set(c['id'] for c in pool))==len(pool)
elims=[];when={};prior=set(range(len(pool)))
for w in steps:
    kept=set(w['active']);assert kept<=prior
    for i in sorted(prior-kept):
        j=w['best'];n=w['world'];x=pool[i]['outcomes'];assert len(x)==n
        diffs=[a-b for a,b in zip(pool[j]['outcomes'][:n],x)]
        gap=mean(diffs);bound=2.5*stdev(diffs)/math.sqrt(n)+1
        assert gap>bound and n>=6
        elims.append([n,fmt(w['ms']),i,pool[i]['label'],j,fmt(mean(x)),fmt(mean(pool[j]['outcomes'][:n])),fmt(gap),fmt(bound)])
        when[i]=n
    prior=kept
writecsv('eliminations.csv',['情景批','毫秒','被淘汰编号','首动作','当批领先编号','被淘汰均值','领先均值','配对差','淘汰阈值'],elims)
ranks=[];summ=[]
names={'budget10':'10 秒整动预算（9.4 秒取骰）','wall10':'墙钟 10 秒','budget15':'15 秒整动预算（14.4 秒取骰）','wall15':'墙钟 15 秒（已返回）','archive34':'原 10 秒局的 34 批','archive119':'原 15 秒局的 119 批'}
for key,w in cuts.items():
    n=w['world'];chosen=w['best']
    summ.append([names[key],n,len(w['active']),f'#{chosen} '+pool[chosen]['label'],fmt(mean(pool[chosen]['outcomes'][:n]))])
    for c in pool:
        i=c['id'];sample=c['outcomes'][:n];rank=w['active'].index(i)+1 if i in w['active'] else ''
        ranks.append([names[key],n,i,c['label'],rank,len(sample),fmt(mean(sample)),when[i] if i not in w['active'] else ''])
writecsv('rankings.csv',['截点','已完成情景批','候选','首动作','在场排名','累计采样数','最近均值','淘汰批'],ranks)
checks=read('checks.json');protocol=read('protocol.json')
with (out/'heldout.jsonl').open() as f: held=[json.loads(l) for l in f]
N=protocol['allWorlds'];focus=checks['focus']
assert len(held)==protocol['selectedWorlds'] and len(set(x['salt'] for x in held))==len(held)
assert not ({x['salt'] for x in held}&{(i*0x85ebca6b)&0xffffffff for i in range(1,len(steps)+2)})
series={c['id']:[row['samples'][str(c['id'])] for row in held if str(c['id']) in row['samples']] for c in pool}
assert checks['counts']==[len(series[i]) for i in range(len(pool))]
scores={i:[val(x) for x in seq] for i,seq in series.items()}
ordered=sorted(series,key=lambda i:mean(scores[i][:N]),reverse=True)
hr=[]
for rank,i in enumerate(ordered,1):
    hr.append([rank,i,pool[i]['label'],N,fmt(mean(scores[i][:N])),when.get(i,''),len(series[i]),fmt(mean(scores[i]))])
writecsv('heldout-ranking.csv',['统一复评排名','编号','首动作','共同情景数','共同情景均值','原搜索淘汰批','复评总数','全部复评均值'],hr)
old,new=[c['id'] for c in d['original']];zw=NormalDist().inv_cdf(1-.05/(2*(len(pool)-1)))
contrasts=[]
for i,j in combinations(sorted(focus),2):
    contrasts.append(dict(a=i,b=j,**stats([u-v for u,v in zip(scores[i],scores[j],strict=True)])))
early=[]
for i in when:
    st=stats([a-b for a,b in zip(scores[i][:N],scores[new][:N])],zw)
    early.append(dict(id=i,round=when[i],**st))
early.sort(key=lambda s:s['mean'],reverse=True)
reply=read('replies.json')
repl={r['id']:r for r in reply};rstats=[];replyfreq=[]
for k,title in enumerate(['只固定己方分歧行动','再固定原局对手下一整动','再固定原局己方下一整动']):
    rows={i:[stages[k] for stages in repl[i]['worlds']] for i in (old,new)}
    common=[j for j in range(N) if rows[old][j] is not None and rows[new][j] is not None]
    if not common:continue
    if k==0:
        assert len(common)==N
        for i in (old,new):assert [q['scores'] for q in rows[i]]==series[i][:N]
    a=[val(rows[old][j]['scores']) for j in common];b=[val(rows[new][j]['scores']) for j in common]
    rstats.append(dict(stage=title,old=mean(a),new=mean(b),**stats([y-x for x,y in zip(a,b)])))
    for i in (old,new):
        counts=Counter(json.dumps(rows[i][j]['move'],sort_keys=True) for j in common)
        replyfreq.append(dict(stage=k,id=i,counts=dict(counts)))
diffs={str(i):stats(scores[i]) for i in focus}
output=dict(summary=summ,original=d['original'],focusMeans=diffs,contrasts=contrasts,top=ordered[:6],bestDropped=early[0],surviving=sorted(prior),reply=rstats,replyFrequency=replyfreq)
(out/'results.json').write_text(json.dumps(output,ensure_ascii=False,indent=2))
parts=['<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>57204 首次分歧</title><style>body{max-width:1150px;margin:30px auto;padding:0 16px;font:16px/1.65 system-ui;color:#203337}.scroll{overflow:auto}table{border-collapse:collapse}th,td{padding:5px 8px;border-bottom:1px solid #ddd;text-align:left;white-space:nowrap}a{color:#106959}</style>',
       '<h1>57204 · 同一搜索的首次分歧</h1><p>两局前 23 个操作相同。取骰搜索共生成同一批 42 条行动路线。每个预算留 0.6 秒给本次行动的后续选择。排名只在仍有资格的路线间比较，已淘汰路线保留最后一次的采样数和估值。均值按当前行动方模拟终局净分计，平分时按先手计 ±0.25。</p>',
       table(['观察点','完整情景批','仍在场','第一名','估值'],summ),
       '<p><a href="rankings.csv">所有截点的完整排名和采样数</a> · <a href="eliminations.csv">逐条淘汰、差值和阈值</a> · <a href="search.json">全部路线、逐样本净分和批次时间戳</a></p>',
       '<h2>共同独立情景复评</h2><p>全部候选各跑 512 个共同新情景。原局及重跑各截点选中的路线在共同新情景上补足至 2048 个，以相同的冻结续弈计算终局净分。区间采用逐情景配对差的均值及近似 95% 区间。</p>',
       table(['路线 A','路线 B','情景数','A 减 B 及区间'],[[x['a'],x['b'],x['n'],interval(x)] for x in contrasts]),
       table(['共同复评排名','编号','首动作','情景数','平均净分','原搜索淘汰批'],[x[:6] for x in hr]),
       '<p><a href="heldout-ranking.csv">全候选复评排名</a> · <a href="heldout.jsonl">逐情景双方七项模拟终分</a></p>',
       '<h2>代入存档中的后续选择</h2><p>在同一批 512 个独立情景中，依次固定原局已记录的完整行动。仅保留每步公开状态匹配且动作合法的成对样本。其余选择继续使用原续弈。这里比较两个分支各自在存档中实际走出的后续，不能单独解释职业或格子的长期价值。</p>',
       table(['固定范围','有效配对','御菊井','墨黑 2 梅之间','梅之间减御菊井及区间'],[[r['stage'],r['n'],fmt(r['old']),fmt(r['new']),interval(r)] for r in rstats]),
       '<p><a href="replies.json">后续反事实与七项得分</a> · <a href="results.json">汇总数值</a> · <a href="../plain-15v10-20261119/monitor.html">原对战计分及回放</a></p></html>']
best_drop=early[0]
stage0,stage1=rstats[:2]
assert old in prior and new in prior
parts.insert(1,f'<p><strong>两条原局路线从生成到结束都在候选池内。</strong> 单独检查原局工作量时，第 34 批和第 119 批各自重现了存档选中的整条路线。冻结搜索首次取骰分别只可用 9.4 与 14.4 秒。墙钟时间受机器负载影响，回查历史样本时按完整批次数对齐。</p>')
parts.insert(-1,f'<p>两条路线后，快速续弈在 {N} 个新情景中都预测对手走珊瑚领地行。御菊井原局的对手实际用墨黑 5 走墨黑领地行，梅之间原局的对手实际用珊瑚 5 去城外派家臣。固定完整应对后，梅之间相对御菊井的平均净分差从 {stage0["mean"]:+.2f} 变为 {stage1["mean"]:+.2f}。被淘汰路线中复评最高的是 #{best_drop["id"]}，在第 {best_drop["round"]} 批出局。它在相同 {N} 个情景下比原 15 秒路线低 {-best_drop["mean"]:.2f} 分。</p>')
(out/'report.html').write_text(''.join(parts))
print(json.dumps(output,ensure_ascii=False)[:3500])
