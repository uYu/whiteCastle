"""Report paired re-search of archived roots; no new games or strength claims."""
import csv
import hashlib
import html
import json
import statistics
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = Path(sys.argv[1]).resolve() if len(sys.argv)>1 else ROOT/'outputs/opening-select-value-20261118'
records = sorted((json.loads(p.read_text()) for p in (OUT/'cases').glob('case-*.json')),key=lambda c:c['game'])
assert records
NAMES={'old':'旧 v2','new':'价值分配版'}
LABELS=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁']
esc=lambda x:html.escape(str(x))
mean=lambda x:statistics.mean(x) if x else None
rows=[];allocation=[];plans=[];sample_scores=[]
for c in records:
    actor=c['actor']
    for variant,d in c['variants'].items():
        t=d['diagnostics'];chosen=d['candidates'][t['chosen']]
        full=[e for e in d['candidates'] if e['visits']>0 and e['linkedVisits'][actor]==e['visits']]
        visits=[e['visits'] for e in full]
        allocation.append({'game':c['game'],'variant':variant,'fullyLinkedEdges':len(full),'visitRange':max(visits)-min(visits) if visits else None,'minVisits':min(visits) if visits else None,'maxVisits':max(visits) if visits else None,'simulations':t['simulations'],'elapsedMs':d['elapsedMs'],'cpuRatio':d['cpuRatio'],'chosenProfit':t['chosenProfit'],'chosenVisits':chosen['visits'],'chosenLinkRate':t['chosenLinkRate'],'chosenFullRate':t['chosenFullLinkRate'],'fallbackReason':t['fallbackReason']})
        own=[m for m in d['parsed']['macros'] if m['actor']==actor];assert len(own)==3
        for i,m in enumerate(own):plans.append({'game':c['game'],'seed':c['seed'],'variant':variant,'ownMove':i+1,'main':m['main'],'resource':m['resource'],'actions':m['actions'],'labels':m['labels']})
        for p in [0,1]:sample_scores.append({'game':c['game'],'seed':c['seed'],'variant':variant,'actor':p,'role':'rootActor' if p==actor else 'opponent','scores':d['parsed']['scores'][p],'total':sum(d['parsed']['scores'][p])})
    old,new=c['variants']['old'],c['variants']['new']
    old_moves=[m for m in old['parsed']['macros'] if m['actor']==actor];new_moves=[m for m in new['parsed']['macros'] if m['actor']==actor]
    rows.append({'game':c['game'],'seed':c['seed'],'actor':actor,'cardChanged':old['selectedCard']['id']!=new['selectedCard']['id'],'resourcesChanged':old['commonWorldPrefixEnd']['players'][actor]['resources']!=new['commonWorldPrefixEnd']['players'][actor]['resources'],
        'changedOwnMovePlans':sum(a['actions']!=b['actions'] for a,b in zip(old_moves,new_moves)),
        'oldMain':sum(m['main'] for m in old_moves),'newMain':sum(m['main'] for m in new_moves),
        'oldResourcesOnly':sum(m['resource'] for m in old_moves),'newResourcesOnly':sum(m['resource'] for m in new_moves),
        'oldSavedConditionalProfit':old['diagnostics']['chosenProfit'],'newSavedConditionalProfit':new['diagnostics']['chosenProfit'],
        'oldSalt':old['candidates'][old['diagnostics']['chosen']]['exampleSalt'],'newSalt':new['candidates'][new['diagnostics']['chosen']]['exampleSalt']})
summaries=[]
for variant in ['old','new']:
    aa=[r for r in allocation if r['variant']==variant];pp=[r for r in plans if r['variant']==variant];multi=[r for r in aa if r['fullyLinkedEdges']>1]
    summaries.append({'variant':variant,'roots':len(aa),'meanSimulations':mean([r['simulations'] for r in aa]),'meanChosenVisits':mean([r['chosenVisits'] for r in aa]),'multiFullyLinkedRoots':len(multi),'nonUniformQualifiedRoots':sum(r['visitRange']>1 for r in multi),'meanQualifiedVisitRange':mean([r['visitRange'] for r in multi]),'fullyLinkedChosenRoots':sum(r['chosenFullRate']==1 for r in aa),'partialFallbackRoots':sum(r['fallbackReason']==2 for r in aa),'meanChosenEmpiricalLinkCoverage':mean([r['chosenLinkRate'] for r in aa]),'meanChosenEmpiricalFullLinkRate':mean([r['chosenFullRate'] for r in aa]),'plannedMain':sum(r['main'] for r in pp),'plannedResourceOnly':sum(r['resource'] for r in pp),'ownPlannedMoves':len(pp),'maximumQueryMs':max(r['elapsedMs'] for r in aa),'meanCpuRatio':mean([r['cpuRatio'] for r in aa]),'meanChosenEstimatedProfit':mean([r['chosenProfit'] for r in aa])})
