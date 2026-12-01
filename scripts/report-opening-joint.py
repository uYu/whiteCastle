"""Compare archived and freshly searched partial openings, never terminal strength."""
import csv
import hashlib
import html
import json
import shutil
import sys
from collections import Counter,defaultdict
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1];OUT=Path(sys.argv[1]).resolve() if len(sys.argv)>1 else ROOT/'outputs/opening-joint-20261117';OLD=ROOT/'outputs/main-action-match-20261116'
seeds=[41600,41601,41602,41603,41604];labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];res=['food','iron','pearl','coin','seal']
variant_names={'archive':'原存档','baseline':'旧版重搜','joint':'联合规划'};clans={'courtier':'家臣','warrior':'武士','gardener':'园丁'}
read=lambda p:json.loads(p.read_text());e=lambda x:html.escape(str(x));f=lambda x:f'{x:.2f}'
rows=lambda xs:''.join('<tr>'+''.join('<td>'+e(v)+'</td>' for v in row)+'</tr>' for row in xs)
branches={};players=[];case_rows=[];budgets=[]
def card_name(card):return card['name']+'·'+clans[card['action']]
def inspect(d,variant):
    setup=d['setupState'];limit=setup['steps'];drafts=sorted(d['drafts'],key=lambda d:d['step'])
    for actor in [0,1]:
        draft=next(x for x in drafts if x['actor']==actor);next_step=next((x['step'] for x in drafts if x['step']>draft['step']),limit)
        allocation=Counter(a['resource'] for a in d['actions'][draft['step']:next_step] if a['type']=='resource')
        macros=[m for m in d['macros'] if m['actor']==actor];assert len(macros)==3
        macros.sort(key=lambda m:m['turn']);p=setup['players'][actor]
        player={'seed':d['seed'],'variant':variant,'actor':actor,'card':card_name(draft['card']),'resources':[p[r] for r in res],
          'allocation':[allocation[r] for r in res[:3]],'macros':macros,'firstMain':macros[0]['main'],'main':sum(m['main'] for m in macros),'resource':sum(m['resource'] for m in macros),
          'combo':sum(m['main'] and any(m['gain']) for m in macros),'scores':d['scores'][actor]}
        players.append(player)
    if 'timings' in d:
        groups=defaultdict(float)
        for t in d['timings']:
            kind='setup' if t['step']<limit else 'roundEnd' if t['turn']==6 else 'dice'
            groups[(kind,t['actor'],t['turn'])]+=t['elapsedMs']
        for (kind,actor,turn),ms in groups.items():budgets.append({'seed':d['seed'],'variant':variant,'kind':kind,'actor':actor,'turn':turn,'coreMs':ms})
for seed in seeds:
    archive=read(OUT/'archives'/f'seed-{seed}.json');branches[(seed,'archive')]=archive;inspect(archive,'archive')
    for variant in ['baseline','joint']:
        file=OUT/'branches'/f'{variant}-{seed}.json'
        if file.is_file():branches[(seed,variant)]=read(file);inspect(branches[(seed,variant)],variant)
lookup={(p['seed'],p['variant'],p['actor']):p for p in players}
for seed in seeds:
    for actor in [0,1]:
        base=lookup.get((seed,'baseline',actor));joint=lookup.get((seed,'joint',actor));archive=lookup[(seed,'archive',actor)]
        if not base or not joint:continue
        case_rows.append({'seed':seed,'actor':actor,'archive':archive,'baseline':base,'joint':joint,
            'cardChanged':base['card']!=joint['card'],'resourcesChanged':base['resources']!=joint['resources'],
            'sameCardAllocationChanged':base['card']==joint['card'] and base['allocation']!=joint['allocation'],
            'changedOwnActions':sum(b['actions']!=j['actions'] for b,j in zip(base['macros'],joint['macros']))})
