from follow import *
from explore import first
esc=lambda s:html.escape(str(s))
def num(v):return f'{v:.2f}'
def signed(v):return f'{v:+.2f}' if v else '0.00'
def pct(v):return f'{v:.1%}'
def a(url,label):return f'<a href="{esc(url)}">{esc(label)}</a>'
def csvfile(name,header,rows):
 with (base/name).open('w',encoding='utf-8-sig',newline='') as f:
  wr=csv.writer(f);wr.writerow(header)
  for r in rows:
   assert len(r)==len(header);wr.writerow(r)
def ident(x):return [x['t'],x['id'],x['seed'],x['seat'],x['ply'],x['inside'],x['yard'],x['g'],names[x['k']]]
def cres(z):
 x=z['x'];y=x['sim'][z['v']]
 return ident(x)+[names[y['kind']],*[num(z[q]) for q in ('first','lo','hi','diff','ds','dw')],z['freq'],x['label'],' → '.join(y['labels']),x['link']]
h=['新基线时限（秒）','局','种子','座位','己方动序','动前已登楼家臣','动前演武场总价值','动前园丁','实战推进']
csvfile('recheck.csv',h+['替代方案','初筛净胜分变化','宽32变化','宽64变化','复查平均净胜分变化','复查己方分变化','复查胜率变化（0–1）','净胜分提升次数（共24次）','实战行动','替代行动至揭牌或动末','存档'],[cres(z)for z in cases])
def options():
 for x in M:
  for j,v in x['sim'].items():
   yield ident(x)+['实战'if j==10 else '试走',names[v['kind']],*[num(v[k]) for k in ('score','net','n8','n16')],pct(v['win']),num(v['net']-x['sim'][10]['net']),x['label'] if j==10 else ' → '.join(v['labels']),x['link']]
csvfile('trial-options.csv',h+['来源','该方案推进','终局均分','平均净胜分','宽8净胜分','宽16净胜分','胜率','相对实战选择的净胜分变化','实战全链或候选至揭牌或动末','存档'],options())
out=[]
add=out.append
add('''<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>白城堡 · 200 局路线复盘</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#1d353c;background:#f4f3ef;font:15px/1.7 system-ui,"PingFang SC",sans-serif;font-variant-numeric:tabular-nums}main{max-width:1200px;margin:auto;padding:32px 3% 100px}header,section{padding:clamp(18px,3vw,36px);border-radius:14px;background:white;margin:16px 0}header{background:#103838;color:#fff}header p{color:#dcebe3}header b{color:#f3cc8e}nav{padding:10px 0;display:flex;flex-wrap:wrap;gap:20px}h1{font:700 clamp(24px,4vw,40px)/1.4 serif;margin:10px 0}h2,h3{line-height:1.4;margin:0 0 12px}h3{margin-top:26px;font-size:17px}p{max-width:930px}a{color:#006e64;text-underline-offset:4px}.wrap{overflow:auto;margin:14px 0}table{width:100%;border-collapse:collapse;font-size:14px;text-align:right;white-space:nowrap}tr:nth-child(even){background:#f6f9f8}td,th{padding:8px 10px;border-bottom:1px solid #e6eceb}th{background:#e1eeeb;color:#31504f;font-weight:600}td:first-child,th:first-child{text-align:left}td:first-child{font-weight:600}.note{font-size:14px;color:#51666d}.tip{background:#f6f2e7;border-left:4px solid #c09650;padding:12px 16px}details{border-top:1px solid #dce7e5;padding:12px 0}summary{cursor:pointer;color:#165d55;font-weight:600}.good{color:#04765f}.bad{color:#ac5227}.path{font-size:14px;line-height:1.8;background:#f5f8f7;padding:12px}strong{color:#036359}.num{font-size:14px;color:#d9b77f;letter-spacing:2px}@media print{section,header{padding:0}tr{break-inside:avoid}table{font-size:10px}td,th{padding:4px}.wrap{overflow:visible}}
</style><main><header><div class="num">白城堡　 /　 200 局实战　 /　 1,800 次己方行动</div>
<h1>家臣能登楼时，值得换路吗？</h1><p>开局先看家臣能否直接登楼，停在城门时优先比较园丁。中后期看同一动能否同时派人，再用终局分差决定取舍。<b>不要为凑齐三路牺牲一条收益更高的行动链。</b></p></header>''')
add('<nav>'+''.join(a('#'+k,v) for k,v in [('games','实战胜率'),('eff','每动效率'),('when','何时换路'),('probe','同局面试走'),('check','复查实战选择'),('logs','逐局得分与回放')])+'</nav>')
def section(key,title):add(f'<section id="{key}"><h2>{title}</h2>')
def p(s,c=''):add(f'<p class="{c}">{s}</p>')
def tbl(head,rows):
 add('<div class="wrap"><table><thead><tr>'+''.join('<th>'+k+'</th>'for k in head)+'</tr></thead><tbody>')
 for row in rows:
  assert len(head)==len(row),(head,row)
  add('<tr>'+''.join(f'<td>{v}</td>' for v in row)+'</tr>')
 add('</tbody></table></div>')
