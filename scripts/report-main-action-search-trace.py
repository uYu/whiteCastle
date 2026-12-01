"""Report opt-in C++ traces of independent searches from archived roots."""
import csv
import hashlib
import html
import json
import shutil
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'outputs/main-action-search-trace-20261116'
OLD = ROOT / 'outputs/main-action-match-20261116'
bank = json.loads((OUT / 'bank.json').read_text())
old = json.loads((OLD / 'opening-analysis.json').read_text())
cases = []
for root in bank['roots']:
    file = OUT / 'searches' / f"root-{root['id']}.json"
    if not file.is_file():
        continue
    record = json.loads(file.read_text())
    primary = record['calls'][0]
    t = primary['trace']
    assert t['kind'] == 5 and t['entered']
    trials = t['trials']
    active = [p for p in trials if p['active']]
    main = [p for p in trials if p['publicMain']]
    active_main = [p for p in main if p['active']]
    generated = [p for g in t['generations'] for p in g['plans']]
    witnesses = [p for g in t['generations'] for p in g['witnesses']]
    best = trials[t['numericBest']]
    selected = trials[t['preferred']]
    gap = best['mean'] - max(p['mean'] for p in active_main) if active_main else None
    eliminated = [p for p in main if p['eliminatedWorld'] >= 0]
    if t['guard'] == 5:
        reason = '数值最高候选已是主行动'
    elif t['guard'] == 8:
        reason = '半分偏好实际改选'
    elif main and not active_main:
        reason = '主行动入池后被统计剪枝全部淘汰'
    elif not main and any(p['publicMain'] for p in generated):
        reason = '生成结果有主行动，但未进入共同评估池'
    elif not any(p['publicMain'] for p in generated) and any(p['publicMain'] for p in witnesses):
        reason = '完成池存在公开主行动见证，但生成返回阶段未保留'
    elif t['guard'] == 7:
        reason = '主行动仍在最终池，但落后超过半分'
    else:
        reason = f"其他保护/未生成合格主行动（guard={t['guard']}）"
    assert len(active) == primary['diagnostics']['active']
    assert len({p['samples'] for p in active}) == 1
    if not active_main:
        assert all(s['selected'] == t['numericBest'] for s in t['sweeps'])
    if eliminated:
        assert all(p['eliminationGap'] > 1 for p in eliminated)
    original_category = root['sources'][0]['category']
    assert all(s['category'] == original_category for s in root['sources'])
    cases.append({
        'id': root['id'], 'seed': root['seed'], 'turn': root['turn'], 'actor': root['actor'],
        'sources': root['sources'], 'originalCategory': original_category, 'reason': reason,
        'guard': t['guard'], 'finishedAnyMain': sum(g['mainFinished'] for g in t['generations']),
        'finishedPublicMainWitnesses': sum(p['publicMain'] for p in witnesses),
        'returnedPublicMain': sum(p['publicMain'] for p in generated),
        'trialsMain': len(main), 'eliminatedMain': len(eliminated), 'activeMain': len(active_main),
        'activeTotal': len(active), 'mainScoreGap': gap,
        'minimumMainGapAtElimination': min((p['eliminationGap'] for p in eliminated), default=None),
        'maximumMainGapAtElimination': max((p['eliminationGap'] for p in eliminated), default=None),
        'minimumMainEliminationWorld': min((p['eliminatedWorld'] for p in eliminated), default=None),
        'maximumMainEliminationWorld': max((p['eliminatedWorld'] for p in eliminated), default=None),
        'worlds': primary['diagnostics']['worlds'], 'numericBestMean': best['mean'],
        'numericBestMain': best['publicMain'], 'preferredMain': selected['publicMain'],
        'changedIndex': t['numericBest'] != t['preferred'],
        'changedFirstAction': best['root'] != selected['root'],
        'changedPlan': best['path'] != selected['path'],
        'historicalFirstActionMatched': primary['action'] == root['sources'][0]['actions'][0],
        'historicalCompleteChainMatched': [c['action'] for c in record['calls']] == root['sources'][0]['actions'],
        'sweeps': [{**s, 'main': trials[s['selected']]['publicMain'],
                    'changed': s['selected'] != t['numericBest']} for s in t['sweeps']],
        'totalCoreMs': record['totalCoreMs'], 'calls': len(record['calls']),
        'searchFile': f"searches/root-{root['id']}.json", 'rootFile': root['rootFile'],
    })
