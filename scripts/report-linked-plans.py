"""Report separately on reconstructed forecasts, real replays and policy tests."""
from pathlib import Path
from collections import Counter
from html import escape
import csv, json, gzip, statistics, sys, zipfile
from statistics import mean

root=Path(sys.argv[1] if len(sys.argv)>1 else 'outputs/triple-vs-5647a6f-5s-100-v1')
out=root/'plan-audit'
def read(p):return json.loads(p.read_text())
def keyed(data):return {(a['id'],a['ply']):a for a in data}
stock=keyed(read(out/'stock.json'))
alts=keyed(read(out/'alternative.json'))
games={i:read(root/f'games/game-{i}.json') for i in range(1,101)}
def mode(rows,group):
    votes=Counter(group(x) for x in rows)
    k,n=votes.most_common(1)[0]
    return next(t for t in rows if group(t)==k), n/len(rows), sum(m==n for m in votes.values())>1
def repkey(x):return (tuple(x['spot']),tuple(map(tuple,x['path'])),tuple(x['change']))
def name(t):
    c,s,p,v,_=t
    if c<0:return '无应手'
    return ['珊瑚','墨黑','象牙'][c]+f' {v}'+['左','右'][s]+' → '+['松之间','竹之间','梅之间','鹤之间','月之间','御菊井','城外园丁或家臣','城外家臣或武士','珊瑚领地行','墨黑领地行','象牙领地行'][p]
def actions(x):
    return '、'.join(f'{a}+{i}' for a,i in zip(['家臣','园丁','武士','升层'],x) if i) or '无人物推进'
def parse(file):
    with gzip.open(file) as f:t=json.load(f)
    assert t['ok'] and t['equal'] and t['post']==t['actual']
    samples=t.pop('samples')
    assert len(samples)==t['diag'][16]
    rows=[x for x in samples if not x['stress']]
    p,share,tied=mode(rows,repkey)
    reply,_,replyTie=mode(rows,lambda x:tuple(x['reply']))
    spot,_,_=mode(rows,lambda x:tuple(x['spot']))
    q=p['transfer']
    if q=='die' and p['spot'][4]==t['actualReply'][4]:q='taken'
    t.update(n=len(rows),forecast=p,share=share,tied=tied,why=q,replyTie=replyTie,
        sawReply=any(x['reply']==t['actualReply'] for x in samples),
        sawDie=any(x['reply'][4]==t['actualReply'][4] for x in samples),
        replyCount=len({tuple(x['reply']) for x in samples}),
        reply=reply['reply'],replyMatch=reply['replyMatch'],spotMatch=spot['match'],
        exact=p['exact'],sameSpot=p['match'],legal=q=='ok',learned=mean(x['known'] for x in rows),
        weightedLegal=mean(x['transfer']=='ok' for x in rows),
        weightedExact=mean(x['exact'] for x in rows),weightedSpot=mean(x['match'] for x in rows),
        expectedGain=mean(x['post']-x['pre'] for x in rows),gain=t['post']-t['pre'],
        expectedPost=mean(x['post'] for x in rows),expectedMain=mean(any(x['change']) for x in rows),
        expectedNet=mean(x['own']-x['opp'] for x in rows),net=t['score']-t['opp'],
        expectedOwn=mean(x['own'] for x in rows),expectedOpp=mean(x['opp'] for x in rows),
        gainError=mean(x['post']-x['pre'] for x in rows)-(t['post']-t['pre']),
        marginError=mean(x['own']-x['opp'] for x in rows)-(t['score']-t['opp']))
    return t
cases=keyed(sorted((parse(p) for p in (out/'traces').glob('*.json.gz')),key=lambda p:(p['id'],p['ply'])))
assert len(cases)==218 and len(stock)==110 and len(alts)==110
R=[v for v in cases.values() if v['pure']]
C=[v for v in cases.values() if not v['pure']]
assert len(R)==len(C)==109
for c in C:
    a=cases[c['match'],c['ply']]
    assert a['pure'] and a['seat']==c['seat']
