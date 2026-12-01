"""Summarize matched first-die interventions at the start of round two."""
import csv
import json
from html import escape
from pathlib import Path

folder = Path("outputs/first-die-match-20261119/gate")
protocol = json.loads((folder / "protocol.json").read_text())
actor = protocol["self"]
labels = ["家族分", "钱币与印章", "剩余资源", "岁时影响力", "家臣", "武士", "园丁"]
score_rows = []
body = []
for opp, opponent in [("fixed", "固定续走"), ("default", "冻结默认")]:
    for arm, die in [("black", "墨黑 3"), ("white", "象牙 5")]:
        filename = f"{opp}-{arm}.json"
        if not (folder / filename).exists():
            continue
        run = json.loads((folder / filename).read_text())
        own_moves = [m for m in run["moves"] if m["actor"] == actor]
        body.append(f'<h2>{opponent} · {die}</h2>')
        for i, m in enumerate(own_moves, 1):
            body.append(f'<p>第 {i} 动　'+escape(" → ".join(m["labels"]))+'　'+("✓" if m["main"] else "×")+'</p>')
        body.append(f'<p>第三动可达性　{run["reach"]["value"]}　合法转移检查数　{run["reach"]["expanded"]}</p>')
        body.append('<table><tr>'+''.join('<th>'+s+'</th>' for s in ['座位', *labels, '投影总分'])+'</tr>')
        for seat, scores in enumerate(run["scores"]):
            role = "试验方" if seat == actor else "对手"
            row = [role, *scores, sum(scores)]
            score_rows.append([opponent, die, *row])
            body.append('<tr>'+''.join('<td>'+str(v)+'</td>' for v in row)+'</tr>')
        body.append(f'</table><p><a href="{filename}">开局动作、双方计分和回放</a></p>')
with (folder / "scores.csv").open("w", encoding="utf-8-sig", newline="") as f:
    w = csv.writer(f)
    w.writerow(["对手策略", "试验方首骰", "座位", *labels, "第二轮初投影总分"])
    w.writerows(score_rows)
page = ['<!doctype html><meta charset="utf-8"><title>第 22 局首骰验证</title>',
        '<style>body{max-width:920px;margin:40px auto;font:16px/1.6 system-ui}td,th{padding:4px 8px;border-bottom:1px solid #ddd}</style>',
        '<h1>第 22 局首骰验证</h1><p>原牌序、同一座位、选牌前缀 #17。两种对手从共同分叉点开始自主应对。搜索每整动 10 秒。所有分支止于第二轮初。</p>',
        f'<p>完成 {len(score_rows)//2}/4 个分支。<a href="protocol.json">共同初始状态与核心指纹</a> · <a href="scores.csv">双方七项计分</a></p>', *body]
(folder / "report.html").write_text("".join(page))
