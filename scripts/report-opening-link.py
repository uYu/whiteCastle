"""Reuse the opening comparison renderer, adding the v2 eligibility audit."""
import contextlib
import csv
import html
import io
import json
import runpy
import sys
from collections import Counter
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
OUT=Path(sys.argv[1]).resolve() if len(sys.argv)>1 else ROOT/'outputs/opening-link-first-20261117'
saved_args=sys.argv
try:
    sys.argv=['report-opening-joint.py',str(OUT)]
    with contextlib.redirect_stdout(io.StringIO()):runpy.run_path(str(ROOT/'scripts/report-opening-joint.py'),run_name='__main__')
finally:sys.argv=saved_args
a=json.loads((OUT/'analysis.json').read_text());page=(OUT/'index.html').read_text()
records=[json.loads(p.read_text()) for p in (OUT/'branches').glob('*.json')]
goal=[];fallbacks=[];composition=[]
for d in records:
    variant=d['variant']
    for m in d['macros']:
        counts=Counter(x['type'] for x in m['actions'] if x['type'] in ['garden','warrior','gate','climb'])
        gate_only=counts['gate']>0 and not any(counts[k] for k in ['garden','warrior','climb'])
        composition.append({'seed':d['seed'],'variant':variant,'actor':m['actor'],'ownAction':m['turn']//2+1,
            'garden':counts['garden'],'warrior':counts['warrior'],'courtier':counts['gate'],'promotions':counts['climb'],
            'promotionLevels':sum(x['steps'] for x in m['actions'] if x['type']=='climb'),'gateOnly':gate_only,
            'multipleMainEvents':sum(counts.values())>=2})
    if variant!='joint':continue
    for t in d['timings']:
        z=t['diagnostics']
        if z['root']<0:
            if z['expired']:fallbacks.append({'seed':d['seed'],'step':t['step'],'actor':t['actor'],'reason':z['fallbackReason'],'expired':True})
            continue
        chosen=t['candidates'][z['chosen']]
        protected=bool(z['activeDice'] and not z['mainDone'] and z['certificates'])
        violation=protected and not chosen['certified']
        assert not violation
        observed_full=chosen['visits']>0 and chosen['linkedVisits'][t['actor']]==chosen['visits']
        if z['fullyLinkedEdges']:assert observed_full
        goal.append({'seed':d['seed'],'step':t['step'],'actor':t['actor'],'turn':t['turn'],'phase':t['phase'],
            'protected':protected,'certificatePrefixes':z['certificates'],'excludedPrefixes':z['excluded'],
            'chosenCertified':chosen['certified'],'chosenLinkCoverage':z['chosenLinkRate'],
            'chosenFullLinkRate':z['chosenFullLinkRate'],'fullyLinkedCandidates':z['fullyLinkedEdges'],
            'observedAllLinked':observed_full,'eligibleFirstActions':z['eligibleFirst'],
            'sampledEligibleFirstActions':len({json.dumps(c['path'][0],sort_keys=True) for c in t['candidates'] if c['visits']>0 and (not protected or c['certified'])}),
            'fallbackReason':z['fallbackReason'],'violation':violation})
        if z['fallbackReason']:fallbacks.append({'seed':d['seed'],'step':t['step'],'actor':t['actor'],'reason':z['fallbackReason'],'expired':False})
summary=a['summary'];summary['control']='fresh v1 joint search without linkage priority';summary['treatment']='v2 linkage-first'
summary['protectedDecisions']=sum(g['protected'] for g in goal);summary['goalViolations']=sum(g['violation'] for g in goal)
summary['fallbackReasons']=dict(Counter(str(f['reason']) for f in fallbacks))
summary['composition']={v:{k:sum(c[k] for c in composition if c['variant']==v) for k in ['garden','warrior','courtier','promotions','promotionLevels','gateOnly','multipleMainEvents']} for v in ['baseline','joint']}
a['goalAudit']=goal;a['fallbacks']=fallbacks;a['composition']=composition
a['definitions']['priority']='Known main-action certificate eligibility before terminal profit; actor-specific linkage coverage for the remaining first round precedes profit. Full-round empirical feasibility is not a proof over unseen branches.'
(OUT/'analysis.json').write_text(json.dumps(a,ensure_ascii=False,indent=2))
for name in ['opening-score-components.csv','opening-comparison.csv']:
    s=(OUT/name).read_text(encoding='utf-8-sig').replace('旧版重搜','v1无衔接约束').replace('联合规划','v2衔接优先')
    (OUT/name).write_text('\ufeff'+s)
