from stats import *
from pathlib import Path
import html
root='../route-search-vs-opening-5s-100-v1/'
def write(n,header,rows):
 with open(n,'w',encoding='utf-8-sig',newline='')as fd:
  w=csv.writer(fd);w.writerow(header)
  for row in rows:assert len(row)==len(header);w.writerow(row)
columns=['局','种子','版本','座位']
def keys(x):return [x['id'],x['seed'],names[x['t']],x['seat']]
write('moves.csv',columns+['己方动序','大轮','实际推进','纯拿资源','动前已登楼家臣','动前演武场总价值','动前园丁','当动家臣登楼增加的武士分','当动派武士增加的武士分',*['变化·'+f for f in fields],'投影变化','下动推进人物','下动投影变化','行动链','原存档'],[keys(m)+[m['ply'],m['round'],keyNames[m['key']],int(m['resource']),m['inside'],m['strength'],len(m['ledger'][0]['garden']),m['coup'],m['own'],*m['gainvector'],m['gainpoint'],m['nextmain'],m['nextgain'],' → '.join(m['labels']),root+f"replays/game-{m['id']}.json"]for m in moves])
write('rewards.csv',columns+['结算大轮','在场园丁','桥上有余骰的园丁','家臣登楼新增武士分','派武士新增武士分',*['变化·'+f for f in fields],'轮末投影变化','原存档'],[keys(m)+[m['round'],m['garden'],m['active'],m['coup'],m['own'],*m['gainvector'],m['gainpoint'],root+f"replays/game-{m['id']}.json"]for m in H])
arr=[]
add=arr.append
def nav(href,title):return f'<a href="{href}">{title}</a>'
def p(t):add('<p>'+t+'</p>')
def sec(t):add('<h2>'+t+'</h2>')
def tab(head,rows):
 add('<div class="scroll"><table><thead><tr>'+''.join('<th>'+k+'</th>'for k in head)+'</tr></thead><tbody>')
 for row in rows:
  assert len(row)==len(head)
  add('<tr>'+''.join('<td>'+str(x)+'</td>'for x in row)+'</tr>')
 add('</tbody></table></div>')
def fmt(n):return f'{n:.2f}'
def diff(n):return f'<b class="{"pos" if n>0 else "neg" if n<0 else ""}">{n:+.2f}</b>'
def metric(label,k):
 a,b=[mean(x,k) for x in by(d)]
 return [label,fmt(a),fmt(b),diff(a-b)]
def game(i):return nav(root+'replays/game-'+str(i)+'.json',f'第 {i} 局')
add('''<!DOCTYPE html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>路线优化版与新基线 · 100 局复盘</title><style>
body{margin:0 auto;padding:24px 4% 90px;max-width:1120px;font:15px/1.75 system-ui,"PingFang SC",sans-serif;background:#f7f8f5;color:#24393d;font-variant-numeric:tabular-nums}
header{background:#113f3f;color:#fffffc;padding:24px 4%;border-radius:12px}header span{color:#badbd6;letter-spacing:1px}h1{font-size:clamp(22px,3.1vw,38px);line-height:1.4;margin:10px 0}h2{font-size:21px;margin:34px 0 10px}p{max-width:930px;margin:12px 0}a,.pos{color:#006b61}.neg{color:#994022}nav{display:flex;flex-wrap:wrap;gap:6px 20px;margin:16px 0}
.scroll{overflow:auto;margin:10px 0 14px;border:1px solid #dae1df;border-radius:9px;background:white}table{width:100%;border-collapse:collapse;text-align:right;font-size:14px;white-space:nowrap}tr:nth-child(even){background:#f2f6f4}th,td{padding:8px 12px}th{background:#dfecea;color:#214944}th:first-child,td:first-child{text-align:left;font-weight:600}summary{cursor:pointer;padding:11px 0;font-weight:600;color:#0d6155}details{border-top:1px solid #cad6d4}small{color:#526b69}
</style><header><span>白城堡　 /　 50 个开局互换座位　 /　 每动 5 秒</span><h1>路线优化版 55 胜 45 负，优势集中在轮末</h1><p>平均每局赢 1.24 分。九动合计少 0.28 分，轮末结算多 1.52 分。纯拿资源由 116 次变为 119 次。</p></header>''')
add('<nav>'+''.join(nav(*r)for r in [('#scores','逐局七项得分'),('moves.csv','1,800 动明细'),('rewards.csv','400 次单方轮末结算'),(root+'index.html','原始赛报'),(root+'scores.csv','双方终分表'),(root+'chain-100-games.zip','对局存档包')])+'</nav>')
sec('01　谁领先，领先多少')
p('按开局配对，优化版 14 组双胜、27 组各赢一局、9 组双负。场均净胜分的 95% 区间为 −1.15 至 +3.63，尚不能确定优势能复现。先手 24/50 胜，后手 31/50 胜。')
tab(['终局计分','优化版','新基线','场均差值'],[metric(k,lambda x:x['scores'][i]) for i,k in enumerate(fields)]+[metric('三路小计',lambda x:sum(x['scores'][4:])),metric('总分','total')])
sec('02　园丁轮末收益改变了比分')
p('把所有分数按实际发生的时间拆开。九动中间的园丁结算单列，轮末产生的行动也计入轮末。终局七项分数和以下各阶段是同一份分数的两种拆法。')
stages=[metric('选牌及起始奖励','open')]
for r in (1,2,3):
 stages.append(metric(f'第 {r} 轮三次骰子行动',lambda g:sum(m['gainpoint'] for m in g['moves'] if m['round']==r)))
 if r<3:stages.append(metric(f'第 {r} 轮园丁结算',lambda g:g['rewards'][r-1]['gainpoint']))
