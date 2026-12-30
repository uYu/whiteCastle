"""Summarize the paired 5s probes and independent, paired C++ continuations."""
import collections
import csv
import html
import json
import math
from pathlib import Path
import statistics as stats
import sys

out = Path(sys.argv[1]) / 'validation'
pooled = Path('outputs/pooled-stock-chain-vs-5647a6f-5s-100-v1')
names = ['提前推进', '动态复评']
items = ['家族分', '钱币与印章', '剩余资源', '岁时影响力', '家臣', '武士', '园丁']
read = lambda path: json.loads(path.read_text())
versions = ['old', 'new']
positions = read(out/'positions.json')
previous = {(x['id'], x['ply']): x for x in read(pooled/'plan-audit/alternative.json')}
games = {}
for p in positions:
    n, ply = p['id'], p['ply']
    if n not in games:
        g = read(pooled/f'games/game-{n}.json')
        games[n] = (g,read(pooled/g['replayPath'])['actions'])
    g, actions = games[n]
    move = [m for m in g['moves'] if m['seat']==g['candidateSeat']][ply-1]
    p['resourcePlan'] = actions[move['firstStep']:move['endStep']]
    p['proof'] = '未比较'
    ref = previous.get((n,ply))
    if ref and ref['delta'] is not None:
        a,b = ref['delta'],ref['deltaAlt']
        p['proof'] = '拿资源占优' if max(a,b)<0 else '直接推进占优' if min(a,b)>0 else '无一致方向'
    for v in versions:
        for r in range(2 if p['weak'] or p['stock'] else 1):
            f = f'{n}-{ply}-{v}-{r}.json'
            x = read(out/f)
            x['actions'] = [c['action'] for c in x['calls']]
            x['t'] = x['calls'][0]['diagnostics']['triple']
            x['file'] = f
            x['type'] = '纯拿资源' if x['kind']['pure'] else '派人或晋升' if x['kind']['main'] else '其他'
            p[v+('2' if r else '')] = x
            assert x['startSha256']==p['old']['startSha256']
    p['change'] = p['new']['actions']!=p['old']['actions']
    p['diff'] = {8:[],16:[]}

mapping = {(p['id'],p['ply']): p for p in positions}
assert len(mapping)==207
def table(file,header):
    f = (out/file).open('w',encoding='utf-8-sig',newline='')
    w = csv.writer(f)
    w.writerow(header)
    return f,w

def pairscore(x,seat):
    return sum(x['scores'][seat])-sum(x['scores'][1-seat])
ledger, write = table('terminal.csv',['源局','己方第几动','情景编号','宽度','版本','身份','座位',*items,'总分','回放行号'])
with (out/'holdout.jsonl').open() as file:
    for index,line in enumerate(file,1):
        x = json.loads(line)
        p = mapping[x['id'],x['ply']]
        assert p['change'] and x['seat']==p['old']['seat']
        delta = pairscore(x['new'],x['seat'])-pairscore(x['old'],x['seat'])
        p['diff'][x['width']].append(delta)
        for v,name in zip(versions,names):
            for i,score in enumerate(x[v]['scores']):
                assert len(score)==7
                write.writerow([x['id'],x['ply'],x['salt'],x['width'],name,'己方' if i==x['seat'] else '对手',i,*score,sum(score),index])
ledger.close()
for p in positions:
    for k,q in p['diff'].items():
        assert len(q)==24*int(p['change'])
        p['diff'][k] = stats.mean(q) if q else 0
    p['avg'] = stats.mean(p['diff'].values())

