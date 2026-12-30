from paired import *
from html import escape
labels=['合并版','提前推进版']
cols=configs[0]['components']
z=[k for k in select(1) if inc(k)and val(k)<3]
prob=[k for k in select(1) if has(k)and val(k)<3]
sameL=[(n,i)for n,i in paired if all(has((v,n,i))for v in (0,1))]
assert len(z)==97 and len(prob)==100 and len(sameL)==207
assert all(not stat(k,'changedByValidation') for k in prob)
assert all(stat(k,'replyPairs')==val(k) and stat(k,'differentLanding')==val(k)*stat(k,'validatedRoots')for k in z)
assert sum(stat(k,'differentLanding')for k in z)==644
assert sum(val(k)==2 and stat(k,'validatedRoots')>=3 for k in z)==79
def dump(name,head,data):
 with open(name,'w',encoding='utf-8-sig',newline='')as f:
  w=csv.writer(f);w.writerow(head);w.writerows(data)
def tab(head,data):
 return '<div><table><thead><tr>'+''.join('<th>'+str(c)+'</th>'for c in head)+'</tr></thead><tbody>'+''.join('<tr>'+''.join('<td>'+str(c)+'</td>'for c in r)+'</tr>'for r in data)+'</tbody></table></div>'
def path(k):return ' → '.join(M[k]['labels'])
def link(v,n):
 g=G[v,n];p=P[v]/g['replayPath'];assert p.exists()
 return f'<a href="{p}">回放</a>'
def typo(k):return {'拿':'纯拿','进':'派人或晋升','其':'其他进展'}[K[k]]
def rowscores():
 for n in range(1,101):
  for v in (0,1):
   g=G[v,n]
   for s in (g['candidateSeat'],1-g['candidateSeat']):
    yield [n,g['seed'],labels[v],('实验方' if s==g['candidateSeat']else '初始基线'),s,*g['scores'][s],g['totals'][s],('胜' if g['winner']==s else '负'),sum(m['resource']for m in g['moves']if m['seat']==s),str(P[v]/g['replayPath'])]
scorehead=['局号','开局','组别','角色','席位',*cols,'总分','胜负','纯拿','存档']
scores=list(rowscores());assert len(scores)==400
dump('scores.csv',scorehead,scores)
head=['局号','开局','席位','大轮','己方第几动','存档步','同历史起点','触发检查','完成双应手批数','独立验证批数','入围数','额外不同落点应手次数','最终类型','提前推进版实战路径','合并版同局面独立验证批数','合并版同局面路径','新版回放']
def probe(k):
 v,n,i=k;g=G[v,n];q=0,n,i
 return [n,g['seed'],g['candidateSeat'],M[k]['round'],i,M[k]['firstStep'],int(same(k)),check(k),stat(k,'replyPairs'),val(k),stat(k,'validatedRoots'),stat(k,'differentLanding'),typo(k),path(k),val(q) if same(k)else '',path(q)if same(k)else '',str(P[v]/g['replayPath'])]