tab(['阶段','优化版场均增分','新基线场均增分','差值'],stages+[metric('终局合计','total')])
p('第 2 轮结算前，平均比分为 25.58 比 25.95，结算后变为 29.58 比 28.65。这一段的净差变化为 +1.30。')
def reward(a):
 n=sum(x['garden']for x in a);m=sum(x['active']for x in a)
 return [n,m,f'{m/n:.1%}',fmt(sum(x['gainpoint'] for x in a)/m),fmt(sum(x['gainpoint']for x in a)/100)]
tab(['阶段','版本','园丁人次','有余骰人次','触发率','每次触发平均分¹','场均增分'],[[f'第 {r} 轮'if r else '合计',names[t],*reward(a)] for r in (1,2,0)for t,a in zip(turns,by(H,lambda m:not r or m['round']==r))])
p('¹ 同一名园丁可以在两次结算中各计一次。每次触发平均分为全部结算净增分除以触发人次，包含后续连锁，无法拆成各园丁的独立贡献。')
p(game(28)+' 里，第二轮结算前优化版以 21 比 22 落后。两名园丁触发，家族分 +2、家臣 +4、园丁 +7，合计 +13，新基线这次净增 0 分。终局为 61 比 47。')
sec('03　单路行动效率和跨路线联动')
p('只推进一种人物时归入单路。一次完整骰子行动的效率取动后减动前的七项总投影分，包括支付和连锁奖励，轮末单列。各组合互斥，每动只算一次。')
rows=[]
for k in ['C','W','G','CW','CG','WG','CWG','multi','main','pure','other']:
 label={'main':'推进人物合计','multi':'多路合计','pure':'纯拿资源','other':'其他未推进人物'}.get(k,keyNames.get(k))
 A=by(moves,lambda x:x['n']>=2 if k=='multi' else x['main'] if k=='main' else x['kind']==k)
 z,lo,hi=conf(A,'gainpoint')
 rows.append([label,*[len(a)for a in A],*[fmt(mean(a,'gainpoint'))for a in A],diff(z),f'{lo:+.2f} 至 {hi:+.2f}'])
tab(['推进路线','优化版动数','基线动数','优化版每动','基线每动','差值','约 95% 区间'],rows)
p('家臣单路每动多 0.42，其中家族分多 0.28。单路武士在第三轮的比例较高。把双方各轮行动数合并作共同权重，减少出手时间差异的影响。')
for k in L:
 A=by(moves,lambda x:x['kind']==k)
 rows=[];weighted=[0.,0.]
 for r in (1,2,3):
  b=[[x for x in a if x['round']==r]for a in A]
  for i,u in enumerate(b):weighted[i]+=mean(u,'gainpoint')*sum(map(len,b))/sum(map(len,A))
  rows.append([f'第 {r} 轮',*[len(u) for u in b],*[fmt(mean(u,'gainpoint')) for u in b],diff(mean(b[0],'gainpoint')-mean(b[1],'gainpoint'))])
 tab([keyNames[k],'优化版动数','基线动数','优化版每动','基线每动','差值'],rows+[['统一轮次权重',*map(len,A),*map(fmt,weighted),diff(weighted[0]-weighted[1])]])
p('家臣首次登楼带来的武士分，优化版场均 5.90，基线 5.70。派武士时产生的武士分分别为 5.96、5.68。两部分已经计入终局武士分。')
sec('04　纯拿资源后，人物推进变慢了吗')
p('纯拿资源沿用比赛定义。该动获得过资源，且没有派人、晋升、提高家族分或影响力、换牌、增加灯笼或领取大名恩赏。后续按己方骰子行动计，只纳入还有足够行动的样本。')
tab(['指标','优化版','新基线'],[['纯拿资源','119 / 900（13.2%）','116 / 900（12.9%）'],['第一轮 / 第二轮 / 第三轮','60 / 43 / 16','60 / 46 / 10'],['纯拿后下一动推进人物','89 / 116（76.7%）','98 / 112（87.5%）'],['下一动继续纯拿','10','10'],['下一动转其他进展','17','4'],['后两动至少一次推进人物','107 / 110（97.3%）','109 / 111（98.2%）'],['后两动投影增分合计的均值','11.50','11.50'],['至少一次连续两动未推进人物的局数','41','19']])
p('下一动转其他进展的 17 次与 4 次都增加了影响力。连续未推进人物包括拿分和影响力，范围比纯拿资源更宽。')
p('同一局里，优化版比对手纯拿更少、相同、更多时，战绩分别为 20/33、21/35、14/32 胜。局面本身会影响拿资源次数和胜负，不能据此断定少拿一次就能提高胜率。')
add('<h2 id="scores">05　逐局七项得分和回放</h2>')
p('每组 10 局，优化版在前。点击局号可查看原存档。重新用冻结的 C++ 核心重放 100 局，核对双方 1,800 动投影及 1,400 个终局计分项。')
for i in range(10):
 a=d[i*20:i*20+20];wins=sum(g['won']for g in a[::2])
 add(f'<details{" open"if i==0 else ""}><summary>第 {i*10+1}–{i*10+10} 局　{wins} 胜 {10-wins} 负</summary>')
 tab(['回放','版本','座位',*fields,'总分','胜负','轮末增分','纯拿次数'],[[game(g['id']),names[g['t']],g['seat'],*g['scores'],g['total'],'胜'if g['won']else'负',g['reward'],g['pure']]for g in a])
 add('</details>')
p('双方共用联动选牌，每次骰子行动及全部连锁选择共享 5 秒。按 50 个开局种子配对，净胜分使用配对均值 t 区间，每动分差使用按种子逐一剔除的近似区间。分组结果仅作探索，三项改动一起测试，不能直接归因到单项改动。')
add('</html>')
Path('index.html').write_text(''.join(arr))
