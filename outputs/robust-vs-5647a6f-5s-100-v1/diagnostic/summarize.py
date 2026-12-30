from pathlib import Path
from statistics import mean,stdev
from math import sqrt
from collections import Counter,defaultdict
from html import escape
from hashlib import sha256
import csv,json,gzip,re,zipfile
D=Path(__file__).resolve().parent
B=D.parent
A=B.parent/'triple-vs-5647a6f-5s-100-v1'
def load(p):return json.loads(p.read_text())
def valid(g):return not 31<=g['id']<=40
def key(g):return g['id'],g['ply']
def save(name,head,rows):
 with (D/name).open('w',encoding='utf-8-sig',newline='') as f:
  w=csv.writer(f);w.writerow(head);w.writerows(rows)
def num(v):return f'{v:+.2f}'
def link(file,label):return f'<a href="{file}">{label}</a>'
def table(columns,rows):
 return '<div class="scroll"><table><thead><tr>'+''.join(f'<th>{x}</th>' for x in columns)+'</tr></thead><tbody>'+''.join('<tr>'+''.join(f'<td>{x}</td>' for x in row)+'</tr>' for row in rows)+'</tbody></table></div>'
def same_stage(r,a):
 if not a['n']:return '未找到替代'
 if not r:return '终局直接比较'
 path=a['path']
 def placement(p):return next(p[i:i+5] for i in range(0,len(p),5) if p[i]==1)
 exact=[p for p in r['pool'] if p[4:4+len(path)]==path]
 if not exact:
  return '同骰位，链不同' if any(placement(p[4:])==placement(path) for p in r['pool']) else '未收录该骰位'
 tag=max(x[0] for x in exact)
 return ['止于初筛','止于短名单','复验原首选','复验挑战者'][tag]
def pref(a):
 if not a['n']:return '无替代'
 if min(a['delta'],a['deltaAlt'])>0:return '推进'
 if max(a['delta'],a['deltaAlt'])<0:return '纯拿'
 return '未一致'
def group(r):
 if not r:return '末动精确比较'
 if 1 in r['types']:return '推进参与二选一'
 return '推进止于短名单' if r['mainShortlist'] else '首批无明确推进'
V=['原三动','稳健三动']; root=['../../'+A.name+'/','../']
names=load(B/'protocol.json')['components']
games=[];allscore=[];alt=[];stocks=[]
base=load(A/'protocol.json')
for z,d in enumerate([A,B]):
 p=load(d/'protocol.json')
 assert p['games']==base['games'] and p['hashes']['before']==base['hashes']['before'] and p['components']==names
 assert p['budgets']=={'before':5000,'after':5000}
 for k in ['before','after']:assert sha256((d/(k+'.wasm')).read_bytes()).hexdigest()==p['hashes'][k]
 assert load(d/'summary.json')['gamesVerified']==100
 L=[]
 with (d/'scores.csv').open(encoding='utf-8-sig') as f:scorecsv=list(csv.DictReader(f))
 for i in range(1,101):
  g=load(d/'games'/f'game-{i}.json')
  c=g['candidateSeat'];v=load(d/g['replayPath']);assert g['hashes']==p['hashes'] and g['id']==i and g['seed']==p['games'][i-1]['seed'] and c==p['games'][i-1]['candidateSeat']
  assert len(v['actions'])==g['actionsVerified']
  if z:assert games[0][i-1]['init']==v['config']
  winner=g['winner']
  assert winner in (0,1) and g['totals'][winner]>=g['totals'][1-winner]
  for s in [c,1-c]:
   sc=g['scores'][s]
   assert sum(sc)==g['totals'][s] and len(sc)==7
   row=next(x for x in scorecsv if int(x['局'])==i and int(x['座位'])==s)
   assert [int(row[k]) for k in names]==sc and int(row['总分'])==sum(sc)
   mm=[m for m in g['moves'] if m['seat']==s];assert len(mm)==9
   allscore.append([i,g['seed'],V[z],['实验方','基线'][s!=c],s,*sc,sum(sc),'胜' if s==winner else '负',sum(x['resource'] for x in mm),sum(x['main'] for x in mm),root[z]+g['replayPath']])
  ms=[m for m in g['moves'] if m['seat']==c]
  L.append(dict(id=i,init=v['config'],seed=g['seed'],seat=c,win=int(winner==c),score=g['totals'][c],opp=g['totals'][1-c],net=g['totals'][c]-g['totals'][1-c],pure=sum(m['resource'] for m in ms),main=sum(m['main'] for m in ms),consec=int(any(m['resource'] and n['resource'] for m,n in zip(ms,ms[1:])))))
 games.append(L);alt.append(load(d/'plan-audit/alternative.json'));stocks.append(load(d/'plan-audit/stock.json'))
 assert len(alt[z])==sum(g['pure'] for g in L)
 assert list(map(key,alt[z]))==list(map(key,stocks[z]))
 assert not zipfile.ZipFile(next(d.glob('*-100-games.zip'))).testzip()
