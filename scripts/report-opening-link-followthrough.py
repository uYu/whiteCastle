"""Render an offline diagnosis of all fifty saved matches, without any search."""
import csv
import hashlib
import html
import json
import math
import statistics
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / 'outputs/opening-link-followthrough-20261118'
A = json.loads((OUT / 'analysis.json').read_text())
assert not (OUT / 'manifest.json').exists(), 'Preserve a sealed diagnostic'
NAMES = {'new': '衔接优先 v2', 'old': '当前默认版'}
STAGES = dict(zip(A['stageKeys'], ['开局选择后', '首轮骰子结束', '第二轮开始（含庭园结算）', '第二轮骰子结束', '第三轮开始（含庭园结算）', '终局']))
KINDS = {'courtier': '家臣', 'warrior': '武士', 'gardener': '园丁'}
S = {s['controller']: s for s in A['summaries']}
esc = lambda x: html.escape(str(x))
fmt = lambda x: '—' if x is None else f'{x:.2f}' if isinstance(x, float) else str(x)

def table(head, rows):
    return '<div class="scroll"><table><thead><tr>' + ''.join('<th>' + esc(x) + '</th>' for x in head) + '</tr></thead><tbody>' + ''.join('<tr>' + ''.join('<td>' + esc(fmt(x)) + '</td>' for x in row) + '</tr>' for row in rows) + '</tbody></table></div>'

def line_chart(series, ticks, title):
    vals = [v for _, _, vs in series for v in vs]
    lo, hi = min(0, *vals), max(10, *vals)
    x = lambda i: 55 + i / max(1, len(ticks) - 1) * 780
    y = lambda v: 215 - (v - lo) / (hi - lo) * 175
    s = '<svg role="img" aria-label="' + esc(title) + '" viewBox="0 0 880 275">'
    for i in range(5):
        v = lo + (hi - lo) * i / 4
        s += f'<line x1="55" x2="835" y1="{y(v)}" y2="{y(v)}" stroke="#314056"/><text x="8" y="{y(v)+4}">{v:.1f}</text>'
    for i, tick in enumerate(ticks):
        s += f'<text x="{x(i)}" y="250" text-anchor="middle">{esc(tick)}</text>'
    for name, color, values in series:
        s += '<polyline fill="none" stroke="' + color + '" stroke-width="3" points="' + ' '.join(f'{x(i)},{y(v)}' for i, v in enumerate(values)) + '"/>'
        for i, v in enumerate(values):
            s += f'<circle cx="{x(i)}" cy="{y(v)}" r="4" fill="{color}"><title>{esc(name)} · {esc(ticks[i])}：{v:.2f}</title></circle>'
    return s + '</svg>'

stage_diffs = []
for i, key in enumerate(A['stageKeys']):
    seed_values = [statistics.mean(g['stageDiffs'][i] for g in A['pairedGames'] if g['seed'] == seed) for seed in sorted({g['seed'] for g in A['pairedGames']})]
    avg = statistics.mean(seed_values)
    se = statistics.stdev(seed_values) / math.sqrt(len(seed_values))
    assert abs(avg - (S['new']['stages'][i]['meanTotal'] - S['old']['stages'][i]['meanTotal'])) < 1e-10
    stage_diffs.append({'stage': key, 'mean': avg, 'approximate95PercentInterval': [avg - 2.0639 * se, avg + 2.0639 * se]})

warrior_locations = []
for who in ['new', 'old']:
    for born_round in [1, 2, 3]:
        ps = [p for p in A['pieces'] if p['controller'] == who and p['kind'] == 'warrior' and p['bornRound'] == born_round]
        warrior_locations.append({'controller': who, 'bornRound': born_round, 'pieces': len(ps), 'meanYardValue': statistics.mean(p['location']['value'] for p in ps), 'meanCost': statistics.mean(p['location']['cost'] for p in ps), 'valueDistribution': dict(Counter(p['location']['value'] for p in ps))})

