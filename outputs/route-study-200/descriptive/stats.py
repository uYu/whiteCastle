import json,itertools,collections,statistics as st,csv,math
d=json.load(open('ledger.json'))
L='CWG'
groups=['family','coins','stock','influence','C','W','G']
moves=[]
for g in d:
 g['margin']=sum(g['scores'])-sum(g['opp'])
 g['total']=sum(g['scores'])
 for j,m in enumerate(g['moves']):
  a=m['ledger'][0];b=m['ledger'][-1];p,q=m['start']['personnel'],m['end']['personnel']
  rr=''.join(l for l,mark in zip(L,[q[0]>p[0] or q[1]>p[1],q[2]>p[2],q[3]>p[3]])if mark)
  assert bool(rr)==m['main']
  assert sum(b['score'])==m['projection']
  m.update({'id':g['id'],'seed':g['seed'],'t':g['t'],'seat':g['seat'],'won':g['won'],'ply':j+1,'key':rr,'total':g['total'],'margin':g['margin'],'begin':sum(a['score']),'gap':sum(a['score'])-sum(a['opp']),'inside':a['inside'],'strength':sum(a['warrior']),'inside_gain':b['inside']-a['inside'],'strength_gain':sum(b['warrior'])-sum(a['warrior']),'gainpoint':sum(b['score'])-sum(a['score']),'gainvector':[v-u for u,v in zip(a['score'],b['score'])]})
  coup=own=0
  for e,u,v in zip(m['act'],m['ledger'],m['ledger'][1:]):
   delta=v['score'][5]-u['score'][5]
   if delta:
    if v['inside']>u['inside']:coup+=delta
    else:
     assert len(v['warrior'])>len(u['warrior'])
     own+=delta
  m.update({'coup':coup,'own':own,'off':sum(m['gainvector'][4:]),'hop':sum(m['gainvector'][:4])})
  moves.append(m)
 for r in (1,2,3,'all'):
  k=[m for m in g['moves'] if r=='all' or m['round']==r]
  a=[sum(l in m['key']for m in k)for l in L]
  f=[sum(1/len(m['key'])for m in k if l in m['key'])for l in L]
  g[str(r)+'c']=a
  g[str(r)+'f']=f
  g[str(r)+'lead']=''.join(l for l,n in zip(L,a)if n==max(a)) if max(a)else '-'
  g[str(r)+'leadf']=''.join(l for l,n in zip(L,f)if abs(n-max(f))<1e-5) if max(f)else '-'
  g[str(r)+'positions']=k[-1]['projection']
 g['mixed']=sum(len(m['key'])>1 for m in g['moves'])
 g['pure']=sum(m['resource']for m in g['moves'])
 g['inside']=g['moves'][-1]['ledger'][-1]['inside']
 g['strength']=sum(g['moves'][-1]['ledger'][-1]['warrior'])
 g['gcnt']=len(g['moves'][-1]['ledger'][-1]['garden'])
 g['coup']=sum(m['coup']for m in g['moves'])
 g['own']=sum(m['own']for m in g['moves'])
def grp(rows,fn):
 a=collections.defaultdict(list)
 for x in rows:a[fn(x)].append(x)
 return sorted(a.items())
def avg(a,k):
 if isinstance(k,str):return round(st.mean(x[k]for x in a),2)
 return round(st.mean(k(x)for x in a),2)
def desc(a,details=False):
 ret=[len(a),len(set(x['seed']for x in a)),sum(x['won']for x in a),round(100*st.mean(x['won']for x in a),1),avg(a,'total'),avg(a,'margin')]
 if details:ret+=[avg(a,lambda x:x['scores'][j])for j in range(7)]+[avg(a,k)for k in ['inside','strength','gcnt','pure','mixed']]
 return ret
def descm(a):
 return desc(a)+[avg(a,k)for k in ['gainpoint','off','coup','own','hop']]+[avg(a,lambda x:x['gainvector'][j])for j in range(7)]
if __name__=='__main__':
 print('total',desc(d,True))
 for k in ['alllead','allleadf','1lead','2lead','3lead','mixed']:
  print(k)
  for u,b in grp(d,lambda x:x[k]):print(u,desc(b,k=='alllead'))
 print('moves')
 for key,a in grp(moves,lambda m:m['key']):print(key,descm(a))
 for l in L:
  a=[m for m in moves if l in m['key']]
  print(l,len(a),sum(g['scores'][groups.index(l)] for g in d),sum(g['scores'][groups.index(l)] for g in d)/len(a))
 print('coup',sum(x['coup'] for x in d),'own',sum(x['own'] for x in d))
 for k in ['inside','strength','gcnt']:
  print(k)
  for u,b in grp(d,lambda x:x[k]):print(u,desc(b))