save('scores-paired.csv',['局','种子','场次','角色','座位',*names,'总分','胜负','纯拿','推进','回放'],sorted(allscore,key=lambda x:x[0]))
def paired(fn,metric):
 byseed=defaultdict(list)
 for a,b in zip(*games):
  if fn(b):byseed[b['seed']].append(b[metric]-a[metric])
 assert all(len(xs)==2 for xs in byseed.values())
 x=[mean(t) for t in byseed.values()];n=len(x);half=stdev(x)/sqrt(n)*{50:2.009575,45:2.015368}[n]
 return [u*(100 if metric=='win' else 1) for u in [mean(x),mean(x)-half,mean(x)+half]]
def interval(v):
 x,l,h=v;return f'{x:+.2f}  [{l:+.2f}, {h:+.2f}]'
reviews={key(x):x for x in map(load,D.glob('review-*.json'))}
pool={key(x):x for x in map(load,D.glob('pool-*.json'))}
assert len(reviews)==156 and all(x['ok'] for x in reviews.values())
assert len(pool)==120 and all({k:v for k,v in r.items() if k!='pool'}==reviews[key(r)] for r in pool.values())
print('复核',len(reviews),len(pool))
audit=[];analysis=[]
for a,s in zip(alt[1],stocks[1]):
 r=pool.get(key(a));stage=same_stage(r,a)
 rec=dict(a,stage=stage,group=group(r),preference=pref(a),nextMain=s['nextMain'],blocked=s['byNext'])
 analysis.append(rec)
 if a['n']:assert a['n']==32
 audit.append([*key(a),a['seat'],int(valid(a)),rec['group'],stage,rec['preference'],a['delta'],a['deltaAlt'],a['se'],a['seAlt'],s['nextMain'],s['byNext'],a['actualLabel'],a['label'],a['truncated'],*[r[k] if r else '' for k in ['mainCandidates','mainShortlist','changed','risk']]])
save('choices.csv',['局','本人第几动','座位','排除异常后保留','原复验','独立替代前缀在原搜索中的位置','两模拟共同偏好','推进相对纯拿净分A','净分B','标准误A','标准误B','下动推进','撤去净增阻断下动或之前','实战链','替代链','前缀止于揭示','初选推进数','短名单推进数','复验换选','风险项翻转'],audit)
both=[x for x in analysis if x['preference']=='推进']
assert len(both)==15
print('替代前缀',Counter(x['stage']for x in both),Counter(x['stage'] for x in analysis))
print('分组',[(key(x),x['stage'],x['group'],x['truncated'])for x in both])
print('净分区间',[[interval(paired(f,k)) for k in ['win','net','pure']]for f in [lambda x:True,valid]])
print('提取',[(x['id'],x['ply'],x['label'][:42])for x in both if x['id'] in [62,65,56]])
E={key(r):r for r in load(D/'equivalence.json')}
assert len(E)==112 and all(max(x['equiv'],default=-1)==max(x['exact'],default=-1) for x in E.values())
assert Counter(x['stage'] for x in both)=={'止于初筛':7,'同骰位，链不同':5,'止于短名单':2,'复验原首选':1}
assert Counter(pref(x) for x in analysis)=={'推进':15,'纯拿':58,'未一致':41,'无替代':8}
print('动作复验',Counter((x['types'][1-x['changed']],x['types'][x['changed']])for x in reviews.values() if x['risk']))
assert all(x['ok'] for x in reviews.values())
with (D/'ranking/predictions.csv').open(encoding='utf-8-sig') as f:
 F=[r for r in csv.DictReader(f) if r['pure']=='True']