summaries=[]
for variant in ['archive','baseline','joint']:
    ps=[p for p in players if p['variant']==variant];ms=[m for p in ps for m in p['macros']]
    summaries.append({'variant':variant,'players':len(ps),'actions':len(ms),'firstMain':sum(p['firstMain'] for p in ps),'main':sum(p['main'] for p in ps),'resource':sum(p['resource'] for p in ps),'combo':sum(p['combo'] for p in ps),'allThreeMain':sum(p['main']==3 for p in ps),'meanOpeningScore':sum(sum(p['scores']) for p in ps)/max(1,len(ps))})
searches=[t for (seed,v),b in branches.items() if v=='joint' for t in b['timings'] if t['diagnostics']['root']>=0]
coverage=[]
for t in searches:
    distinct={json.dumps(c['path'][0],sort_keys=True) for c in t['candidates'] if c['visits']>0}
    coverage.append({'actor':t['actor'],'turn':t['turn'],'phase':t['phase'],'available':t['diagnostics']['rootUseful'],'sampled':len(distinct),'simulations':t['diagnostics']['simulations'],'reused':t['diagnostics']['reused']})
complete=len(case_rows)==10
summary={'complete':complete,'newCompleteGames':0,'partialBranchesCompleted':sum(v!='archive' for _,v in branches),'plannedPartialBranches':10,'seeds':seeds,
    'pairedPlayerOpenings':len(case_rows),'cardChanges':sum(c['cardChanged'] for c in case_rows),'initialResourceChanges':sum(c['resourcesChanged'] for c in case_rows),
    'sameCardAllocationChanges':sum(c['sameCardAllocationChanged'] for c in case_rows),'ownActionChainChanges':sum(c['changedOwnActions'] for c in case_rows),
    'summaries':summaries,'maxMacroCoreMs':max((b['coreMs'] for b in budgets),default=0),'budgetOverruns50ms':sum(b['coreMs']>5050 for b in budgets)}
(OUT/'analysis.json').write_text(json.dumps({'summary':summary,'definitions':{'main':'Actual personnel deployment or courtier promotion in one complete dice action.','resource':'Any food/iron/pearl/coin/seal gain without personnel, net direct-point/influence gain, new card/lantern/favor.','combo':'Main action plus any resource gain, including placement coins; descriptive only, not a quality bonus.','openingScore':'C++ score() snapshot after first-round settlement, including remaining-resource conversion; not a new terminal result.'},'comparisons':case_rows,'players':players,'budgets':budgets,'coverage':coverage},ensure_ascii=False,indent=2))
with (OUT/'opening-score-components.csv').open('w',encoding='utf-8-sig',newline='') as file:
    w=csv.writer(file);w.writerow(['种子','方法','座位',*labels,'首轮即时分合计','起始牌','粮/铁/珠/钱/印'])
    for p in players:w.writerow([p['seed'],variant_names[p['variant']],p['actor'],*p['scores'],sum(p['scores']),p['card'],'/'.join(map(str,p['resources']))])
with (OUT/'opening-comparison.csv').open('w',encoding='utf-8-sig',newline='') as file:
    w=csv.writer(file);w.writerow(['种子','座位','旧版牌','联合牌','旧起始粮/铁/珠/钱/印','新起始粮/铁/珠/钱/印','旧首轮分类','新首轮分类'])
    for c in case_rows:w.writerow([c['seed'],c['actor'],c['baseline']['card'],c['joint']['card'],'/'.join(map(str,c['baseline']['resources'])),'/'.join(map(str,c['joint']['resources'])),' / '.join(m['category'] for m in c['baseline']['macros']),' / '.join(m['category'] for m in c['joint']['macros'])])
