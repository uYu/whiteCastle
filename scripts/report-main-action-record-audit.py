"""Render an evidence audit of existing records, without any AI searches."""
import hashlib
import html
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'outputs/main-action-record-audit-20261116'
MATCH = ROOT / 'outputs/main-action-match-20261116'
a = json.loads((OUT / 'analysis.json').read_text())
s = a['summary']
labels = ['家族分', '钱币与印章', '剩余资源', '岁时影响力', '家臣', '武士', '园丁']
e = lambda x: html.escape(str(x))
rows = lambda xs: ''.join('<tr>' + ''.join('<td>' + e(v) + '</td>' for v in row) + '</tr>' for row in xs)
assert 'pass 1' in (OUT / 'helper-unit-test.log').read_text()
assert s['newGames'] == s['newSearches'] == s['newRollouts'] == 0
assert s['opening']['actualMain'] == s['opening']['publicMain'] == 21
assert len(a['games']) == 10
page = '''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>半分偏好：十局记录审计</title><style>body{font:15px/1.7 system-ui;max-width:1450px;margin:30px auto;padding:0 20px;color:#243342;background:#f6f8fa}h1{font-size:27px}h2{font-size:21px;margin-top:30px}table{border-collapse:collapse;width:100%;background:white;font-size:13px;margin:14px 0}th,td{padding:7px;border:1px solid #d0d8df;text-align:right}th{background:#e4edf3}td:first-child{text-align:left}section{overflow:auto}a{color:#14599c}.note{background:#fff0cf;padding:14px}pre{white-space:pre-wrap;overflow-wrap:anywhere}summary{cursor:pointer}</style>
<h1>半分主行动偏好：只审计既有十局记录</h1>
<p class="note">结论：没有发现接错 Wasm、首轮绕过最终判断或实际人物链全部漏标的问题。但原日志缺少最终候选的估分、主行动标记及改选编号，不能确定是 0.5 分太小，还是最终池中缺少合格人物候选，也不能恢复真实命中次数。不能把“最终动作相同”直接写成“偏好从未命中”。</p>
<p>本次新增对局 0 局、新搜索 0 次、新 rollout 0 次、新训练 0 次。C++ 重放既有的完整动作链；诊断构建的 AI choose 接口直接拒绝，时钟接口如被调用就抛错。正式源码、正式 Wasm、阈值和原十局存档均未修改。</p>
<h2>可以确认什么</h2><table><tr><th>核查项</th><th>证据</th><th>结论边界</th></tr>
<tr><td>是否接错版本</td><td>原协议、归档源码、Wasm、runner 与全部文件哈希核对一致；两个独立实例分别加载 before/after</td><td>已排除两边误用同一二进制和当前二进制过期</td></tr>
<tr><td>首轮是否直接缓存或无样本返回</td><td>新版 30 次起手均 cacheHit=0、worlds&gt;0、active&gt;0、reason=3；完成 13–176 批</td><td>结合归档控制流，30 次都满足最终偏好调用入口；这是推导，原日志没有专门的调用计数器</td></tr>
<tr><td>样本数量是否导致比较被拒绝</td><td>源码仅在所有 active 候选完成同一批后统一提交样本，剪枝只删除候选</td><td>在此路径中，剩余 active 候选的样本数应相同；逐候选样本数没有另存</td></tr>
<tr><td>是否误触终局保护</td><td>首轮 planTurn 在完成本次行动后即停止，不可能到真实第三轮终局</td><td>首轮不能用终局保护解释无变化；原终局保护保留</td></tr>
<tr><td>主行动识别是否坏了</td><td>重放新版实际走出的首轮 21 条人物链，21 条全部标记正确；整场 60 条人物链全部标记正确</td><td>只核查已走出的链，没有恢复未选候选的原始标记</td></tr>
<tr><td>半分是否被整数截断</td><td>阈值、均分和比较均为 double；半分边界、区间外、终局和样本数量等单测通过</td><td>函数可执行正确的半分比较；单测不是原十局的命中日志</td></tr>
</table>'''
page += '<h2>全部新版骰子选择的返回路径</h2><table><tr><th>路径</th><th>次数</th></tr>'
page += rows([
    ['总调用（含链内小选择）', s['newVersionDiceCalls']],
    ['缓存计划返回', s['cacheReturns']],
    ['源码与日志推得到达最终偏好入口', s['finalPreferenceCallsInferred']],
    ['确定终局直接比较', s['exactTerminalReturns']],
    ['唯一可用动作返回', s['soleActionReturns']],
]) + '</table><p>链内大量缓存命中是复用整动计划的预期行为。不能用 724 次缓存返回，推断首轮 30 次完整行动没有执行最终候选比较。</p>'
page += '''<h2>为什么还不能说“半分太小”</h2><p>首轮有 21 次实际完成人物推进、4 次只拿资源、5 次其他进展。对剩下 9 次非主行动，最终池里是否还有“主行动标记为真、样本数相同、均分距最高分 ≤ 0.5”的候选，没有被记录。按源码，只要满足这些条件且无终局保护，函数就会选择其中均分最高者。</p><p>因此，差值超过 0.5、人物路线在候选生成或后续剪枝中退出、人物候选的主行动只发生在未知揭牌之后，都是现有记录无法分开的解释。它们是待排查分支，不是已确认原因。实际人物链的识别通过，也不能证明所有未选链当时都标记正确。</p>
<p>此外，日志只记下本次返回的一个动作。偏好可能改变完整计划或内部候选编号，却返回相同的第一个动作；若计划在揭牌后重新搜索，最终真实路径也可能相同。没有改选前后编号及完整候选链，无法计数。这种解释只说明不能以动作一致推断零命中，不能据此声称它实际发生过。</p>
<h2>首轮 4 次只拿资源：逐例证据</h2><table><tr><th>局</th><th>本方第几动</th><th>共同样本批次</th><th>最终剩余候选</th><th>最佳人物候选差值</th><th>实际链</th></tr>'''
page += rows([[r['game'],r['turn']//2+1,r['worlds'],r['active'],'未记录',' → '.join(r['descriptions'])] for r in s['openingNoMain'] if r['category']=='只拿资源'])
page += '</table><p>这四次分别剩 2、2、12、24 个候选，不是“只剩一个候选所以没比较”；但剩余候选中有几个是合格人物链，仍未知。采样批次数不能替代人物候选分差。</p>'
page += '<h2>全部 30 个新版首轮根局面</h2><table><tr><th>局</th><th>本方第几动</th><th>实际分类</th><th>实际人物推进</th><th>公开前缀主行动标记</th><th>样本批次</th><th>最终候选数</th><th>入口判定（推导）</th></tr>'
page += rows([[r['game'],r['turn']//2+1,r['category'],r['actualMain'],r['publicMain'],r['diagnostics']['worlds'],r['diagnostics']['active'],'满足'] for r in a['records'] if r['version']=='after' and r['round']==1]) + '</table>'
page += '''<h2>日志缺口与下一次应保存的字段</h2><p>原日志的 15 个字段记录了候选数量、批次、耗时和缓存等汇总；没有以下字段：数值最高候选编号与均分、最佳合格人物候选编号与均分、两者分差、active 人物候选数量、每个候选样本数、偏好前后选中编号和跳过原因。之前未保存这些字段，导致本轮无法回答最关键的阈值问题。</p>
<p>已整理最小补充记录结构 <a href="required-trace-fields.json">required-trace-fields.json</a>。先补候选与偏好日志，再在同一份最终候选池上离线比较不同阈值，即可区分“无候选”“标记被揭牌边界挡住”“分差太大”“已是主行动”“实际改选但首动作相同”。本次只写出结构，没有改正式日志或跑新搜索。</p>
<p>先前静态候选池中 5/60 改选，使用的是另一批保存候选的静态估值，不是这十局正式搜索的平均终局分差，不能拿来补出本轮缺失的分差。</p>
<p><a href="analysis.json">完整机器审计</a> · <a href="build.json">诊断构建来源</a> · <a href="helper-unit-test.log">函数边界单测</a> · <a href="../main-action-match-20261116/index.html">原十局对照报告</a></p>
<h2>同一十局：全部双方逐项计分及回放</h2><p>以下仍是原十局终局分数，没有新对局，也没有重新估计得分。<a href="game-scores.csv">全部得分 CSV</a>。</p><section><table><tr><th>局</th><th>种子</th><th>版本</th>'''
page += ''.join('<th>'+label+'</th>' for label in labels) + '<th>总分</th><th>存档</th></tr>'
for g in a['games']:
    assert (OUT / g['replay']).is_file()
    for p in g['players']:
        assert sum(p['score']) == p['total']
        row = [g['number'],g['seed'],'新版' if p['version']=='after' else '基线',*p['score'],p['total']]
        page += '<tr>'+''.join('<td>'+e(v)+'</td>' for v in row)+'<td><a href="'+e(g['replay'])+'">完整回放</a></td></tr>'
page += '</table></section></html>'
(OUT / 'required-trace-fields.json').write_text(json.dumps({
    'status':'design only, not enabled in production',
    'search': ['seed','round','turn','actor','statePublicHash','macroInitialSignature','entryReason','margin','numericBestIndex','preferredIndex','guardReason'],
    'everyFinalActiveCandidate':['index','rootAction','publicPlanPrefix','firstRevealIndex','mainActionFlag','mainActionBeforeCurrentCall','terminal','samples','sum','mean'],
    'derived':['activeMainCount','bestMainIndex','bestMainMean','gapToNumericMaximum','changedIndex','changedFirstAction','changedPlanPrefix'],
    'offlineThresholdSweep':'Use the same recorded candidate pool, flags, means and guards; do not rerun search to infer original thresholds.',
},ensure_ascii=False,indent=2))
(OUT / 'index.html').write_text(page)
manifest = {str(p.relative_to(OUT)):hashlib.sha256(p.read_bytes()).hexdigest() for p in OUT.rglob('*') if p.is_file() and p.name!='manifest.json'}
(OUT / 'manifest.json').write_text(json.dumps(manifest,indent=2))
print(json.dumps({'report':str(OUT/'index.html'),'oldGames':10,'scoreRows':20,'newGames':0,'newSearches':0},ensure_ascii=False))
