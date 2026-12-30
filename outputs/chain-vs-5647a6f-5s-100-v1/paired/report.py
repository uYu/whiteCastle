from stocks import *
import zipfile
assert n==100
for j,p in enumerate([T,C]):
 x=read(p/'summary.json')
 assert x['gamesVerified']==100 and x['verifiedScoreComponents']==1400
 a,b=x['summaries'];assert not a['overBudget'] and not b['overBudget']
 assert a['pure']==len(stock[j])==total(G[j],'pure') and a['wins']==total(G[j],'win') and a['nextBlocked']==total(stock[j],'byNext')
 assert [mean(G[j],k)for k in names]==a['meanItems']
 assert [m['resource'] for m in M[j]]==[(m['id'],m['ply'])in {(s['id'],s['ply'])for s in stock[j]}for m in M[j]]
 assert zipfile.ZipFile(next(p.glob('*-100-games.zip'))).testzip() is None
def table(cols,rows):
 return '<div><table><thead><tr>'+''.join('<th>'+c+'</th>'for c in cols)+'</tr></thead><tbody>'+''.join('<tr>'+''.join(f'<td>{v}</td>'for v in row)+'</tr>'for row in rows)+'</tbody></table></div>'
def freq(q,r):return f'{q}/{r} · {q/r:.1%}'if r else '—'
def turn(k):return str((k-1)//3+1)+'-'+str((k-1)%3+1)
def subset(j,ks):return [x for x in stock[j]if x['ply']in ks]
def row(k,ks):
 a,b=[metrics(subset(j,ks))for j in range(2)]
 return [k,a[0],b[0],f'{b[0]-a[0]:+d}',a[1],b[1],freq(a[3],a[2]),freq(b[3],b[2]),a[4],b[4]]
cols=['大轮 · 动','原版纯拿','新版纯拿','差值','原版涉及局数','新版涉及局数','原版下动推进','新版下动推进','原版下动又纯拿','新版下动又纯拿']
doc=['''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>白城 · 链路三动版百局对比</title>
<style>body{font:16px/1.65 system-ui,sans-serif;max-width:1340px;margin:24px auto;padding:0 2%;color:#1c343c;background:#f5f7f5}h1,h2{line-height:1.35}h2{margin-top:32px}div{overflow:auto;max-height:78vh}table{border-spacing:0;white-space:nowrap;width:100%;font-size:14px;background:white;font-variant-numeric:tabular-nums}td,th{padding:7px;text-align:right;border-bottom:1px solid #e0e6e6}td:first-child,th:first-child{text-align:left}th{position:sticky;top:0;background:#1d474b;color:white}tr:nth-child(even){background:#edf4f1}tr:hover{background:#fff3d5}a,b,summary{color:#08634f}details{margin:10px 0;padding:10px;background:white}summary{cursor:pointer;font-weight:bold}.lead{background:#ddede5;border-left:4px solid #176a53;padding:15px}small{color:#53686b}</style>
<small>原三动版与链路三动版 · 各 100 局 · 每次完整骰子行动 5 秒</small>
<h1>纯拿集中在第一大轮，尤其是第 3 动</h1>
<p class="lead">新版第一大轮纯拿 71 次，占全部 121 次的 58.7%。其中 28 次发生在轮末，26 次在第二轮首动派人或晋升。第一轮内部连续纯拿从 3 局增加到 9 局。第二轮内连续纯拿的 5 局则全部落败。</p>
<p><a href="#scores">每 10 局的逐项得分和回放</a>　<a href="scores.csv">下载 400 行明细</a>　<a href="../../triple-vs-5647a6f-5s-100-v1/index.html">原版赛报</a>　<a href="../index.html">新版赛报</a>　<a href="../chain-100-games.zip">新版完整存档</a></p>
<h2>各大轮纯拿与后续行动</h2><p>每大轮每方 3 动，100 局共 300 动。推进指派人或晋升。下一动按本人行动顺序计算，允许跨轮，分母排除已没有下一动的纯拿。</p>''']
add=doc.append
add(table(cols,[row(f'第 {r+1} 大轮',range(r*3+1,r*3+4)) for r in range(3)]+[row('全局',range(1,10))]))
add('<h2>九动分布</h2>'+table(cols,[row(turn(k),[k])for k in range(1,10)]))
add('<p>第一轮前两动纯拿后的推进率从 32/39 降至 30/43。第一轮末动纯拿后的推进率从 12/18 升至 26/28。对新版撤去第一轮末动纯拿的净增库存，按 C++ 复走原局，24/28 在本人下动结束前或当步受阻，含 4 次轮末受阻。只能说明原路线对库存的依赖，不能证明这一步优于其他走法。</p>')
rows=[]
for k,ks in [('第一轮内',[1,2]),('第二轮内',[4,5]),('第三轮内',[7,8]),('跨轮',[3,6]),('全局',range(1,9))]:
 line=[k]
 for j in [0,1]:
  matches=[t for t in subset(j,ks) if t['nextPure']]
  ids=sorted(set(t['id'] for t in matches))
  wins=sum(G[j][i-1]['win'] for i in ids)
  line.extend([len(matches),len(ids),f'{wins} 胜 {len(ids)-wins} 负'if ids else '—'])
 rows.append(line)
add('<h2>连续两动都只拿资源</h2>'+table(['范围','原版相邻对数','原版局数','原版战绩','新版相邻对数','新版局数','新版战绩'],rows))
add('<p>第二轮内的 6 对连续纯拿来自第 30、60、65、75、90 局，净分分别为 −19、−14、−15、−9、−1。第 65 局从本人第 3 动一直拿到第 6 动，跨轮及轮内都有连续纯拿。统计相关性无法说明因果，也可能是落后或可选走法不足造成连续拿资源。</p>')
add('<h2>同开局换座对照</h2><p>两版分别对同一冻结基线 5647a6f，匹配 50 个种子及双方座位。按每个种子的两席差值取平均，再用 50 组配对差计算近似 95% t 区间。两版实际走法可以不同。</p>')
rows=[]
for key,label in [('win','胜率（%）'),('net','场均净分'),('score','己方场均分'),('oppscore','对手场均分'),('pure','每局纯拿'),('main','每局推进'),('consec','连续纯拿局占比（%）')]:
 factor=100 if key in ['win','consec'] else 1
 d,lo,hi=[v*factor for v in delta(key)]
 rows.append([label,*[f'{mean(g,key)*factor:.2f}'for g in G],f'{d:+.2f}',f'[{lo:+.2f}, {hi:+.2f}]'])
add(table(['项目',*V,'新版减原版','差值区间'],rows))
add('<p>胜负相同 70 局，原负转胜 16 局，原胜转负 14 局。净分增加 48 局，减少 49 局，持平 3 局，配对差中位数为 0。纯拿次数增加 41 局，减少 30 局，持平 29 局。三次及以上纯拿从 10 局降至 4 局，恰好两次从 17 局增至 34 局。</p>')
add(table(['100 局场均分',*names,'总分'],[[V[j]+'场 · '+role,*[f'{st.mean(x[k] for x in S[j] if x[3]==role):.2f}'for k in range(5,13)]] for j in range(2) for role in ['实验方','基线']]))
add('<h2 id="scores">全部对局七项得分与存档</h2><p>每个编号对应两版相同开局和座位的两场对局。下表的纯拿动次按本人第 1–9 动编号。胜负包含 C++ 同分裁决。</p>')
header=['局','种子','版本','角色','座位',*names,'总分','胜负','纯拿','推进','最长连拿','纯拿动次','回放']
allrows=[]
for k in range(0,n,10):
 rows=[]
 for i in range(k+1,k+11):
  for j,p in enumerate([T,C]):
   game=read(p/f'games/game-{i}.json')
   for x in S[j][2*i-2:2*i]:
    turns='、'.join(str(l+1)for l,m in enumerate([t for t in game['moves'] if t['seat']==x[4]])if m['resource']) or '—'
    allrows.append([*x[:-1],turns,x[-1]])
    rows.append([*x[:-1],turns,f'<a href="{x[-1]}">回放</a>'])
 add(f'<details{" open" if k==0 else ""}><summary>第 {k+1}–{k+10} 局</summary>'+table(header,rows)+'</details>')
out=''.join(doc)+'</html>'
assert len(allrows)==400
for link in re.findall('href="([^"]+)"',out):
 if not link.startswith('#') and link!='scores.csv':assert (D/link).is_file(),link
with (D/'scores.csv').open('w',newline='',encoding='utf-8-sig') as f:
 w=csv.writer(f);w.writerow(header);w.writerows(allrows)
(D/'index.html').write_text(out)
print('verified',len(allrows), 'score rows')
rows=list(csv.DictReader((D/'sensitivity.csv').open()))
assert len(rows)==300 and len({(x['game'],x['ply'])for x in rows})==300
r=[]
for label,subset in [('第一轮前两动',[x for x in rows if x['ply']!='3']),('第一轮末动',[x for x in rows if x['ply']=='3']),('第一轮合计',rows),('其中实战选择纯拿',[x for x in rows if x['played_pure']=='1'])]:
 r.append([label,len(subset),sum(int(x['changed']) for x in subset),*[sum(x[k]==t for x in subset) for t in ['0','1']for k in ['orig','lower20']],sum(x['orig']=='0'and x['lower20']=='1'for x in subset)])
insert='''<h2>降低库存估值的离线检查</h2><p>取新版 100 局第一轮的 300 个本人决策起点。对每个局面，用 C++ 生成第一份重采样情景下的完整行动链，固定候选后，将双方库存的额外估值乘以 0.8。粮食、铁和珍珠母的折算系数由 0.72 降至 0.576，钱币由 0.40 降至 0.32，印章由 0.55 降至 0.44。保留规则计分、灯笼及庭园等估值。表中均为静态排名第一的走法。</p>'''+table(['范围','局面','首选链改变','原纯拿','调整后纯拿','原推进','调整后推进','纯拿转推进'],r)+'''<p>这是对静态排序敏感度的检查。未重跑完整 5 秒搜索，不能据此推断实战会少拿多少次或胜率变化。原版与新版的估值函数相同。表中的“原”指调整前的静态排序。<a href="sensitivity.csv">逐局面记录</a>中 orig 和 lower20 的 0 为纯拿、1 为推进、2 为其他。</p>'''
(D/'index.html').write_text(out.replace('<h2 id="scores">',insert+'<h2 id="scores">'))
print(r)
