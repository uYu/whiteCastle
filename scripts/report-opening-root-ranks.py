"""Compare archived root ranking with the same fixed policy in shared worlds."""
import csv
import json
from pathlib import Path
from statistics import mean

out = Path('outputs/opening-ranking-20261119/roots')
records = json.loads((out/'results.json').read_text())['records']
labels = ['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁']
ranks, scores, paired = [], [], []
for record in records:
    game, prefix, actor = (record[k] for k in ['game','id','actor'])
    options = [other for other in records if other['game']==game]
    here = record['worlds']
    success = [all(w['own']) for w in here]
    row = [game,prefix,' → '.join(record['labels']),sum(success[:4]),sum(success[4:])]
    for variant in ['old','new']:
        edge = record['saved'][variant]
        assert edge['visits']>0
        def ranking(e):
            return (e['linked']==e['visits'],e['coverage'],e['conditional'],e['visits'])
        position = 1+sum(ranking(other['saved'][variant])>ranking(edge) for other in options)
        if edge['chosen']: assert position==1
        row += [position,edge['chosen'],edge['visits'],edge['linked'],edge['coverage'],edge['conditional']]
    ranks.append(row)
    for world in here:
        for seat,components in enumerate(world['scores']):
            scores.append([game,prefix,world['salt'],seat,actor==seat,all(world['own']),*components,sum(components),world['replay']])
    for other in options:
        if other['id']<=prefix: continue
        for split,sl in [('复现',slice(0,4)),('新牌序',slice(4,12))]:
            pairs=list(zip(here[sl],other['worlds'][sl],strict=True))
            assert all(a['salt']==b['salt'] for a,b in pairs)
            both=[(a['scores'][actor],b['scores'][actor]) for a,b in pairs if all(a['own']) and all(b['own'])]
            if both:
                averages=[[mean(a[s][i] for a in both) for i in range(7)] for s in (0,1)]
                paired.append([game,prefix,other['id'],split,len(both),*averages[0],sum(averages[0]),*averages[1],sum(averages[1])])
def dump(name,header,rows):
    with (out/name).open('w',encoding='utf-8-sig',newline='') as f:
        writer=csv.writer(f);writer.writerow(header);writer.writerows(rows)
dump('ranking.csv',['旧局','前缀编号','完整选牌前缀','旧情景成功数/4','新情景成功数/8',*[v+k for v in ['旧版','修改版'] for k in ['原搜索排名','选中','访问数','三动完整样本数','平均衔接覆盖','条件终局分差']]],ranks)
dump('scores.csv',['旧局','前缀编号','情景','座位','选牌方','三动全接上',*labels,'第二轮初总分','回放'],scores)
dump('joint-success.csv',['旧局','A编号','B编号','情景组','共同成功数',*['A'+k for k in labels+['总分']],*['B'+k for k in labels+['总分']]],paired)
assert len(ranks)==32 and len(scores)==768
print([(r[0],r[1],r[2],r[3],r[4]) for r in paired])
