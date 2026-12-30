from deeper import *
def name(s):return '＋'.join({'C':'家臣','W':'武士','G':'园丁'}.get(c,'无') for c in s) or '无'
fields=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁']
def dump(file,header,rows):
 with open(file+'.csv','w',encoding='utf-8-sig',newline='')as f:
  w=csv.writer(f)
  w.writerow(header)
  for row in rows:
   assert len(header)==len(row)
   w.writerow(row)
header=['新基线时限（秒）','局','种子','新基线座位','新基线胜负','净分','己方总分',*fields,'老基线总分',*['老基线'+x for x in fields],
 '家臣涉及动数','武士涉及动数','园丁涉及动数','涉及最多的路线（混合动各计一次）','涉及最多的路线（混合动等分）','单职业行动','双职业同动','三职业同动','纯资源','终局进城家臣','终局武士倍率和','终局园丁人数',
 '武士分随家臣进城增加','武士分随武士入场增加',
 '轮末贡献家臣分','轮末贡献武士分','轮末贡献园丁分','原始回放']
dump('games',header,([g['t'],g['id'],g['seed'],g['seat'],'胜'if g['won']else'负',g['margin'],g['total'],*g['scores'],sum(g['opp']),*g['opp'],*g['allc'],name(g['alllead']),name(g['allleadf']),g['acted']-g['mixed'],g['dual'],g['tri'],g['pure'],g['inside'],g['strength'],g['gcnt'],g['coup']+g['side_coup'],g['own']+g['side_own'],*g['nonturn'][4:],g['replay']]for g in d))
dump('moves',['时限（秒）','局','种子','己方第几动','大轮','涉及路线','进城人数（动前）','武士倍率和（动前）','园丁人数（动前）','新增进城家臣','新增武士倍率','新增园丁','即时总分变化',*['即时变化'+k for k in fields],'进城带来的武士分','入场带来的武士分','当动开始存档步','原始动作'],([m['t'],m['id'],m['seed'],m['ply'],m['round'],name(m['key']),m['inside'],m['strength'],len(m['ledger'][0]['garden']),m['inside_gain'],m['strength_gain'],len(m['ledger'][-1]['garden'])-len(m['ledger'][0]['garden']),m['gainpoint'],*m['gainvector'],m['coup'],m['own'],m['firstStep'],' → '.join(m['labels'])]for m in moves))
dump('round-reward',['时限（秒）','局','种子','轮末','园丁人数（结算前）','家臣进城数（结算前）','武士倍率和（结算前）',*['本轮末变化'+k for k in fields]],([g['t'],g['id'],g['seed'],r,g['garden'+str(r)],g['inside'+str(r)],g['strength'+str(r)],*[sum(u['after']['score'][j]-u['prior']['score'][j] for u in g['extra']if u['round']==r)for j in range(7)]]for g in d for r in [1,2]))
print('all good')