complete = len(cases) == len(bank['roots'])
nonmain = [c for c in cases if c['originalCategory'] != '主行动']
resource = [c for c in cases if c['originalCategory'] == '只拿资源']
all_calls = [call for c in cases for call in json.loads((OUT/c['searchFile']).read_text())['calls']]
summary = {
    'complete': complete, 'newGames': 0, 'oldGames': 10,
    'totalOriginalReferences': 60, 'uniqueRootsPlanned': 30, 'uniqueRootSearches': len(cases),
    'rootFirstActionMatchesHistory': sum(c['historicalFirstActionMatched'] for c in cases),
    'completeActionMatchesHistory': sum(c['historicalCompleteChainMatched'] for c in cases),
    'primaryPreferenceCalls': len(cases), 'changedCandidateIndices': sum(c['changedIndex'] for c in cases),
    'totalDecisionCalls': len(all_calls), 'allPreferenceCalls': sum(call['trace']['entered'] for call in all_calls),
    'linkedSearchCalls': sum(call['step']>0 and call['trace']['kind']==5 for call in all_calls),
    'changedFirstActions': sum(c['changedFirstAction'] for c in cases),
    'originalNonMainRoots': len(nonmain), 'originalResourceRoots': len(resource),
    'originalNonMainRootsWithMainTrial': sum(c['trialsMain']>0 for c in nonmain),
    'allReasons': dict(Counter(c['reason'] for c in cases)),
    'nonMainReasons': dict(Counter(c['reason'] for c in nonmain)),
    'resourceReasons': dict(Counter(c['reason'] for c in resource)),
    'thresholdSweeps': [{'margin': margin, 'changed': sum(next(s for s in c['sweeps'] if s['margin']==margin)['changed'] for c in cases)} for margin in [0,.25,.5,1,2,5,10]],
    'resourceCases': resource,
    'scope': 'New real-clock searches on the same archived states; not recovery of the original missing candidate log. Each root stops after one complete dice action; internal rollout terminal samples are search work, not new match archives.',
    'budget': '5000ms shared per complete dice action; 4400ms initial search plus original reveal reserve; op5 trace-only data collection after original spent accounting',
}
(OUT / 'analysis.json').write_text(json.dumps({'summary':summary,'cases':cases},ensure_ascii=False,indent=2))
labels = ['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁']
e = lambda x: html.escape(str(x))
f = lambda x: '—' if x is None else f'{x:.3f}'
rows = lambda xs: ''.join('<tr>'+''.join('<td>'+e(v)+'</td>' for v in row)+'</tr>' for row in xs)
page = '''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>半分偏好：旧开局重搜诊断</title><style>body{font:15px/1.7 system-ui;max-width:1500px;margin:30px auto;padding:0 20px;color:#243342;background:#f6f8fa}h1{font-size:27px}h2{font-size:21px;margin-top:30px}table{border-collapse:collapse;width:100%;background:white;font-size:13px;margin:14px 0}th,td{padding:7px;border:1px solid #d0d8df;text-align:right}th{background:#e4edf3}td:first-child{text-align:left}section{overflow:auto}a{color:#14599c}.note{background:#fff0cf;padding:14px}pre{white-space:pre-wrap;overflow-wrap:anywhere}summary{cursor:pointer}</style><h1>半分偏好：十局旧开局的搜索日志补全</h1>'''
page += f"<p>{'已完成' if complete else '进行中'} {len(cases)}/30 个独立局面。原十局双方首轮共 60 个起点，按完整 C++ 输入去重为 30 个；每个局面只搜索一次完整骰子行动，领取、支付、揭牌后重规划沿用同一 5 秒预算。没有新增完整对局，也没有训练。</p>"
page += '<p class="note">本页的候选分差来自新重搜，不是复原原对局当时缺失的日志。实际时钟及日志开销可能改变采样工作量，因此同时保留原动作与本次动作的比较。人物候选被淘汰，只能说明当前模拟评价将它评得较低，不能证明它真实更差，也不能证明剪枝错误。</p>'
page += '<p>日志通过可选 op5 诊断入口启用，普通 op3 格式、正式源码、正式 Wasm 与 0.5 分阈值不变。固定工作量核验覆盖 3 个局面，比较了动作、节点、完整诊断字段及所有时钟调用；分别完成 13、20、65 批，全部一致。生成日志记录完成池、每层 beam 保留、生成返回池、评估池、统计淘汰与最终 active 池；正式 rollout 未插入候选日志。</p>'
page += '<p><a href="analysis.json">汇总与逐例数据</a> · <a href="bank.json">60 个来源到 30 个局面的映射</a> · <a href="fixed-work-checks.json">固定工作量核验</a> · <a href="build.json">诊断构建来源</a></p>'
page += '<h2>最终偏好在何处生效或受阻</h2><table><tr><th>原因</th><th>独立局面数</th></tr>'
page += rows(summary['allReasons'].items())+'</table>'
page += f"<p>偏好入口实际执行 {len(cases)} 次；候选编号改选 {summary['changedCandidateIndices']} 次、首动作改选 {summary['changedFirstActions']} 次。与原记录相比，首动作一致 {summary['rootFirstActionMatchesHistory']}/{len(cases)}，完整行动链一致 {summary['completeActionMatchesHistory']}/{len(cases)}。</p>"
page += f"<p>包含缓存小选择共 {len(all_calls)} 次调用，其中偏好入口执行 {summary['allPreferenceCalls']} 次（30 次起手及 {summary['linkedSearchCalls']} 次链内重规划）。原 9 个非主行动局面中，{summary['originalNonMainRootsWithMainTrial']} 个都有公开主行动候选进入共同评估；本批没有出现整类人物链在生成返回阶段就全被挡住的情况。</p>"
if complete:
    page += '<p class="note">两种限制都存在：9 个原非主行动局面中，5 个在共同评估后将全部人物候选统计淘汰，3 个在最终池仍有人物候选但落后超过半分（约 0.911、1.792、4.397 分），1 个真实触发半分偏好。后者位于原新版第 4 局首轮第一动：数值最高的资源链均分 2.8173，园丁链 2.7308，差 0.0865，实际改为派出园丁。旧日志该处完成 25 批，本次完成 26 批；这说明本次结果不能冒充原来缺失的第 25 批候选日志。</p>'