def stats(title,groups,items=False):
 rows=[]
 for tag,b in groups:
  wins=sum(x['win']for x in b)
  rows.append([tag,f'{wins}/{len(b)}',pct(wins/len(b)),num(avg(b,'score')),signed(avg(b,'net'))]+([num(avg(b,lambda x:x['sc'][i]))for i in range(7)]if items else []))
 tbl([title,'胜 / 局','胜率','均分','净胜分']+(fields if items else []),rows)
section('games','01　主路线与实战胜率')
p('只统计新基线一方。每动 5 秒的 100 局赢了 76 局，每动 10 秒的 100 局赢了 81 局。对手均为老基线 5647a6f，每动 5 秒。两批沿用相同 50 个种子，每种开局互换座位。')
p('9 次完整骰子行动中，派家臣或登楼、派武士、派园丁分别记为推进对应路线。同一动推进多路，各记一次。涉及动数最多的为主路线。187 局三路都走过，主路线胜率反映整套打法。','note')
stats('主路线',[(names[k],b)for k,b in grouped(G,lambda x:x['lead'])]+[('全部',G)],True)
p('家臣主线样本最多。园丁主线仅 17 局，武士主线仅 2 局，不能凭胜率排序。')
stats('同动推进多路的次数',[(('0–1 次','2 次','至少 3 次')[k-1],b)for k,b in grouped(G,lambda x:max(1,min(x['multi'],3)))])
p('对照第二轮三动都推进人物、合计恰好推进四次路线的 32 局，覆盖三路与未覆盖三路的两组各赢 13/16，均分分别是 63.81 和 64.00。高胜率可能来自同一动完成更多事情。','tip')
add('</section>')
section('eff','02　每动即时得分效率')
p('按行动前后七项投影总分之差计算，包含资源支付、连锁奖励和家臣带来的武士加分。轮末另算，投影增分不能与终局分相加。')
tbl(['单路行动','动数','全局平均','第一轮','第二轮','第三轮'],[[names[k],len(b),signed(avg(b,'gain'))]+[f"{signed(avg(c,'gain'))}（{len(c)} 动）"for _,c in grouped(b,lambda x:x['r'])]for k,b in grouped([x for x in M if x['k']in singles],lambda x:x['k'])])
tbl(['实际推进','动数',*fields,'总变化'],[[names[k],len(b),*[num(avg(b,lambda x:x['delta'][i]))for i in range(7)],signed(avg(b,'gain'))]for k,b in grouped(M,lambda x:x['k'])])
p('家臣在城门、一层、二层、三层分别计 1、3、6、10 分。武士分等于已登楼家臣人数乘以演武场总价值。2,616 分武士终分中，1,210 分（46.3%）在家臣从城门首次登楼时产生，1,406 分在派武士时产生。')
p('园丁还有延迟收益。第 6 动结束时有园丁的 175 局，至第 7 动前平均多 4.03 投影分，其中 79 局有额外派人或登楼。园丁触发取决于桥上是否还有骰子。')
add('</section>')
section('when','03　实战中什么时候切换')
p('下面按己方第几动之前的真实状态分组，包括已结算的轮末奖励。顺带派出指同一动还推进了其他路线。局面强弱、可用资源与对手应手都会影响这些数字。','note')
def timing(caption,cond,r,lo,hi):
 add('<h3>'+caption+'</h3>')
 stats('观察窗口内首次派'+names[r],[(('未派','单独派出','顺带派出')[k],a)for k,a in grouped([g for g in G if cond(g['m'][lo-1])],lambda g:first(g,r,lo,hi))])
