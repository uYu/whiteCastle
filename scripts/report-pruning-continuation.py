"""Publish frozen-pool pruning and rollout diagnostics with all score evidence."""
import csv
import hashlib
import html
import json
import shutil
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'outputs/pruning-continuation-20261117'
OLD=ROOT/'outputs/main-action-match-20261116'
a=json.loads((OUT/'analysis.json').read_text());bank=json.loads((OUT/'bank.json').read_text());summary=a['summary']
labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁']
names={'0':'原续弈','1':'双方更充分搜索','2':'仅本方更充分搜索','3':'仅对方更充分搜索'}
e=lambda x:html.escape(str(x));f=lambda x:f'{x:.2f}'
rows=lambda xx:''.join('<tr>'+''.join('<td>'+e(v)+'</td>' for v in row)+'</tr>' for row in xx)
reference=lambda c:next(s for s in c['sources'] if s['version']=='after')
title=lambda c:f"第{reference(c)['game']}局·首轮第{c['turn']//2+1}动"
with (OUT/'rollout-score-components.csv').open('w',encoding='utf-8-sig',newline='') as file:
    w=csv.writer(file);w.writerow(['局面','策略','固定候选','计分方',*labels,'平均总分'])
    for c in a['cases']:
        for policy,d in c['policies'].items():
            for key,anchor,actor in [('mainOwnScores','人物','本方'),('otherOwnScores','对照','本方'),('mainOpponentScores','人物','对方'),('otherOpponentScores','对照','对方')]:
                w.writerow([c['id'],names[policy],anchor,actor,*d[key],sum(d[key])])
page='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>五局面：人物淘汰与续弈诊断</title><style>body{font:15px/1.7 system-ui;max-width:1500px;margin:30px auto;padding:0 20px;color:#243342;background:#f6f8fa}h1{font-size:27px}h2{font-size:21px;margin-top:30px}table{border-collapse:collapse;width:100%;background:white;font-size:13px;margin:14px 0}th,td{padding:7px;border:1px solid #d0d8df;text-align:right}th{background:#e4edf3}td:first-child{text-align:left}section{overflow:auto}a{color:#14599c}.note{background:#fff0cf;padding:14px}pre{white-space:pre-wrap;overflow-wrap:anywhere}summary{cursor:pointer}</style><h1>五个旧局面：人物候选被淘汰的原因</h1>'''
page+=f"<p>{'已完成' if summary['complete'] else '进行中'}。新增正式对局 0 局、训练 0 次；正式源码、Wasm、半分偏好和剪枝规则均未改。只复用此前记录的五个根局面及固定候选池，共 154 条候选，其中公开人物链 28 条。</p>"
page+='''<p class="note">本实验区分“原续弈模型下样本不足导致淘汰”和“改变续弈后排序变化”。它不能证明最优棋力，也不能证明人物路线真实较差。所有对照仍共用原手工估值，可能共享偏差；固定候选池也不包含更早在生成阶段丢掉的路线。</p>
<h2>方法与复现</h2><ol><li>精确复现原候选在淘汰或停止时的评分前缀，再用原统计条件重放淘汰顺序。</li><li>取消评估阶段淘汰，154 条候选每条都评估 256 个相同隐藏样本，考察人物路线是否追上。</li><li>前 128 样本只用于选固定人物/非人物参照链；后 128 样本独立评估四种续弈。原续弈每个链内搜索宽度 16、局部 2,200 节点；强化对照为宽度 48、局部 8,800 节点。分别增强双方、只增强本方、只增强对方。根行动的路径执行及揭牌后 18,000 节点补全保持一致。</li><li>补查同池全部 28 条人物候选在增强双方续弈时的表现，和预先固定的非人物参照链比较。择优后的区间不作经选择校正的置信结论。</li><li>固定抽取后半段的 8 个世界、两条参照链、两种双方续弈策略，共 160 条完整轨迹，检查第一次走法分歧及逐项计分。</li></ol>
<p>这是固定样本、固定工作量的离线终局模拟，计算量高于原 5 秒搜索，不是等时棋力对照。末端全部到 C++ 真实终局计分，没有使用人工价值函数补终局分；手工估值仍决定模拟中的行动选择。</p>'''
page+=f"<p>已核对评分前缀 {summary['historicalPrefixExact']}/{summary['historicalPrefixChecks']} 条，人物候选 {summary['historicalMainPrefixExact']}/{summary['historicalMainPrefixChecks']} 条；精确复现 {summary['exactPruningReplays']}/5 个局面的淘汰顺序。</p>"
page+='<p><a href="protocol.json">实验协议</a> · <a href="analysis.json">全部统计</a> · <a href="prefix-checks.json">评分前缀核验</a> · <a href="anchors.json">前半段选出的固定候选</a> · <a href="rollout-score-components.csv">模拟逐项均分 CSV</a></p>'
page+='<h2>取消淘汰：人物是否追回来</h2><section><table><tr><th>原新版局面</th><th>候选/人物数</th><th>原主行动淘汰批次</th><th>64样本最佳人物落后</th><th>128样本最佳人物落后</th><th>256样本最佳人物落后</th></tr>'
for c,b in zip(a['cases'],bank):
    curves={p['worlds']:p for p in c['curves']};elim=[p['eliminatedWorld'] for p in b['plans'] if p['publicMain']]
    page+=rows([[title(c),f"{len(b['plans'])}/{c['originalMainCount']}",f'{min(elim)}–{max(elim)}',*[f(curves[n]['mainDeficit']) if n in curves else '待完成' for n in [64,128,256]]]])