summary={'completedRoots':len(records),'completeNewMatches':0,'newTerminalOutcomes':0,'summaries':summaries,'changedCards':sum(r['cardChanged'] for r in rows),'changedPublicSetupResources':sum(r['resourcesChanged'] for r in rows),'changedOwnMovePlans':sum(r['changedOwnMovePlans'] for r in rows),'rootCasesWithAnyChangedOwnMovePlan':sum(r['changedOwnMovePlans']>0 for r in rows),'scope':'Cold-tree 10s paired search on old archived v2 draft roots. First-three-move statistics describe chosen sampled examples; different salts can change hidden cards/opponent plans. They are not actual new match outcomes or win rates.','rows':rows,'allocation':allocation}
(OUT/'analysis.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2))
def csv_write(name,header,data):
    with (OUT/name).open('w',encoding='utf-8-sig',newline='') as f:
        w=csv.writer(f);w.writerow(header);w.writerows(data)
csv_write('root-comparison.csv',list(rows[0]),[[r[k] for k in rows[0]] for r in rows])
csv_write('plan-score-components.csv',['case','seed','variant','seat','role',*LABELS,'projectedTotalAtRound2Start'],[[r['game'],r['seed'],r['variant'],r['actor'],r['role'],*r['scores'],r['total']] for r in sample_scores])
csv_write('own-three-move-plans.csv',['case','seed','variant','ownMove','main','resourceOnly','actions'],[[r['game'],r['seed'],r['variant'],r['ownMove'],r['main'],r['resource'],' → '.join(r['labels'])] for r in plans])

def table(head,data):
    def value(x):return '—' if x is None else f'{x:.2f}' if isinstance(x,float) else str(x)
    return '<div class="scroll"><table><tr>'+''.join('<th>'+esc(x)+'</th>' for x in head)+'</tr>'+''.join('<tr>'+''.join('<td>'+esc(value(x))+'</td>' for x in row)+'</tr>' for row in data)+'</table></div>'
page='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>openingSelect 价值分配 · 50 个旧开局离线对照</title><style>:root{color-scheme:dark}body{font:15px/1.75 system-ui;background:#101827;color:#e2eaf4;max-width:1400px;margin:30px auto;padding:0 20px}a{color:#8acaff}h1{font-size:27px}h2{font-size:20px;margin-top:30px}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;font-size:13px}td,th{padding:7px;border-bottom:1px solid #34445b;text-align:right;white-space:nowrap}td:first-child,th:first-child{text-align:left}details{margin:12px 0}summary{cursor:pointer}.actions{white-space:normal;min-width:350px}.notice{background:#1c293d;border-radius:10px;padding:15px}.bar{display:inline-block;height:9px;background:#49d7c3;margin-right:5px}pre{white-space:pre-wrap}</style>
<h1>openingSelect：同等衔接资格内按终局价值分配搜索</h1><p class="notice">本次重搜原 50 局各自的 v2 选牌局面。双方从空树开始，均用 10 秒共享开局预算，按案例交替执行顺序。没有新增完整对局、第二三轮实战或终局胜率数据，默认版未切换。</p>
<p>搜索构建仅 openingSelect 不同。当前主行动证书、合法首动作覆盖、最终先衔接后收益排序、计分、候选生成及缓存均保留。衔接层以覆盖率 UCT 调度，价值层在相同覆盖率且相同完整衔接状态内使用终局收益 UCT；值按该层候选范围自动缩放，没有职业/资源/点位奖励或人为分数补贴。</p>
<p><a href="root-comparison.csv">全部开局对照</a> · <a href="own-three-move-plans.csv">前三动计划</a> · <a href="plan-score-components.csv">所有样例七项投影分</a> · <a href="archived-terminal-scores.csv">原 50 局双方终局七项得分</a> · <a href="protocol.json">冻结方案</a> · <a href="checks.json">接口与预算检查</a></p>'''
page+=f'<h2>已完成 {len(records)}/50 个旧开局</h2>'
page+=table(['版本','多个全衔接候选的局面','其中访问分配不均匀（差>1）','合格候选访问极差均值','续弈数均值','所选候选访问均值','样例主行动/自身整动','样例纯资源/自身整动','CPU/墙钟'],[[NAMES[s['variant']],s['multiFullyLinkedRoots'],s['nonUniformQualifiedRoots'],s['meanQualifiedVisitRange'],s['meanSimulations'],s['meanChosenVisits'],f"{s['plannedMain']}/{s['ownPlannedMoves']}",f"{s['plannedResourceOnly']}/{s['ownPlannedMoves']}",s['meanCpuRatio']] for s in summaries])
page+=f"<p>选牌变化 {summary['changedCards']}/{len(records)}；同一公共前缀、共同隐藏情景下的起始资源变化 {summary['changedPublicSetupResources']}/{len(records)}；样例自己的前三动计划变化 {summary['changedOwnMovePlans']}/{len(records)*3}。</p>"
page+=table(['版本','所选候选所有观察均完整衔接','未找到全衔接候选而回退'],[[NAMES[s['variant']],s['fullyLinkedChosenRoots'],s['partialFallbackRoots']] for s in summaries])
page+='<p>证书资格和最终衔接优先级未改，但“所有已观察样本都成功”对样本数敏感：集中搜索可能暴露原来少量样本未遇到的衔接失败，也可能改变探索到的方案。回退不是合格通过；本次不能据此认定价值分配版更强或衔接质量不变。</p>'
page+='<p class="notice">前三动是已保存的搜索样例计划，均由 C++ 合法重放到第二轮开始。旧版和新版的样例盐值可能不同，因此主行动次数、投影分和计划变化不能当成控制了隐藏牌及对手行为的实战收益对照。共同盐值 0 仅用于核验所选公开选牌/资源前缀。下面单独保留原 50 局真实终局得分。</p>'
page+='<h2>每个旧开局的选牌、前三动与候选分配</h2>'
for c in records:
    actor=c['actor'];row=next(r for r in rows if r['game']==c['game'])
    page+=f'<details><summary>旧第 {c["game"]} 局 · 种子 {c["seed"]} · 座位 {actor} · 选牌{"变化" if row["cardChanged"] else "相同"} · 前三动样例变化 {row["changedOwnMovePlans"]}/3</summary>'
    page+=table(['版本','选牌','共同前缀资源：粮/铁/珠/钱/纹','所选终局估值（分差）','续弈数'],[[NAMES[v],d['selectedCard']['name'],'/'.join(map(str,d['commonWorldPrefixEnd']['players'][actor]['resources'])),d['diagnostics']['chosenProfit'],d['diagnostics']['simulations']] for v,d in c['variants'].items()])
    for variant in ['old','new']:
        d=c['variants'][variant];own=[m for m in d['parsed']['macros'] if m['actor']==actor]
        page+='<h3>'+NAMES[variant]+'</h3><p><a href="replays/'+variant+'-'+str(c['game'])+'.json">可重放样例（根局面＋盐值＋动作）</a></p>'
        page+='<table><tr><th>自身第几动</th><th>主行动</th><th>只拿资源</th><th>完整计划</th></tr>'+''.join('<tr><td>'+str(i+1)+'</td><td>'+str(m['main'])+'</td><td>'+str(m['resource'])+'</td><td class="actions">'+esc(' → '.join(m['labels']))+'</td></tr>' for i,m in enumerate(own))+'</table>'
        page+=table(['样例座位',*LABELS,'第二轮初投影总分'],[[p,*d['parsed']['scores'][p],sum(d['parsed']['scores'][p])] for p in [0,1]])
        maximum=max(e['visits'] for e in d['candidates'])
        page+='<details><summary>全部候选访问与收益（含未选候选）</summary><table><tr><th>候选</th><th>访问</th><th>衔接覆盖</th><th>完整衔接率</th><th>条件收益</th><th>选中</th></tr>'
        for e in d['candidates']:
            n=e['visits'];profit=e['linkedProfit'][actor]/e['linkedVisits'][actor] if e['linkedVisits'][actor] else e['mean']
            page+=f'<tr><td>{e["index"]}</td><td><span class="bar" style="width:{150*n/max(1,maximum):.1f}px"></span>{n}</td><td>{e["linkSum"][actor]/n if n else 0:.3f}</td><td>{e["linkedVisits"][actor]/n if n else 0:.3f}</td><td>{profit:.2f}</td><td>{e["index"]==d["diagnostics"]["chosen"]}</td></tr>'
        page+='</table></details>'
    page+='</details>'
page+='<h2>原 50 局真实终局七项得分（本次没有重打）</h2>'
with (OUT/'archived-terminal-scores.csv').open(encoding='utf-8-sig') as f:
    original=list(csv.reader(f))
page+=table(original[0],original[1:])
page+='<p>每局原始完整回放：'+''.join(f'<a href="archives/game-{i}.json">{i}</a> ' for i in range(1,51))+'</p></html>'
(OUT/'report.html').write_text(page)
print(json.dumps({k:v for k,v in summary.items() if k not in ['rows','allocation']},ensure_ascii=False,indent=2))