timing('第 4–5 动　已有家臣登楼，还没有武士 · 124 局',lambda x:x['inside']>=1 and not x['w'],2,4,5)
timing('第 4–6 动　尚未派园丁 · 84 局',lambda x:not x['g'],4,4,6)
timing('第 7–8 动　至少两名家臣已登楼 · 166 局',lambda x:x['inside']>=2,2,7,8)
p('末轮这组中，前两动派武士的合计 109 局赢了 92 局，均分 65.40。未派的 57 局赢了 41 局，均分 60.44。')
p('在 117 次实战单派武士行动中，动前已登楼家臣为 0、1、2、至少 3 人时，平均总分变化依次为 +1.18、+2.68、+5.81、+8.09（33、25、27、32 动）。轮次也会影响这一对比。')
add('</section>')
section('probe','04　在相同局面换走法')
p('从实战决策点分别筛选各路线的代表走法，再用相同的后续随机条件推演至终局。同一行使用完全相同的一组局面。净胜分变化为前者减后者，正数表示前者更有利。每行独立配对，不能把不同行直接相减。')
def paired(items):
 rows=[]
 for title,aa,u,v in items:
  a=[x for x in aa if u in x['sim']and v in x['sim']]
  cnt,seeds,d,l,h,sm,lg,_,wins=compare(a,u,v)
  rates=[avg(a,lambda x:x['sim'][j]['win']) for j in (u,v)]
  rows.append([title,cnt,seeds,f'<b class="{"good" if d>0 else "bad"}">{signed(d)}</b>',f'{l:+.2f} 至 {h:+.2f}',*[pct(t)for t in rates],f'{(rates[0]-rates[1])*100:+.1f}'])
 tbl(['比较顺序','局面','种子','净胜分变化','约 95% 区间','前者胜率','后者胜率','差值（百分点）'],rows)
add('<h3>第一轮看家臣能否登楼</h3>')
paired([(f'{names[u]} 对 '+('仅到城门' if b else '家臣登楼'),sub(lambda x:x['r']==1 and atgate(x)==b,u,1),u,1)for b in [True,False]for u in [4,2]]+[('园丁 对 武士',[x for x in M if x['r']==1],4,2)])
p('第一轮单园丁相对单家臣，不分登楼情况只领先 0.51 净胜分（319 个局面）。拆开后方向相反。这里的“仅到城门”指被选中的家臣方案，不保证其他合法路线都无法登楼。实战 631 次单家臣行动中已有 630 次包含登楼。','tip')
add('<h3>第二、三轮判断是否值得派武士</h3>')
paired([(f'{names[u]} 对 '+('仅到城门' if b else '家臣登楼'),sub(lambda x:late(x)and atgate(x)==b,u,1),u,1)for b in [True,False]for u in [2,4,8]])
paired([(tag+' · 武士 对 园丁',sub(lambda x:late(x)and fn(x),2,4),2,4) for tag,fn in [('登楼 0–1 人',lambda x:x['inside']<2),('登楼 ≥2 人，武士分增量 <4',lambda x:x['inside']>=2 and x['sim'][2]['ds'][5]<4),('武士分增量 ≥4',lambda x:x['sim'][2]['ds'][5]>=4)]])
p('武士当动加分可由已登楼家臣数乘以新增演武场价值估算。例如 2 人乘以 2 点，或 4 人乘以 1 点。若另一选择能让城门家臣登楼，记得把现有演武场总价值也计入家臣方案。4 分分组是探索性结果，只用于提醒搜索多比较一次。')
add('<h3>上一动推进过人物后，是否继续</h3>')
p('取上一次有派人或晋升的己方骰子行动，跳过中间未动人物的行动。仅看上次只推进一条路线的情形。','note')
paired([(f'第{r}轮 · '+names[u]+' 对 继续'+names[v],[x for x in M if x['r']==r and x['prev']==v],u,v) for r in [1,2,3] for u,v in [(1,4),(2,1),(4,1),(8,1)]])
p('上一次单走园丁后，三轮中转家臣的平均终局分差都比再单走一次园丁高。上一次单走家臣后，第二、三轮应优先检查能否同动多路。')
add('</section>')
section('check','05　拿实战选中的行动再做对照')
p('前面比较的是各路线的代表走法。这里固定实战已选中的具体走法，让候选在同一组随机条件下与它比较。实战行动经过更长时间的搜索，替代候选覆盖有限。')
paired([('多路 对 实战单路',[x for x in M if x['k']in singles],8,10)]+[(names[u]+' 对 实战'+names[v],[x for x in M if x['k']==v],u,10)for v in singles for u in [1,2,4,8]if u!=v])
p('在 311 个实战走单路且找到多路候选的局面，换成多路有 67 个提高了模拟净胜分，整体却少 4.94 分。实战多路行动高分与强制改走多路是两个不同问题。','tip')
add('<h3>换新牌序和骰序，再扩大搜索复查</h3>')
p('在实战单路行动中，筛出比原行动模拟净胜分高至少 2 分的其他路线。117 个局面有 142 个候选。更换随机样本后，平均净胜分变化从 +5.26 降到 −0.18，按种子聚类的约 95% 区间为 −1.12 到 +0.77。48 个候选在两种宽度下都领先，涉及 45 个不同局面。')
tbl(['原行动 → 试走','候选数','初筛','复查','两种宽度都领先','复查胜率变化（百分点）'],[[names[u]+' → '+names[v],len(b),signed(avg(b,'first')),signed(avg(b,'diff')),sum(z['dual'] for z in b),f"{100*avg(b,'dw'):+.1f}"]for (u,v),b in grouped(cases,lambda z:(z['u'],z['v']))])
p('这些样本已经按初筛结果挑过，个别大幅领先的替代走法仅用于复盘。搜索宽度和随机样本同时变化，无法单独归因。')
add('<h3>三个可回看的局面</h3>')
for t,i,j,v,hint in [(5,5,1,8,'园丁开局，同时派家臣到城门'),(5,46,4,8,'已有两名家臣登楼，派武士后再推进家臣'),(5,67,9,1,'演武场已有 5 点，补一名登楼家臣')]:
 z=next(z for z in cases if (z['x']['t'],z['x']['id'],z['x']['ply'],z['v'])==(t,i,j,v))
 x=z['x'];y=x['sim'][v]
 add(f'<details><summary>{t} 秒第 {i} 局 · 第 {j} 动　{hint}　{signed(z["diff"])} 净胜分</summary>')
 p('原局实际结果为 '+str(x['score'])+' 比 '+str(x['score']-x['net'])+'。复查时 24 次续推有 '+str(z['freq'])+' 次净胜分提高。'+a(x['link'],'查看原始存档'))
 tbl(['行动',*fields,'即时合计'],[['实战 · '+names[x['k']],*x['delta'],x['gain']],['替代 · '+names[y['kind']],*y['ds'],y['gain']]])
 p('实战　'+esc(x['label']),'path');p('替代　'+esc(' → '.join(y['labels'])),'path');add('</details>')