def summary(rows):
    def info(v):
        x = [p[v] for p in rows]
        t = [q['t'] for q in x]
        repeats = [p for p in rows if v+'2' in p]
        return dict(short=sum(r['validationBatches']<3 for r in t),
           median=stats.median(r['validationBatches'] for r in t),two=sum(r['validatedRoots']==2 for r in t),
           probe=sum(r['stockProbe'] for r in t),dual=sum(r['replyPairs']>0 for r in t),
           pure=sum(q['kind']['pure'] for q in x),main=sum(q['kind']['main'] for q in x),
           repeat=len(repeats),stable=sum(p[v]['actions']==p[v+'2']['actions'] for p in repeats),
           sameStock=sum(p[v]['actions']==p['resourcePlan'] for p in rows if p['proof']=='拿资源占优'),
           maxMs=round(max(q['ms'] for q in x),1))
    return dict(n=len(rows),old=info('old'),new=info('new'),changed=sum(p['change'] for p in rows),
        up=sum(p['avg']>0 for p in rows),down=sum(p['avg']<0 for p in rows),
        d16=round(stats.mean(p['diff'][16] for p in rows),3),d8=round(stats.mean(p['diff'][8] for p in rows),3),
        margin=round(stats.mean(p['avg'] for p in rows),3))

groups = {'全部局面':positions,'原来不足 3 批':[p for p in positions if p['weak']],
          '完整走法有变化':[p for p in positions if p['change']],
          '拿资源占优':[p for p in positions if p['proof']=='拿资源占优'],
          '直接推进占优':[p for p in positions if p['proof']=='直接推进占优'],
          '新增纯拿':[p for p in positions if p['new']['kind']['pure'] and not p['old']['kind']['pure']],
          '取消纯拿':[p for p in positions if p['old']['kind']['pure'] and not p['new']['kind']['pure']]}
for r in [1,2,3]:
    groups[f'第 {r} 大轮'] = [p for p in positions if p['round']==r]
report = {k:summary(rows) for k, rows in groups.items() if rows}
# Cluster the uncertainty calculation by starting seed (seats and plies correlated).
mean = stats.mean(p['avg'] for p in positions)
by_seed=collections.defaultdict(float)
for p in positions:
    by_seed[p['new']['seed']]+=p['avg']-mean
n=len(by_seed)
err = math.sqrt(n/(n-1)*sum(d*d for d in by_seed.values()))/len(positions)
interval=[round(mean+sign*2.01*err,3) for sign in (-1,1)]
(out/'results.json').write_text(json.dumps(dict(groups=report,interval=interval),ensure_ascii=False,indent=2))
for k,v in report.items():
    print(k, v['n'],*[str(v['old'][i])+'→'+str(v['new'][i]) for i in ('short','median','pure','stable','sameStock')],v['changed'],v['margin'],v['d16'],v['d8'])
print('interval',interval)

def tr(row,tag='td'):
    return '<tr>'+''.join(f'<{tag}>{c}</{tag}>' for c in row)+'</tr>'
def grid(head,values):
    return '<div><table><thead>'+tr(head,'th')+'</thead><tbody>'+''.join(tr(v) for v in values)+'</tbody></table></div>'
def signed(n):
    return f'{n:+.2f}'
def pair(x,key):
    return f"{x['old'][key]} → {x['new'][key]}"
full = report['全部局面']
repeat = full['old']['repeat']
htmlout = [f'''<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>动态复评 · 同局面对照</title>
<style>
body{{background:#f4f6f1;color:#1b3530;margin:22px auto;padding:0 20px 60px;max-width:1650px;font:15px/1.55 system-ui}}
h1{{font-size:28px;margin-bottom:4px}}h2{{font-size:20px}}p{{max-width:98em}}a{{color:#126854}}
div{{max-width:100%;overflow:auto}}table{{margin:6px 0 16px;border-collapse:collapse;width:100%;background:white;text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}}
th,td{{padding:6px 9px;border-bottom:1px solid #dbe3da}}th{{background:#164a41;color:white}}
td:first-child,th:first-child{{text-align:left}}tr:nth-child(4n+3),tr:nth-child(4n){{background:#f8faf8}}tr:hover{{background:#e3f3ee}}
details{{background:#fff;margin:8px 0;padding:10px;border-radius:7px}}summary{{cursor:pointer;font-weight:650}}
span{{display:block;white-space:normal;min-width:260px;text-align:left;max-width:560px}}
nav{{padding:12px 0}}nav a{{margin-right:20px}}
</style><h1>动态复评 · 207 个相同起点</h1>
<p>各行动从同一存档步出发，双方均重新搜索 5 秒，领取与支付共享剩余时间。以下箭头从提前推进版指向动态复评版。验证重放完整行动链，独立复评满 3 批才可改选。</p>
<nav><a href="results.json">汇总数据</a><a href="probes.csv">逐动七项得分</a><a href="terminal.csv">续演终局七项得分</a><a href="holdout.jsonl">续演回放</a><a href="holdout.input">回放初始状态与历史动作</a></nav>''']
rows = []
for k,v in report.items():
    rows.append([k,v['n'],*[pair(v,i) for i in ['short','median','two','probe','dual','pure','main']],v['changed'],v['up'],v['down'],signed(v['margin'])])