page+='</table></section><p>上表每个样本数均重新选该固定池内均分最高的人物链与非人物链，正数表示人物落后；这种择优不能直接当作独立验证集结论。下表固定候选后使用独立的后 128 样本。</p>'
page+='<h2>固定参照链的续弈敏感性</h2><section><table><tr><th>原新版局面</th><th>原续弈：人物−对照</th><th>双方增加工作量</th><th>仅本方增加</th><th>仅对方增加</th><th>全部人物增强后最佳：人物−对照</th></tr>'
for c in a['cases']:
    fields=[]
    for policy in ['0','1','2','3']:
        d=c['policies'].get(policy);fields.append(f(d['mainMinusOther']['mean']) if d else '待完成')
    extra=c.get('allMainDeeper');fields.append(f(extra['best']['mainMinusFrozenOther']['mean']) if extra else '待完成')
    page+=rows([[title(c),*fields]])
page+='</table></section><p>负数表示人物链仍较差。最后一列覆盖同池全部人物链，但非人物对照仍是预先固定的一条；这是更有利于发现人物反超的比较，没有重新择优非人物链。</p>'
for c in a['cases']:
    page+=f'<details><summary>{e(title(c))} · 根 {c["id"]}：完整统计和七项计分</summary>'
    page+='<table><tr><th>策略</th><th>人物−对照均值</th><th>95% Monte Carlo区间</th><th>相对原续弈的变化</th></tr>'
    for policy,d in c['policies'].items():page+=rows([[names[policy],f(d['mainMinusOther']['mean']),f"[{f(d['mainMinusOther']['mc95'][0])}, {f(d['mainMinusOther']['mc95'][1])}]",f(d['changeVersusP0']['mean'])]])
    page+='</table><p>区间只表示相同世界下的配对采样波动，不覆盖模型共同偏差或最优价值的不确定性。</p><section><table><tr><th>策略</th><th>路线</th><th>计分方</th>'+''.join('<th>'+x+'</th>' for x in labels)+'<th>合计</th></tr>'
    for policy,d in c['policies'].items():
        for key,anchor,actor in [('mainOwnScores','人物','本方'),('otherOwnScores','对照','本方'),('mainOpponentScores','人物','对方'),('otherOpponentScores','对照','对方')]:page+=rows([[names[policy],anchor,actor,*[f(x) for x in d[key]],f(sum(d[key]))]])
    page+='</table></section><p>末端评价使用真实分差；若总分相同，评价另加先手判定的 ±0.25。七项得分表本身不含该判定项。</p>'
    page+='<details><summary>160 条固定轨迹中的本局抽查与首次分歧</summary><pre>'+e(json.dumps({'traceSummary':c['traceSummary'],'firstDivergences':c.get('firstDivergences',[])},ensure_ascii=False,indent=2))+'</pre></details></details>'
page+='''<h2>可支持与不能支持的判断</h2><p>关闭淘汰、延长到 256 样本后仍落后，说明在当前候选与原续弈模型下，早期淘汰没有制造人物劣势；不能仅凭“第 6 批就淘汰”认定误杀。增强链内搜索、分别改变两方计算量后如仍未反超，也不支持“只要把续弈算充分一点，就会认识到人物优势”。但这不是对共用手工估值、候选质量或真正长程策略无偏的证明。</p><p>下一步应针对候选质量或独立策略/价值参照排查，不能从这些数据直接推出应给人物加分、放宽剪枝或增加阈值。本次不修改正式行为。</p>
<h2>原十局全部双方得分与可重放存档</h2><p>以下仍为原十局实际终局分数，不是本次独立续弈的对局评测。所有离线模拟的七项计分保存在 chunks，固定抽查轨迹保存在 traces。</p><section><table><tr><th>局</th><th>种子</th><th>版本</th>'''
page+=''.join('<th>'+x+'</th>' for x in labels)+'<th>总分</th><th>存档</th></tr>'
(OUT/'replays').mkdir(exist_ok=True);shutil.copyfile(OLD/'game-scores.csv',OUT/'game-scores.csv')
old=json.loads((OLD/'opening-analysis.json').read_text())
for g in old['games']:
    shutil.copyfile(OLD/g['replay'],OUT/g['replay'])
    for p in g['players']:
        assert sum(p['score'])==p['total']
        page+='<tr>'+''.join('<td>'+e(x)+'</td>' for x in [g['number'],g['seed'],'新版' if p['version']=='after' else '基线',*p['score'],p['total']])+f'<td><a href="{g["replay"]}">完整回放</a></td></tr>'
page+='</table></section><p><a href="game-scores.csv">原十局得分 CSV</a></p></html>'
(OUT/'index.html').write_text(page)
if summary['complete']:
    hashes={str(p.relative_to(OUT)):hashlib.sha256(p.read_bytes()).hexdigest() for p in OUT.rglob('*') if p.is_file() and p.name not in {'manifest.json','report.log'}}
    (OUT/'manifest.json').write_text(json.dumps(hashes,indent=2))
print(json.dumps({'complete':summary['complete'],'report':str(OUT/'index.html')},ensure_ascii=False))
