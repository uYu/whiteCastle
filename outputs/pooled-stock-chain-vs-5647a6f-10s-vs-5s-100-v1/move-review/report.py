from result import *
from html import escape as esc
from collections import Counter
assert len(M)==1800 and set(E)==set(U)==set(Z)==set(D)==set(pure)
assert len(X)==20 and len([k for k in D if robust(k)])==13
assert all((U[k]['need1']>0)==R[k]['撤去正净增后'].startswith('下动结束前受阻')for k in D if k[2]<9)
assert all(len(g['moves'])==18 and [sum(s)for s in g['scores']]==g['totals'] and (P[b]/g['replayPath']).exists()for (b,n),g in G.items())
assert all(jread(p/'summary.json')['verifiedScoreComponents']==1400 for p in P.values())
cols=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁']
names={'推':'推进占优','拿':'纯拿占优','异':'未一致','无':'无可比链'}
stages={'靠后':'推进排后','靠前':'推进排前','消除':'推进被淘汰','没进':'未见完整前缀','无法复原':'存活数不符','未匹配':'不可比'}
def ident(k):return '-'.join(map(str,k))
def lbl(k):return '%d 秒 · %d 局 · 第 %d 动'%k
def link(k):return f'<a href="#m{ident(k)}">{lbl(k)}</a>'
def repl(b,n):return str(P[b]/G[b,n]['replayPath'])
def diffstr(v):return '—' if v is None else f'{v:+.2f}'
def deltas(k):return ' / '.join(diffstr(D[k][s])for s in ['delta','deltaAlt'])
def wrap(head,data):
 return '<div class="scroll"><table><thead><tr>'+''.join('<th>'+str(h)+'</th>'for h in head)+'</tr></thead><tbody>'+''.join('<tr>'+''.join('<td>'+str(c)+'</td>'for c in row)+'</tr>'for row in data)+'</tbody></table></div>'
def scoreRows(n):
 for b in P:
  g=G[b,n]
  for w in [0,1]:
   s=g['candidateSeat']^w
   yield [n,str(b)+' 秒组','基线' if w else '合并版',s,*g['scores'][s],g['totals'][s],'胜'if g['winner']==s else '负',sum(m['resource']for m in g['moves']if m['seat']==s),f'<a href="{repl(b,n)}">回放</a>']
scorehead=['局','对照','角色','座位',*cols,'总分','胜负','纯拿','存档']
def summary(k):
 b,n,i=k;x=D[k];z=Z[k];m=M[k];e=E[k]
 dep=R[k]['撤去正净增后']
 route=' → '.join(m['labels'])
 need=str(U[k]['need1']) if i<9 else '—'
 nextlabel=label(M[nxt(k)])if i<9 else '本方最后一动'
 opp=' / '.join(' → '.join(r['path'])for r in e['opp']) or '两次行动之间没有对手落骰，或本方已无下一动'
 model='两套模拟的推进减纯拿终局净分为 '+deltas(k)+' 分。' if x['n']else '本次没有找到可比的直接推进候选。'
 tag=''
 if group(k)=='推':
  tag=' 初筛复算结果为'+stages[debut(k)]+'。'
  if debut(k)in ['靠后','靠前']:tag+=f'共 {z["worlds"]} 个初筛情景。实际路径排 {z["rankPlay"]}，推进路径排 {z["rankAlt"]}。'
 if x['truncated']:tag+=' 替代链只列至首次揭示，后续由模拟策略接管。'
 return f'''<details id="m{ident(k)}" class="case" data-kind="{group(k)}" data-b="{b}"><summary>{lbl(k)}　{esc(m['labels'][0])}　<strong>{names[group(k)]}</strong>　{deltas(k)}　{'◆' if robust(k) else ''}</summary>
 <p>起手库存 {' / '.join(map(str,e['begin']['res']))}，净增 {R[k]['库存净增']}。到下动结束最少需保留 {need} 件。{esc(dep)}。</p>
 <p><b>实战</b>　{esc(route)}<br><b>对手</b>　{esc(opp)}<br><b>本方下一动</b>　{esc(nextlabel)}</p>
 <p><b>直接推进候选</b>　{esc(x['label']) or '—'}<br>{model}{tag}</p>
 <p>当动前后本方七项投影分合计 {sum(e['begin']['score'])} → {sum(e['end']['score'])}。<a href="{repl(b,n)}">存档</a>　<a href="#game{n}">两版实战七项分</a></p></details>'''