same=lambda a:[t for t in a if not t['cross']]
cross=lambda a:[t for t in a if t['cross']]
def avg(r,k):return mean(t[k] for t in r)
def cnt(r,k):return sum(t[k] for t in r)
def describe(r):
    return {**dict(n=len(r),why=dict(Counter(t['why']for t in r))),
       **{k:cnt(r,k) for k in ['sawDie','sawReply','replyMatch','replyTie','tied','exact','legal','spotMatch','sameSpot','nextPure','nextMain']},
       **{k:round(avg(r,k),4) for k in ['share','expectedMain','expectedGain','gain','gainError','marginError','expectedNet','net','learned','weightedLegal','weightedExact','weightedSpot']}}
groups={'pure':R,'same':same(R),'cross':cross(R),'main':C,'mainSame':same(C),'mainCross':cross(C),
        'repeat':[x for x in R if x['nextPure']],'single':[x for x in R if not x['nextPure']]}
for q in ('ok','taken'):
    groups[q]=[t for t in same(R) if t['why']==q]
def write(name,d):
    (out/name).write_text(json.dumps(d,ensure_ascii=False,indent=1)+'\n')
write('forecast.json',list(cases.values()))
report={key:describe(val) for key,val in groups.items()}
write('rates.json',report)

follow=keyed(read(out/'follow.json'))
assert set(follow)=={(x['id'],x['ply']) for x in same(R) if x['legal'] and not x['exact']}
assert len(follow)==38
def sig(x):
    return x['n'] and all(x['delta'+k]>2*x['se'+k] for k in ('','Alt'))
def pref(x):
    if not x['n']:return '无直接推进方案'
    a,b=x['delta'],x['deltaAlt']
    if a>0 and b>0:return '均支持替代'
    if a<0 and b<0:return '均支持实战'
    return '方向不同' if a*b<0 else '含持平'
def signed(x):
    return '—' if x is None else f'{x:+.2f}'
def dual(x):
    return '—' if not x else signed(x['delta'])+' / '+signed(x['deltaAlt'])
def units(v):
    return ' '.join(n+str(q) for n,q in zip(['粮','铁','珍珠母','钱','印章'],v) if q) or '无'
def keep(v):
    return '—' if v is None else units(v['keep'])
def pct(x):return f'{x:.1%}'
h=escape
def link(path,text):return f'<a href="{path}">{h(text)}</a>'
def table(head, rows, nid=''):
    return '<div class="scroll"><table id="'+nid+'"><thead><tr>'+''.join('<th>'+h(str(x))+'</th>' for x in head)+'</tr></thead><tbody>'+''.join('<tr>'+''.join('<td>'+str(x)+'</td>' for x in row)+'</tr>' for row in rows)+'</tbody></table></div>'
def csvsave(name,head,rows):
    with (out/name).open('w',encoding='utf-8-sig',newline='') as f:
        w=csv.writer(f);w.writerow(head);w.writerows(rows)
why={'ok':'可走，实战改选','chain':'后续动作失效','stock':'库存不足','taken':'对手拿走目标骰','die':'目标骰没露出','space':'目标点位被占','effect':'效果不一致'}
def cause(t):
    if not t:return '无下一动'
    if t['cross']:return '跨轮重掷'
    return '原样执行' if t['exact'] else why[t['why']]
def forecast(t):
    p=t['forecast']
    return name(p['spot'])+' · '+actions(p['change'])
