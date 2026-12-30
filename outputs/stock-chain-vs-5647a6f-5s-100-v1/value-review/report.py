from compare import *
from pathlib import Path
from html import escape
from statistics import mean
z='../../zero-stock-chain-vs-5647a6f-5s-100-v1/paired/'
def read(f):return list(csv.DictReader(open(f,encoding='utf-8-sig')))
scores=read(z+'scores-40.csv')
moves={x['局']+'-'+x['自己的第几动']:x for x in read('../moves.csv') if x['版本'].startswith('资源重估') and x['整动类型']=='纯拿资源'}
pure=read('pure.csv')
extra=read('extra-unit.csv')
assert len(moves)==len(pure)==99 and len(scores)==160 and len(extra)==4424
assert all(choose(x)=='其他'for x in bad)
p=[]
def add(s):p.append(s)
def tbl(head,rows):
 add('<div><table><thead><tr>'+''.join('<th>'+k+'</th>' for k in head)+'</tr></thead><tbody>')
 for row in rows:add('<tr>'+''.join('<td>'+str(k)+'</td>' for k in row)+'</tr>')
 add('</tbody></table></div>')
def link(x):return f'<a href="../replays/game-{x["id"]}.json">{x["id"]} 局 · {x["ply"]} 动</a>'
def gap(x,k):return f"{float(x[k]):+.3f}" if int(x['n']) else '—'
def flip(x):return float(x['staticGap'])>0 and float(x['noPremiumGap'])<0
def early(x):return moves[pos(x)]['撤去正净增后'].startswith('下动结束前受阻')
def nextmain(x):return moves[pos(x)]['下一动派人或晋升']=='true'
assert sum(flip(x) for x in pure)==13 and all(early(x) and nextmain(x) for x in pure if flip(x))
add(f'''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>姬路城 · 73 胜版估值复盘</title><style>
body{{margin:auto;max-width:1220px;padding:30px 4% 65px;background:#f6f5ef;color:#183131;font:16px/1.75 system-ui}}h1,h2{{line-height:1.35}}h2{{margin-top:36px}}a{{color:#006c67}}div{{overflow:auto;max-height:70vh;border:1px solid #d8dfda}}table{{white-space:nowrap;text-align:right;border-spacing:0;width:100%;font:14px/1.6 system-ui;font-variant-numeric:tabular-nums}}th,td{{padding:7px 12px;border-bottom:1px solid #e1e6df}}th{{position:sticky;top:0;background:#174e49;color:white}}tr:nth-child(odd){{background:white}}td:first-child,th:first-child{{text-align:left}}aside{{padding:15px 20px;border-left:4px solid #c78743;background:#fff7e6}}small{{color:#486261}}summary{{cursor:pointer;color:#006c67;font-weight:bold;margin:15px 0}}
</style><small>姬路城　/　固定基线 5647a6f　/　每次完整骰子行动 5 秒</small>
<h1>73 胜版的资源估值</h1>
<aside>建议保留现有库存估值，先修正灯笼和花园的未来收益。单独去掉库存溢价会让 13 次实战纯拿资源的静态比较翻转，这 13 次下一动全都派人或晋升了。</aside>
<p><a href="../index.html">73 胜版 100 局逐项得分与回放</a>　<a href="{z}compare-40.html#score">配对 40 局逐项得分与回放</a>　<a href="#list">全部 99 次纯拿</a>　<a href="#bad">45 对估分反转候选</a></p>
<h2>库存溢价影响了哪些行动</h2>
<p>复盘 73 胜版实战的 99 次纯拿资源。在每个原局面重新生成合法完整行动链，把实战选择与候选中静态分最高的派人或晋升方案比较。90 次可比，其中 75 次静态估分已偏向推进。另 9 次在筛选范围内没有可比方案。</p>''')
def roll(r):
 a=[x for x in pure if r=='合计' or x['round']==r];b=[x for x in a if int(x['n'])]
 return [r,len(a),len(b),sum(float(x['staticGap'])<0 for x in b),sum(float(x['staticGap'])>0 for x in b),sum(flip(x)for x in b),sum(nextmain(x)for x in a),sum(early(x) for x in a)]
tbl(['大轮','纯拿','可比','推进估分高','纯拿估分高','去溢价后改为推进高','下动推进','撤资源后下动结束前受阻'],[roll(r) for r in ['1','2','3','合计']])
add('''<p>73 胜版对每类物资以及钱币和印章的合计分别取保留分和折扣用途价值中的较高值。用途价值超出保留分的部分称为溢价。这里仅在固定候选上扣掉本方溢价，保留真实计分，重新挑选最佳推进方案。13 次翻转中有 10 次来自第一大轮。13 次撤去正净增资源后，原路线全部在下一动结束前受阻，说明这些资源确有用途。替代路线仍可能更强。</p>
<p>99 次中有 98 次还有下一动，其中 88 次推进。优先复查下动未推进且撤掉资源后更晚才受阻的 3 次。撤资源复用原对局的 C++ 回放诊断，检查原行动序列何时无法继续，不会为双方重新规划。</p>''')
def detail(x):
 m=moves[pos(x)]
 return [link(x),gap(x,'staticGap'),gap(x,'noPremiumGap'),{'true':'是','false':'否','':'已结束'}[m['下一动派人或晋升']],escape(m['撤去正净增后']),escape(m['行动链'])]