page='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>选牌与首轮联合规划</title><style>body{font:15px/1.7 system-ui;max-width:1500px;margin:30px auto;padding:0 20px;color:#243342;background:#f6f8fa}h1{font-size:27px}h2{font-size:21px;margin-top:30px}table{border-collapse:collapse;width:100%;background:white;font-size:13px;margin:14px 0}th,td{padding:7px;border:1px solid #d0d8df;text-align:right}th{background:#e4edf3}td:first-child{text-align:left}section{overflow:auto}a{color:#14599c}.note{background:#fff0cf;padding:14px}pre{white-space:pre-wrap;overflow-wrap:anywhere}summary{cursor:pointer}</style><h1>选牌、起始资源与首轮行动联合规划</h1>'''
page+=f"<p>{'已完成' if complete else '进行中'}：{summary['partialBranchesCompleted']}/10 条首轮分支。五个固定旧种子，各用旧版与联合规划器分别控制双方，只执行到首轮庭园结算结束、第二轮第一动之前。新增完整对局 0 局。另保留原存档开局作为历史参照。</p>"
page+='''<p class="note">这是一版行为与接口验证，不是棋力验收。首轮即时得分不能代替终局收益，主行动次数也不是优化目标；此次没有产生新胜率或终局得分。联合规划替换整个首轮控制器，而不是只给选牌增加一个评分项，不能把所有差异单独归因于选牌。</p>
<p>选牌、初始自由资源与后续双方完整行动链都进入同一棵信息集 UCT 树。对方节点按对方收益选择；揭牌产生观察分支，真实选择会重新定位并复用树。所有有效模拟先完成首轮和庭园结算，再使用原终局续弈。没有派人、资源、职业或路线奖励。局部候选生成仍复用现有手工估值，尚未用学习模型替换。</p>
<p>双方均为每次完整骰子行动 5 秒上限，链内小选择共享计划和剩余预算。选牌及其起始资源分配另为同一 5 秒链；轮末独立奖励链单独计时。真实时钟、顺序运行，种子间交替版本运行顺序。旧版保留正式提前停止，新版可能使用更多实际工作量；不是同节点数对照。</p>
<p><a href="protocol.json">预定协议</a> · <a href="checks.json">规则、完整计划及共享预算检查</a> · <a href="analysis.json">完整分析</a> · <a href="opening-comparison.csv">选牌与资源对照 CSV</a> · <a href="opening-score-components.csv">全部首轮即时计分 CSV</a></p>'''
page+='<h2>开局行为汇总</h2><table><tr><th>方法</th><th>玩家开局数</th><th>首个整动有主行动</th><th>首轮主行动/整动</th><th>只拿资源</th><th>三动全为主行动的玩家</th><th>平均首轮状态计分</th></tr>'
page+=rows([[variant_names[s['variant']],s['players'],s['firstMain'],f"{s['main']}/{s['actions']}",s['resource'],s['allThreeMain'],f(s['meanOpeningScore'])] for s in summaries])+'</table><p>首轮状态计分是 C++ 计分器对第二轮开始状态的快照，包含剩余资源折分；它不是已获得的终局收益。</p>'
page+=f"<p>已配对的 {len(case_rows)} 个玩家开局中，选牌改变 {summary['cardChanges']} 个，起始资源改变 {summary['initialResourceChanges']} 个，同一张牌的自由资源分配改变 {summary['sameCardAllocationChanges']} 个；前三动完整链共改变 {summary['ownActionChainChanges']} 条。</p>"
page+='<h2>双方选牌及初始资源</h2><p>资源顺序均为粮／铁／珍珠母／钱币／印章，取双方选牌和初始奖励全部结算后、第一动开始前的状态。资源分配三元组为起始自由资源选择中的粮／铁／珠数量。</p><section><table><tr><th>种子</th><th>座位</th><th>原存档牌</th><th>旧版重搜牌</th><th>联合规划牌</th><th>旧起始资源</th><th>联合起始资源</th><th>旧自由分配</th><th>联合自由分配</th></tr>'
page+=rows([[c['seed'],c['actor'],c['archive']['card'],c['baseline']['card'],c['joint']['card'],'/'.join(map(str,c['baseline']['resources'])),'/'.join(map(str,c['joint']['resources'])),'/'.join(map(str,c['baseline']['allocation'])),'/'.join(map(str,c['joint']['allocation']))] for c in case_rows])+'</table></section>'
def brief(m):
    place=next((d for a,d in zip(m['actions'],m['descriptions']) if a['type']=='place'),'')
    main=[d for a,d in zip(m['actions'],m['descriptions']) if a['type'] in ['garden','warrior','gate','climb']]
    return place+'；'+('，'.join(main) if main else m['category'])