htmlout.append(grid(['样本','局面','不足 3 批','批数中位数','仅 2 候选','纯拿检查','有第二应手','纯拿','派人或晋升','改走','净分增','净分降','净分变化'],rows))
good=report['拿资源占优']
htmlout.append(f'''<p>重复实测覆盖原先复评不足及原先纯拿资源的并集，共 {repeat} 个局面。两次运行的全部动作完全相同有 {pair(full,'stable')} 个。在合并版两种续演都支持拿资源的 {good['n']} 个起点，原样保留其资源链有 {pair(good,'sameStock')} 个。该组仅与当时筛出的直接推进方案比较。</p>
<h2>改变走法后，终局净分怎么变</h2>
<p>对 {full['changed']} 个改走局面，每个局面重新采样 24 个共同情景，各用宽度 16 和 8 的两种 C++ 快速策略走到终局。遇到首次翻牌或随机状态变化后，双方统一采用续演策略。每条分支都从头重放并检查双方七项终分。相同走法按差值 0 计。</p>
<p>以己方减对手的终局分差衡量，两个宽度的平均变化分别为 {signed(full['d16'])}、{signed(full['d8'])} 分。合计平均 {signed(mean)} 分，按开局种子聚类的近似 95% 区间为 [{signed(interval[0])}, {signed(interval[1])}]。样本偏向第一轮，快速续演只用于诊断，无法据此推断 5 秒实战胜率。</p>
<h2>逐局行动与分项</h2><p>按原对局编号每 10 局一组。表内是这次行动结束时按 C++ 规则计算的分数，双方各列七项。原对局存档提供起点，每条复测记录含完整操作与候选。续演回放可用 holdout.input 重新执行，输出行与终局表的回放行号对应。</p>''')
head = ['局','大轮','己方第几动','版本','复测','类型','批数','入围','双应手','用时 ms','身份',*items,'合计']
f,w = table('probes.csv',head+['开局','座位','起点步','路径','记录','原回放'])
for start in range(1,101,10):
    sub = [p for p in positions if start<=p['id']<start+10]
    htmlout.append(f'<details{" open" if start==1 else ""}><summary>第 {start}–{start+9} 局 · {len(sub)} 个局面</summary>')
    decisions,scores = [],[]
    for p in sub:
        n=p['id']
        replay=f"../../{Path(p['archive']).name}/replays/game-{n}.json"
        for r in range(2 if 'new2' in p else 1):
            for v,name in zip(versions,names):
                x=p[v+('2' if r else '')]
                t=x['t']
                path=' → '.join(x['labels'])
                info=[n,p['round'],p['ply'],name,r+1,x['type'],t['validationBatches'],t['validatedRoots'],t['replyPairs'],round(x['ms'],1)]
                decisions.append([*info,f'<span>{html.escape(path)}</span>',signed(p['avg']) if v=='new' and not r else '—',f'<a href="{x["file"]}">记录</a> · <a href="{replay}">原局</a>'])
                for i in [x['seat'],1-x['seat']]:
                    row=[*info,'己方' if i==x['seat'] else '对手',*x['scores'][i],sum(x['scores'][i])]
                    w.writerow(row+[x['seed'],i,x['firstStep'],path,x['file'],replay])
                    scores.append(row)
    htmlout.append(grid(head[:10]+['完整行动','续演净分变化','存档'],decisions))
    htmlout.append('<details><summary>逐动双方七项分数</summary>'+grid(head,scores)+'</details></details>')
f.close()
(out/'index.html').write_text(''.join(htmlout)+'</html>')