def desc(a):return ' → '.join(a['labels'])
rs=[]
rows=[]
for key,x in sorted(stock.items()):
    i,j=key
    t=cases.get(key)
    g=games[i]; moves=[m for m in g['moves'] if m['version']=='after']
    m=moves[j-1];a=alts[key];f=follow.get(key)
    assert m['resource'] and (j==9)==(not t)
    sr=t and not t['cross']
    nxt=desc(moves[j]) if t else '—'
    k=' / '.join([str(i),str(j)])
    rs.append([i,j,x['seat'],g['seed'],desc(m),units(x['gain']),keep(x['minNext']),keep(x['minTwo']),keep(x['minScores']),x['label'],x['step'],
        cause(t),t['n'] if t else '',name(t['reply']) if sr else '',name(t['actualReply']) if sr else '',int(t['sawDie']) if sr else '',int(t['sawReply']) if sr else '',
        forecast(t) if sr else '',pct(t['share']) if sr else '',nxt,pct(t['expectedMain']) if t else '',x['nextMain'],
        round(t['expectedGain'],3) if t else '',t['gain'] if t else '',round(t['expectedNet'],3) if t else '',g['totals'][x['seat']]-g['totals'][1-x['seat']],
        a['label'],a['n'],a['delta'],a['se'],a['deltaAlt'],a['seAlt'],pref(a),f['label'] if f else '',
        *[f[key] if f else '' for key in ('delta','se','deltaAlt','seAlt')]])
    tags=[]
    if x['prevPure'] or x['nextPure']:tags.append('repeat')
    if sig(a):tags.append('strong')
    if sr and t['why']=='taken':tags.append('taken')
    if sr and t['legal'] and not t['exact']:tags.append('change')
    if t and t['cross']:tags.append('cross')
    if x['minNext'] and not x['minNext']['units']:tags.append('delay')
    if pref(a)=='均支持替代':tags.append('direct')
    fr=f'<b>{pct(t["expectedMain"])}</b> 的情景推进人物，预计下动增分 {signed(t["expectedGain"])}，实战 {signed(t["gain"])}。' if t else ''
    if sr:
        fr+=f'<br>预期对手最常落子为 {name(t["reply"])}，实战为 {name(t["actualReply"])}。<br>己方代表走法为 {forecast(t)}，在普通验证样本中占 {pct(t["share"])}。'
    if t:
        fr+=f'<br>预期终局净分 {signed(t["expectedNet"])}，实战净分 {signed(t["net"])}。'
    stop='原走法受阻于 '+h(x['label']) if x['blocked'] else '仅影响终分'
    txt=f'<b>原行动</b>　{h(desc(m))}<br><b>实战下一动</b>　{h(nxt)}<p>{fr}</p>'
    txt+=f'<p>当动净增 {units(x["gain"])}。到下一动结束最少需留 {keep(x["minNext"])}，到后两动结束需留 {keep(x["minTwo"])}，要保持原路线与七项同分需留 {keep(x["minScores"])}。完全撤去时，{stop}。</p>'
    if a['n']:txt+=f'<p><b>当时直接推进</b>　{h(a["label"])}　净分变化 {dual(a)}。</p>'
    if f:txt+=f'<p><b>下一动照代表方案走</b>　{h(f["label"])}　净分变化 {dual(f)}。</p>'
    txt+=link(f'../replays/game-{i}.json','原局回放')+'　'+link(f'../games/game-{i}.json','实战日志')
    rows.append(f'<details data-group="{" ".join(tags)}" id="g{i}-{j}"><summary><span>第 {i} 局 · 第 {j} 动</span><span>{cause(t)}</span><span>{"连拿　" if "repeat" in tags else ""}{units(x["gain"])}</span><span>{dual(a)}</span></summary><div class="detail">{txt}</div></details>')
csvsave('positions.csv',['局','自己第几动','座位','种子','原行动','正净增','维持至下动最少保留','维持至两动最少保留','维持七项同分最少保留','全撤后首次受阻或终分改变','受阻存档步从0起','下一动分类','普通验证样本数','预期对手落子众数','实战对手落子','含挑战时覆盖实战骰','含挑战时覆盖实战骰及点','预期己方代表走法','代表走法占比','实战下一动','预测推进率','实战下动推进','预期下动增分','实战下动增分','预期终局净分','真实终局净分','直接推进方案','配对情景数','直接推进减纯拿','模拟标准误','直接推进减纯拿副策略','副策略标准误','两种策略结论','下动可走的预期方案','照原计划减实战','标准误','照原计划减实战副策略','副标准误'],rs)
csvsave('comparison.csv',['原纯拿局','对照局','行动序号','座位','局面组','跨轮','原决策复现','下一动分类','预期下动推进率','实际推进','预期下动增分','实际下动增分','预期终局净分','实际终局净分','普通复验数'],[
    [t.get('match',t['id']),t['id'] if not t['pure'] else '',t['ply'],t['seat'],'纯拿' if t['pure'] else '派人或晋升',t['cross'],t['ok'],cause(t),t['expectedMain'],t['nextMain'],t['expectedGain'],t['gain'],t['expectedNet'],t['net'],t['n']] for t in R+C])