p=[]
add=p.append
add('''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>姬路城 · 纯拿资源逐动复盘</title>
<style>
*{box-sizing:border-box}html{scroll-padding-top:15px}body{margin:0 auto;max-width:1230px;background:#f6f6f1;color:#193431;padding:30px 4% 70px;font:16px/1.72 system-ui}h1,h2,h3{line-height:1.35}h1{font-size:clamp(28px,4vw,42px)}h2{margin:38px 0 14px}a,b,strong{color:#006757}a{text-underline-offset:3px}aside{padding:14px 22px;background:#e4f0eb;border-left:4px solid #09715e}article{padding:16px 22px;margin:15px 0;background:white;border-radius:10px}h3{margin:0 0 10px}small{color:#516865}.scroll{overflow:auto;max-height:73vh}table{background:white;width:100%;font:14px/1.6 system-ui;font-variant-numeric:tabular-nums;border-collapse:collapse;white-space:nowrap;text-align:right}td,th{padding:7px 10px}th{background:#1f5049;color:#fff;position:sticky;top:0}td:first-child,th:first-child{text-align:left}tr:nth-child(even){background:#eaf1ef}details{background:white;padding:10px 16px;border-bottom:1px solid #dee7e5}details[open]{background:#fafffd}summary{cursor:pointer}select{padding:6px 10px;color:inherit;font:inherit}nav{line-height:2.1}p{margin:10px 0}details:target{outline:2px solid #bf7728}
</style><small>姬路城　/　同一合并版　/　50 个开局换座　/　对手均为 5647a6f 初始基线 5 秒</small>
<h1>哪一步值得花一整动拿资源？</h1>
<aside>复盘 200 局、合并版 1,800 次骰子行动。最值得查的是能提前完成下一动目标的走法。41 次两种模拟都更看好直接推进，其中 25 次实战下一动确实依赖新资源并成功推进。单看资源有没有用掉会漏掉这些机会。</aside>
<nav><a href="#cases">重点局面</a>　<a href="#stage">初筛与验证</a>　<a href="#cross">20 个同局分岔</a>　<a href="#all">207 次纯拿</a>　<a href="#scores">200 局七项得分</a>　<a href="#method">口径与数据</a></nav>''')
add(wrap(['合并版','胜负','均分','均净分','纯拿','第一轮','第二轮','第三轮','连拿局数','下一动推进','派出总人数'],[[f'{b} 秒',f"{S[b]['wins']} 胜 {100-S[b]['wins']} 负",S[b]['meanScore'],diffstr(st.mean(G[b,n]['net']for n in range(1,101))),S[b]['pure'],*[r['pure']for r in S[b]['perRound']],S[b]['consecutivePure'],f"{S[b]['nextMain']} / {S[b]['hasNext']}",S[b]['placed']]for b in P]))
add('<p>10 秒组比 5 秒组多拿 2.88 分，基线也多拿 0.61 分。净分提高 2.27，11 局负转胜，12 局胜转负。按 50 个开局先取换座平均，净分变化的近似 95% 区间为 −0.35 至 +4.89 分，胜率变化为 −9.85 至 +7.85 个百分点。额外时间的效果仍不确定。</p>')
add(wrap(['组别','角色',*cols,'均分'],[[str(b)+' 秒','合并版' if v['role']=='after' else '初始基线',*[f'{x:.2f}' for x in v['meanItems']],v['meanScore']]for b in P for v in jread(P[b]/'summary.json')['summaries']]))
add('''<p>合并版的场均增分主要来自武士（+1.34）、园丁（+0.60）和家族分（+0.41），剩余资源只增加 0.06 分。10 秒组第一轮少拿 3 次，第二轮多 2 次，第三轮多 6 次。</p>
<h2 id="cases">值得回到棋盘上看的局面</h2><p>下文的正数表示直接推进比实战纯拿的模拟终局净分更高。每组两个数字来自两套简化的后续走法。实战比分统一把合并版写在前面。</p>''')
notes=[
((10,49,4),'手里有 9 钱，又花一动拿 2 钱','珊瑚 6 去鹤之间，跳过效果。把净增的 2 钱拿走，后面两动仍然能原样执行。对手紧接着拿走墨黑 4，派园丁、上 5 铁演武场，再派家臣。合并版下一动靠墨黑 3 才连派三名武士。','当动墨黑 4 走领地，已有 3 铁，先补 2 铁就能启动。两次 5 铁、一次 1 铁，三名武士全能提前落地。替代走法还会两次触发鹤之间。两套模拟支持提前推进，主要收益来自己方增分。实战 64 比 81。'),
((10,34,4),'同一颗墨黑 4，当动就能派五个人','起手 4 粮、4 铁、1 珍珠母、11 钱、1 印章。实战去竹之间，净增 3 铁、2 钱。下一动用象牙 6 完成三园丁、两武士。若按实战顺序，补的铁确实有用。','换到墨黑领地先拿 1 铁，立刻达到 5 铁。菖蒲之庭接演武场，奖励再补粮铁，继续花见之庭、第二个演武场和古井之庭。相同人物落点顺序提前一动。实战仍以 72 比 54 获胜。此处初筛存活数未复原，不对具体淘汰阶段下结论。'),
((10,69,2),'下一动用到印章，园丁却不需要等','手里有 2 粮，已经付得起松石之庭。实战珊瑚 4 去梅之间拿井奖励。下一动再用象牙 6 派园丁，进月之间拿 2 家族分，又触发一次井。','撤去上动所得，原路线卡住的地方是最后用 2 印章换 1 粮。派人本身可提前完成。直接用象牙 6 仍能拿铁和印章。两套模拟里对手平均少得 10.56 和 2.69 分，说明要把对手应手一起比较。实战 64 比 52。'),
((5,12,1),'两版在完全相同的开局做了不同选择','5 秒版用珊瑚 5 去井，库存净增 8 件，第二动才连派两名园丁。10 秒版先兑 1 钱，同一颗珊瑚 5 去领地，直接打出苔绿之庭和松石之庭，首动园丁已计 10 分。','单独比较两条实战前缀，直接推进的两组模拟净分为 +15.41、+11.16。下方固定候选的独立筛选另选出一条少做兑换的路线，所以数值略有不同。两局实战分别赢 10 分、3 分，不能用最后比分给第一动定对错。'),
((5,74,2),'既能补资源又能派人','实战象牙 1 去井，主要为了下一动支付印章。对手随后用象牙 3 完成 5 铁演武场、派家臣和晋升。','换成墨黑 5 可以先上 1 铁演武场，借月之间同时拿 2 家族分、1 钱和 1 印章。模拟净分差主要来自对手后续少得分，不能直接认定墨黑 5 能封死象牙 3。实战 43 比 72。'),
((10,76,5),'连拿两次，先查第一动','有 6 粮、2 钱时，实战先补珍珠母和铁，再拿 5 钱。第一动增量全撤，第二动还能原样走。此时可直接花 4 粮派菖蒲之庭园丁，先拿 7 园丁分，放弃付费后续。','等到第 6 动再单独比较，两套模拟反而支持拿钱，直接派园丁的差值为 −3.4 和 −2.7 分。拿的钱在轮末结算就要用。连续拿资源应当从第一动开始复盘。实战 61 比 85。'),
((5,83,8),'值得保留的倒数第二动','已有 3 粮、4 铁，离 4 粮园丁和 5 铁武士各差 1。墨黑 6 去井同时补上缺口，拿到的印章也参与最后的兑换。','末动菖蒲之庭接 5 铁演武场，再派家臣入城。投影分从 31 到 50。原末动至少需保留 1 粮、1 铁和 1 印章，另 5 钱不影响这条行动链的合法性。两种模拟都支持先拿资源。后期抽样结果重复度高，重点看可复核的行动链。实战 50 比 34。'),
((10,60,1),'开局有明确缺口的铺垫','起手 1 珍珠母、0 印章。实战墨黑 5 先拿井奖励，下一动用印章启动家臣，随后入城。下一动原路线需要的新增资源正好是 1 珍珠母和 1 印章。','5 秒组首动派园丁，10 秒组首动拿资源。直接比较这两条实战路线，两种后续模拟分别支持拿资源 2.00 和 4.22 分。10 秒组实战 56 比 27，后续发展也与 5 秒组不同。')]
for k,title,first,second in notes:
 add(f'<article><h3>{title}</h3><small>{link(k)}　独立候选的模拟净分变化 {deltas(k)}</small><p>{first}</p><p>{second}</p></article>')
