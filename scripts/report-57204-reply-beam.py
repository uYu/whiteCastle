"""Check frontier accounting and publish the exact location of the archived reply's cutoff."""
import csv
from html import escape
import json
from math import isclose
from pathlib import Path

root=Path('outputs/reply-beam-57204-20261119')
def read(name):return json.loads((root/(name+'.json')).read_text())
p=read('protocol');worlds=read('worlds');variants=read('variants');board=read('archived-board')
assert len(worlds)==512 and len(set(x['salt'] for x in worlds))==512
assert len(variants)==1 and all(v['key']==variants[0]['key'] for v in worlds)
v=variants[0];real=p['target'];fast=v['selected']
def front(tag,depth):
    return next(f['entries'] for f in v['fronts'] if f['tag']==tag and f['depth']==depth)
def lookup(nodes,path):
    return next(((i,n) for i,n in enumerate(nodes,1) if n['path']==path),(None,None))
def fmt(v):return '' if v is None else f'{v:.4f}'
def table(cols,rows):
    def tr(row,t):return '<tr>'+''.join(f'<{t}>{escape(str(v))}</{t}>' for v in row)+'</tr>'
    return '<div class="scroll"><table>'+tr(cols,'th')+''.join(tr(row,'td') for row in rows)+'</table></div>'
def write_csv(name,header,rows):
    with (root/name).open('w',encoding='utf-8-sig',newline='') as f:
        w=csv.writer(f);w.writerow(header);w.writerows(rows)
assert lookup(front(1,0),real[:1])[0]==5 and lookup(front(1,0),fast[:1])[0]==10
unique=front(2,2);kept=front(3,2);finished=front(4,0)
assert len(unique)==164 and len(kept)==16
assert lookup(unique,real[:2])[0]==54 and lookup(unique,fast[:2])[0]==7
assert len([n for n in unique if n['path'][0]==real[0]])==7
assert all(n['path'][0]!=real[0] for n in kept+finished)
assert not any(e['path']==real[:2] for e in v['events'])
assert len(finished)==18 and finished[0]['path']==fast
forced=v['targetValues'][-1]['position']
assert sum(n['v']>forced for n in finished)==4
assert all(not isclose(n['v'],forced) for n in finished)
assert board['real'][-1]['scores']==board['fast'][-1]['scores']
assert isclose(v['endValue']-forced,.72*1.3*1.2-.55)
cols=['路线','前缀长度','最新动作','同层排序','达此层候选数','排序估值','局面估值','入选后续','强制走到此步的原始估值']
rows=[]
for name,path,labels in [('城外家臣',real,p['targetLabels']),('珊瑚领地行',fast,v['selectedLabels'])]:
    for k,label in enumerate(labels,1):
        if k==1:rank,n=lookup(front(1,0),path[:1]);stage=front(1,0);keep=True
        else:
            stage=front(2,k);rank,n=lookup(stage,path[:k]);keep=lookup(front(3,k),path[:k])[0] is not None
        rows.append([name,k,label,rank or '',len(stage),fmt(n['v'] if n else None),fmt(n['position'] if n else None),'是' if keep else '出局' if n else '前缀已出局',fmt(v['targetValues'][k-1]['value']) if name=='城外家臣' else ''])
write_csv('prefixes.csv',cols,rows)
siblings=[[i,fmt(n['v']),json.dumps(n['path'][-1],ensure_ascii=False)] for i,n in enumerate(unique,1) if n['path'][0]==real[0]]
score_cols=['路线','一方','家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁','合计']
score_rows=[]
for name,key in [('城外家臣','real'),('珊瑚领地行','fast')]:
    for seat,score in enumerate(board[key][-1]['scores']):
        score_rows.append([name,'回应方' if seat==1 else '先走梅之间方',*score,sum(score)])
write_csv('scores.csv',score_cols,score_rows)
doc=['<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>57204 城外家臣续弈走查</title><style>body{max-width:1120px;margin:32px auto;padding:0 18px;color:#243c35;font:16px/1.65 system-ui}table{border-collapse:collapse;font-size:14px}th,td{padding:6px 9px;border-bottom:1px solid #ddd;text-align:left}.scroll{overflow:auto}a{color:#006956}</style>',
'<h1>57204 · 城外家臣在哪一层出局</h1><p>从第 8 局双方已走完前 23 个小操作的状态取样，在每个情景执行墨黑 2 去梅之间的 7 个已记录操作，再检查对手第一轮第 2 次骰子行动。复用前一实验的同一批 512 个独立情景。逐情景并排调用原始与带日志的行动链搜索，两者的整条输出、估值、终点公开状态和节点计数一致。</p>',
'<p>512 次得到相同的逐层搜索记录。城外首骰排第 5。第二个小选择“家臣行动”生成后排第 54/164，估值 −3.9289。该层只保留 16 条，最后一条约为 −1.859。城外点位有 7 条不同后续，最好的是第 19 名，全部在这一层出局。家臣前缀已通过去重，搜索实际只扩展了 558 个节点，额度为 2200。</p>',
'<p>领地行首骰排第 10，第二个小选择就能派家臣到城门；城外此时只有尚未执行的家臣行动。第二步估值分别是 −0.3257 与 −3.9289。领地行继续把家臣升进竹之间，最终在 18 条完成链中排名第一。</p>',
table(cols,rows),'<h2>城外首骰第二层的全部后续</h2>',table(['排名','排序估值','动作编码'],siblings),
'<h2>完整行动后的计分</h2><p>单独强制执行实战完整链，静态估值为 +0.6267；快速续弈选中的整链为 +1.1999。与原来结束的 18 条路线一起列排，强制链会排第 5。两条路线的家臣都升进竹之间。领地行多 1 粮、少 1 印章，现有资源估值恰好产生 0.5732 的差额。这里比较行动结束时的局面估值，不是持续到终局的推演收益。</p>',
table(score_cols,score_rows),'<p><a href="prefixes.csv">逐前缀诊断表</a> · <a href="scores.csv">分项计分</a> · <a href="variants.json">逐层候选及完整路径</a> · <a href="worlds.json">512 个情景与轨迹索引</a> · <a href="../search-57204-20261119/report.html">此前的应对复评</a></p></html>']
(root/'report.html').write_text(''.join(doc))
print('verified',len(worlds),'samples and',len(rows),'prefixes')
