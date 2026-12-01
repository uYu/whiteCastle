import html, json, pathlib, statistics

OUT=pathlib.Path(__file__).resolve().parent
ROOT=OUT.parent
a=json.loads((OUT/'analysis.json').read_text())
rows=json.loads((OUT/'batch-metrics.json').read_text())
c=json.loads((OUT/'crossplay/results.json').read_text())
ret=json.loads((ROOT/'archive-retention.json').read_text())
labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁']
esc=html.escape
def plot(key,title,ymin,ymax,color):
    w,h=660,245; left,top,right,bottom=52,40,20,38
    pts=[]
    for start in range(0,len(rows),100):
        chunk=rows[start:start+100]
        x=left+(statistics.mean(r['generation'] for r in chunk)-1)/(len(rows)-1)*(w-left-right)
        val=statistics.mean(r[key] for r in chunk)
        y=top+(ymax-val)/(ymax-ymin)*(h-top-bottom)
        pts.append(f'{x:.2f},{y:.2f}')
    items=[f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" role="img" aria-label="{title}">',
           f'<rect width="{w}" height="{h}" rx="12" fill="#fff"/>',
           f'<text x="{left}" y="24" font-size="16" font-weight="600">{title}</text>']
    for i in range(5):
        val=ymin+(ymax-ymin)*i/4;y=top+(4-i)/4*(h-top-bottom)
        items += [f'<path d="M{left},{y} H{w-right}" stroke="#e5ebe9"/>',f'<text x="{left-7}" y="{y+4}" text-anchor="end" font-size="11" fill="#667">{val:.3g}</text>']
    for val in [1,3000,6000,9000,len(rows)]:
        x=left+(val-1)/(len(rows)-1)*(w-left-right)
        items.append(f'<text x="{x}" y="{h-15}" text-anchor="middle" font-size="11" fill="#667">{val}</text>')
    items += [f'<polyline points="{" ".join(pts)}" fill="none" stroke="{color}" stroke-width="2.5"/>',
              f'<text x="{w-right}" y="{h-1}" text-anchor="end" font-size="10" fill="#667">训练批次 · 每点聚合最多 100 批</text></svg>']
    text=''.join(items);(OUT/(key+'.svg')).write_text(text);return text
charts=plot('meanScore','自弈双方平均总分',0,60,'#167f75')+plot('rootNormalizedEntropy','首动作归一化熵',0,1,'#c17b27')+plot('kl','候选分布更新 KL',0,.003,'#4166a8')+plot('normalizedEntropy','候选分布归一化熵',0,1,'#8556ad')
def components_table():
    first,last=a['windows'][0],a['windows'][-1]
    result='<table><tr><th>计分项</th><th>最初 1,000 局</th><th>最后 1,000 局</th><th>变化</th></tr>'
    for k in labels:
        x,y=first['components'][k],last['components'][k]
        result+=f'<tr><td>{k}</td><td>{x:.2f}</td><td>{y:.2f}</td><td>{y-x:+.2f}</td></tr>'
    return result+f'<tr><th>总分</th><th>{first["meanScore"]:.2f}</th><th>{last["meanScore"]:.2f}</th><th>{last["meanScore"]-first["meanScore"]:+.2f}</th></tr></table>'
games=''
for i,g in enumerate(c['results'],1):
    games+=f'<details open><summary>第 {i} 局 · 开局 {g["seed"]} · 新版席位 {g["newSeat"]} · 新版分差 {g["margin"]:+d}</summary><table><tr><th>版本</th>'+''.join(f'<th>{k}</th>' for k in labels)+'<th>总分</th></tr>'
    for seat in [g['newSeat'],1-g['newSeat']]:
        games+='<tr><td>'+('夜训终版' if seat==g['newSeat'] else '夜训起点')+'</td>'+''.join(f'<td>{g["breakdown"][seat][k]}</td>' for k in labels)+f'<td>{g["scores"][seat]}</td></tr>'
    games+=f'</table><a href="crossplay/{g["replay"]}">C++ 可重放存档</a> · <a href="crossplay/{g["replay"].replace(".json",".data.json.gz")}">完整采样记录</a></details>'