assert cnt(same(R),'sawReply')==17 and cnt(groups['taken'],'sawDie')==6
assert len(same(R))==76 and len(cross(R))==33
page=['''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>姬路城 · 三动版计划兑现复盘</title>
<style>
*{box-sizing:border-box}body{font:16px/1.7 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;font-variant-numeric:tabular-nums;margin:auto;max-width:1250px;padding:32px 24px 80px;background:#faf9f6;color:#203438}a,b,strong{color:#00695c}h1{font-size:32px;line-height:1.25;margin:16px 0}h2{margin:38px 0 12px;font-size:22px}p{max-width:65em}header{border-top:5px solid #086758;padding-top:14px}small{font-size:14px;color:#52635f}nav{display:flex;flex-wrap:wrap;gap:8px 22px}article{padding:4px 18px;background:#e9f4ee;border-left:4px solid #00836d;margin:18px 0}table{border-collapse:collapse;white-space:nowrap;width:100%;background:white;font-size:14px}th,td{padding:8px 10px;text-align:right;border-bottom:1px solid #dde5e0}th,td:first-child{text-align:left}th{background:#e7ede9}tr:hover,details[open] summary{background:#eff5f3}.scroll{overflow:auto;margin:12px 0 18px}details{border-top:1px solid #d9e3de}summary{padding:11px 4px;cursor:pointer;font-weight:600}#cases summary,.key{display:grid;grid-template-columns:1fr 1.12fr 1.75fr 1fr;gap:10px;align-items:center;font-size:14px}#cases summary span:last-child,.key span:last-child{text-align:right}#cases summary span:first-child:before{content:'＋ ';color:#157363}#cases details[open] summary span:first-child:before{content:'− '}.key{padding:8px;background:#e7ede9}.detail{padding:14px;background:white;font-size:15px}button{border:1px solid #9caeaa;border-radius:6px;background:#fff;color:#21443f;margin:0 5px 7px 0;padding:7px 13px;font-size:14px;cursor:pointer}button[aria-pressed=true]{background:#086758;color:#fff}#controls{margin-top:16px}.strip{display:flex;height:26px;border-radius:4px;overflow:hidden}.strip span{min-width:0}.muted{color:#536d68}details:target{outline:2px solid #00987c}
@media(max-width:700px){body{padding:16px 12px}h1{font-size:25px}#cases summary,.key{grid-template-columns:1fr 1fr}#cases summary span:nth-child(2){text-align:right}}
</style></head><body>
<header><small>姬路城　/　三动版对最初基线　/　50 个开局换座 · 双方每整动 5 秒</small>
<h1>拿完资源，预期的下一动能走出来吗？</h1>
<nav><a href="#reply">对手与点位</a><a href="#stock">资源依赖</a><a href="#alternatives">换走法的结果</a><a href="#casesTitle">110 次逐动记录</a><a href="#scores">100 局计分</a><a href="#method">复核方法</a></nav>
<article><p>三动版 63 胜 37 负，场均 55.02 比 52.93。900 动中有 110 次纯拿，1 次是末动。其余 109 次都能复现原行动链和关键搜索计数。重建的走法来自多种模拟情景，实战没有锁定下一动。</p>
<p><b>最值得先改的是对手应手覆盖。</b>同轮 76 次中有 20 次，对手拿走了预期要用的骰子。其中 14 次即使纳入备用应手，搜索的最终复验也没模拟过对手拿这颗骰子。强制照原计划走的收益不稳定。</p></article></header>
<h2 id="reply">同轮的 76 次纯拿，原计划在哪里断掉</h2>
<div class="strip" aria-label="原样走5，可走但改变38，目标骰被拿20，未露出3，点位被占3，后续链失效7">''']
for n,col in [(5,'#075f51'),(38,'#65a392'),(20,'#bb583e'),(3,'#e09d55'),(3,'#c7b89a'),(7,'#6e8092')]:
    page.append(f'<span style="flex:{n};background:{col}"></span>')