assert len(F)==70
first=[r for r in F if int(r['ply'])==1]
assert len(first)==17 and sum(float(x['raw_hits']) for x in first)==0
assert sum(int(r['covered']) for r in F)==42
assert sum(float(r['raw_hits']) for r in F)==sum(float(r['rerank_hits']) for r in F)==14
print('首动占比',mean(float(x['raw_conf']) for x in first))
for z,d in enumerate([A,B]):
 prot=load(d/'plan-audit/alternative-protocol.json');count=0
 for name in prot['streams']:
  with gzip.open(d/'plan-audit'/name,'rt') as f:
   for line in f:
    obj=json.loads(line)
    assert len(obj['actions'])%5==0 and all(len(row)==7 for row in obj['scores']) and len(obj['scores'])==2
    count+=1
 assert count==prot['rawRecords']
print('核对模拟计分和存档完成')
out=['''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>白城 · 稳健三动版复盘</title><style>
*{box-sizing:border-box}body{font:16px/1.68 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;color:#203444;background:#f6f7f4;margin:0}main{width:min(1250px,96%);margin:36px auto 100px}h1,h2,h3{line-height:1.32}h1{font-size:clamp(25px,3.2vw,41px);letter-spacing:-.8px}h2{margin:36px 0 12px;font-size:23px}h3{font-size:18px}a{color:#00685c;text-decoration-thickness:1px;text-underline-offset:3px}small,.note{color:#556b76}b,strong{color:#066456}.lead{border-left:4px solid #087865;padding:12px 20px;background:#e6f1e9}section{background:white;padding:12px 22px 22px;margin:20px 0;border-radius:10px}section h2{margin-top:14px}nav{display:flex;flex-wrap:wrap;gap:6px 23px}.scroll{overflow:auto;max-height:78vh}table{font-size:14px;line-height:1.45;font-variant-numeric:tabular-nums;border-collapse:separate;border-spacing:0;width:100%;white-space:nowrap}td,th{border-bottom:1px solid #dee7e5;padding:8px;text-align:right}td:first-child,th:first-child{text-align:left}th{color:#fff;background:#1e434b;position:sticky;top:0}tr:nth-child(even){background:#f3f7f6}tr:hover{background:#fff5dc}details{border-top:1px solid #d7e1e2;padding:10px 0}summary{cursor:pointer;font-weight:600;color:#154e56}p{margin:.7em 0}.path{font-size:14px}summary::marker{color:#008473}details[open] summary{margin-bottom:10px}body a:hover{color:#aa5621}@media(max-width:700px){section{padding:8px 12px}td,th{padding:6px}main{margin-top:15px}}@media print{.scroll{max-height:none;overflow:visible}table{font-size:9px}th,td{padding:3px}section{padding:0}}</style><main id="top">
<small>白城 · AI 搜索复盘　/　50 个开局 × 双席换座 × 两版</small><h1>纯拿资源之前，哪些推进方案被筛掉了？</h1>
<p class="lead">稳健版没有显示出稳定优势。两种模拟都看好直接推进的 15 个局面里，原搜索都覆盖了对应骰子和落点，但只有 1 条对应的行动链进入了最终复验。下一步优先检查同一落点下的连锁选择，以及筛选时过早丢掉的分支。</p>
<nav><a href="#result">对局结果</a><a href="#cost">同局面比较</a><a href="#search">筛选与预测</a><a href="#cases">15 个局面</a><a href="#scores">逐局七项得分</a><a href="#files">原始资料</a></nav>
<section id="result"><h2>01　两组各 100 局</h2><p>两版各自对战同一个初始基线 5647a6f。逐局核对相同开局种子与实验方座位，基线 Wasm 哈希一致。双方每次完整骰子行动的预算均为 5 秒，连锁小选择共用预算。两组对局的走法从分歧处起可以不同。</p>''']
add=out.append
rows=[];cis=[]
for subset,f in [('全样本',lambda x:True),('剔除异常',valid)]:
 for z,L in enumerate(games):
  subsetL=[x for x in L if f(x)]
  rows.append([subset,V[z],len(subsetL),sum(x['win']for x in subsetL),*[f'{mean(x[k]for x in subsetL):.2f}'for k in ['score','opp','net']],*[sum(x[k] for x in subsetL)for k in ['pure','consec','main']]])
 cis.append([subset,*[interval(paired(f,k)) for k in ['win','net','pure']]])
