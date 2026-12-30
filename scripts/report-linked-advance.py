import json,sys,html,collections
from pathlib import Path
root=Path(sys.argv[1])
d=root/'validation'
def load(f):return json.loads(f.read_text())
def kind(r):return '派人或晋升' if r['kind']['main'] else '纯拿资源' if r['kind']['pure'] else '其他进展'
def triple(r):return r['calls'][0]['diagnostics']['triple']
new=sorted([load(f)for f in d.glob('*-new.json')],key=lambda r:(r['source'],r['id'],r['ply']))
assert len(new)==41
pairs=[]
build=load(root/'long-build.json')
for a in new:
 file='-'.join(str(a[k])for k in ['source','id','ply'])
 b=load(d/(file+'-old.json'))
 assert b['startSha256']==a['startSha256'] and a['wasmSha256']==build['builds']['after']['wasmSha256']
 for r in [b,a]:
  assert r['ms']<=5000 and r['calls'][0]['diagnostics']['remainingMs']==5000
  assert all(len(v)==7 for v in r['scores'])
  assert sum(c['action']['type']=='place' for c in r['calls'])==1
 assert triple(a)['protectedWin']<=triple(a)['protected']<=triple(a)['stockProbe']
 pairs.append((file,b,a))
cols=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁']
def table(head,body):
 return '<div><table><thead><tr>'+''.join('<th>'+str(h)+'</th>'for h in head)+'</tr></thead><tbody>'+''.join('<tr>'+''.join('<td>'+str(v)+'</td>'for v in row)+'</tr>'for row in body)+'</tbody></table></div>'
counts=[collections.Counter(kind(p[i]) for p in pairs)for i in [1,2]]
stats={k:sum(triple(a)[k]for a in new)for k in list(triple(new[0]))[16:]}
data=dict(counts=counts,stats=stats,unique=len({r['startSha256']for r in new}),maxMs=max(r['ms']for p in pairs for r in p[1:]))
(d/'summary.json').write_text(json.dumps(data,ensure_ascii=False,indent=2))
page=['''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>提前推进版 · 41 组复测</title><style>body{max-width:1220px;margin:auto;background:#f6f7f3;color:#1c3838;padding:24px 4%;font:16px/1.7 system-ui}div{max-height:70vh;overflow:auto}table{border-collapse:collapse;width:100%;font:14px/1.6 system-ui;text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}th,td{padding:7px 10px}th{background:#205349;position:sticky;top:0;color:white}tr:nth-child(odd){background:white}details{background:white;margin:8px 0;padding:10px 15px}a,b{color:#046550}summary{cursor:pointer}</style><h1>提前推进版 · 41 组原局面复测</h1><a href="../live.html">百局实时监控</a>　<a href="../../pooled-stock-chain-vs-5647a6f-10s-vs-5s-100-v1/move-review/index.html">原局面复盘与完整回放</a>''']
page.append(f"""<p>从两轮存档选取两套离线模拟都支持推进的 41 条记录，共 {data['unique']} 个不同起点。原合并版和新版分别从同一存档步重走完整一动，每动共享 5 秒。来源时间只标识存档。每次选择由冻结的 C++ 核心检查合法性、状态和七项计分，连锁小选择一并计时。最长用时 {data['maxMs']:.1f} 毫秒。</p>""")
page.append(table(['版本','纯拿资源','派人或晋升','其他进展'],[[label,c['纯拿资源'],c['派人或晋升'],c['其他进展']]for label,c in zip(['合并版','提前推进版'],counts)]))
page.append(f"""<p>新版在 {stats['matched']} 次找到当前可执行的预测目标前缀，{stats['added']} 次新增了原候选池没有的路径。{stats['protected']} 次保留了推进方案进入复评，{stats['protectedWin']} 次最终采用该保留方案。共完成 {stats['replyPairs']} 批同情景应手比较。下表为这次行动结束时的规则投影分，未代表终局胜负。选取的问题局面存在偏差，限时搜索也会波动。</p>""")
for start in range(0,len(pairs),10):
 sub=pairs[start:start+10];page.append(f'<h2>第 {start+1}–{start+len(sub)} 组</h2>')
 rows=[]
 for file,b,a in sub:
  for r in [b,a]:
   s=r['scores'][r['seat']]
   rows.append([file,'合并'if r==b else '提前推进',kind(r),*s,sum(s),round(r['ms'],1),f'<a href="{file}-{r["version"]}.json">选择记录</a>'])
 page.append(table(['来源秒数-局-动','版本','走法',*cols,'投影分','毫秒','记录'],rows))
 for file,b,a in sub:
  page.append(f'<details><summary>{file}　{kind(b)} → {kind(a)}</summary>')
  for tag,x in [('原存档',a['original']),('合并版',b['labels']),('提前推进版',a['labels'])]:
   page.append('<p><b>'+tag+'</b>　'+html.escape(' → '.join(x))+'</p>')
  page.append('<p>对手与本方的各项分数、完整合法操作和候选阶段见上表选择记录。</p></details>')
(d/'index.html').write_text(''.join(page)+'</html>')
print(data)