page.append('</div>')
page.append(table(['下一动的代表方案','纯拿后 · 次数','对照行动后 · 次数'],[[title,sum(cause(t)==title for t in same(R)),sum(cause(t)==title for t in same(C))] for title in ['原样执行','可走，实战改选','对手拿走目标骰','目标骰没露出','目标点位被占','后续动作失效','库存不足']]))
page.append('''<p>纯拿后，最常预期的对手骰子和点位同时命中 8/76，加入备用应手后覆盖 17/76。只看是否模拟过对手拿走实际那颗骰子，覆盖 35/76。已经派人或晋升的对照组分别为 14/76、26/76 和 46/76。两组的目标骰被拿走次数接近，说明预测偏差也会影响其他走法。</p>
<h2>下一动增分平均高估 1.21 分，跨轮偏差更大</h2>''')
page.append(table(['上一步与后续','次数','预计推进率','实战推进率','预计下动增分','实战下动增分','预计减实际','终局净分预测偏差'],[
    [n,len(v),pct(avg(v,'expectedMain')),pct(avg(v,'nextMain')),f"{avg(v,'expectedGain'):.2f}",f"{avg(v,'gain'):.2f}",signed(avg(v,'gainError')),signed(avg(v,'marginError'))]
    for n,v in [('纯拿 · 全部',R),('纯拿 · 同轮',same(R)),('纯拿 · 跨轮',cross(R)),('纯拿 · 下动又纯拿',groups['repeat']),('派人或晋升 · 对照',C),('派人或晋升 · 同轮',same(C)),('派人或晋升 · 跨轮',cross(C))]]))
page.append('''<p>推进指派人或晋升。增分取该动结束与开始时 C++ 七项投影分之差，剔除两动之间的轮末收入。终局净分为己方总分减对手总分。跨轮的 33 次需要重掷骰子，单独比较收益，不按原骰匹配判失败。纯拿后总体终局净分平均只高估 0.09 分，不能用下一动的偏差推断最终损失。</p>
<p>10 段连拿中有 7 段，第一动复验至少半数普通情景预期下动能推进。实战有 5 段遇到跨轮、3 段被对手拿走预期骰、2 段原走法仍可执行。全部 10 段在连拿后的下一动都推进了人物。这组按实际发生的结果选取，只用来定位问题。</p>
<h2 id="stock">拿来的库存，下一动需要多少</h2>
<p>逐次撤去本动五类库存的正净增，保留骰子、点位、支出和其他变化。穷举 2,907 种保留组合，每次独立重放原存档。以维持原走法所需的最小总枚数分类。</p>''')
def stockrow(n,field,ls):
    v=[x for x in ls if x[field] is not None]
    return [n,len(v),sum(x[field]['units']==0 for x in v),sum(0<x[field]['units']<x['units'] for x in v),sum(x[field]['units']==x['units'] for x in v)]
page.append(table(['检查范围','样本','全撤仍可行','只需一部分','必须全留'],[
    stockrow('至下一动结束，含轮末','minNext',stock.values()),stockrow('至随后两动结束，仅前七动','minTwo',[x for x in stock.values() if x['ply']<=7]),
    stockrow('至原局终局，要求原走法合法','minEnd',stock.values()),stockrow('至原局终局，双方七项分全相同','minScores',stock.values())]))