headers=['局与己方行动','原差值','去溢价差值','下动推进','撤去正净增后','实战链']
tbl(headers,[detail(x)for x in pure if not nextmain(x) and moves[pos(x)]['撤去正净增后'].startswith('更晚')])
add('<p id="list">差值为纯拿估分减去最佳可比推进估分，正值代表纯拿领先。静态分只影响搜索中的部分排序，不能替代对手应手和后续行动模拟。</p><details><summary>展开 99 次实战纯拿资源</summary>')
tbl(headers,[detail(x)for x in pure])
add('''</details><h2>多一枚钱币，估分为何会下降</h2>
<p>第 53 局第 3 动开始前，钱币从 2 变成 3，持有价值增加 0.32 分。未来每枚钱币的估价从 1.15 跌到 0.65。灯笼和花园预期收入同时按新单价折算，分别少了 1.33 和 1.65 分，合计净降 2.66 分。</p>
<p>在 100 局己方 900 个骰子行动起点上，每次只增加一份未满的资源。4,424 次试算中有 471 次估分下降，涉及 415 个局面。持有价值本身没有下降。430 次涉及灯笼估值下降，其余 41 次只有花园下降。</p>''')
def breakdown(r):
 e=[x for x in extra if x['round']==r];n=[x for x in e if float(x['delta'])<-.00001];a=[x for x in pairs if x['round']==r];b=[x for x in bad if x['round']==r]
 return [r,len(e),len(n),str(count(n))+' / 300',len(a),len(b),str(count(b))+' / '+str(count(a))]
tbl(['大轮','单份试算','下降次数','涉及起点','可比候选对','反转对数','涉及起点 / 可比起点'],[breakdown(r)for r in '123'])
add('''<p id="bad">进一步核对 3 个采样情景，按行动路径去重，保留结算后仅一种库存数量不同的完整合法候选。214 个起点有 1,111 对可比链，其中 23 个起点出现 45 对反转，44 对首动作相同。第 28 局第 4 动，同一首动作后多领 1 钱反而低 0.905 分。这 45 对中实战都走了第三条路，未观察到直接少拿的证据。</p>
<details><summary>展开 45 对反转候选，路径每五个整数对应一个 C++ Action</summary>''')
tbl(['局与己方行动','库存','数量变化','估分变化','少拿路径','多拿路径'],[[link(x),['粮食','铁','珍珠母','钱币','印章'][int(x['r'])],x['prior']+' → '+str(int(x['prior'])+int(x['extra'])),x['delta'],x['lowPath'],x['highPath']]for x in sorted(bad,key=lambda x:float(x['delta']))])
add('''</details><h2>同开局、同座位的前 40 局</h2><p>两版各自对同一基线，20 个开局各换座一次。73 胜版 31 胜，前两轮零估值版 21 胜。纯拿资源从 45 次增至 51 次。后者中途停止，且同时改变库存、待领奖励、支付和候选筛选的估价，无法单独归因于库存溢价。</p>''')
cols=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁','总分']
def avg(t):return [mean(int(x[k])for x in scores if x['角色']=='实验方' and x['场次']==t) for k in cols]
a,b=map(avg,['73 胜版','前两轮零估值版'])
tbl(['实验方']+cols,[[t]+[f'{n:.3f}' for n in row]for t,row in [('73 胜版',a),('零估值版',b),('73 胜版领先',[x-y for x,y in zip(a,b)])]])
add(f'''<p>武士贡献了场均 6.25 分差中的 4.375 分。按每局武士场地总值与入城家臣数的乘积做对称拆分，前者对应 3.25 分，后者对应 1.125 分。第三轮开始时武士场地总值已是 2.125 对 1.425。拆分用于描述分差，不能直接推断策略因果。</p>
<h2>建议的下一次单变量试验</h2>
<p>保留持有价值和终局计分。把灯笼与花园未来同类资源合并，按预计触发次数和容量用累计价值的增量计价，避免跨档时重算全部未来奖励。先复查 45 对反转和 13 次有明确用途的拿资源，再用新开局换座验证胜率和分差。</p>
<small>本次为离线诊断。使用 73 胜版 C++ 核心逐步验证 140 份存档和双方七项终分。重新生成候选时沿用普通难度 128 宽度及三组采样，保留节点上限，取消墙钟截断。排除改变牌堆或随机状态的候选。估分反转比较使用完整序列化状态，库存之外其余字段相同。候选不保证与原实战限时搜索完全一致。未重新对战。<br>
<a href="pure.csv">99 次静态比较</a>　<a href="extra-unit.csv">单份增量</a>　<a href="pairs.csv">分情景候选</a>　<a href="states.csv">分动状态</a>　<a href="{z}scores-40.csv">40 局双方计分表</a>　<a href="../after.cpp">冻结 C++ 源码</a></small></html>''')
Path('index.html').write_text(''.join(p))