windows='<table><tr><th>训练批次</th><th>对局数</th><th>双方平均总分</th><th>首动作归一化熵</th><th>平均更新 KL</th></tr>'
for r in a['windows']:
    windows+=f'<tr><td>{r["start"]}–{r["end"]}</td><td>{r["games"]:,}</td><td>{r["meanScore"]:.2f}</td><td>{r["rootNormalizedEntropy"]:.3f}</td><td>{r["kl"]:.6f}</td></tr>'
windows+='</table>'
text=f'''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>白城 AI · 夜训结果与存档清理</title>
<style>body{{max-width:1150px;margin:36px auto;padding:0 22px 60px;font:16px/1.75 system-ui;color:#233e3c;background:#f4f5ef}}h1{{line-height:1.3}}h2{{margin-top:36px}}a{{color:#146a8b}}.lead{{font-size:21px}}.cards,.plots{{display:grid;grid-template-columns:1fr 1fr;gap:14px}}.card,section,details{{background:white;padding:18px;border-radius:12px;margin:14px 0}}.card b{{font-size:28px;display:block}}svg{{width:100%;font-family:system-ui}}table{{border-collapse:collapse;width:100%;font-size:14px}}td,th{{text-align:right;padding:7px;border-bottom:1px solid #e0e7e4}}td:first-child,th:first-child{{text-align:left}}summary{{font-weight:600;cursor:pointer}}.note{{padding:14px 18px;border-left:4px solid #c17b27;background:#fff5df}}@media(max-width:800px){{.cards,.plots{{grid-template-columns:1fr}}table{{font-size:11px}}td,th{{padding:4px}}}}</style>
<h1>白城 AI：20 小时夜训结果</h1><p class="lead">训练正常完成，策略已明显改变；新种子小样本对战也能压过夜训起点。</p>
<p>北京时间 2026 年 11 月 5 日 21:47 至 11 月 6 日 17:45，共 {a['elapsedHours']:.2f} 小时。在完整十局批次边界提前约两分钟收尾，无超时。</p>
<div class="cards"><div class="card"><b>{a['games']:,} 局</b>{a['completedBatches']:,} 个新鲜批次；{a['acceptedUpdates']:,} 次接受更新，{a['rejectedUpdates']} 次拒绝</div><div class="card"><b>{c['newWins']} 胜 {c['draws']} 平 {c['newLosses']} 负</b>夜训终版对夜训起点；双方平均 {c['newMean']:.1f} : {c['oldMean']:.1f}，平均分差 +{c['meanMargin']:.1f}</div></div>
<p class="note">十局对战来自 5 个新开局，各交换一次模型席位；双方共享完整骰子行动 5 秒上限，连锁选择共享剩余预算，温度 T=1。只有 5 个独立开局，结果是方向性证据，不能把 9/10 当成稳定胜率；对手也是早期策略，不代表已经超过成熟搜索 AI。</p>
<p><a href="https://swanlab.cn/@franzyu/white-castle-rl/runs/b4a077a6">SwanLab 原项目曲线</a> · <a href="../overnight.html">训练面板</a> · <a href="analysis.json">分析数据</a> · <a href="crossplay/results.json">新旧对战原始结果</a></p>
<h2>训练中发生了什么</h2><div class="plots">{charts}</div>
<p>最初一千局均分 30.53，最后一千局 48.00。前期进步较快，后期总分趋缓；首动作归一化熵从首百批平均 0.694 降到末百批 0.322，说明策略形成了更集中的选择偏好，仍保留随机性。归一化熵按各次候选集合计算，候选集合和访问局面同时改变，不能单独解释成质量或覆盖率。</p>
{windows}<p>这些分数来自双方同步变化、种子不断更新的自我对弈，属于训练分布描述；新旧交叉对战用于补充检查，不能替代更广泛的独立评测。</p>
<h2>七项得分变化</h2>{components_table()}<p>家臣、家族分和武士贡献了主要涨幅；以上为双方玩家的逐项均值。全部 {a['games']:,} 局的双方七项得分已核对总分一致。</p>
<h2>更新与存档完整性</h2><p>逐批核对优化器恢复和步数、模型哈希衔接、数值有限性与 KL 上限，均未发现异常。最大接受更新 KL 为 {a['maximumAcceptedKL']:.8f}，低于 0.003。最终参数文件哈希已核对；新旧对战的 {c['cppReplayTransitions']:,} 步均由冻结 C++ 规则核心重新重放并核对计分。</p>
<p>终版为 generation-{a['completedBatches']}，仍作为训练候选保留。下一步优先让它对更多未见开局和更强对手做独立评测，补查低分对局与路线覆盖，再决定续训配置。</p>
<h2>已按十分之一保留详细对局</h2><p>每十批保留一批，另保留首两批核验数据及最终批：共 {ret['keptBatches']:,} 批、{ret['keptGames']:,} 局。其余批次删除详细训练轨迹、重放、单局元数据及重复的输入模型/编译文件。全部批次的得分汇总、曲线及全部模型/Adam 断点保留。</p>
<p>删除 {ret['deletedFiles']:,} 个文件，逻辑大小 {ret['deletedBytes']/2**30:.2f} GiB。模型断点仍约 64 GiB，保留用于分析、版本比较与续训。历史训练状态里的 artifactBytes 是累计生成量；清理后的实际空间请以 <a href="storage.json">磁盘测量</a> 为准。</p>
<p><a href="all-game-scores.csv">全部 126,940 局双方七项得分 CSV</a> · <a href="../overnight-reports.html">全部逐批得分表</a> · <a href="../reports/generation-12694.html">末批十局完整得分与重放</a> · <a href="../archive-retention.json">清理记录与保留批次</a> · <a href="cleanup-files.jsonl">删除文件清单</a> · <a href="retention-verification.json">抽样存档核验</a></p>
<h2>新旧策略十局逐项计分</h2><p>种子 6100000–6100004，未进入本轮夜训；每个开局两种模型席位各一局。两模型均使用 prefix-v1 / flat-v1，只有参数版本不同。</p>{games}
</html>'''
strong_path=ROOT.parent/'policy-vs-search-20261106/strongest-legacy/results.json'
if strong_path.exists():
    strong=json.loads(strong_path.read_text())
    banner=f'''<section style="border-left:5px solid #b45b42"><h2>主要对照已补齐：旧强基准 1041</h2><p class="lead">夜训终版 {strong['policyWins']} 胜 {strong['draws']} 平 {strong['policyLosses']} 负，均分 {strong['policyMean']:.1f} : {strong['opponentMean']:.1f}，平均分差 {strong['meanMargin']:+.1f}。</p><p>这轮未能跨过旧强基准。下面的 9 胜 1 负仅是对训练起点的比较，不能作为超过旧搜索 AI 的证据。双方每次完整行动上限 5 秒，全部十局已由双方 C++ 核心核对状态转移和七项得分。</p><p><a href="../../policy-vs-search-20261106/strongest-legacy/index.html">查看旧强基准对照：十局全部计分、诊断与重放</a></p></section>'''
    text=text.replace('</h1>','</h1>'+banner,1)
    text=text.replace('训练正常完成，策略已明显改变；新种子小样本对战也能压过夜训起点。','训练流程正常完成；补充的旧强基准对照为 0 胜 10 负，尚未达到旧 AI 水平。')
guided_path=ROOT.parent/'policy-guided-search-20261106/findings.json'
if guided_path.exists():
    guided=json.loads(guided_path.read_text());learned=guided['learned'];uniform=guided['uniform']
    banner=f'''<section style="border-left:5px solid #167b75"><h2>已补充策略＋搜索试验</h2><p>策略先验＋搜索对1041为{learned['wins']}胜{learned['losses']}负；均匀先验对照为{uniform['wins']}胜{uniform['losses']}负。尚未验证学得先验的收益。<a href="../../policy-guided-search-20261106/index.html">查看完整二十局、搜索实现及限制</a></p></section>'''
    text=text.replace('</h1>','</h1>'+banner,1)
(OUT/'index.html').write_text(text)
print('Report saved:',OUT/'index.html')