page.append('''<p>87 次下一动推进中，17 次全部撤去也能照走。其余 70 次同时满足推进且原路线依赖库存，部分受阻发生在轮末或已经推进之后。最小保留组合可能不唯一。撤库存是依赖测试，不代表当时能省下一整动。</p>
<h2 id="alternatives">当时直接推进，或者下一动照原计划走，会更好吗？</h2>''')
def comparison(title,group):
    v=[x for x in group if x['n']]
    counts=Counter(pref(x) for x in v)
    return [title,len(v),counts['均支持替代'],counts['均支持实战'],counts['方向不同'],counts['含持平'],signed(avg(v,'delta')),signed(avg(v,'deltaAlt'))]
page.append(table(['替代方案','位置','均支持替代','均支持实战','方向不同','含持平','主策略 Δ','副策略 Δ'],[
    comparison('纯拿当动改为派人或晋升',alts.values()),comparison('下一动执行仍可走的预期方案',follow.values())]))
page.append('''<p>Δ 为替代走法减实战走法的平均终局净分，正数有利于替代。每个位置用 32 组新情景分别跑两种后续策略。102 次找到直接推进方案，另 8 次留空。对手在模拟中可以改走。这些是离线推演，不能当成实际 5 秒对局结果。</p>
<p>下列四个位置中，两种策略的直接推进优势都超过各自模拟标准误的两倍。它们是复盘线索，多位置筛选未做显著性校正。</p>''')
page.append(table(['原局 / 动','可比较的直接推进方案','主策略 Δ','副策略 Δ'],[
    [link(f'#g{i}-{j}',f'第 {i} 局 · 第 {j} 动'),h(a['label'][:43]+('…' if len(a['label'])>43 else '')),signed(a['delta']),signed(a['deltaAlt'])] for (i,j),a in sorted(alts.items()) if sig(a)]))
page.append('''<h2 id="casesTitle">110 次纯拿逐动记录</h2><p>展开一行查看原行动、预测、后续实战、库存依赖和替代走法。最后一列是直接推进相对纯拿的净分变化，依次为主策略和副策略。左、右表示桥上取骰的一侧。</p>
<nav><a href="positions.csv">下载 110 次明细</a><a href="comparison.csv">下载 218 个重建局面</a><a href="stock.json">库存组合</a><a href="alternative.json">直接推进模拟</a><a href="follow.json">下动改选模拟</a></nav>
<div id="controls">''')
for code,label in [('all','全部'),('repeat','连拿'),('taken','目标骰被拿'),('change','可走却改选'),('cross','跨轮'),('delay','下动无需新增库存'),('direct','两种模拟支持直接推进'),('strong','重点复盘')]:
    page.append(f'<button data-filter="{code}" aria-pressed="{"true" if code=="all" else "false"}">{label}</button>')
page+=['''<span id="count">110 条</span></div><div class="key"><span>局 / 动</span><span>下动情况</span><span>库存正净增</span><span>直接推进 Δ</span></div><section id="cases">''',*rows,'</section>']
page.append('''<h2 id="scores">原局七项实分与回放</h2><p>采用原三动版 100 局，按 10 局分组，所有分项均由冻结的 C++ 核心核验。<a href="../scores.csv">得分表</a>　<a href="../moves.csv">完整 1,800 动明细</a>　<a href="../index.html">原始赛报</a></p>''')
sheet=list(csv.reader((root/'scores.csv').open(encoding='utf-8-sig')))
assert len(sheet)==201
for b in range(10):
    scores=[]
    for row in sheet[1+b*20:21+b*20]:
        i=int(row[0])
        assert list(map(int,row[4:11]))==games[i]['scores'][int(row[3])]
        scores.append([i,row[2].split()[0],*row[4:14],link('../'+row[-1],'回放')])
    page.append(f'<details open><summary>第 {b*10+1}–{b*10+10} 局</summary>'+table(['局','版本',*sheet[0][4:14],'存档'],scores)+'</details>')