add(table(['样本','实验方','局数','胜场','己方均分','基线均分','均净分','纯拿次数','有连续纯拿的局数','派人或晋升次数'],rows))
add('<p>稳健版第 31–40 局的 10 个工作进程同时出现约 16 分钟的计时停顿，受影响决策历时 967–971 秒，CPU 用时约 0.05–3.98 秒。原因未确认。两版同时去掉这 5 对开局后，方向相同。两组的原始成绩全部保留。</p>')
add(table(['稳健版减原三动版','胜率差（百分点）','场均净分差','场均纯拿次数差'],cis))
add('<p class="note">括号内为近似 95% 配对区间。先按种子将两席差值平均，再用 50 个或 45 个种子计算 t 区间。三项都跨过零，不能据此认定稳定变强或变弱。净分增加的 1.16 分里，己方多拿了 0.22 分，基线少拿了 0.94 分。</p>')
rows=[]
for z in [0,1]:
 for role in ['实验方','基线']:
  sub=[x for x in allscore if x[2]==V[z]and x[3]==role]
  rows.append([V[z]+'场 · '+role,*[f'{mean(x[k] for x in sub):.2f}'for k in range(5,13)]])
add(table(['每方 100 局均分',*names,'总分'],rows))
add('''</section><section id="cost"><h2>02　纯拿的资源用上了，仍可能有更好的走法</h2>
<p>原三动版有下一动的 109 次纯拿中，87 次下一动派人或晋升。稳健版为 99/120，分别为 79.8% 和 82.5%。从纯拿结束后撤掉这一步净增加的库存，照走原存档，到下一动结束前或当步会走不通的次数由 77/109 变成 90/120。这个检验只说明原路线是否需要这些资源，无法判断换一条路线是否更好。</p>
<p>从每个纯拿开始前的公开局面另找至多 8 条直接派人或晋升方案。先用独立情景筛出一条，再与实战纯拿在相同的 32 个留出情景中配对。两种快速模拟都使用冻结 C++ 核心，分别以宽度 16、2 个计划和宽度 8、1 个计划走到终局。若翻牌，固定走法只到揭示当步，之后重新规划。下表的分差均为推进相对纯拿的平均净胜分变化，正数表示推进有利。</p>''')
rows=[]
for label,sub in [('原三动版',alt[0]),('稳健版',alt[1]),('稳健版剔除异常',list(filter(valid,analysis))),*[(k,[x for x in analysis if x['group']==k]) for k in ['首批无明确推进','推进止于短名单','推进参与二选一','末动精确比较']]]:
 available=[x for x in sub if x['n']]
 counts=Counter(pref(x)for x in sub)
 rows.append([label,len(sub),len(available),counts['推进'],counts['纯拿'],counts['未一致'],num(mean(x['delta'] for x in available)),num(mean(x['deltaAlt'] for x in available))])
