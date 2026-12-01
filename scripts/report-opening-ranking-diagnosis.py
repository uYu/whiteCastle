"""Assemble the three localized offline diagnostics and validate their archives."""
import csv
import hashlib
import json
from html import escape
from pathlib import Path

out=Path('outputs/opening-ranking-20261119')
def data(path):
    return json.loads((out/path).read_text())
def table(header,rows):
    def tr(values,tag):
        return '<tr>'+''.join(f'<{tag}>{escape(str(x))}</{tag}>' for x in values)+'</tr>'
    return '<div class="scroll"><table>'+tr(header,'th')+''.join(tr(r,'td') for r in rows)+'</table></div>'
def links(pairs):
    for path,_ in pairs: assert (out/path).is_file(),path
    return '<p>'+ ' · '.join(f'<a href="{p}">{name}</a>' for p,name in pairs)+'</p>'
records=data('roots/results.json')['records']
internal={(r['game'],r['id']):r for r in data('root-equal/results.json')}
assert len(records)==len(internal)==32
assert all(len(r['worlds'])==12 for r in records)
assert len(list((out/'roots/replays').glob('*.json')))==384
for r in records:
    for w in r['worlds']:
        replay=data('roots/'+w['replay'])
        assert len(replay['moves'])==6 and replay['scores']==w['scores']
        assert all(len(v)==7 for v in replay['scores'])
assert len(data('factor/branches.json'))==48
assert len(data('cross39/original-thirteen.json')['samples'])==13
checks=data('nodes/checks.json')
assert len(checks['summary'])==8 and checks['replayed']==396
with (out/'roots/ranking.csv').open(encoding='utf-8-sig') as file:
    csvrows=list(csv.DictReader(file))
