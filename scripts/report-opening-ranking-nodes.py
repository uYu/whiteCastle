"""Summarize frozen op6 decisions on the known repairs, including cache ownership."""
import csv
import html
import json
from pathlib import Path

out = Path('outputs/opening-ranking-20261119/nodes')
rows = json.loads((out/'summary.json').read_text())
assert len(rows) == 12
header = ['旧局','情景','修复点','目标步(0起)','父搜索步(0起)','可选修复','同前序的修复边/合格/有样本','修复边访问数/全衔接数','所选编号','所选访问/全接','执行时来源','是否选修复']
details = []
for row in rows:
    owner = row['parents'][-1]
    assert owner['chosenActuallyMatchesPrefix']
    edges = owner['match']
    chosen = owner['chosen']
    details.append([row['game'],row['salt'],row['id'],row['step'],owner['step'],row['desired'],
        f"{len(edges)}/{len(owner['eligible'])}/{sum(e['n']>0 for e in edges)}",
        '、'.join(f"#{e['i']} {e['n']}/{e['F']}" for e in edges) or '无',
        chosen['i'],f"{chosen['n']}/{chosen['F']}",row['mode'],row['targetMatches']])
with (out/'targets.csv').open('w',encoding='utf-8-sig',newline='') as stream:
    writer=csv.writer(stream);writer.writerow(header);writer.writerows(details)
natural_file=out/'unforced.json'
natural=json.loads(natural_file.read_text()) if natural_file.exists() else []
with (out/'unforced-scores.csv').open('w',encoding='utf-8-sig',newline='') as stream:
    writer=csv.writer(stream)
    writer.writerow(['旧局','情景','座位','选牌方','选牌方三动衔接','家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁','第二轮初投影总分'])
    for b in natural:
        for seat,score in enumerate(b['scores']):
            writer.writerow([b['game'],b['salt'],seat,seat==b['rootActor'],sum(m['main'] for m in b['moves']),*score,sum(score)])
def table(head, data):
    return '<table><thead><tr>'+''.join(f'<th>{html.escape(str(x))}</th>' for x in head)+'</tr></thead><tbody>'+''.join('<tr>'+''.join(f'<td>{html.escape(str(x))}</td>' for x in row)+'</tr>' for row in data)+'</tbody></table>'

report="""<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>历史修复选择的父搜索节点</title><style>body{font:15px/1.7 system-ui;max-width:1400px;margin:30px auto}td,th{padding:6px;border-bottom:1px solid #ccc}table{border-collapse:collapse}</style><h1>第 21、22 局修复路径在真实 op6 内的位置</h1><p>冻结的修改版 op6 使用固定虚拟时钟，每次时钟调用推进 0.004 毫秒。首次己方取骰从空树开始，随后保留树与当前整动的剩余预算。节点对齐时强制经过固定执行探针的历史，标出实际返回的动作及缓存。比较条件包括精确动作顺序和目标选择；动作交换等价路线需要额外检查。三次重排重现相同公开状态的节点不构成独立证据。</p>"""
report+=table(header,details)
report+="<p>第 21 局强制固定历史后，第 7 步的父节点已几乎耗尽预算。原牌序中重放成功的城内奖励分支未生成；三个固定重排中的选粮修复边有资格但采样为零。第 22 局选粮两次的整条链与第二动的珊瑚 2 园丁路线均生成且有资格。两条边的原始全接样本均为零，访问少于选中对手边，覆盖率在收益比较之前已落后。沿强制历史出现的缓存选择不代表 op6 自主执行会走到同一状态。</p>"
report+="<h2>固定开局前缀后由冻结修改版自主走完第一轮</h2>"+table(['旧局','情景','首次与固定路径分歧(0起)','自身三动','第二轮初七项分（选牌方）'], [[b['game'],b['salt'],b['firstDifference'],'/'.join('接' if m['main'] else '断' for m in b['moves']),'/'.join(map(str,b['scores'][b['rootActor']]))] for b in natural])
checks_file=out/'checks.json'
if checks_file.exists():
    cs=json.loads(checks_file.read_text())['summary']
    report+=table(['旧局','情景','第三动可行性','C++ 枚举转移'],[[r['game'],r['salt'],r['thirdReach']['status'],r['thirdReach']['expanded']] for r in cs])
    report+='<p>第 22 局原牌序自主第一动选墨黑 3 → 城外家臣/武士，随后选象牙 4 → 月之间。已指定先派园丁并选粮的条件根位于另一条路径，第 30 步的候选 #16 只用于该条件根的预算对照。</p>'
report+='<p><a href="targets.csv">修复点明细</a> · <a href="unforced-scores.csv">自主执行双方逐项得分</a> · <a href="unforced.json">自主执行动作与计时</a> · <a href="summary.json">全部父节点与资格日志</a></p></html>'
(out/'report.html').write_text(report)