add(table(['样本','纯拿','有替代','两种都选推进','两种都选纯拿','未一致或持平','模拟 A','模拟 B'],rows))
add('<p>稳健版有 15 次两种模拟均偏向推进，其中 12 次实战下一动也派人或晋升。按两种模拟的分差都大于各自两倍情景标准误作探索性筛选，仅剩第 56、62、65 局这 3 处。共用情景、相似的模拟策略和多次筛选都会限制解释，不能将 15 次都判作实战错误，也不能把分差直接加到实战成绩上。</p></section>')
add('''<section id="search"><h2>03　下一版优先检查初筛和连锁选择</h2>
<p>按实战已完成的采样批数复现了 156 个局面，逐一核对实际行动链、诊断计数和应手分布。含 120 个还有下一动的纯拿局面，以及 40 个风险项影响选择的局面，二者有 4 个重叠。另 2 次纯拿是第九动的终局直接比较。</p>
<p>120 次中，10 次在首批候选的公开前缀中没有明确的派人或晋升。其余 110 次都有推进方案进入最多 5 条的短名单。其中 66 次推进没有进入最终二选一，44 次有推进参加。后者中 25 次保留原纯拿首选，19 次由纯拿替换初筛推进首选。未找到明确推进的情况也可能是搜索覆盖不足。</p>''')
rows=[]
for desc,xs in [('两种模拟都选推进',both),('其余有替代且经复验',[x for x in analysis if x['n'] and x['ply']!=9 and pref(x)!='推进']),('两种都选推进，剔除异常',list(filter(valid,both)))]:
 c=Counter(x['stage'] for x in xs)
 rows.append([desc,len(xs),c['未收录该骰位'],c['同骰位，链不同'],c['止于初筛'],c['止于短名单'],c['复验原首选']+c['复验挑战者']])
add(table(['按具体替代链追踪','位置数','骰位未收录','有骰位但链不同','止于初筛','止于短名单','进入二选一'],rows))
add('''<p>上表追踪离线另找的那条具体推进方案，和前表统计的任意推进方案不同。匹配骰子颜色、左右与点位后，逐步比对兑换、支付和奖励，另用 C++ 核对落地状态。涉及揭示时按公开前缀核对。15 条中有 2 条只比较到揭示。其余 97 个可比位置中也只有 8 条进入二选一。因此这是值得单测的筛选问题，不能从入选率推断它导致了输局。</p>
<p><b>应手覆盖与命中。</b>剔除异常批次，仅看同轮、下一步轮到对手的 70 次纯拿。对手真实骰子与落点出现在 42 次复验中，复验次数最高的落点只猜中 14 次。首动纯拿的 17 次里，最高频落点平均占复验的 53% 左右，实际命中 0 次。按开局种子分 5 折，用记录的候选频次、骰子和点位重排，纯拿组仍为 14/70。全部 540 个同轮应手的首选命中率从 22.0% 到 22.6%，并列均分。复验次数由采样方式决定，不能直接解释为真实概率。</p>
<p><b>风险项的影响。</b>固定候选及复验样本，单独去掉风险项会翻转 40 次选择。按候选链分类，启用时有 3 次从纯拿转其他、2 次从其他转纯拿，净少选 1 条纯拿。其余翻转不改变纯拿分类。这是局部决策比较，无法换算成胜场。</p>
<p class="lead"><b>建议的单变量实验</b>　以原三动版为对照，维持整动 5 秒，锁定应手策略。先覆盖不同合法首动作，再将部分初筛时间用于复查有竞争力的落点下不同的兑换、支付和奖励组合。对分差小且估计不稳的走法，用同一组新情景配对复比，直到剩余时间不足。先用留出局面同时查漏掉多少优质推进、误伤多少有效备料，再用新种子换座验证胜率和净胜分。不按纯拿次数直接扣分。</p></section>
<section id="cases"><h2>04　15 个值得复查的局面</h2>
<p>第 62 局第 5 动，实战用象牙 4 去御菊井。另一路用珊瑚 3 去月之间，派武士、晋升家臣，还能触发御菊井。原搜索在这个骰位比较过 4 条链，没有保留完全相同的连锁选择。实战已以 65 比 48 获胜，模拟优势表示可能有更高收益，不能把它算成丢掉的胜场。</p>
<p class="note">展开可看实战与替代链、两种模拟的双方七项平均分，以及原搜索对同一骰位看过的走法。每条分差为模拟平均值，括号内是配对标准误。局号对应两版相同的种子和实验方座位。</p>''')
for x in sorted(both,key=lambda r:(-min(r['delta'],r['deltaAlt']),r['id'])):
 i=x['id'];ply=x['ply'];score=games[1][i-1]
 add(f'<details id="case{i}-{ply}"'+(' open'if i==62 else '')+f'><summary>第 {i} 局 · 第 {ply} 动　{x["stage"]}　A {num(x["delta"])}（{x["se"]:.2f}）　B {num(x["deltaAlt"])}（{x["seAlt"]:.2f}）'+('　含异常批次' if not valid(x)else '')+'</summary>')
 add(f'<p class="path"><b>实战</b>　{escape(x["actualLabel"])}<br><b>替代</b>　{escape(x["label"])}'+('（揭示后重排）' if x['truncated'] else '')+'</p>')
 rows=[]
 for role,seat in [('实验方',x['seat']),('基线',1-x['seat'])]:
  rows.append(['实战',role,*next(a[5:13]for a in allscore if a[0]==i and a[2]==V[1]and a[4]==seat)])
 for name,suffix in [('A',''),('B','Alt')]:
  for plan,label in [('resource','纯拿'),('direct','推进')]:
   for k,sc in enumerate(x[plan+'Score'+suffix]):
    rows.append([name+' · '+label,['实验方','基线'][k],*[f'{v:.2f}'for v in sc+[sum(sc)]]])
 add(table(['路线','角色',*names,'总分'],rows))
 add('<p class="note">模拟逐项均分独立四舍五入。'+link(f'../replays/game-{i}.json','实战回放')+'　'+link(f'pool-{i}-{ply}.json','原候选记录')+'</p>')
 add('<div class="path"><b>原搜索同骰位候选</b>'+''.join('<p>'+['初筛','短名单','初筛首选','复验挑战者'][r['stage']]+' · '+str(r['n'])+' 个初筛样本　'+escape(r['label'])+'</p>' for r in E[key(x)]['similar'])+'</div></details>')
