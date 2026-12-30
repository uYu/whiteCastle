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
turns=['after','before']
keyNames={'C':'家臣','W':'武士','G':'园丁','CW':'家臣＋武士','CG':'家臣＋园丁','WG':'武士＋园丁','CWG':'三路','':'未推进人物'}
names={'after':'路线优化版','before':'新基线'}
fields=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁']
summary=json.load(open('../route-search-vs-opening-5s-100-v1/summary.json'))
H=[]
for g in d:
 for i,r in enumerate(g['rewards'],1):
  a,b=r['ledger'][0],r['ledger'][-1]
  dlt=[v-u for u,v in zip(a['score'],b['score'])]
  rr=sum(dlt)
  assert r['act'][0]['type']=='next'
  assert rr==0 or a['active']>0
  coup=own=0
  for u,v in zip(r['ledger'],r['ledger'][1:]):
   delta=v['score'][5]-u['score'][5]
   if v['inside']>u['inside']:coup+=delta
   else:own+=delta
  r.update(seed=g['seed'],id=g['id'],t=g['t'],seat=g['seat'],round=i,garden=len(a['garden']),active=a['active'],gainpoint=rr,gainvector=dlt,coup=coup,own=own)
  H.append(r)
 g['cExtra']=g['coup']+sum(x['coup']for x in g['rewards'])
 g['wExtra']=g['own']+sum(x['own']for x in g['rewards'])
 g['main']=sum(m['main']for m in g['moves'])
 g['reward']=sum(x['gainpoint']for x in g['rewards'])
 g['activated']=sum(x['active']for x in g['rewards'])
 g['eligible']=sum(x['garden']for x in g['rewards'])
 g['dice']=sum(x['gainpoint'] for x in g['moves'])
 g['open']=sum(g['opening']['score'])
 assert g['cExtra']+g['wExtra']+g['opening']['score'][5]==g['scores'][5]
 for i in range(7):assert g['opening']['score'][i]+sum(x['gainvector'][i]for x in g['moves']+g['rewards'])==g['scores'][i]
 for m in g['moves']:
  m['n']=len(m['key'])
  m['kind']=m['key'] if m['key'] else ('pure' if m['resource'] else 'other')
  m['nextmain']=int(g['moves'][m['ply']]['main']) if m['ply']<9 else None
  m['nextgain']=g['moves'][m['ply']]['gainpoint'] if m['ply']<9 else None
def f(x,k):return x[k] if type(k)==str else k(x)
def mean(a,k):return st.mean(f(x,k)for x in a) if a else 0.
def by(a,fn=lambda x:True):
 return [[x for x in a if x['t']==v and fn(x)]for v in turns]
def conf(a,k):
 # Ratio of sums for each side. Cluster by starting seed and use leave-one-seed-out jackknife.
 def per(q):
  return {s:(sum(f(x,k) for x in b),len(b))for s,b in grp(q,lambda x:x['seed'])}
 def jack(q):
  totals=per(q);cnt=len(q);sm=sum(f(x,k) for x in q)
  return [(sm-v)/(cnt-n)for s in seeds for v,n in [totals.get(s,(0,0))]]
 u,v=a
 diff=mean(u,k)-mean(v,k)
 samples=[x-y for x,y in zip(jack(u),jack(v))]
 delta=2.009575*st.pstdev(samples)*math.sqrt(len(seeds)-1)
 return [round(y,3)for y in [diff,diff-delta,diff+delta]]
seeds=sorted(set(g['seed'] for g in d))
if __name__=='__main__':
 for k in ['open','dice','reward','cExtra','wExtra','activated','eligible','inside','strength','gcnt','main','pure','mixed']:
  print(k,[avg(a,k)for a in by(d)],conf(by(d),k))
 for j in range(7):
  print(fields[j],conf(by(d),lambda x:x['scores'][j]))
 for k in ('C','W','G','CW','CG','WG','CWG','pure','other','mix','main'):
  A=by(moves,lambda x:x['n']>=2 if k=='mix' else x['main'] if k=='main' else x['kind']==k)
  print(k,[(len(a),avg(a,'gainpoint'),avg(a,'off'),sum(x['gainpoint']for x in a))for a in A],conf(A,'gainpoint'))
  if k in list(L) or k in ('mix','pure'):
   for r in (1,2,3):
    b=[[x for x in a if x['round']==r]for a in A]
    print(' ',r,[(len(x),avg(x,'gainpoint'))for x in b])
 for k in L:
  i=groups.index(k)
  A=by(moves,lambda x:k in x['key'])
  print(k,'all',[[len(a),avg(a,lambda x:x['gainvector'][i]),avg(a,'gainpoint')]for a in A])
  A=by(moves,lambda x:x['key']==k)
  print(k,'solo seven',[[avg(a,lambda x:x['gainvector'][j])for j in range(7)]for a in A])
 for r in (1,2):
  print('round-end',r)
  for a in by(H,lambda x:x['round']==r):
   print('  ',[sum(x[j]for x in a)for j in ['garden','active','gainpoint']],sum(x['gainvector'][4:][0]>0 or x['gainvector'][5]>0 or x['gainvector'][6]>0 for x in a), [avg(a,lambda x:x['gainvector'][j])for j in range(7)])
 for r in (1,2,3):
  print('round',r)
  for a in by(moves,lambda x:x['round']==r):
   print('  ',sum(x['gainpoint']for x in a),[sum(x['gainvector'][j]for x in a)for j in range(7)])
