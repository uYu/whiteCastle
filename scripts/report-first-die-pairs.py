"""Render the ten-game match and verify pairing before reporting a net change."""
import argparse
import csv
from html import escape
import json
from pathlib import Path
import time

root=Path('outputs/first-die-match-20261119')
def read(p):return json.loads(p.read_text())
def atomic(p, text):
    tmp=p.with_suffix('.tmp')
    tmp.write_text(text)
    tmp.replace(p)
def table(head,rows):
    def tr(row,tag):return '<tr>'+''.join(f'<{tag}>{escape(str(x))}</{tag}>' for x in row)+'</tr>'
    return '<table>'+tr(head,'th')+''.join(tr(row,'td') for row in rows)+'</table>'
def chart(series):
    if not series:return ''
    width,height=300,90
    paths=[]
    for i,color in enumerate(['#007a6b','#ce562a']):
        coords=' '.join(f'{8+j*16},{height-6-min(v[i],85)*.9:.1f}' for j,v in enumerate(series))
        paths.append(f'<polyline fill="none" stroke="{color}" stroke-width="2" points="{coords}"/>')
    return f'<svg width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img" aria-label="双方分数曲线">'+''.join(paths)+'</svg>'
def write_csv(name,columns,rows):
    with (root/name).open('w',newline='',encoding='utf-8-sig') as f:
        w=csv.writer(f);w.writerow(columns);w.writerows(rows)
def report():
    protocol=read(root/'match-protocol.json')
    games={p.stem:read(p) for p in (root/'games').glob('*.json')}
    lives={p.stem:read(p) for p in (root/'live').glob('*.json')}
    doc=['<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>姬路城 · 首骰配对赛</title>',
        '<style>body{max-width:1200px;margin:35px auto;padding:0 16px;font:16px/1.6 system-ui;color:#192a32}table{border-collapse:collapse;margin:12px 0}th,td{border-bottom:1px solid #bbb;text-align:left;padding:4px 9px}article{border:1px solid #ccd3ce;border-radius:9px;padding:12px}section{display:grid;grid-template-columns:repeat(auto-fit,minmax(315px,1fr));gap:12px}a{color:#006151}</style>']
    if len(games)<10:doc.append('<meta http-equiv="refresh" content="8">')
    doc.append(f'<h1>首骰配对赛　{len(games)}/10 局完赛</h1><p>双方每整动 10 秒。曲线按每次完整行动后的 C++ 投影计分绘制，绿色为座位 0，橙色为座位 1。每对固定开局、试验方座位与默认对手。</p>')
    doc.append('<p><a href="gate/report.html">第 22 局开赛验证</a> · <a href="scores.csv">双方七项得分</a> · <a href="paired.csv">配对结果</a></p>')
    pairs=[];scores=[];cards=[];summary={}
    (root/'replays').mkdir(exist_ok=True)
    for seed in protocol['seeds']:
        done=[]
        for arm in ['A','B']:
            key=f'{seed}-{arm}';d=games.get(key)
            live=lives.get(key,{})
            cards.append('<article><strong>'+key+'</strong>　')
            if d:
                wins='胜' if d['win'] else '负';cards.append(f'完赛 · 试验方{wins} · 净分 {d["margin"]:+d}')
                self=d['self'];moves=[m for m in d['moves'] if m['round']==1 and m['actor']==self]
                assert len(moves)==3 and len(d['scores'])==2
                done.append((d,moves))
                root_info=d['rootInfo']
                replay=root/'replays'/f'{key}.json'
                if not replay.exists():atomic(replay,json.dumps(d['replay']))
                cards.append(chart(d['scoreCurve'])+f'<p><a href="replays/{key}.json">回放</a> · <a href="games/{key}.json">行动与候选日志</a></p>')
                for point,ss in [('第二轮初',d['opening']),('终局',d['scores'])]:
                    for i,row in enumerate(ss):scores.append([seed,arm,point,i,'试验方' if i==self else '对手',*row,sum(row)])
                for m in moves:cards.append('<p>'+escape(' → '.join(m['labels']))+'</p>')
                if arm=='B':cards.append(f'<p>首骰复核完成 {root_info["sets"]} 轮共同情景。</p>')
            elif live:cards.append(f'已走 {live["completed"]} 动 · 第 {live["round"]} 轮'+chart(live['scoreCurve']))
            else:cards.append('等待开局')
            cards.append('</article>')
        if len(done)==2:
            (a,ma),(b,mb)=done
            assert a['rootHash']==b['rootHash'] and a['self']==b['self'] and a['diceByRound']==b['diceByRound']
            first=lambda ms:next(s for s in ms[0]['labels'] if '→' in s and any(x in s for x in ['墨黑','珊瑚','象牙']))
            pairs.append([seed,a['self'],a['margin'],b['margin'],b['margin']-a['margin'],first(ma),first(mb)])
    cols=['种子','试验座位','A 净分','B 净分','B−A','A 首骰','B 首骰']
    write_csv('paired.csv',cols,pairs)
    score_cols=['种子','组','计分时点','座位','身份',*protocol['scoreLabels'],'合计']
    write_csv('scores.csv',score_cols,scores)
    for arm in ['A','B']:
        subs=[d for d in games.values() if d['arm']==arm]
        macros=[[m for m in d['moves'] if m['round']==1 and m['actor']==d['self']] for d in subs]
        summary[arm]=dict(games=len(subs),wins=sum(d['win'] for d in subs),tiedScores=sum(d['margin']==0 for d in subs),ownScores=[d['totals'][d['self']] for d in subs],full=sum(all(m['main'] for m in ms) for ms in macros),third=sum(ms[2]['reach']['status']=='yes' for ms in macros),thirdUnknown=sum(ms[2]['reach']['status']=='unknown' for ms in macros),resource=sum(m['resource'] for ms in macros for m in ms),allResource=sum(all(m['resource'] for m in ms) for ms in macros))
    audit=root/'verification.json'
    if len(pairs)==5 and audit.exists():
        checked=read(audit)
        n=sum(c['reviewedWinner']!=c['unreviewedWinner'] for c in checked['comparisons'])
        delta=sum(row[4] for row in pairs)/len(pairs)
        pos=sum(row[4]>0 for row in pairs)
        doc.append(f'<p><strong>平均配对净分变化 {delta:+.1f}，改善 {pos}/5 对。</strong> B 在首节点先搜索约 2.7 秒，然后用剩余预算复核。对手在真实对战每整动有 10 秒，内层模拟采用同一默认策略，每整动约 12.5 毫秒。复核直接改变初搜首选 {n}/5 次。<a href="verification.json">逐对分歧、复核次数与独立回放校验</a></p>')
    doc.append(table(cols,pairs))
    doc.append(table(['组','完赛','胜','同分局','三动全接','第三动可达','第三动未判定','纯资源动','整轮纯资源'],[[k,v['games'],v['wins'],v['tiedScores'],v['full'],v['third'],v['thirdUnknown'],v['resource'],v['allResource']] for k,v in summary.items()]))
    doc.append('<section>'+''.join(cards)+'</section><h2>双方逐项计分</h2>'+table(score_cols,scores))
    atomic(root/'report.html',''.join(doc))
    atomic(root/'summary.json',json.dumps({'complete':len(games),'paired':pairs,'summary':summary},ensure_ascii=False))
    return len(games)
if __name__=='__main__':
    watch='--watch' in __import__('sys').argv
    while report()<10 and watch:time.sleep(5)
