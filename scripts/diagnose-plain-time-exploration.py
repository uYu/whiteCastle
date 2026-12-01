"""Compare logged searches on identical pre-decision histories across swapped seats."""
import csv
import json
from pathlib import Path
from statistics import mean,median
import sys

root=Path('outputs/plain-15v10-20261119')
def get(name):return json.loads((root/name).read_text())
rows=[];all_roots=[];splitrows=[]
keys=['legalActions','generatedRoots','retainedRoots','candidates','worlds','active','eliminated','elapsedMs','nodes','reason']
for i in range(1,21,2):
    if not (root/f'games/{i+1}.json').is_file() or not (root/f'games/{i}.json').is_file():continue
    gs=[get(f'games/{k}.json') for k in [i,i+1]]
    acts=[get(f'replays/{k}.json')['actions'] for k in [i,i+1]]
    ds=[{x['step']:x for x in g['decisions']} for g in gs]
    starts=[{m['first'] for m in g['moves']} for g in gs]
    for g,dec,initial in zip(gs,ds,starts):
        for idx in initial:
            d=dec[idx]
            all_roots.append(dict(sec=15 if d['actor']==g['longSeat'] else 10,round=d['round'],**{k:d[k] for k in keys}))
    for j,(a,b) in enumerate(zip(*acts)):
        diff=a!=b
        if j in ds[0] and j in ds[1] and (j in starts[0] or diff):
            left,right=(0,1) if ds[0][j]['actor']==gs[0]['longSeat'] else (1,0)
            row={'seed':gs[0]['seed'],'step':j,'round':ds[0][j]['round'],'turn':ds[0][j]['turn'],'diceRoot':j in starts[0],'diverged':diff}
            for seat,sec in [(left,15),(right,10)]:
                for k in keys:row[f'{sec}_{k}']=ds[seat][j][k]
                row[f'{sec}_action']=json.dumps(acts[seat][j],ensure_ascii=False)
            rows.append(row)
            if diff:splitrows.append(row)
        if diff:break
def display(group,fields):
    for sec in [15,10]:
        print(sec,'n',len(group),'medians',{k:round(median(r[f'{sec}_{k}'] for r in group),1) for k in fields},'zero',sum(r[f'{sec}_worlds']==0 for r in group),'pruned',sum(r[f'{sec}_eliminated']>0 for r in group))
equal=[r for r in rows if r['diceRoot']]
print('Common fresh dice nodes, through first divergence');display(equal,['legalActions','retainedRoots','candidates','worlds','eliminated','active'])
print('num fixed retainedRoots',sum(r['15_retainedRoots']==r['10_retainedRoots'] for r in equal),'10/15 both <6',sum(max(r['15_worlds'],r['10_worlds'])<6 for r in equal),'10/15 both zero',sum(max(r['15_worlds'],r['10_worlds'])==0 for r in equal))
print('split roots')
for r in splitrows:print(r['seed'],r['diceRoot'],r['15_retainedRoots'],r['10_retainedRoots'],r['15_worlds'],r['10_worlds'],r['15_eliminated'],r['10_eliminated'])
print('All actual dice nodes')
for sec in [15,10]:
 rr=[r for r in all_roots if r['sec']==sec]
 for rd in [1,2,3]:
    group=[r for r in rr if r['round']==rd]
    print(sec,rd,len(group),{k:median(r[k] for r in group) for k in ['legalActions','retainedRoots','candidates','worlds','eliminated']},'zero',sum(r['worlds']==0 for r in group),'pruned',sum(r['eliminated']>0 for r in group))
if '--save' in sys.argv:
    with (root/'matched-searches.csv').open('w',encoding='utf-8-sig',newline='') as f:
        w=csv.DictWriter(f,fieldnames=rows[0].keys());w.writeheader();w.writerows(rows)
