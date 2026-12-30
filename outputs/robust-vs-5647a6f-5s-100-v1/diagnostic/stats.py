import json,collections,glob,statistics as st
R={(r['id'],r['ply']):r for r in [json.load(open(f)) for f in glob.glob('review-*.json')]}
for v in ['triple','robust']:
 A=json.load(open('../../'+v+'-vs-5647a6f-5s-100-v1/plan-audit/alternative.json'))
 S=json.load(open('../../'+v+'-vs-5647a6f-5s-100-v1/plan-audit/stock.json'))
 for a,s in zip(A,S):
  k=a['id'],a['ply']
  assert k==(s['id'],s['ply'])
  r=R.get(k,{}) if v=='robust' else {}
  a.update(s)
  a.update(r)
  a['group']=('未复验' if not r else '进决赛' if 1 in r['types'] else '未进决赛' if r['mainShortlist'] else '无初选')
  a['both']=a['n']>0 and min(a['delta'],a['deltaAlt'])>0
  a['down']=a['n']>0 and max(a['delta'],a['deltaAlt'])<0
  a['strong']=a['both'] and a['delta']>2*a['se'] and a['deltaAlt']>2*a['seAlt']
 def stats(name,G):
  g=[r for r in G if r['n']>0]
  print(name,len(G),len(g),sum(a['both'] for a in g),sum(a['down'] for a in g),sum(a['strong'] for a in g), *[round(st.mean(a[k] for a in g),2) if g else None for k in ['delta','deltaAlt']])
 print(v,'total available + - strong avg1 avg2')
 for L in [A,[a for a in A if not 31<=a['id']<=40]]:
  stats('all', L)
  for k in dict.fromkeys(x['group'] for x in L): stats(k,[a for a in L if a['group']==k])
  for k in ['byNext','nextMain','nextPure','nextCrossRound']:
   for b in [True,False]: stats(k+str(b),[a for a in L if a[k]==b])
 if v=='robust':
  for k in [True,False]:
   for f in [True,False]:
    stats(f'final {k} changed {f}', [a for a in A if a.get('changed')==f and (1 in a['types'])==k])
  for a in sorted([a for a in A if a['strong']],key=lambda x:-min(x['delta'],x['deltaAlt']))[:15]:
   print(a['id'],a['ply'],a['group'],a.get('types'),a['byNext'],a['nextMain'],round(a['delta'],2),round(a['deltaAlt'],2),a['actualLabel'][:35],a['label'][:35])
