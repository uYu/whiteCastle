import csv
import html
import json
from collections import Counter
from pathlib import Path
from statistics import mean
from hashlib import sha256

out = Path('outputs/opening-prefix-paired-20261118')
original = Path('outputs/opening-select-value-20261118')
labels = ['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁']
versions = ['旧前缀','修改版前缀']
counts = Counter()
scores, summary, forks, replaylinks = [], [], [], []
joint = [[], []]
double = json.loads((out/'case22-double.json').read_text())
for path in sorted(out.glob('case-*.json'), key=lambda f:int(f.stem.split('-')[1])):
    c = json.loads(path.read_text())
    game, actor = c['game'], c['actor']
    replaylinks.append(f'<a href="{path.name}">{game}</a>')
    for pair in c['pairs']:
        both = True
        flags = []
        for v,b in enumerate(pair['branches']):
            moves = [m for m in b['moves'] if m['actor']==actor]
            assert all((m['main'] or m['feasibility']['status'] in ['yes','no']) for m in moves)
            flags.append(all(m['main'] for m in moves))
            scores.extend([[game,c['seed'],pair['salt'],c['same'],versions[v],seat,seat==actor,*row,sum(row)] for seat,row in enumerate(b['scores'])])
            for f in b.get('forks',[]):
                hit = f['found']
                forks.append([game,pair['salt'],versions[v],f['own'],f['tested'],hit['within'] if hit else '',hit['original']['label'] if hit else '',hit['alternative']['label'] if hit else '单步替换未找到'])
        if not c['same']:
            counts[tuple(flags)] += 1
            if all(flags):
                for v,b in enumerate(pair['branches']):
                    joint[v].append(b['scores'][actor])
        summary.append([game,c['seed'],pair['salt'],c['same'],*flags,*[sum(b['scores'][actor]) for b in pair['branches']]])
assert len(scores)==800 and sum(counts.values())==116
def csvfile(name,head,rows):
    with (out/name).open('w',encoding='utf-8-sig',newline='') as stream:
        writer=csv.writer(stream);writer.writerow(head);writer.writerows(rows)
csvfile('scores.csv',['旧局','种子','共同情景','相同前缀','方案','座位','选牌方',*labels,'第二轮初总分'], scores)
csvfile('pairs.csv',['旧局','种子','共同情景','相同前缀','旧版三动','修改版三动','旧版选牌方投影','修改版选牌方投影'],summary)
csvfile('forks.csv',['旧局','共同情景','方案','第几动','已试替换数','该整动第几步','实际选择','可恢复的选择'],forks)
def tab(head,rows):
    esc=lambda v:html.escape(str(v))
    return '<table><thead><tr>'+''.join('<th>'+esc(x)+'</th>' for x in head)+'</tr></thead><tbody>'+''.join('<tr>'+''.join('<td>'+esc(x)+'</td>' for x in row)+'</tr>' for row in rows)+'</tbody></table>'
averages=[[mean(row[i] for row in data) for i in range(7)] for data in joint]
metrics=list(zip(labels+['总分'],*(r+[sum(r)] for r in averages)))
report='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>旧开局配对对照</title><style>body{max-width:1150px;margin:32px auto;font:16px/1.65 system-ui}table{border-collapse:collapse}td,th{padding:5px 10px;border-bottom:1px solid #ccc;text-align:left}a{margin-right:6px}</style><h1>开局前缀与第三动衔接</h1>
<p>21 个相同前缀先通过 84 个共同情景的逐步一致性检查。其余 29 个不同前缀在原存档牌序及三次固定重排下比较，共 116 对。每对起始骰子、牌序和随机数状态相同，双方复用同一套确定性 C++ 行动链搜索。选牌方优先接上当动人物，对手按局面估值选择。分歧后各自按实际局面应对。固定工作量用于复现，实战 10 秒胜率须另行评估。</p>
<p>旧前缀 104/116 三动全部衔接，修改版 102/116。共同成功 95 对，只有旧版成功 9 对，只有修改版成功 7 对，双方都断 5 对。每个开局重复四个情景，不能当作 116 个独立开局。</p>
<h2>第三动无路的配对</h2><p>第三动开始时按共同牌序枚举合法行动直至找到人物或走完搜索树，第 15 局有两次枚举触及上限，两条实际执行路径都完成人物，补齐了可行性见证。逐个改变当事方前两动中的一个合法选择，保留此前实走历史，再交给同一策略续走；每一动从后向前找第一个能恢复三动的替换。因此找到的是具体可复现的修复，不能直接解释为唯一原因。</p>
<p>旧版的 12 个断点都可单改第二动恢复。修改版的 14 个断点中，第 30 局的 2 个可单改第二动，第 21、39 局共 8 个可单改第一动，第 22 局的 4 个需要在本次试过的方案中联改两动。全部修复均独立重放，公共执行策略在第三动实际派出或晋升了人物。</p>'''
report+=tab(['旧局','情景','方案','改变第几动','试过的替换','动作内步序','实际选择','替换为'],forks)
report+=tab(['第22局共同情景','第一动内原选择','第一动替换','第二动内原选择（改完第一动后）','第二动替换'],[[r['salt'],*r['result']['first'],*r['result']['second']] for r in double])
report+='<h2>双方三动都衔接的 95 对</h2>'+tab(['选牌方第二轮初分项','旧前缀平均','修改版平均','配对差值'],[[k,f'{a:.3f}',f'{b:.3f}',f'{b-a:+.3f}'] for k,a,b in metrics])
report+='<p><a href="scores.csv">所有配对双方逐项得分</a><a href="pairs.csv">每对三动结果</a><a href="forks.csv">逐步替换</a><a href="case22-double.json">第 22 局双步修复</a><a href="fork-verification.json">修复后的第三动实走</a><a href="../opening-select-value-20261118/report.html">原 50 局终局细则与回放</a></p><h2>逐局开局动作记录</h2><p>记录含情景、两边动作、整动开始资源和骰子、人物可行路径、第二轮初双方七项计分。按旧局号打开。</p>'+ ' '.join(replaylinks)+'</html>'
(out/'report.html').write_text(report)
build=json.loads((original/'build.json').read_text())
for p,key in [('native/white_castle.cpp','productionSourceSha256'),('src/game/wasm/white-castle.wasm','productionWasmSha256')]:
    assert sha256(Path(p).read_bytes()).hexdigest()==build[key]
print(metrics)
