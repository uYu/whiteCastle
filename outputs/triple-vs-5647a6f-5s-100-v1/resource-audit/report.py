from pathlib import Path
from html import escape as h
import csv,json,collections
P=Path('..')
def load(f):return json.loads(Path(f).read_text())
G={i:load(P/f'games/game-{i}.json') for i in range(1,101)}
D=load('verified.json')
summ=load(P/'summary.json')
assert [sum(x['role']==s['role'] for x in D) for s in summ['summaries']]==[110,127]
sheets=list(csv.reader((P/'scores.csv').open(encoding='utf-8-sig')))
assert len(sheets)==201
names=['三动版','初始基线']
def table(cols,rows):
 return '<div><table><thead><tr>'+''.join(f'<th>{v}</th>' for v in cols)+'</tr></thead><tbody>'+''.join('<tr>'+''.join(f'<td>{v}</td>' for v in row)+'</tr>' for row in rows)+'</tbody></table></div>'
out=['''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>纯拿资源复盘 · 100 局</title>
<style>body{margin:32px auto;padding:0 20px;max-width:1250px;font:16px/1.65 system-ui;color:#182e37;background:#fafbf9}h1,h2,summary{letter-spacing:.01em}h2{margin-top:32px}h1{font-size:29px}a,b{color:#08685e}div{overflow-x:auto}table{border-collapse:collapse;font-size:14px;background:white;width:100%;font-variant-numeric:tabular-nums}th,td{text-align:left;vertical-align:top;padding:8px;border-bottom:1px solid #dbe5df}th{white-space:nowrap;background:#e5efec}tr:hover{background:#f4f8f6}summary{font-weight:650;cursor:pointer;padding:10px 0}details{margin:10px 0}small{color:#536679}article{border-left:3px solid #19766a;padding:1px 16px;background:#eff6f4}p{max-width:69em}</style>
<h1>纯拿资源复盘 · 三动版对初始基线</h1>
<p>50 个开局换座，双方每次完整行动共享 5 秒。100 局全部回放核验。<a href="../index.html">完整赛报</a>　<a href="#scores">逐局七项得分</a>　<a href="../triple-100-games.zip">原始存档和计分</a></p>
<article><p><b>三动版 63 胜 37 负，场均 55.02 比 52.93。</b> 每局少拿 0.17 动，按开局配对估计的 95% 置信区间为 −0.42 到 +0.08 动。这批数据尚不足以确认降幅稳定。两边各有 10 局连拿，最长分别为 2 动、4 动。</p></article>''']
out.append(table(['版本','纯拿','同点位可派人或晋升','同骰换点位可行','需换骰','当动无法派人或晋升','下动推进人物','撤库存后原路线受阻'],[[names[i],s['pure'],*[sum(x['role']==s['role'] and x['mode']==m for x in D) for m in range(4)],f"{s['nextMain']} / {s['hasNext']}",s['laterBlocked']] for i,s in enumerate(summ['summaries'])]))
out.append('''<p>每侧 900 动。纯拿指有资源收入，未派人、晋升、增加家族分或影响力，也未换牌、增加灯笼或取得大名恩赏。按原骰原点、同骰换点、换骰的顺序检查一整条合法行动链，包含兑换。可行性只说明当动有选择。</p>
<h2>哪里值得改</h2><p>三动版纯拿 0–1 次时 73 局赢 52 局，至少 2 次时 27 局赢 11 局，其中连拿的 10 局只赢 3 局。落后局面也可能需要更多资源，这些分组不能确定因果。前七动的 101 次纯拿均搜到第三动，撤去正净增后有 89 次在之后两动结束前无法照原路线走。</p>
<p><b>第 1 局，第 6 动。</b> 同一颗象牙 5 改去鹤之间，花 1 铁派武士。后续按原存档逐步执行，两份 C++ 核心都确认合法。武士多 3 分、剩余资源少 1 分。<a href="../replays/game-1.json">原局</a>　<a href="alternate-1-0-6.json">替代回放</a></p>''')
out.append(table(['第 1 局']+sheets[0][4:12],[[name,*v,sum(v)] for name,v in [('三动版原走法',G[1]['scores'][0]),('三动版改点位',next(x['alt']['scores'][0] for x in D if x['id']==1 and x['alt'])),('基线两次相同',G[1]['scores'][1])]]))
out.append('''<p>对同骰替代方案只抽查部分走法。原局之后所有操作保持不变，实际对手可能改走。这个例子可以复现，不能据此推算实战胜率。</p>
<p><b>第 48 局与第 68 局。</b> 第 48 局第 2、3 动连拿，第 4 动立刻派园丁和家臣并晋升。第 68 局前两动连拿，分别撤去每动库存净增，原走法要到第 6 动后的轮末和第 6 动才会受阻。前者能迅速兑现，后者值得回查开局点位。</p>
<h2>逐次可选走法</h2><p>每行给出一条经 C++ 核验的合法示例，未对所有替代走法重新对弈。单独撤去该动五类库存各自的正净增，保留原骰、点位和成本。最后一列表示原存档首次受阻的位置，计入轮末结算。</p>''')
for idx,role in enumerate(['after','before']):
 rows=[]
 for x in D:
  if x['role']!=role:continue
  i,j=x['id'],x['ply'];g=G[i];moves=[v for v in g['moves'] if v['version']==role]
  d=x['dep'];p='仅改变终分'
  if d:
   k=d['delay']+j
   p=f"第 {k} 动"+('后结算' if d['step']>=moves[k-1]['endStep'] else '')+' · '+h(d['label'])
  rows.append([f'<a href="../replays/game-{i}.json">{i}</a>',j,h(' → '.join(moves[j-1]['labels'])),['原点位','同骰换点','换骰','无可行走法'][x['mode']],h(' → '.join(x['labels'])) or '—',p])
 out.append(f'<details><summary>{names[idx]} · {len(rows)} 次</summary>'+table(['局','动','原行动','改变','可派人或晋升的行动示例','撤库存后首次受阻'],rows)+'</details>')
out.append('<h2 id="scores">逐局七项得分和原局回放</h2>')
for b in range(10):
 rows=[r[:1]+[r[2].split()[0]]+r[4:14]+[f'<a href="../{r[-1]}">回放</a>'] for r in sheets[1+20*b:21+20*b]]
 out.append(f'<details open><summary>第 {10*b+1}–{10*b+10} 局</summary>'+table(['局','版本']+sheets[0][4:14]+['存档'],rows)+'</details>')
Path('index.html').write_text('\n'.join(out)+'</html>')