dump('under-three.csv',head,[probe(k)for k in prob])
dump('matched.csv',head,[probe((1,n,i))for n,i in sameL])
p=['''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>姬路城 · 提前推进版复盘</title>
<style>body{margin:32px auto 90px;max-width:1240px;padding:0 4%;font:16px/1.75 system-ui;color:#1b3738;background:#f6f7f4}h1,h2{line-height:1.35}h2{margin-top:32px}a{color:#00675b}aside{border-left:4px solid #0b7663;padding:15px 19px;background:#e4efe8}div{overflow:auto;max-height:75vh}table{width:100%;border-spacing:0;background:white;font:14px/1.6 system-ui;font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}td,th{padding:7px 10px}th{position:sticky;top:0;background:#1f514e;color:white}td:first-child,th:first-child{text-align:left}tr:nth-child(even){background:#edf2ee}details{background:white;padding:10px 14px;margin:8px 0}summary{cursor:pointer}</style>
<small>固定基线 5647a6f　/　每动共享 5 秒　/　50 个开局各换座一次</small><h1>提前推进版的复评时间花在哪里</h1>
<aside>建议先集中复评预算。提前推进版有 97 动完成了两种应手的模拟，但没凑够采用结果所需的 3 批。另有 3 动进入复评后未完成一批独立验证。先检查这些局面，沿用合并版估值。</aside><p><a href="#scores">200 局逐项得分与回放</a>　<a href="scores.csv">导出计分表</a>　<a href="under-three.csv">100 个未满 3 批的行动</a>　<a href="matched.csv">207 个相同起点</a></p>''']
p.append(tab(['版本','胜场','场均得分','场均净分','纯拿','第一轮','第二轮','第三轮','派人或晋升','派出人数'],[[labels[v],r['wins'],r['meanScore'],S[v]['meanMargin'],r['pure'],*[x['pure']for x in r['perRound']],r['main'],r['placed']]for v in [0,1]for r in [S[v]['summaries'][0]]]))
p.append('''<p>同开局同座位，13 局负转胜，18 局胜转负。按每个开局两席取平均，再用 50 个开局估计配对差。胜率变化 −5 个百分点，近似 95% 区间 −16.2 至 +6.2 个百分点。场均净分变化 +0.65，区间 −2.36 至 +3.66 分。未能确认哪版更强。</p>''')
p.append(tab(['组别','角色',*cols,'均分'],[[labels[v],'实验方'if r['role']=='after' else '初始基线',*['%.2f'%x for x in r['meanItems']],r['meanScore']]for v in [0,1]for r in S[v]['summaries']]))
p.append('''<h2>同局面复评</h2><p>从开局开始逐步比对操作历史，直到首处分岔。两版共有 208 个相同的本方行动起点，其中 207 个两版都进入复评。同一局可能有多个起点，不能视为独立对局。</p>''')
p.append(tab(['样本','版本','行动数','独立验证批数中位数','未满 3 批','纯拿次数','验证改选次数'],[[desc,labels[v],len(ks),stats.median(val(k)for k in ks),sum(val(k)<3 for k in ks),sum(K[k]=='拿'for k in ks),sum(stat(k,'changedByValidation')for k in ks)]for desc,l in [('所有共同复评起点',sameL),('其中新版完成双应手模拟',[(n,i)for n,i in sameL if inc((1,n,i))])]for v in (0,1) for ks in [[(v,n,i)for n,i in l]]]))
p.append('''<p>相同起点中，原合并版纯拿、新版推进 8 次，相反方向 6 次。还有一次从其他进展改为纯拿。其余局面有些走法变化很大，行动类别却相同。</p>
<h2>提前推进版的 900 个行动起点</h2>''')
p.append(tab(['大轮','检查纯拿','目标匹配','新增路径','双应手验证','仅 1–2 批','0 批且已进入复评','最终纯拿'],[[r,sum(check(k)for k in ks),sum(stat(k,'matched')for k in ks),sum(stat(k,'added')for k in ks),sum(inc(k)for k in ks),sum(1<=val(k)<3 for k in ks),sum(has(k)and val(k)==0 for k in ks),sum(K[k]=='拿'for k in ks)]for r in [1,2,3,'总计'] for ks in [select(1,r if r!='总计'else None)]]))
p.append('''<p>只要短名单中有纯拿路线，搜索就可能启动额外比较。保护方案存在时，即使原来的前两名都在推进，验证也会补进一条纯拿路线。估算能容纳多少候选时，代码沿用了单次模拟的成本，而每条候选实际要试两种应手。计时用完时，最终逻辑只在完成至少 3 批后才用独立验证分数改选。</p>
<p>97 次未达门槛的双应手验证中，17 次完成 1 批，80 次完成 2 批。其中 79 次是 3 或 4 条候选各跑 2 批。总计有 644 次不同落点的额外应手未参与最终独立验证打分。该数字统计模拟次数，不能等同于耗时或败局数。探索阶段与候选构造仍然会影响选择。</p>
<p>第 15 局第 1 动是一个例子。原版先去井，完成 11 批独立验证。新版直接走梅之间派武士，3 条候选各对两种应手，共完成 2 批，按规则仍采用探索阶段的暂定选择。这说明预算分配有问题，不能据此判定这步走错。</p>
<h2>建议先做一次小范围复测</h2><p>保留估值、候选生成、最终门槛和每动 5 秒。只调整复评资源分配，先根据两种应手的实测耗时决定能否容纳更多候选。预算紧张时，集中比较领先方案和最有竞争力的另一条；纯拿与推进接近时优先比较这两条。用 207 个相同起点配对复测，观察未满 3 批的比例、同局面重复选点一致性和对照走法的终局净分。通过后在新开局上检验胜率及净分。</p><p><a href="../after.cpp#L2344">触发条件</a>　<a href="../after.cpp#L2453">入围与双应手开销</a>　<a href="../after.cpp#L2544">验证门槛</a></p>
<h2 id="scores">逐局计分与回放</h2><p>每组 10 个局号，每局号分别显示两个实验的双方。原始报告已用 C++ 核心检查全部对局与 2,800 项得分。</p>''')
for start in range(0,100,10):
 records=[row[:-1]+[f'<a href="{row[-1]}">回放</a>']for row in scores[start*4:(start+10)*4]]
 p.append(f'<details><summary>第 {start+1}–{start+10} 局</summary>'+tab(scorehead,records)+'</details>')
p.append('<p><a href="../../pooled-stock-chain-vs-5647a6f-5s-100-v1/index.html">合并版原始报告</a>　<a href="../index.html">提前推进版原始报告</a></p></html>')
import re
page=''.join(p)
for href in re.findall('href="(.*?)"',page):
 if not href.startswith('#'):assert Path(href.split('#')[0]).is_file(),href
Path('index.html').write_text(page)
print(len(scores),len(sameL),len(prob))