add('''<h2 id="stage">哪些值得优先改</h2>''')
add(wrap(['范围','纯拿记录','推进占优','纯拿占优','未一致','无可比链'],[[label,len(ks),*[sum(group(k)==w for k in ks)for w in ['推','拿','异','无']]]for label,ks in [('第 '+str(r)+' 大轮',[k for k in D if M[k]['round']==r])for r in (1,2,3)]+[('全部',list(D)),('只需保留 0–1 件',[k for k in D if k[2]<9 and U[k]['need1']<2]),('至少需保留 2 件',[k for k in D if k[2]<9 and U[k]['need1']>=2])]]))
add('''<p>对还有下一动的 204 次纯拿，逐一尝试撤去各类正净增，保留其他棋盘变化。45 次一件都不必留，50 次只需留一件。95 次低需求记录中有 27 次两套模拟都倾向推进，另 30 次都倾向拿资源。件数不能用来直接罚分。需求量只描述原行动序列，不代表实际消耗或全部未来用途。</p>
<p>41 次推进占优的记录里，有 10 次能把实战下一动的人物操作、目标和顺序完整提前。另有 7 次虽然也能提前，两套模拟都倾向先拿。提前做只是值得加入比较的方案。</p>
<p>按存档初筛批数重跑候选生成与初筛，41 次中有 23 次推进方案排名较低，5 次已被初筛淘汰，5 次排名更高但最后未获选，4 次没有匹配推进前缀，4 次存活数与记录不同。复算忽略墙钟，保留各阶段工作量约束。存档没有保存所有分支排名，以上为离线诊断。</p>
<aside><b>优先试验</b>　当暂定方案是纯拿资源时，从下一动计划提取派人、晋升及连锁奖励，查本动能否换点或调整领取顺序直接做到。保留一条最有竞争力的推进方案，与纯拿方案共用剩余复评时间。用相同新情景分别让对手应手，比较后续净分。下一动资源不足、路线未找到或推进收益不稳定时，保留原选择。先不改估值系数。</aside>
<h2 id="cross">20 个走到同一局面的分岔</h2>
<p>逐步核对从开局到决策前的全部动作，只有一边纯拿、另一边派人或晋升才纳入。两种后续模拟都支持实战推进的有 3 次，都支持纯拿的有 4 次，其余 13 次不一致。两条实战前缀与独立筛选方案分开计算。正数始终表示推进一侧更好。</p>''')
add(wrap(['纯拿方','另版实际推进首步','模拟 A','模拟 B','5 秒实战净分','10 秒实战净分'],[[link(k),M[15-k[0],*k[1:]]['labels'][0],*[diffstr(v)for v in X[k]],*[diffstr(G[b,k[1]]['net'])for b in P]]for k in sorted(X,key=lambda k:k[1])]))
add('''<h2 id="all">207 次纯拿资源</h2>
<p>点击行查看库存、对手应手、原下一动与替代方案。库存顺序为粮、铁、珍珠母、钱币、印章。◆ 标记两套模拟均偏向推进，且每套均值均超过各自两倍标准误的 13 次，作为优先复查样本。</p>
<p><select id="clock"><option value="">全部时限</option><option value="5">5 秒</option><option value="10">10 秒</option></select>　<select id="kind"><option value="">全部结果</option><option value="推">推进占优</option><option value="拿">纯拿占优</option><option value="异">未一致</option><option value="无">无可比链</option><option value="star">◆ 优先复查</option></select>　<span id="total"></span></p>''')
for k in sorted(D,key=lambda k:(k[1],k[2],k[0])):add(summary(k))
add('<h2 id="scores">200 局逐项得分与全部回放</h2><p>同一局号共四行。10 个局号一组，双方各自对同一个初始基线。</p>')
for begin in range(1,101,10):
 add(f'<details><summary>第 {begin}–{begin+9} 局</summary>')
 body=wrap(scorehead,[row for n in range(begin,begin+10)for row in scoreRows(n)])
 for n in range(begin,begin+10):body=body.replace(f'<tr><td>{n}</td>',f'<tr id="game{n}"><td>{n}</td>',1)
 add(body+'</details>')
