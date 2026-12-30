from compare import *
from html import escape
paths=[T,C]
summary=[read(p/('through-'+str(n) if n<100 else '.')/'summary.json') for p in paths]
players=[x['summaries'][0]for x in summary]
def table(cols,rows):
 return '<div><table><thead><tr>'+''.join(f'<th>{x}</th>'for x in cols)+'</tr></thead><tbody>'+''.join('<tr>'+''.join(f'<td>{v}</td>'for v in row)+'</tr>'for row in rows)+'</tbody></table></div>'
def pct(c,t):return f'{c}/{t} · {c/t:.1%}' if t else '—'
def added(m,k):return m['end']['personnel'][k]-m['start']['personnel'][k]
def stat(j,ix):
 L=[m for m in M[j] if m['ply'] in ix]
 p=[m for m in L if m['resource']];z=[M[j][(m['id']-1)*9+m['ply']]for m in p if m['ply']<9]
 return [len(p),total(L,'main'),pct(total(z,'main'),len(z)),total(z,'resource'),*[sum(added(m,k) for m in L) for k in [0,2,3]],sum(sum(added(m,k) for k in [0,2,3])>=2 for m in L)]
for j,g in enumerate(G):
 a=players[j]
 assert summary[j]['gamesVerified']==n and summary[j]['verifiedScoreComponents']==n*14
 assert a['pure']==total(g,'pure') and a['wins']==total(g,'win') and a['nextMain']==total(g,'nextmain') and a['consecutivePure']==total(g,'consec')
 assert all(abs(mean(g,k)-v)<.0001 for k,v in zip(names,a['meanItems']))
 assert sum(stat(j,range(1,10))[4:7])==a['placed']
 print('verified',n,V[j],{k:a[k] for k in ['wins','meanScore','main','placed','multi','nextMain','hasNext','nextBlocked','overBudget']},[round(x,2) for x in a['meanItems']])
 print('rounds', [stat(j,range(k,k+3)) for k in [1,4,7]],stat(j,range(1,10)))
 print('narrow wins',sum(x['win']and x['net']<=3 for x in g),'losses',sum(not x['win']and x['net']>=-3 for x in g))
print('paired median',st.median(b['net']-a['net'] for a,b in zip(*G)))
doc=['''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>前两轮零估值版与 73 胜版 · 配对复盘</title><style>body{font:16px/1.6 system-ui;color:#183939;background:#f5f7f6;margin:auto;padding:22px 3%;max-width:1400px}div{overflow:auto;max-height:78vh}table{font:14px/1.5 system-ui;white-space:nowrap;background:white;border-spacing:0;width:100%;font-variant-numeric:tabular-nums}th,td{text-align:right;padding:7px 10px;border-bottom:1px solid #d5e1dd}th{position:sticky;top:0;background:#19424b;color:white}td:first-child,th:first-child{text-align:left}tr:nth-child(even){background:#ecf3f2}tr:hover{background:#fff3d0}details{padding:12px;background:white;margin:10px auto}a,summary{color:#016650}summary{cursor:pointer;font-weight:600}h2{margin:26px 0 10px}</style>''']
add=doc.append
add(f'<h1>前两轮零估值版与 73 胜版 · 前 {n} 局</h1><p>每版分别对战 72 胜那次的相同基线，按 {n//2} 个开局与两席配对。每次完整骰子行动 5 秒，连锁选择共用预算。这里只统计已核验的完整批次。</p><p><a href="../live.html">实时进度</a>　<a href="#score">逐局七项分及回放</a>　<a href="scores-{n}.csv">导出计分表</a></p>')
rows=[]
for k,label in [('win','胜率（%）'),('score','己方场均分'),('oppscore','基线场均分'),('net','场均净胜分'),('pure','场均纯拿'),('main','场均派人或晋升'),('consec','出现连续纯拿的局数占比（%）')]:
 f=100 if k in ['win','consec']else 1
 d,lo,hi=[x*f for x in delta(k)]
 rows.append([label,*[f'{mean(g,k)*f:.2f}' for g in G],f'{d:+.2f}',f'[{lo:+.2f}, {hi:+.2f}]'])
add(table(['指标',*V,'新版减旧版','近似 95% 区间'],rows))
add('<p>同一开局两席差值取平均，再按开局计算配对 t 区间。中途多次查看，区间只供探索。两版走法可在开局后分歧。</p>')
add('<h2>场均七项得分</h2>'+table(['场次与角色',*names,'总分'],[[V[j]+'场 · '+role,*[f'{st.mean(x[k] for x in S[j] if x[3]==role):.2f}'for k in range(5,13)]]for j in range(2) for role in ['实验方','基线']]+[['实验方增减',*[f'{mean(G[1],k)-mean(G[0],k):+.2f}' for k in names+['score']]]]))
add('<h2>纯拿后是否兑现</h2>'+table(['版本','胜场','纯拿','连续纯拿局数','下动推进','撤去净增后受阻','新派人数','一动派出至少两人'],[[V[j],a['wins'],a['pure'],a['consecutivePure'],pct(a['nextMain'],a['hasNext']),pct(a['nextBlocked'],a['hasNext']),a['placed'],a['multi']]for j,a in enumerate(players)]))
add('<p>推进指派人或晋升。下动按本人下一动统计，可跨轮。受阻指撤去纯拿当动的净增库存后，在本人下动结束前或当步不能照走原路线，含轮末操作。此项只能检验原路线依赖。</p>')
add(table(['范围','版本','纯拿','推进','纯拿后下动推进','下动又纯拿','派家臣','派武士','派园丁','一次派多人'],[[name,V[j],*stat(j,ks)]for name,ks in [('全局',range(1,10)),('第一轮',range(1,4)),('第二轮',range(4,7)),('第三轮',range(7,10))]+[(f'第 {i} 动',[i])for i in range(1,10)]for j in [0,1]]))
add('<h2>分批结果</h2>'+table(['编号','旧版胜场','新版胜场','旧版纯拿','新版纯拿','旧版场均净分','新版场均净分'],[[f'{k+1}–{k+10}',*[total(g[k:k+10],v) for v in ['win','pure']for g in G],*[f"{mean(g[k:k+10],'net'):+.1f}"for g in G]]for k in range(0,n,10)]))
add('<h2 id="score">逐局得分与回放</h2><p>同分采用原 C++ 顺位裁决。每个局号列出两版分别与基线对战的四行得分。</p>')
head=['局','种子','场次','角色','座位',*names,'总分','胜负','纯拿','推进','最长连拿','回放']
allrows=sorted(S[0]+S[1],key=lambda x:x[0])
for i in range(0,n,10):
 rows=[]
 for x in allrows[i*4:(i+10)*4]:
  assert (D/x[-1]).exists()
  rows.append([*x[:-1],f'<a href="{x[-1]}">回放</a>'])
 add('<details'+(' open'if not i else '')+f'><summary>第 {i+1}–{i+10} 局</summary>'+table(head,rows)+'</details>')
with (D/f'scores-{n}.csv').open('w',encoding='utf-8-sig',newline='')as f:
 w=csv.writer(f);w.writerow(head);w.writerows(allrows)
(D/f'compare-{n}.html').write_text(''.join(doc)+'</html>')