header=['前缀','完整开局选择','旧版根排序','修改版根排序','修改版访问 / 三动全接','旧情景 /4','新情景 /8','同盐树内续弈 /64']
page='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>选牌前缀与三动衔接诊断</title><style>body{max-width:1200px;margin:32px auto;padding:0 18px;font:16px/1.7 system-ui}table{border-collapse:collapse;font-size:14px}th,td{padding:6px 9px;border-bottom:1px solid #bbb;text-align:left}.scroll{overflow:auto}a{color:#176094}</style><h1>第 21、22、39 局的三动衔接诊断</h1>
<p>第 21、22 局共用种子 41710，第 39 局使用 41719。前两个座位的全部 32 个候选各在原存档、3 个旧盐和 8 个预先固定的新盐下执行；牌序、骰子及后续反馈策略逐前缀配对。额外的内部搜索诊断为每条候选分配相同的 64 个模拟世界和备份次数，使用独立子树。样本是同一棋盘的重复测量。所有实走路径止于第二轮初，收益日志中的终局分差来自搜索内部模拟。</p>'''
for game in (21,22):
    page+=f'<h2>第 {game} 局</h2>'
    if game==21:
        page+='<p>固定执行下 #3、#4 在全部 12 个情景均接满；#0 在全部情景均断。同牌的 #4 比 #0 多做两次印章换钱。修改版原根对三者的衔接覆盖估计分别为 79.6%、79.2%、80.2%。这些候选均获超过 80 次访问。沿用同一修改版 #0 前缀，自主 op6 在四个旧情景均接满，表明后续策略足以翻转固定探针的结果。</p>'
    else:
        page+='<p>24 个前缀在固定策略下都不能连续完成三动。改粮和第二动改投鹤之间配合后，所选 #17 开局在所有 12 个情景均实际接满。</p>'
    rows=[]
    for r,c in zip(records,csvrows,strict=True):
        if r['game']!=game:continue
        rows.append([r['id'],' → '.join(r['labels']),c['旧版原搜索排名'],c['修改版原搜索排名'],f"{c['修改版访问数']} / {c['修改版三动完整样本数']}",c['旧情景成功数/4'],c['新情景成功数/8'],internal[game,r['id']]['full']])
    page+=table(header,rows)
page+='<p>第 21 局沿固定失败历史回查，原牌序在第一动后续选择的父节点没有生成与已走前序匹配的修复行动链。三个重排情景都生成了选粮链，但在整动剩余预算内完成了零次采样。自主执行从首骰就改走别路，四个情景均接满。两条固定执行成功的前缀中，#3 第二轮初为 7 分（资源 3、园丁 4），#4 为 8 分（另有家臣 1）。</p>'
page+=links([('roots/ranking.csv','全部候选的排名与估值'),('roots/scores.csv','384 条开局的双方七项投影分和回放位置'),('roots/joint-success.csv','两条前缀都成功时的逐项对照'),('roots/results.json','场景、前缀及逐条回放索引'),('root-equal/results.json','64 次等量搜索的逐样本记录')])
page+='<h2>第 22 局第一、二动干预</h2>'+table(['条件','第一动','第二动','第三动','新牌序三动全接'],[['原走法','✓','✓','×','0/8'],['仅第一动改粮','✓','✓','×','0/8'],['仅第二动改投鹤之间','✓','×','✓','0/8'],['两动都改','✓','✓','✓','8/8']])
page+='<p>四个旧情景复现相同结果。改粮后，第二动开始有两粮可派园丁。固定同一完整修复边（#5）交给原固定策略，对手将墨黑 3 放入御菊井，32/32 接满剩余两动。树内对手把墨黑 3 放在城外家臣／武士，32 次都堵死第三动。搜索实际选的城外武士边（#16）相应为 32/32 与 28/32。后两者是强制完整边后同盐比较。这里的候选编号属于第二动节点，与选牌根的编号相互独立。</p>'
page+='<p>沿干预历史，完整选粮链获 2 次访问，所选链获 28 次；改粮后第二动园丁链获 2 次访问，城外武士链获 1,243 次。两条修复链在原搜索中均未得到全衔接样本。修改版从同一开局前缀自由执行时，四次的第一动取骰都偏离干预历史，实际都只接上前两动；第三动各穷举 1,507 次合法转移，均无法再发动主行动。</p>'
score_items=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁','第二轮初总分']
condition_names={'baseline':'原走法','first':'仅第一动改粮','second':'仅第二动改投鹤之间','both':'两动都改'}
with (out/'factor/score-components.csv').open(encoding='utf-8-sig') as file:
    archive_scores=[[condition_names[r['condition']],r['role'],*[r[k] for k in score_items]]
                    for r in csv.DictReader(file) if r['world']=='archive']
page+='<h3>第 22 局原牌序四组的第二轮初投影计分</h3>'+table(['条件','一方',*score_items],archive_scores)
page+=links([('factor/score-components.csv','干预逐项计分'),('factor/branches.json','四格干预回放和队列'),('nodes/report.html','生成、资格、访问数及缓存父节点'),('nodes/unforced-scores.csv','自主执行的七项得分'),('equal/results.json','第二动两条完整路线的等量搜索'),('equal/fixed-policy-cross.json','相同完整前缀和盐切换续弈'),('equal/third.json','对手落点与第三动可行性')])
page+='<h2>第 39 局的策略交叉</h2><p>原选中前缀的 13 个历史盐上，原树的 13 条路径全部衔接，换固定续走则全部断掉。四旧、八新和原样例盐上，在共同固定对手下只替换己方首骰，再把后续选择都交还固定策略，13/13 恢复。固定局面估值把珊瑚 2 领地排第 1（13.00），能衔接的象牙 4 城外家臣／园丁排第 4（9.32）。对这一步可具体定位到已生成候选的排序。</p>'
page+=links([('cross39/fixed-ranks.json','首动 24 个候选估值'),('cross39/original-thirteen.json','树内 13 个样本与同盐重放'),('cross39/original-thirteen-scores.csv','历史盐双方分项'),('cross39/first-move-ablation.json','只换首骰的路径及计分'),('cross39/scores.csv','策略交叉七项得分'),('../opening-select-value-20261118/report.html','原 50 局的终局计分与回放')])
page+='<p>真实节点的冷树复核采用固定虚拟时钟运行冻结 op6，保留整动共享预算；强制历史、自由执行、以及原选牌搜索的观测分别记录。生成缺口按相同父节点和已经走过的行动前序判定。</p></html>'
(out/'report.html').write_text(page)