add('''<h2 id="method">复核方法及原始明细</h2>
<p>纯拿记录指本方整次骰子行动获得资源，未派人或晋升，也未取得家族分、影响力、新灯笼、换牌或新恩赏。存在兑换、占位和改变桥上骰子的影响。两场的 207 条记录有 12 条从开局到当动结束完全重复，按相同动作历史去重后 195 条，其中 37 条推进占优，79 条纯拿占优，61 条未一致，18 条未找到候选。没有把两场当成独立样本。</p>
<p>每次只减去原行动结束时各类库存的正净增，逐一枚举保留量。C++ 核心检查原存档的每一步是否合法，除本方五类库存外，序列化状态必须一致。第 9 动不计下动需求。下动结束之前包含对手行动、轮末结算以及本方连锁小选择，最低件数会受兑换和库存上限影响。</p>
<p>在原始局面用冻结的合并版 C++ 搜索至多 8 条推进方案，也尝试同骰换点。先用 4 个重采样情景筛前三，再补 8 个选出一条。另取 32 个不同种子的隐藏牌序及后续骰子情景，双方各用相同的模拟策略推到终局，比较推进与纯拿的终局净分差。A 为宽度 16、保留 2 条计划，B 为宽度 8、保留 1 条计划。20 次实战分岔使用另外一组 32 个情景。遇到揭示信息时只固定至揭示那一步，后续重新规划。</p>
<p>两种模拟共享同一估值，没用实战全时限，模拟对手也没有重跑原基线的完整搜索。晚局可能出现大量相同结果。筛查样本经过多次比较，◆ 标记不代表正式显著性。41 次是复查线索，不能直接换算成胜率或确定失分。</p>
<p><a href="detail.csv">207 条中文明细</a>　<a href="units.csv">逐份撤资源结果</a>　<a href="cross.jsonl">20 处实战分岔模拟与七项分</a>　<a href="menu5.csv">5 秒初筛</a>　<a href="menu10.csv">10 秒初筛</a></p>''')
for b,d in P.items():
 add(f'<p>{b} 秒　<a href="{d}/index.html">实战全报告</a>　<a href="{d}/moves.csv">逐动表</a>　<a href="{d}/plan-audit/alternative.json">替代方案及双方七项均分</a>　<a href="{d}/plan-audit/alternative-protocol.json">模拟存档说明</a>　<a href="{d}/plan-audit/alternative-0.jsonl.gz">偶数局模拟记录</a>　<a href="{d}/plan-audit/alternative-1.jsonl.gz">奇数局模拟记录</a></p>')