for seed in seeds:
    page+=f'<h2>种子 {seed}：双方前三动</h2><section><table><tr><th>座位</th><th>本方第几动</th><th>原存档</th><th>旧版重搜</th><th>联合规划</th></tr>'
    for actor in [0,1]:
        for i in range(3):
            ps=[lookup.get((seed,v,actor)) for v in ['archive','baseline','joint']]
            page+=rows([[actor,i+1,*[brief(p['macros'][i]) if p else '待完成' for p in ps]]])
    page+='</table></section>'
    for variant in ['baseline','joint']:
        b=branches.get((seed,variant))
        if not b:continue
        page+=f'<details><summary>{variant_names[variant]}：全部链、即时计分及计划日志</summary><p><a href="{b["replay"]}">可导入的首轮部分存档</a> · <a href="branches/{variant}-{seed}.json">完整搜索记录及情景计划</a></p><table><tr><th>座位</th>'+''.join('<th>'+x+'</th>' for x in labels)+'<th>即时合计</th></tr>'
        page+=rows([[actor,*b['scores'][actor],sum(b['scores'][actor])] for actor in [0,1]])+'</table>'
        for m in b['macros']:page+=f'<p>座位 {m["actor"]} · 全局第 {m["turn"]+1} 动 · {m["category"]}：'+e(' → '.join(m['descriptions']))+'</p>'
        if variant=='joint':
            first=[t for t in b['timings'] if t['phase']=='draft']
            page+='<table><tr><th>选牌座位</th><th>有效终局模拟</th><th>最大树深</th><th>新生成候选</th><th>首动作覆盖</th></tr>'
            page+=rows([[t['actor'],t['diagnostics']['simulations'],t['diagnostics']['maxDepth'],t['diagnostics']['generated'],f"{t['diagnostics']['rootCovered']}/{t['diagnostics']['rootUseful']}"] for t in first])+'</table><p>候选日志中的 example 为某一模拟情景下走完首轮的完整路径，并已由 C++ 重放验证；它是条件计划，不是对实际对手及未知揭牌的固定承诺。真实前三动采用观察后的重新定位和搜索。</p>'
        page+='</details>'
page+='<h2>原十局全部终局计分与回放</h2><p>以下仅为此前真实十局的终局结果，和本页新生成的首轮即时分分开。新方案尚无完整对局终局评测。</p><section><table><tr><th>局</th><th>种子</th><th>版本</th>'+''.join('<th>'+x+'</th>' for x in labels)+'<th>总分</th><th>回放</th></tr>'
(OUT/'original-replays').mkdir(exist_ok=True);shutil.copyfile(OLD/'game-scores.csv',OUT/'original-game-scores.csv');old=read(OLD/'opening-analysis.json')
for g in old['games']:
    target=f'original-replays/game-{g["number"]}.json';shutil.copyfile(OLD/g['replay'],OUT/target)
    for p in g['players']:
        assert sum(p['score'])==p['total'];page+='<tr>'+''.join('<td>'+e(x)+'</td>' for x in [g['number'],g['seed'],'半分版' if p['version']=='after' else '修改前基线',*p['score'],p['total']])+f'<td><a href="{target}">完整存档</a></td></tr>'
page+='</table></section></html>'; (OUT/'index.html').write_text(page)
print(json.dumps(summary,ensure_ascii=False))
