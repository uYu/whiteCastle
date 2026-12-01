"""Validate exchanged seats and publish the nine-action local match monitor."""
import csv
import json
import sys
import time
from datetime import datetime
from pathlib import Path
from statistics import mean

official='--official' in sys.argv
root=Path('outputs/default-15v10-20261119' if official else 'outputs/plain-15v10-20261119')
def load(path):return json.loads(path.read_text())
def atomic(path,s):
    tmp=path.with_suffix('.new');tmp.write_text(s);tmp.replace(path)
def csv_file(name,head,rows):
    dest=root/name;tmp=dest.with_suffix('.tmp')
    with tmp.open('w', newline='', encoding='utf-8-sig') as f:
        w=csv.writer(f);w.writerow(head);w.writerows(rows)
    tmp.replace(dest)
def update():
    protocol=load(root/'protocol.json');games=[];rows=[];results={};matches=[];sums=[[],[]];wins=0;paired=[]
    for t in protocol['tasks']:
        i,seed,long=t['id'],t['seed'],t['longSeat']
        path=root/'games'/f'{i}.json';done=path.exists()
        d=load(path) if done else (load(root/'live'/f'{i}.json') if (root/'live'/f'{i}.json').exists() else {})
        moves=d.get('moves',[]);seats=[long,1-long]
        series=[[sum(m['scores'][s]) for m in moves if m['actor']==s] for s in seats]
        g=dict(**t,phase='完赛' if done else d.get('phase','等待'),series=series)
        if done:
            assert d['verified'] and all(len(v)==9 for v in series) and len(d['scores'][0])==len(d['scores'][1])==7
            assert all(len([m for m in moves if m['round']==r and m['actor']==s])==3 for r in (1,2,3) for s in seats)
            assert (root/'replays'/f'{i}.json').exists()
            g['final']=[d['totals'][s] for s in seats]
            g['resource']=[sum(m['resource'] for m in moves if m['actor']==s and m['round']==1) for s in seats]
            wins+=int(d['winner']==long)
            for j,s in enumerate(seats):
                sums[j].append(g['final'][j])
                rows.append([i,[15,10][j],seed,*d['scores'][s],d['totals'][s],g['resource'][j],'胜' if d['winner']==s else '负'])
            results[i]=d;matches.append(g)
        games.append(g)
    for i in range(1,21,2):
        if i not in results or i+1 not in results:continue
        a,b=results[i],results[i+1]
        assert a['seed']==b['seed'] and a['longSeat']!=b['longSeat'] and a['dice']==b['dice']
        margins=[d['totals'][d['longSeat']]-d['totals'][1-d['longSeat']] for d in [a,b]]
        paired.append([a['seed'],i,i+1,*margins,mean(margins)])
    means=[mean(v) if v else 0 for v in sums]
    avg=[[mean(m['series'][j][k] for m in matches) for k in range(9)] if matches else [] for j in range(2)]
    out=dict(updated=datetime.now().strftime('%H:%M:%S'),games=games,n=len(matches),wins=wins,means=means,delta=means[0]-means[1],avg=avg,rows=rows,labels=protocol['labels'],pairs=len(paired))
    csv_file('scores.csv',['局','秒','种子',*protocol['labels'],'终分','首轮纯资源动','胜负'],rows)
    csv_file('pairs.csv',['种子','局一','局二','15秒方净分一','15秒方净分二','换座均差'],paired)
    atomic(root/'monitor-data.js','draw('+json.dumps(out,ensure_ascii=False)+');')
    atomic(root/'status.json',json.dumps(out,ensure_ascii=False))
    return out['n']
page=Path('scripts/plain-time-monitor.html').read_text()
if official:
    page=page.replace('姬路城 · 15 秒与 10 秒','姬路城正式默认版 · 15 秒与 10 秒')
(root/'monitor.html').write_text(page)
while update()<20 and '--watch' in sys.argv:time.sleep(3)