add('</section><section id="scores"><h2>05　全部逐局得分与回放</h2><p>每组 10 个编号，每个编号列出两场的双方。胜负采用原 C++ 记录，含同分裁决。'+link('scores-paired.csv','导出 400 行计分明细')+'</p>')
for lo in range(1,101,10):
 add('<details'+(' open' if lo==1 else '')+f'><summary>第 {lo}–{lo+9} 局'+('　稳健版发生计时中断'if lo==31 else '')+'</summary>')
 rows=[]
 for x in sorted(allscore,key=lambda r:r[0]):
  if lo<=x[0]<lo+10:rows.append([*x[:-1],link(x[-1],'回放')])
 add(table(['局','种子','场次','角色','座位',*names,'总分','胜负','纯拿','推进','存档'],rows)+'</details>')
add('''</section><section id="files"><h2>06　复核材料</h2><nav>
<a href="choices.csv">122 次纯拿追踪</a><a href="equivalence.json">替代前缀及状态核对</a><a href="ranking/README.md">应手分组验证</a><a href="ranking/predictions.csv">逐次预测</a><a href="../plan-audit/stock.json">库存撤除结果</a>
<a href="../plan-audit/alternative.json">替代方案与逐项均分</a><a href="../plan-audit/alternative-protocol.json">模拟与重放方法</a>
<a href="../index.html">稳健版原赛报</a><a href="../robust-100-games.zip">稳健版 100 局存档</a>
<a href="../../triple-vs-5647a6f-5s-100-v1/index.html">原三动版赛报</a><a href="../../triple-vs-5647a6f-5s-100-v1/triple-100-games.zip">原三动版 100 局存档</a><a href="../../triple-vs-5647a6f-5s-100-v1/plan-audit/index.html">原三动版计划诊断</a></nav>
<p>稳健版离线模拟含初筛在内共 20,576 条可重放分支，含双方逐项得分。按原局、动作序号、采样编号与动作序列复原。下列六份压缩档按局号取模分片。</p><nav>''')
for i in range(6):add(link(f'../plan-audit/alternative-{i}.jsonl.gz',f'分片 {i}'))
add('</nav></section><a href="#top">回到顶部</a></main></html>')
result=''.join(out)
for path in re.findall('href="(.*?)"',result):
 if path.startswith('#'):assert 'id="'+path[1:]+'"' in result
 else:assert (D/path).is_file(),path
assert len(allscore)==400 and result.count('>回放</a>')==400
(D/'index.html').write_text(result)
print(len(result),'characters. All links checked.')
