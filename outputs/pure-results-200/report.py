from analyze import *
def table(head,body):
 def line(a,k):return '<tr>'+''.join(f'<{k}>{x}</{k}>'for x in a)+'</tr>'
 return '<div><table>'+line(head,'th')+''.join(line(a,'td')for a in body)+'</table></div>'
def gtable(a,fn=lambda x:min(3,x['n']),labels=('0','1','2','≥3'),name='纯拿次数'):
 return table([name,'局数','胜–负','胜率','己方均分','对方均分','场均净分','派人或晋升动数',*fields],[[labels[k],len(v),f"{sum(x['win']for x in v)}–{sum(1-x['win']for x in v)}",f"{avg(v,'win'):.1%}",*[f'{avg(v,c):.2f}'for c in ['score','opp','margin','main',*fields]]] for k,v in groups(a,fn)])
page=['''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>纯拿资源与终局表现</title><style>body{margin:32px auto;padding:0 3%;max-width:1550px;background:#f4f7f4;color:#173b37;font:15px/1.65 system-ui}h1{font-size:28px}h2{font-size:20px;margin-top:30px}div{overflow:auto}table{background:white;border-collapse:collapse;white-space:nowrap;text-align:right;width:100%;font-variant-numeric:tabular-nums}td,th{padding:7px 10px;border-bottom:1px solid #ddd}th{background:#205048;color:white}td:first-child{text-align:left}tr:hover{background:#e1f2e9}a{color:#006f61}details{margin:9px 0;padding:10px;background:white}summary{cursor:pointer}p{max-width:84em}</style>
<h1>纯拿资源与终局表现 · 200 局</h1>
<p>新基线每动 5 秒和 10 秒各 100 局，对手始终是 5 秒老基线。相同的 50 个开局各交换座位，每局每方有 9 次完整骰子行动。仅统计有资源、钱或印章收入，且未派人或晋升、增加家族分或影响力、换牌、增加灯笼或获得大名恩赏的行动。选牌及起始奖励不计。</p>
<p>新基线共 157 胜 43 负。胜局平均纯拿 0.90 次，败局 1.16 次。纯拿 0 次的组得分最高，但 2 次组的表现略好于 1 次组。3 次以上仅 9 局。</p>
<a href="games.csv">下载 400 行双方逐局计分</a>　<a href="pairs.csv">下载 100 组同开局同座位对照</a>
<h2>新基线 · 纯拿次数与七项均分</h2>''',gtable(new),'<p>与 0 次组相比，2 次组的家族分和家臣分较低，武士与园丁分较高。组间存在路线和局面差异。</p>']
for title,a in [('新基线 5 秒',new[:100]),('新基线 10 秒',new[100:]),('老基线 5 秒 · 两场合计',old)]:
 page+=['<h2>'+title+'</h2>',gtable(a,lambda x:x['n'],list('01234'))]
page+=['<h2>新基线只纯拿一次的 91 局</h2>',gtable([x for x in new if x['n']==1],lambda x:x['rounds'][0],['','第一轮','第二轮','第三轮'],'发生轮次'),
'<h2>与同局对手相比</h2>',gtable([dict(x,d=x['n']-y['n'])for x,y in zip(new,old)],lambda x:(x['d']>0)-(x['d']<0),{-1:'比对手少',0:'相同',1:'比对手多'},'新基线纯拿次数'),
'<h2>同开局、同座位配对</h2><p>对每个开局和座位，计算 10 秒场减 5 秒场的差值，用包含截距的线性回归估计纯拿次数差与结果差的关系。截距吸收两场平均差异。95% 区间按 50 个种子聚类计算。两次独立搜索可能选到不同的牌与起始资源，局面难度和路线也会同时影响拿资源和得分，不能据此推断强行少拿一次的效果。</p>']
def effect(a,k):
 b,l,h=slope(a,k);f=100 if k=='win'else 1
 return f'{b*f:+.2f} [{l*f:+.2f}, {h*f:+.2f}]'
page+=[table(['每多纯拿一次','胜率变化（百分点）','终局分变化','净分变化','派人或晋升动数变化'],[[title,*[effect(a,k)for k in ['win','score','margin','main']]]for title,a in [('直接比较 200 局',new),('比较 100 组差值',pairs)]]),'<h2>全部对局 · 双方七项得分与存档</h2>']
head=['场次','局号','种子','座位','基线','纯拿次数','己方第几动','派人或晋升动数',*fields,'总分','净分','结果','回放']
def line(x):
 return [str(x['t'])+'秒场',x['i'],x['seed'],x['seat'],x['role'],x['n'],'、'.join(map(str,x['steps']))or'—',x['main'],*[x[k]for k in fields],x['score'],x['margin'],'胜'if x['win']else'负',x['link']]
for i in range(0,len(rows),20):
 a=rows[i:i+20]
 page+=[f"""<details{' open'if i==0 else ''}><summary>{a[0]['t']} 秒场 · 第 {a[0]['i']}–{a[-1]['i']} 局</summary>""",table(head,[line(x)[:-1]+[f"""<a href="{x['link']}">存档</a>"""]for x in a]),'</details>']
with (out/'games.csv').open('w',encoding='utf-8-sig',newline='')as f:
 w=csv.writer(f);w.writerow(head);w.writerows(map(line,rows))
with (out/'pairs.csv').open('w',encoding='utf-8-sig',newline='')as f:
 w=csv.writer(f);w.writerow(['局号','种子','座位','5秒纯拿','10秒纯拿','5秒分','10秒分','5秒胜负','10秒胜负','纯拿变化','得分变化','净分变化'])
 for x,y,z in zip(new,new[100:],pairs):w.writerow([x['i'],x['seed'],x['seat'],x['n'],y['n'],x['score'],y['score'],*['胜'if r['win']else'负'for r in (x,y)],z['n'],z['score'],z['margin']])
(out/'index.html').write_text('\n'.join(page)+'</html>')
assert all((out/x['link']).is_file()for x in rows)
print('verified',len(rows),len(pairs),sum(x['n']for x in new))