page=page.replace('旧版重搜','v1无衔接约束').replace('联合规划牌','v2衔接优先牌').replace('联合规划</','v2衔接优先</').replace('联合规划：','v2衔接优先：')
page=page.replace('选牌、起始资源与首轮行动联合规划','主行动衔接优先：选牌与首轮执行')
page=page.replace('主行动次数也不是优化目标','本轮明确将可执行主行动衔接作为首要条件')
page=page.replace('没有派人、资源、职业或路线奖励。','主行动衔接使用独立资格条件与可行性统计；没有往终局分数里增加派人奖励。所有职业及资源采用同一标准。')
page=page.replace('旧版保留正式提前停止，新版可能使用更多实际工作量；不是同节点数对照。','控制组为无衔接约束的 v1，实验组为 v2；均使用同一 5 秒上限。证书搜索消耗该预算，不另给时间，不假定节点数相同。')
escape=lambda x:html.escape(str(x))
rows=lambda xs:''.join('<tr>'+''.join('<td>'+escape(v)+'</td>' for v in row)+'</tr>' for row in xs)
section='''<h2>本版新增的优先级及执行核验</h2><p>当前骰子行动尚未完成主行动时，只要候选池存在由 C++ 合法转移验证的主行动前缀，收益和访问数就不能将其排到纯筹备路线之后。证书最多跨越到首次未知揭牌；若主行动在揭牌动作本身完成，仍算已兑现。已经完成人物推进后解除当前整动的额外约束，不要求重复派人。</p><p>选牌及后续整轮规划分开统计双方各自的衔接覆盖率。优先保留所有已观察续弈都能完整衔接的候选，再比较覆盖率及终局收益；若没有这种候选，就选择已观察覆盖率最高的部分方案，并记录缺口。这是采样可行性，不是对未见过的对手和揭牌结果的数学保证。真实执行每次重规划都重新使用当前主行动资格条件，不依赖最近一条示例轨迹。</p>'''
section+=f"<p>已核验有主行动证书保护的选择 {summary['protectedDecisions']} 次，违反资格优先级 {summary['goalViolations']} 次。</p>"
section+='<table><tr><th>构成</th><th>v1无衔接约束</th><th>v2衔接优先</th></tr>'
names={'garden':'派园丁次数','warrior':'派武士次数','courtier':'家臣进城门次数','promotions':'家臣晋升次数','promotionLevels':'晋升总层数','gateOnly':'只有家臣进门、未晋升且未派其他人物的整动','multipleMainEvents':'同链至少两次派遣/晋升的整动'}
section+=rows([[name,summary['composition']['baseline'][key],summary['composition']['joint'][key]] for key,name in names.items()])+'</table>'
section+='<details><summary>回退与未完成证明的完整日志</summary><p>reason 1：当前池未找到揭牌前可保证的主行动证书（不等于证明全局无合法人物路径）；2：未见所有观察样本均能完整衔接未来的候选；3：共享预算耗尽而未解决；4：预算耗尽但仍优先执行立即合法的主行动。</p><pre>'+escape(json.dumps(fallbacks,ensure_ascii=False,indent=2))+'</pre></details>'
page=page.replace('<h2>双方选牌及初始资源</h2>',section+'<h2>双方选牌及初始资源</h2>')
(OUT/'index.html').write_text(page)
with (OUT/'goal-audit.csv').open('w',encoding='utf-8-sig',newline='') as file:
    fields=list(goal[0]) if goal else [];w=csv.DictWriter(file,fieldnames=fields);w.writeheader();w.writerows(goal)
print(json.dumps(summary,ensure_ascii=False))