add('''<script>
const cases=[...document.querySelectorAll('details.case')], clock=document.querySelector('#clock'),kind=document.querySelector('#kind');
function filter(){
 let count=0;
 for(const e of cases){e.hidden=!!((clock.value&&clock.value!==e.dataset.b)||(kind.value&&(kind.value==='star'?!e.querySelector('summary').textContent.includes('◆'):kind.value!==e.dataset.kind)));if(!e.hidden)count++}
 document.querySelector('#total').textContent=count+' 条';
}
function jump(){
 const e=document.getElementById(location.hash.slice(1));if(!e)return;
 if(e.hidden){clock.value=kind.value='';filter()}
 const parent=e.closest('details');if(parent)parent.open=true;
 requestAnimationFrame(()=>e.scrollIntoView({block:'start'}));
}
clock.onchange=kind.onchange=filter;window.onhashchange=jump;filter();jump();
</script></html>''')
Path('index.html').write_text(''.join(p))
with open('detail.csv','w',encoding='utf-8-sig',newline='')as f:
 w=csv.writer(f);w.writerow(['时限','局','己方第几动','大轮','自己净分','实际链','净增','净增件数','下一动结束最少保留件数','下一动','撤资源检查','替代链','模拟A净分差','模拟B净分差','模拟结论','优先复查','人物操作相同','初筛推断','同局实战分岔A','同局实战分岔B','存档'])
 for k in D:
  b,n,i=k;x=D[k]
  w.writerow([b,n,i,M[k]['round'],G[b,n]['net'],label(M[k]),R[k]['库存净增'],U[k]['units'],U[k]['need1']if i<9 else '',label(M[nxt(k)])if i<9 else '',R[k]['撤去正净增后'],x['label'],x['delta'],x['deltaAlt'],names[group(k)],'是'if robust(k)else '','是'if common(k)else '',stages[debut(k)]if group(k)=='推'else '',*X.get(k,['','']),repl(b,n)])
from html.parser import HTMLParser
class Check(HTMLParser):
 def handle_starttag(self,t,a):
  d=dict(a)
  if 'id'in d:
   assert d['id'] not in ids
   ids.add(d['id'])
  if 'href'in d:links.append(d['href'])
ids=set();links=[];Check().feed(Path('index.html').read_text())
for link in links:assert (link[1:]in ids if link.startswith('#')else Path(link).is_file()),link
assert len(rows('detail.csv'))==207 and len([l for l in links if l.endswith('.json')and 'replay'in l])==607
print(len(links),len(ids),len(D))