prediction = []
for move in [0, 1, 2]:
    rs = [r for r in A['searches'] if r['kind'] == 'diceStart' and r['turn'] // 2 == move]
    prediction.append({'ownMove': move + 1, 'queries': len(rs), 'meanSavedConditionalProfit': statistics.mean(r['chosenConditional'] for r in rs), 'meanActualFinalDifference': statistics.mean(r['actualFinalDiff'] for r in rs)})

full_sampling = []
for kind in ['draft', 'diceStart', 'afterMainOrSettlement']:
    ranges = []
    for r in A['searches']:
        if r['kind'] != kind:
            continue
        full = [c for c in r['candidates'] if (not r['protectedNow'] or c['certified']) and c['fullRate'] == 1]
        if len(full) > 1:
            ranges.append(max(c['visits'] for c in full) - min(c['visits'] for c in full))
    full_sampling.append({'kind': kind, 'multiFullyLinkedQueries': len(ranges), 'visitRangeAtMostOne': sum(r <= 1 for r in ranges), 'meanVisitRange': statistics.mean(ranges) if ranges else None})

assert len(A['games']) == 50 and A['audit']['terminalScoreRows'] == 100
assert A['audit']['zeroNewAiSearches'] and A['audit']['defaultUnchanged']
assert all(len(g['stages']['final']['scores'][p]) == 7 for g in A['games'] for p in [0, 1])
for who in ['new', 'old']:
    assert sum(p['finalOwnComponentScore'] for p in A['pieces'] if p['controller'] == who) == sum(sum(g['stages']['final']['scores'][g['newSeat'] if who == 'new' else 1-g['newSeat']][4:]) for g in A['games'])

page = '''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>v2 首轮衔接为何没提高终局分 · 50 局离线诊断</title>
<style>:root{color-scheme:dark}body{font:15px/1.75 system-ui;background:#0c1626;color:#dfe9f7;max-width:1350px;margin:32px auto;padding:0 20px}h1{font-size:28px}h2{margin-top:32px;font-size:21px}h3{font-size:17px}a{color:#8acaff}.lead{font-size:18px;background:#182941;padding:20px;border-radius:10px}.muted{color:#a2b4cc}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;font-size:13px}th,td{padding:7px;border-bottom:1px solid #314056;text-align:right;white-space:nowrap}th:first-child,td:first-child{text-align:left}svg{width:100%;max-height:300px}svg text{fill:#a2b4cc;font-size:12px}details{padding:10px 0}summary{cursor:pointer}code{color:#b6e2ef}.actions{white-space:normal;min-width:300px}p{max-width:1100px}</style>
<h1>v2 首轮衔接为何没提高终局分</h1><p class="lead">首轮人物确实提前派出，首轮家臣也有后续晋升；但人物数量优势被追回，第二轮补资源更多，第三轮得分增长落后。下一处优先检查已满足衔接资格后的收益搜索和预算分配。</p>
<p>范围：只重放原 50 局完整存档并分析保存的候选统计。没有新增对局、AI 搜索或训练，默认版未改。所有合法转移及七项得分由冻结 C++ 核心计算；TS/Python 只做分组、统计与展示。</p>
<p><a href="terminal-score-components.csv">全部终局七项得分（100 行）</a> · <a href="stage-score-components.csv">全部阶段七项得分（600 行）</a> · <a href="piece-followthrough.csv">每个人物的后续进展</a> · <a href="macro-followthrough.csv">全部 900 个整动</a> · <a href="analysis.json">完整数据及候选日志摘录</a></p>'''

page += '<h2>1. 分差在哪一轮出现</h2><p>绿色为 v2，橙色为默认版。中途分数是按当时局面计算的终局投影分，不能把首轮投影领先当成已经锁定的优势。</p>'
page += line_chart([(NAMES[w], c, [s['meanTotal'] for s in S[w]['stages']]) for w, c in [('new', '#49d7c3'), ('old', '#ffb66e')]], ['开局', '首轮末', '二轮初', '二轮末', '三轮初', '终局'], '阶段平均投影分与终局得分')
page += table(['阶段', 'v2 平均分', '默认平均分', 'v2−默认', '25 组换座种子分差的近似 95% 区间'], [[STAGES[k], S['new']['stages'][i]['meanTotal'], S['old']['stages'][i]['meanTotal'], stage_diffs[i]['mean'], ' ～ '.join(f'{x:.2f}' for x in stage_diffs[i]['approximate95PercentInterval'])] for i, k in enumerate(A['stageKeys'])])
page += '<p>第二轮开始至第三轮开始，v2 增长 16.22 分，默认增长 16.36 分。第三轮 v2 增长 25.74 分，默认增长 28.10 分，差 2.36 分。不能直接归因于第三轮搜索代码：双方此时用相同默认搜索，但承接的局面不同。</p>'
page += table(['终局得分项', 'v2', '默认', '差值'], [[name, S['new']['stages'][-1]['meanScores'][i], S['old']['stages'][-1]['meanScores'][i], S['new']['stages'][-1]['meanScores'][i]-S['old']['stages'][-1]['meanScores'][i]] for i, name in enumerate(A['scoreLabels'])])

page += '<h2>2. 人物是提前派出，后续总量没有增加</h2>'
page += table(['阶段', 'v2 人物/局', '默认人物/局', 'v2 家臣/武士/园丁', '默认家臣/武士/园丁'], [[STAGES[k], sum(S['new']['stages'][i]['meanPeople']), sum(S['old']['stages'][i]['meanPeople']), ' / '.join(f'{x:.2f}' for x in S['new']['stages'][i]['meanPeople']), ' / '.join(f'{x:.2f}' for x in S['old']['stages'][i]['meanPeople'])] for i, k in enumerate(A['stageKeys']) if k in ['round2Start', 'round3Start', 'final']])
page += table(['轮', 'v2 主行动/150', '默认主行动/150', 'v2 纯资源/150', '默认纯资源/150', 'v2 新家臣/武士/园丁', '默认新家臣/武士/园丁', 'v2/默认晋升层数'], [[i+1, S['new']['rounds'][i]['main'], S['old']['rounds'][i]['main'], S['new']['rounds'][i]['resource'], S['old']['rounds'][i]['resource'], '/'.join(map(str, S['new']['rounds'][i]['newPeople'])), '/'.join(map(str, S['old']['rounds'][i]['newPeople'])), f"{S['new']['rounds'][i]['promotedLevels']}/{S['old']['rounds'][i]['promotedLevels']}"] for i in range(3)])
page += '<p>包含首轮庭园结算，v2 第二轮开始已有 165 个人物，默认 116 个；后续新增分别为 306 和 355 个，终局双方都是 471 个。v2 首轮多推进 50 个整动，后两轮少推进 21 个整动。完整行动次数与人物数量不是一回事：一动可能多次派遣/晋升。</p>'
page += table(['第二轮初库存（每局均值）', 'v2', '默认', '差值'], [[name, S['new']['stages'][2]['meanResources'][i], S['old']['stages'][2]['meanResources'][i], S['new']['stages'][2]['meanResources'][i]-S['old']['stages'][2]['meanResources'][i]] for i, name in enumerate(['粮', '铁', '珍珠母', '钱币', '印章'])])
page += '<p>首轮更早消耗资源、第二轮更常筹备，与“提前派出后需要补充库存”的解释一致；这些存档不能证明每次资源消耗就是后续落分的原因。</p>'

page += '<h2>3. 不是首轮家臣普遍闲置；额外人物主要是武士</h2>'
page += table(['首轮派出（含首轮结算）', 'v2 数量', '默认数量', 'v2 终局本项分/人', '默认终局本项分/人', 'v2/默认后续轮晋升家臣'], [[KINDS[kind], *(next(c for c in S[w]['cohorts'] if c['bornRound']==1 and c['kind']==kind)['pieces'] for w in ['new','old']), *(next(c for c in S[w]['cohorts'] if c['bornRound']==1 and c['kind']==kind)['meanFinalOwnComponentScore'] for w in ['new','old']), '53/50' if kind=='courtier' else '—'] for kind in ['courtier','warrior','gardener']])
page += '<p>v2 首轮的 65 个家臣都晋升过，37 个最终到顶层；默认首轮 59 个家臣也都晋升过，30 个到顶层。两边首轮家臣的终局家臣分/人都是约 7.58，不能把问题概括成“只进门不晋升”。</p>'
page += table(['武士出生轮', '版本', '数量', '位置倍率均值', '位置成本均值', '倍率1/倍率2数量'], [[r['bornRound'], NAMES[r['controller']], r['pieces'], r['meanYardValue'], r['meanCost'], f"{r['valueDistribution'].get(1,0)}/{r['valueDistribution'].get(2,0)}"] for r in warrior_locations])
page += '<p>首轮额外 29 个武士全部来自倍率 1 的位置：v2 为 44 个，默认为 15 个；倍率 2 均为 4 个。它们依然产生终局分和落子奖励，不能据此判定走错。首轮武士终局本项分/人较低，是较低位置倍率及最终入城家臣数量共同关联的结果。</p><p class="muted">“本项分/人”使用 C++ 移除该人物后的计分差。家臣只归属家臣分，武士归属武士分，避免协同项重复计分；不包含卡片、资源、灯笼、立即奖励或重复庭园收益，因此不是人物的完整生命周期价值。</p>'

page += '<h2>4. 日志与代码指向：收益没有充分参与搜索分配</h2>'
page += '<p><code>openingAllowed</code> 用证书保护当前人物行动；<code>openingBest</code> 在衔接等级相同时比较条件终局收益，这两个步骤没有发现资格被收益推翻。值得先改的是 <code>openingSelect</code>：UCB 主项只有衔接覆盖率和探索项，收益只在 UCB 数值完全相同时破同分。即使候选都已充分衔接，收益高的候选也不会因此得到更多搜索预算。</p>'
page += table(['查询类别', '查询数', '同节点多个全衔接候选', '其中访问数最大最小仅差≤1'], [[{'draft':'选牌','diceStart':'首轮整动起点','afterMainOrSettlement':'已完成主行动/结算'}[r['kind']], next(x['queries'] for x in A['searchSummary'] if x['kind']==r['kind']), r['multiFullyLinkedQueries'], r['visitRangeAtMostOne']] for r in full_sampling])
page += '<p>在 50 次选牌中，42 次存在满足当前资格、但保存的条件收益高于最终选择的候选。它们仍可能因为“所有已观察续弈均完整衔接”的要求或更低覆盖率被排后。这是有意的优先级，不是代码没生效；不同候选的样本和条件也不同，不能把估值差当作真实可追回分数。</p>'
page += table(['首轮自己的第几动', '保存的所选条件收益均值（终局分差）', '真实终局分差均值', '估计−实际'], [[r['ownMove'], r['meanSavedConditionalProfit'], r['meanActualFinalDifference'], r['meanSavedConditionalProfit']-r['meanActualFinalDifference']] for r in prediction])
page += '<p>保存的续弈估值整体偏乐观。但它来自隐藏情景、特定衔接条件与续弈策略，实际对手及后续搜索不同，所以这只能定位估值/分布偏差，不能单凭误差认定神经价值已经能解决问题。</p>'

page += '''<h2>5. 建议下一步先替换哪一处</h2>
<p><b>第一处放在 openingSelect 的预算分配：在满足同一衔接等级的合法候选中，让终局价值参与搜索。</b>保留当前主行动证书和“先衔接、后收益”的层次，把价值用于合格候选之间的比较，不新增职业、资源或特定点位的手工奖励。本次只定位和设计，不修改搜索、不跑实验。</p>
<p>需要保存的接口包括：公开局面及完整候选前缀、证书、已完成主行动标记、剩余首轮衔接统计、未加条件的终局收益和条件终局收益、各自样本数、整动剩余预算。可学习价值先替代合格候选内部的收益排序；策略随后用于候选先验与预算分配，仍保留不同合法首动作的覆盖。</p>
<p>学习标签分开：真实终局七项分及分差用于价值；剩余主行动是否实际兑现、哪些分支未证实用于可行性。<b>当前访问数不能直接归一化成策略强弱标签：同资格候选的访问近乎均匀，是预算分配方式的结果。</b>策略目标应来自价值参与后的合格候选排序或明确标注为估计的收益蒸馏。未选候选只有估计统计，不能拿所选路线的真实终局分充当它们的反事实真值。已有日志没有保存每条续弈样本和方差，暂不伪造置信度。</p>
<p>离线训练/验证按 25 个种子分组，换座两局必须进入同一组；不能按动作随机切分。同一旧存档比较当前排序和替换排序的候选覆盖、衔接违例、收益估计校准及每整动预算。离线指标通过后再单独设计 10 局初筛；本次不启动训练或新对局，也不据这 50 局选出最优职业规则。</p>'''

page += '<h2>6. 全部 50 局：逐项得分、阶段曲线、人物与完整行动</h2><p>原 50 份可重放存档全部保留。下列每局均列双方七项终局得分；不是只挑低分局。展开后可核对分差出现的位置。</p>'
for g in A['games']:
    seat = g['newSeat']
    final = g['stages']['final']
    diff = final['totals'][seat] - final['totals'][1-seat]
    page += f'<details><summary>第 {g["game"]} 局 · 种子 {g["seed"]} · v2 {final["totals"][seat]} : 默认 {final["totals"][1-seat]} · 分差 {diff:+}</summary>'
    page += '<p><a href="../opening-link-match-20261117-10s/replays/game-' + str(g['game']) + '.json">原始回放</a> · <a href="../opening-link-match-20261117-10s/games/game-' + str(g['game']) + '.json">原始完整候选与计时</a></p>'
    page += table(['版本/座位', *A['scoreLabels'], '总分'], [[f'{NAMES[w]}/{p}', *final['scores'][p], final['totals'][p]] for w,p in [('new',seat),('old',1-seat)]])
    page += line_chart([(NAMES[w], color, [g['stages'][k]['totals'][p] for k in A['stageKeys']]) for w,p,color in [('new',seat,'#49d7c3'),('old',1-seat,'#ffb66e')]], ['开局','首轮末','二轮初','二轮末','三轮初','终局'], f'第{g["game"]}局阶段得分')
    page += table(['版本', '人物', '出生轮', '终局本项分', '终局层', '晋升轮次'], [[NAMES[p['controller']], f"{KINDS[p['kind']]} {p['index']+1}", p['bornRound'], p['finalOwnComponentScore'], p['finalFloor'], '/'.join(str(e['round']) for e in p['promotions'])] for p in g['pieces']])
    page += '<div class="scroll"><table><tr><th>轮/动</th><th>版本</th><th>分类</th><th>新家臣/武士/园丁</th><th>晋升层</th><th>完整行动链</th></tr>'
    for m in g['macros']:
        page += '<tr>' + ''.join('<td>' + esc(x) + '</td>' for x in [f"{m['round']}/{m['turn']}",NAMES[m['controller']],m['category'],'/'.join(map(str,m['newPeople'])),m['promotedLevels']]) + '<td class="actions">' + esc(' → '.join(m['labels'])) + '</td></tr>'
    page += '</table></div></details>'

page += '<h2>校验与解释范围</h2>' + table(['校验项','结果'], [[k,v] for k,v in A['audit'].items()])
page += '<p class="muted">原始对局互相影响，换座也可能改变选牌顺序及对手行动。分组、人物队列和阶段投影是描述性分析，不是相同局面下替换动作的因果实验。没有凭存档推断“某动作一定更优”。</p></html>'
(OUT/'report.html').write_text(page)
summary = {'stageDifferences':stage_diffs,'warriorLocations':warrior_locations,'savedPredictionComparison':prediction,'qualifiedPoolSampling':full_sampling,'audit':A['audit'],'sourceFindings':{'firstReplacement':'openingSelect: value-guided allocation within the same linkage tier; keep current certificate eligibility','searchChanged':False,'newGames':0,'trainingRuns':0}}
(OUT/'summary.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2))
print(json.dumps(summary,ensure_ascii=False,indent=2))