add('<h3>复核名单</h3>')
add('<details><summary>展开 48 个在两种复查宽度下都领先的方案</summary>')
tbl(['批次与局号','第几动','实战','替代','宽 32','宽 64','平均变化','优于实战 / 24'],[[a(x['link'],f"{x['t']} 秒 #{x['id']}"),x['ply'],names[x['k']],names[x['sim'][z['v']]['kind']],signed(z['lo']),signed(z['hi']),signed(z['diff']),z['freq']]for z in cases if z['dual'] for x in [z['x']]])
add('</details></section>')
section('logs','06　逐局七项得分与原始回放')
p('　·　'.join(a(k,v)for k,v in [('descriptive/games.csv','200 局双方得分'),('descriptive/moves.csv','1,800 动明细'),('descriptive/round-reward.csv','轮末奖励'),('trial-options.csv','全部试走'),('recheck.csv','142 个候选复查')]))
p('每组 10 局。新基线在前，老基线在后，分数相同按游戏终局顺位判胜。座位编号从 0 开始。点击局号打开原始 JSON 存档。','note')
for t,games in grouped(G,lambda g:g['t']):
 for low in range(1,101,10):
  b=games[low-1:low+9];total=sum(g['win']for g in b)
  add(f'<details{" open"if t==5 and low==1 else ""}><summary>新基线 {t} 秒　{low:02d}–{low+9:02d} 局　{total} 胜 {10-total} 负</summary>')
  tbl(['局号','种子','座位','版本',*fields,'总分','结果'],[[a(row[-1],f'#{row[1]}'),*row[2:-1]] for row in B if row[0]==t and low<=row[1]<low+10])
  add('</details>')
add('</section>')
section('method','口径与局限')
p('C++ 核心重放 200 局，双方 3,600 动投影总分和 2,800 个终局分项均核对通过。逐动得分使用新基线视角，未推进人物的行动不全是纯拿资源。轮末奖励独立记录。各栏独立四舍五入。')
p('在 1,800 个决策点各自重采样隐藏牌堆和未来随机数，用两组样本搜索完整行动链，宽度 256。只固定至首次揭示新信息或本动结束，按已经推进的路线归类。1,583 个局面找到至少两类候选。每类最多保留两条，先以三组样本、宽度 10 筛选，再用独立的六组样本各跑宽度 8 和 16 的双边快速续推。所有比较均在同一局面内配对，候选和实战路径首动的路线分类均核对一致。')
p('初筛 26,772 次，独立评估 4,663 条候选共 55,956 次，实战路径对照 21,600 次。复查用 12 组新样本各跑宽度 32 与 64，共 6,216 次。分支日志保留双方七项计分和行动序列。试走胜率是模型估算，不能代替 5 秒或 10 秒的正式对战。')
p('对比先在每个局面求平均，再对局面等权。区间用 50 个开局种子中的有效种子聚类，反映抽样波动，不包含策略偏差，未作多重比较校正。选中路线也会改变骰子、点位和奖励，差值衡量整条走法。','note')
add('</section></main></html>')
(base/'index.html').write_text(''.join(out))