page += '<h2>原来四次只拿资源的局面</h2><section><table><tr><th>原局/版本</th><th>本方第几动</th><th>返回池公开主行动*</th><th>进入评估池</th><th>统计淘汰</th><th>最终主行动</th><th>最终总候选</th><th>主行动淘汰时最小分差</th><th>结论</th></tr>'
page += rows([[','.join(f"{s['game']}/{'新' if s['version']=='after' else '旧'}" for s in c['sources']), c['turn']//2+1,c['returnedPublicMain'],c['trialsMain'],c['eliminatedMain'],c['activeMain'],c['activeTotal'],f(c['minimumMainGapAtElimination']),c['reason']] for c in resource])
page += '</table></section><p>*返回池按三个生成世界累加，含跨世界重复；评估池对完整路径去重。淘汰时分差取该批相同样本下的数值最高候选均分减人物候选均分；不同候选可能在不同批次淘汰，不能将它们最后记录的均分冒充同一个最终共同样本比较。</p>'
page += '<h2>同一最终候选池的阈值扫描</h2><table><tr><th>分差区间</th><th>会改选的局面数</th></tr>'
page += rows([[s['margin'],s['changed']] for s in summary['thresholdSweeps']])+'</table><p>每个阈值都由 C++ 原偏好函数对本次同一最终 active 池重算；没有再跑搜索，没有复活已淘汰候选。如果最终池没有人物候选，调大最后一步阈值也不能将其选回来。</p>'
page += '<h2>全部独立首轮局面</h2><section><table><tr><th>根</th><th>种子</th><th>全局行动序号</th><th>原分类</th><th>完成池人物链**</th><th>返回池公开人物链</th><th>评估池人物链</th><th>最终人物链</th><th>最终人物差值</th><th>原因</th><th>记录</th></tr>'
for c in cases:
    page += '<tr>'+''.join('<td>'+e(v)+'</td>' for v in [c['id'],c['seed'],c['turn']+1,c['originalCategory'],c['finishedAnyMain'],c['returnedPublicMain'],c['trialsMain'],c['activeMain'],f(c['mainScoreGap']),c['reason']])+f'<td><a href="{c["searchFile"]}">完整候选日志</a></td></tr>'
page += '</table></section><p>**完成池人物链包含揭牌后才发生的人物行动，不能全部当作满足偏好资格的公开前缀；另外保留了每个首动作静态估分最高的人物见证链，供区分生成返回阶段的筛除。各层计数不是独立样本，不能直接当作比例显著性测试。</p>'
page += '<h2>原十局全部双方逐项计分及回放</h2><p>这些仍是原十局真实终局得分；本次局面重搜没有产生新的终局得分。<a href="game-scores.csv">得分 CSV</a>。</p><section><table><tr><th>局</th><th>种子</th><th>版本</th>'+''.join('<th>'+x+'</th>' for x in labels)+'<th>总分</th><th>存档</th></tr>'
mkdir = OUT / 'replays'; mkdir.mkdir(exist_ok=True)
shutil.copyfile(OLD/'game-scores.csv',OUT/'game-scores.csv')
for g in old['games']:
    shutil.copyfile(OLD/g['replay'],OUT/g['replay'])
    for p in g['players']:
        assert sum(p['score'])==p['total']
        page += '<tr>'+''.join('<td>'+e(v)+'</td>' for v in [g['number'],g['seed'],'新' if p['version']=='after' else '旧',*p['score'],p['total']])+f'<td><a href="{g["replay"]}">完整回放</a></td></tr>'
page += '</table></section></html>'
(OUT/'index.html').write_text(page)
with (OUT/'candidate-gaps.csv').open('w',newline='',encoding='utf-8-sig') as file:
    writer=csv.writer(file);writer.writerow(['根','种子','全局行动序号','原分类','返回池公开主行动','评估池主行动','最终主行动','最终最佳人物差值','淘汰人物最小分差','原因'])
    writer.writerows([[c['id'],c['seed'],c['turn']+1,c['originalCategory'],c['returnedPublicMain'],c['trialsMain'],c['activeMain'],c['mainScoreGap'],c['minimumMainGapAtElimination'],c['reason']] for c in cases])
if complete:
    # stdout may still be writing report.log when invoked with redirection.
    manifest={str(p.relative_to(OUT)):hashlib.sha256(p.read_bytes()).hexdigest() for p in OUT.rglob('*') if p.is_file() and p.name not in {'manifest.json','report.log'}}
    (OUT/'manifest.json').write_text(json.dumps(manifest,indent=2))
print(json.dumps(summary,ensure_ascii=False))
