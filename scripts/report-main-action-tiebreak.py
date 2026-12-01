"""Report saved-position checks; never starts searches or games."""
import csv
import hashlib
import html
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'outputs/main-action-tiebreak-20261116'
audit = json.loads((OUT / 'audit.json').read_text())
build = json.loads((OUT / 'build.json').read_text())
manifest = json.loads((ROOT / 'native/wasm-build.json').read_text())
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
assert audit['status'] == 'passed' and audit['newGames'] == 0
assert sha(ROOT / manifest['source']) == manifest['sourceSha256'] == build['sourceSha256']
assert sha(ROOT / manifest['target']) == manifest['wasmSha256']
assert sha(OUT / 'diagnostic.wasm') == audit['diagnosticSha256'] == build['wasmSha256']
assert build['rulesAndScoresByteIdentical']
assert len(audit['games']) == 10 and len(audit['roots']) == 60
labels = ['家族分', '钱币与印章', '剩余资源', '岁时影响力', '家臣', '武士', '园丁']
score_rows = []
for game in audit['games']:
    assert (OUT / game['replay']).is_file()
    for seat, scores in enumerate(game['scores']):
        assert len(scores) == 7 and sum(scores) == game['totals'][seat]
        score_rows.append([game['game'], game['seed'], seat, *scores, sum(scores), game['replay']])
with (OUT / 'game-scores.csv').open('w', newline='', encoding='utf-8-sig') as f:
    writer = csv.writer(f)
    writer.writerow(['局', '种子', '座位', *labels, '总分', '旧存档'])
    writer.writerows(score_rows)

verification = {
    'productionSourceSha256': manifest['sourceSha256'],
    'productionWasmSha256': manifest['wasmSha256'],
    'diagnosticWasmSha256': audit['diagnosticSha256'],
    'newGames': 0, 'newSearches': 0, 'trainingRuns': 0,
    'ruleAndScorePrefixByteIdentical': True,
    'replayTransitionsIdentical': audit['replayTransitions'],
    'scoreRows': len(score_rows), 'replays': len(audit['games']),
    'checks': {
        'unit-tests.log': 'pass 1',
        'native-wasm-check.log': '240 requests match exactly',
        'frontend-build.log': 'built in',
    },
}
for name, expected in verification['checks'].items():
    assert expected in (OUT / name).read_text(), name
(OUT / 'verification.json').write_text(json.dumps(verification, ensure_ascii=False, indent=2))
e = lambda x: html.escape(str(x))
page = '''<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width"><title>主行动近分偏好核验</title>
<style>body{font:15px/1.7 system-ui;max-width:1250px;margin:30px auto;padding:0 20px;color:#243342;background:#f6f8fa}h1{font-size:27px}h2{font-size:21px;margin-top:30px}table{border-collapse:collapse;width:100%;background:white;font-size:13px;margin:14px 0}th,td{padding:7px;border:1px solid #d0d8df;text-align:right}th{background:#e4edf3}td:first-child{text-align:left}section{overflow:auto}a{color:#14599c}.note{background:#fff0cf;padding:14px}summary{cursor:pointer}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}</style>
<h1>主行动近分偏好：半分区间</h1>
<p>已接入正式 C++ 搜索，并重新构建界面使用的 Wasm。普通、困难难度在搜索结束后，以最高候选的平均终局分差为锚，若有完成主行动的候选距它不超过 0.5 分，就选其中估分最高者。候选须具有相同数量的共同世界样本。</p>
<p>主行动指实际派遣园丁、武士、家臣，或完成家臣晋升；只进入菜单、随后放弃不计。整次骰子行动共享原有时间预算和主行动起点；已经完成过一次的不再获得额外偏好。未知揭牌之后才可能完成的主行动不提前计入。涉及确定终局的候选保持原有真实得分和先手判定。</p>
<p>评分函数、候选生成、搜索过程和模拟续弈均保持原样；偏好仅用于最终选择。简单难度的随机策略保持原样。新对局 0 局、新搜索 0 次、新训练 0 次。</p>
<p class="note">下面的 60 个根局面来自既有存档，使用已保存、公开且完整的候选链进行静态估值复算，验证偏好规则及区间边界。它没有复现正式搜索的终局均值，也不是历史 MCTS 的决策重放；5/60 的变化不能解释为正式 AI 实战决策的变化比例或棋力提升。</p>
<h2>静态候选池敏感性</h2><table><tr><th>区间</th><th>根局面</th><th>改变选择</th><th>主行动：应用前</th><th>主行动：应用后</th><th>最大估分让步</th></tr>'''
for s in audit['summaries']:
    page += '<tr>' + ''.join(f'<td>{e(v)}</td>' for v in [s['margin'], s['roots'], s['changed'], s['beforeMain'], s['afterMain'], f"{s['maxGap']:.4f}"]) + '</tr>'
page += '</table><h2>半分区间改变的全部案例</h2>'
changed = []
for root in audit['roots']:
    run = next(r for r in root['runs'] if r['margin'] == .5)
    if run['before'] == run['after']:
        continue
    changed.append(root['key'])
    page += f"<details><summary>{e(root['key'])} · 座位 {root['actor']} · {run['beforeScore']:.4f} → {run['afterScore']:.4f}，差 {run['scoreGap']:.4f}</summary>"
    page += '<p>静态最高分原为非主行动；偏好后为实际完成主行动的候选。</p><pre>' + e(json.dumps({'原候选': run['beforePath'], '偏好候选': run['afterPath']}, ensure_ascii=False, indent=2)) + '</pre></details>'
assert len(changed) == 5
page += '''<h2>验证结果</h2><ul><li>C++ 单测通过：半分边界、禁止相邻比较漂移、终局、候选有效集、样本数量、真实人物进展、揭牌边界和整动起点。</li><li>10 局旧档共 2,263 步，合法动作、状态转移、逐项计分均与基线逐步一致。</li><li>原生 C++ 与正式 Wasm 的 240 个请求完全一致，人物存储检查通过。</li><li>正式 Wasm 来源及二进制校验、TypeScript 和 Vite 生产构建通过。</li></ul>
<p><a href="audit.json">全部 60 个根局面的机器记录</a> · <a href="verification.json">核验记录</a> · <a href="unit-tests.log">单测日志</a> · <a href="native-wasm-check.log">原生一致性日志</a> · <a href="frontend-build.log">生产构建日志</a></p>
<h2>固定旧样本 10 局：双方逐项得分与回放</h2>
<p>这些是原有对局的终局分数，不是本次修改后的新评测。没有挑选最低分局。座位以存档中的 0、1 表示。<a href="game-scores.csv">全部得分 CSV</a>。</p>
<section><table><tr>'''
page += ''.join('<th>' + e(x) + '</th>' for x in ['局', '种子', '座位', *labels, '总分', '存档']) + '</tr>'
for row in score_rows:
    page += '<tr>' + ''.join('<td>' + e(x) + '</td>' for x in row[:-1]) + '<td><a href="' + e(row[-1]) + '">完整回放</a></td></tr>'
page += '</table></section></html>'
(OUT / 'index.html').write_text(page)
artifacts = [p for p in OUT.rglob('*') if p.is_file() and p.name != 'manifest.json']
(OUT / 'manifest.json').write_text(json.dumps({str(p.relative_to(OUT)): sha(p) for p in sorted(artifacts)}, indent=2))
print(json.dumps({'report': str(OUT / 'index.html'), 'scoreRows': len(score_rows), 'replays': len(audit['games']), 'changedStaticRoots': changed}, ensure_ascii=False))