page.append('''<h2 id="method">复核方法与局限</h2>
<p>① 在冻结的三动版 C++ 源码上增加离线记录。仅将时钟分界替换为存档中已完成的初筛、探索、验证批数，保持候选、隐藏信息采样、排序和计分逻辑。先运行搜索，再读实战后续。109 次纯拿及按座位和自身第几动逐一匹配、不重复抽取的 109 次派人或晋升，都复现整条原行动、21 个搜索计数或标志以及实战下动投影。对照来自不同局面，仅作参照。未完成的末批不参与原决策。没有原始逐条预测日志，无法逐条证实重建的模拟轨迹。</p>
<p>② 取最终入选走法的独立验证样本，剔除每第三批的对手备用应手测试。每次决策先在普通样本内求平均，再对决策等权汇总。代表走法按实体骰、侧别、点位、完整操作序列及人物变化联合计数，取众数，并列时取先出现者。同轮纯拿有 1 次并列。对手首个落子独立取众数。只有应手覆盖指标还包含备用批次。逐条尝试在实战下动起点用 C++ 规则执行预期动作，原样执行要求骰子、点位、动作序列与人物变化均一致。链中断不等于库存不足。</p>
<p>③ 在原局面上，先用独立样本筛选可直接推进的方案，再换新情景与原方案逐对模拟。两边遇见未知翻牌时只固定到首次揭示，后续交给同一套策略。主策略采用三动版的终局推演参数（宽度 16，候选数 2），副策略收窄到 8 和 1，查看方向是否一致。情景结果会重复，尤其在终盘，不能把每次推演当成独立对局。两种策略也共享同一套规则与启发式。替代方案并非穷尽最优。</p>
<nav><a href="alternative-protocol.json">直接推进协议</a><a href="follow-protocol.json">后续重选协议</a><a href="forecast.json">预测明细</a><a href="rates.json">分组指标</a></nav>
<script>
const controls=[...document.querySelectorAll('[data-filter]')],records=[...document.querySelectorAll('#cases details')];
function selectGroup(k){
 let n=0;
 for(const btn of controls)btn.setAttribute('aria-pressed',String(btn.dataset.filter===k));
 for(const row of records){
  row.hidden=k!=='all'&&!row.dataset.group.split(' ').includes(k);
  if(!row.hidden)n++;
 }
 document.getElementById('count').textContent=n+' 条';
}
for(const b of controls)b.onclick=()=>selectGroup(b.dataset.filter);
function go(){
 const row=document.getElementById(location.hash.slice(1));
 if(row&&row.matches('#cases details')){if(row.hidden)selectGroup('all');row.open=true;row.scrollIntoView();}
}
window.onhashchange=go;go();
</script></body></html>''')
html='\n'.join(page)
(out/'index.html').write_text(html)
import re
for url in re.findall(r'href="([^"]+)"',html):
    assert ('id="'+url[1:]+'"' in html) if url.startswith('#') else (out/url).exists(),url
assert html.count('data-group=')==110
with zipfile.ZipFile(out/'plan-audit.zip','w',compression=zipfile.ZIP_DEFLATED) as z:
    for rel in ['index.html','scores.csv','moves.csv','protocol.json','summary.json','after.cpp','after.wasm','before.cpp','before.wasm','long-build.json','coverage-build.json','live.html','monitor-data.js']:
        z.write(root/rel,rel)
    for folder in ('games','replays'):
        for i in range(1,101):
            f=f'{folder}/game-{i}.json'
            z.write(root/f,f)
    for pat in ['*.json','*.csv','*.html','*.jsonl.gz','traces/*.json.gz']:
        for path in out.glob(pat):z.write(path,path.relative_to(root))
    for pat in ['trace-linked-plans.mjs','report-linked-plans.py','check-linked-stock-use.mjs','linked-plan-*']:
        for f in Path('scripts').glob(pat):z.write(f,str(f))
with zipfile.ZipFile(out/'plan-audit.zip') as z:
    assert z.testzip() is None
    print(len(z.namelist()),'files, 100 games, 110 stock decisions, 218 reconstructed forecasts')
